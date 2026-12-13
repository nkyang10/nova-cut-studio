// shot-readme.mjs - the README-grade capture pass: rebuilds the 16:9 demo
// project (the ui-shot build block), hides session-only chrome (the autosave
// chip + toasts), then shoots the three GitHub surfaces:
//   02-editor-media    - media bin tab
//   03-editor-captions - the README hero (captions tab, 16:9)
//   11-welcome-again   - the welcome/intro screen (gallery + formats)
const PORT = process.argv[2] || '9333';
const path = await import('node:path');
const fs = await import('node:fs');
const OUTDIR = path.resolve('tools/shots-ui');
const MEDIA = path.resolve('testmedia');
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const log = (m) => console.error(`[readme] ${m}`);

const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
const target = list.find(t => t.type === 'page' && t.webSocketDebuggerUrl);
if (!target) { log('no page target'); process.exit(1); }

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
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    setTimeout(() => { if (pending.has(id)) { pending.delete(id); reject(new Error(`timeout ${method}`)); } }, 60000);
  });
};
await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
await send('Runtime.enable');
await send('Page.enable');
await send('Emulation.setDeviceMetricsOverride', { width: 1600, height: 950, deviceScaleFactor: 1, mobile: false });

const ev = async (expression, timeoutMs = 60000) => {
  const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }, timeoutMs);
  if (r.exceptionDetails) throw new Error('EVAL: ' + (r.exceptionDetails.exception?.description || ''));
  return r.result.value;
};
const shot = async (name) => {
  const s = await send('Page.captureScreenshot', { format: 'png' });
  const p = path.join(OUTDIR, name + '.png');
  fs.writeFileSync(p, Buffer.from(s.data, 'base64'));
  log('saved ' + p);
};

// dev hooks (?dev=1) - navigate once when the page is not there yet
const origin = new URL(target.url).origin;
const hasDev = await ev('!!window.__novacut').catch(() => false);
if (!hasDev) {
  log('navigating to dev mode');
  await send('Page.navigate', { url: origin + '/index.html?dev=1' });
  await sleep(2800);
}

// ---- first-run guard: settle the first-run state so the shots are clean on
// ANY profile (tour skipped, UI in English, checklist strip dismissed - the
// same moves a user makes once, done through the real UI paths). Order
// matters: closeWelcome() is what TRIGGERS the first-run tour
// (maybeStartTour), so close the welcome first, then poll for the tour. ----
await ev(`window.__novacut.closeWelcome()`);
await sleep(400);
for (let i = 0; i < 8; i++) {
  if (await ev(`!document.getElementById('tour').classList.contains('hidden')`)) {
    log('tour open - skipping');
    await ev(`document.getElementById('tour-skip').click()`);
    await sleep(400);
    break;
  }
  await sleep(250);
}
if (await ev(`document.documentElement.lang !== 'en'`)) {
  await ev(`document.getElementById('btn-locale').click()`);
  await sleep(300);
  await ev(`(() => { const it = [...document.querySelectorAll('.locale-menu-item')].find(b => (b.textContent || '').trim().endsWith('en')); if (it) it.click(); })()`);
  await sleep(800);
}
if (await ev(`(() => { const p = document.getElementById('onboarding-panel'); return p && !p.classList.contains('hidden'); })()`)) {
  await ev(`document.getElementById('ob-dismiss').click()`);
  await sleep(400);
}
log('first-run state settled');

// ---- rebuild the 16:9 demo project (the ui-shot.mjs build block, verbatim) ----
log('building demo project');
await ev(`(async () => {
  const nc = window.__novacut;
  const MEDIA = ${JSON.stringify(MEDIA)};
  nc.closeWelcome();
  nc.newProject();
  // the app may sit in another preset/view state from a previous pass (the
  // ui-shot run ends on the shorts+safe-zones shot) - reset to the 16:9 demo
  nc.setProjectPreset('youtube');
  nc.state.safeZones = false;
  const safeBtn = document.getElementById('btn-safe');
  if (safeBtn) safeBtn.classList.remove('active');
  const added = await nc.importMedia([
    MEDIA + '\\\\clip1.mp4',
    MEDIA + '\\\\clip2.mp4',
    MEDIA + '\\\\still.png',
    MEDIA + '\\\\music.mp3'
  ]);
  window.__demoAdded = added.length;
  return added.length;
})()`);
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
})()`);
log('demo project built');

await sleep(4600); // toasts fade, thumbnails/waveforms load, the decoder delivers a frame

// ---- settle: re-seek the playhead so the preview blit lands on a delivered
// frame even on a cold media cache (a second seek forces a fresh decode/blit) ----
await ev(`window.__novacut.setPlayhead(1.2)`);
await sleep(900);

// ---- hide session-only chrome ----
log('welcome: ' + await ev(`(() => { window.__novacut.closeWelcome(); return 'closed'; })()`));
await sleep(400);
log('autosave chip: ' + await ev(`(() => { const el = document.getElementById('status-autosave'); if (!el) return 'none'; el.classList.add('hidden'); return 'hidden'; })()`));
await ev(`document.querySelectorAll('.toast').forEach(t => t.remove())`);

// ---- the three surfaces ----
await ev(`window.__novacut.switchTab('media')`);
await sleep(700);
await shot('02-editor-media');

await ev(`window.__novacut.switchTab('subs')`);
await sleep(700);
await shot('03-editor-captions');

await ev(`window.__novacut.openWelcome()`);
await sleep(900);
await ev(`document.querySelectorAll('.toast').forEach(t => t.remove())`);
await shot('11-welcome-again');

log('done');
ws.close();
process.exit(0);