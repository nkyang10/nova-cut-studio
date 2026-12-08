// tools/ui-flow.mjs - end-to-end GUI flow checks through CDP (?dev=1).
// Verifies montage, title card, project round-trip and a real export from the UI.
import fs from 'node:fs';
import nodePath from 'node:path';

const PORT = process.argv[2] || '9333';
const OUT = nodePath.resolve('tools/flow-out');
fs.mkdirSync(OUT, { recursive: true });
const log = (m) => console.error('[flow] ' + m);
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
const target = list.find(t => t.type === 'page' && t.webSocketDebuggerUrl);
if (!target) { log('no page target'); process.exit(1); }
const origin = new URL(target.url).origin;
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
const send = (method, params = {}, timeoutMs = 30000) => {
  const id = ++idSeq;
  ws.send(JSON.stringify({ id, method, params }));
  return Promise.race([
    new Promise((resolve, reject) => pending.set(id, { resolve, reject })),
    new Promise((_, rej) => setTimeout(() => rej(new Error('timeout ' + method)), timeoutMs))
  ]);
};
await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
await send('Runtime.enable', {}, 8000);
async function ev(expression, timeoutMs = 40000) {
  const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }, timeoutMs);
  if (r.exceptionDetails) throw new Error('EVAL: ' + (r.exceptionDetails.exception?.description || ''));
  return r.result.value;
}

if (!(await ev('!!window.__novacut'))) {
  await send('Page.navigate', { url: origin + '/index.html?dev=1' }, 15000);
  await sleep(3000);
}
const MEDIA = nodePath.resolve('testmedia');
const OUTDIR = OUT.replace(/\\/g, '\\\\');

log('building demo');
await ev(`(async () => {
  const nc = window.__novacut;
  const MEDIA = ${JSON.stringify(MEDIA)};
  nc.closeWelcome();
  nc.newProject();
  await nc.importMedia([MEDIA + '\\\\clip1.mp4', MEDIA + '\\\\clip2.mp4', MEDIA + '\\\\still.png', MEDIA + '\\\\music.mp3']);
  return nc.state.project.media.length;
})()`, 60000);

// ---- 1. auto montage from the UI ----
log('montage');
const montage = await ev(`(async () => {
  const nc = window.__novacut;
  const before = nc.state.project.tracks.length;
  nc.openMontage();
  document.getElementById('mg-shot').value = '1.5';
  document.getElementById('mg-music').value = nc.state.project.media.find(m => m.kind === 'audio').id;
  document.getElementById('mg-beat').checked = false;
  document.getElementById('mg-go').click();
  await new Promise(r => setTimeout(r, 1200));
  const tracks = nc.state.project.tracks;
  const added = tracks[tracks.length - 1];
  return {
    tracksBefore: before, tracksAfter: tracks.length,
    name: added.name, clips: added.clips.length,
    total: Math.round(nc.timelineDuration() * 100) / 100,
    modalHidden: document.getElementById('montage-modal').classList.contains('hidden')
  };
})()`, 60000);
log('montage: ' + JSON.stringify(montage));
if (!(montage.clips > 0)) throw new Error('montage produced no clips');
if (montage.clips > 200) throw new Error('montage produced too many clips: ' + montage.clips);

// ---- 2. title card from the UI ----
log('title card');
const card = await ev(`(async () => {
  const nc = window.__novacut;
  const mediaBefore = nc.state.project.media.length;
  const clipsBefore = nc.state.project.tracks.reduce((s, t) => s + t.clips.length, 0);
  nc.openCardModal();
  document.getElementById('cd-title').value = 'new drop';
  document.getElementById('cd-subtitle').value = 'link in bio';
  document.getElementById('cd-go').click();
  for (let i = 0; i < 40; i++) {
    await new Promise(r => setTimeout(r, 250));
    if (nc.state.project.media.length > mediaBefore) break;
  }
  const cardMedia = nc.state.project.media[nc.state.project.media.length - 1];
  return {
    mediaBefore, mediaAfter: nc.state.project.media.length,
    cardName: cardMedia.name, cardKind: cardMedia.kind,
    clipsBefore, clipsAfter: nc.state.project.tracks.reduce((s, t) => s + t.clips.length, 0)
  };
})()`, 90000);
log('card: ' + JSON.stringify(card));
if (!(card.mediaAfter > card.mediaBefore)) throw new Error('title card was not created');

// ---- 3. save + reopen through the real IPC handlers ----
log('project round-trip');
const roundTrip = await ev(`(async () => {
  const nc = window.__novacut;
  const p = ${JSON.stringify(OUTDIR)} + '\\\\flow.ncproj';
  const json = nc.serialize();
  await window.api.writeProject(p, json);
  const back = await window.api.readProject(p);
  nc.deserialize(back);
  return {
    bytes: json.length,
    name: nc.state.project.name,
    tracks: nc.state.project.tracks.length,
    media: nc.state.project.media.length,
    markers: nc.state.project.markers.length,
    brand: nc.state.project.brand ? nc.state.project.brand.on : null,
    preset: nc.state.project.preset
  };
})()`, 60000);
log('round-trip: ' + JSON.stringify(roundTrip));
if (!(roundTrip.tracks > 1)) throw new Error('project round-trip lost tracks');

// ---- 4. real export through the export dialog path ----
log('export');
const exportRes = await ev(`(async () => {
  const nc = window.__novacut;
  nc.openExportModal(false);
  document.getElementById('exp-format').value = 'mp4';
  document.getElementById('exp-format').dispatchEvent(new Event('change'));
  document.getElementById('exp-quality').value = 'low';
  document.getElementById('exp-quality').dispatchEvent(new Event('change'));
  document.getElementById('exp-resolution').value = '640x360';
  document.getElementById('exp-resolution').dispatchEvent(new Event('change'));
  const out = ${JSON.stringify(OUTDIR)} + '\\\\flow-export.mp4';
  document.getElementById('exp-output').dataset.path = out;
  document.getElementById('exp-output').textContent = out;
  document.getElementById('exp-go').click();
  for (let i = 0; i < 240; i++) {
    await new Promise(r => setTimeout(r, 500));
    if (!nc.isExporting()) break;
  }
  return {
    exporting: nc.isExporting(),
    doneVisible: !document.getElementById('export-done').classList.contains('hidden'),
    text: document.getElementById('exp-done-text').textContent
  };
})()`, 180000);
log('export: ' + JSON.stringify(exportRes));
if (exportRes.exporting) throw new Error('export did not finish');

const outFile = nodePath.join(OUT, 'flow-export.mp4');
const stat = fs.existsSync(outFile) ? fs.statSync(outFile) : null;
log('export file: ' + (stat ? stat.size + ' bytes' : 'MISSING'));
if (!stat || stat.size < 1000) throw new Error('export produced no usable file');

log('all flows passed');
ws.close();
process.exit(0);
