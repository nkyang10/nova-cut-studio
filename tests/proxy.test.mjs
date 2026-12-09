// tests/proxy.test.mjs - Sprint 8A proxy media workflow (hermetic suite).
//
// Decision (per the sprint lead): NO real-ffmpeg generation test here.
// main.js is CommonJS + Electron-bound (app.getPath, ipcMain, BrowserWindow)
// and not importable from node --test, and the scope allows no new source
// files to extract the render-arg builder into. The media:proxy handler
// mirrors battle-tested patterns already in main.js (runProcess + ffmpeg args
// like media:thumb/sfx:generate, the <out>.part + rename atomic finalize like
// export:start, the absolute-path policy like media:silences), so this suite
// pins the parts that ARE pure and testable:
//  - proxyCacheName(): deterministic cache-file naming (store.js export),
//    including stability, uniqueness, stat sensitivity and separator
//    normalization;
//  - the CJS mirror inside main.js, pinned BEHAVIOURALLY: the marked mirror
//    block is extracted from main.js source and compared against the store.js
//    export on live vectors (same policy as tests/sfx.test.mjs, stronger);
//  - the session proxy registry: get/set/clear, in-flight dedupe with a fake
//    window.api, silent null-degrade on failure, and the project-lifecycle
//    hooks (newProject/deserialize/removeMedia).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import nodePath from 'node:path';
import { ROOT, core } from './helpers.mjs';

const S = await core('store');

const withFakeWindow = async (api, fn) => {
  const had = Object.prototype.hasOwnProperty.call(globalThis, 'window');
  const prev = globalThis.window;
  globalThis.window = api ? { api } : {};
  try { return await fn(); } finally {
    if (had) globalThis.window = prev; else delete globalThis.window;
  }
};

// ---------- proxyCacheName: cache-file naming ----------

test('proxyCacheName is stable for the same src+stat and well-formed', () => {
  const stat = { size: 12345, mtimeMs: 1700000000000 };
  const a = S.proxyCacheName('C:/videos/clip1.mp4', stat);
  const b = S.proxyCacheName('C:/videos/clip1.mp4', stat);
  assert.equal(a, b);
  assert.match(a, /^[0-9a-f]{16}\.mp4$/);
});

test('proxyCacheName is unique across different sources', () => {
  const stat = { size: 12345, mtimeMs: 1700000000000 };
  const names = new Set();
  for (let i = 0; i < 200; i++) names.add(S.proxyCacheName(`C:/videos/clip${i}.mp4`, stat));
  assert.equal(names.size, 200, 'cache names must not collide across sources');
  assert.notEqual(S.proxyCacheName('C:/a/clip1.mp4', stat), S.proxyCacheName('C:/b/clip1.mp4', stat));
});

test('proxyCacheName reacts to file changes (size / mtimeMs)', () => {
  const src = 'C:/videos/clip1.mp4';
  const base = S.proxyCacheName(src, { size: 100, mtimeMs: 1 });
  assert.notEqual(base, S.proxyCacheName(src, { size: 101, mtimeMs: 1 }), 'size change must invalidate');
  assert.notEqual(base, S.proxyCacheName(src, { size: 100, mtimeMs: 2 }), 'mtime change must invalidate');
  assert.equal(base, S.proxyCacheName(src, { size: 100, mtimeMs: 1 }));
});

test('proxyCacheName normalizes separators and tolerates junk', () => {
  const stat = { size: 10, mtimeMs: 5 };
  assert.equal(
    S.proxyCacheName('C:\\videos\\clip1.mp4', stat),
    S.proxyCacheName('C:/videos/clip1.mp4', stat),
    'mixed separators must share one cache entry'
  );
  // missing stat -> deterministic -1 placeholders, still a valid name
  assert.match(S.proxyCacheName('C:/videos/clip1.mp4', null), /^[0-9a-f]{16}\.mp4$/);
  assert.match(S.proxyCacheName(null, undefined), /^[0-9a-f]{16}\.mp4$/);
  assert.match(S.proxyCacheName(undefined, { size: NaN, mtimeMs: 'junk' }), /^[0-9a-f]{16}\.mp4$/);
  // stat presence changes the name (placeholder fields differ from real ones)
  assert.notEqual(S.proxyCacheName('C:/videos/clip1.mp4', null), S.proxyCacheName('C:/videos/clip1.mp4', stat));
});

// ---------- main.js CJS mirror (behavioral pin) ----------

test('main.js mirror of proxyCacheName agrees with store.js on live vectors', () => {
  const main = fs.readFileSync(nodePath.join(ROOT, 'main.js'), 'utf8');
  const start = main.indexOf('// >>> proxyCacheName mirror (renderer/js/store.js) >>>');
  const end = main.indexOf('// <<< proxyCacheName mirror <<<');
  assert.ok(start >= 0 && end > start, 'main.js must carry the marked proxyCacheName mirror');
  const snippet = main.slice(start, end);
  // The mirror block is pure (no electron/fs references): execute it and
  // compare against the store.js reference on vectors covering Windows,
  // UNC, POSIX, unicode and missing-stat cases.
  const mirror = new Function(`${snippet}\nreturn proxyCacheName;`)();
  const vectors = [
    ['C:/videos/clip1.mp4', { size: 123, mtimeMs: 456 }],
    ['C:\\videos\\clip1.mp4', { size: 123, mtimeMs: 456 }],
    ['\\\\server\\share\\clip 2.mov', { size: 0, mtimeMs: 0 }],
    ['/posix/path/clip3.mp4', null],
    ['C:/videos/ünïcødé-🎬.mp4', { size: 7, mtimeMs: 8.5 }],
    [null, undefined],
  ];
  for (const [src, stat] of vectors) {
    assert.equal(mirror(src, stat), S.proxyCacheName(src, stat), `mirror drift for ${String(src)}`);
  }
});

test('main.js media:proxy handler carries the documented contract', () => {
  const main = fs.readFileSync(nodePath.join(ROOT, 'main.js'), 'utf8');
  assert.ok(main.includes("handle('media:proxy'"), 'main.js must handle media:proxy');
  // absolute-path policy like media:silences
  assert.ok(main.includes("media:proxy requires an absolute local media path"));
  // cache dir + atomic finalize + render flags
  assert.ok(main.includes("'proxies'"), 'proxy cache dir');
  assert.ok(main.includes("outPath + '.part'"), 'atomic .part write');
  for (const flag of ["'scale=-2:480'", "'libx264'", "'veryfast'", "'-crf'", "'28'", "'-an'", "'+faststart'", "'-f', 'mp4'"]) {
    assert.ok(main.includes(flag), `media:proxy render command missing ${flag}`);
  }
  // cache-hit shape + preload surface
  assert.ok(main.includes('cached: true'), 'cache-hit result shape');
  const preload = fs.readFileSync(nodePath.join(ROOT, 'preload.js'), 'utf8');
  assert.ok(preload.includes("ipcRenderer.invoke('media:proxy'"), 'preload must expose proxy()');
});

// ---------- session proxy registry (store.js) ----------

test('registry get/set/clear round-trip', () => {
  S.clearProxies();
  assert.equal(S.getProxyPath('m1'), null);
  assert.equal(S.setProxyPath('m1', 'C:/ud/proxies/abc.mp4'), true);
  assert.equal(S.getProxyPath('m1'), 'C:/ud/proxies/abc.mp4');
  assert.equal(S.setProxyPath('', 'x'), false, 'empty mediaId rejected');
  assert.equal(S.setProxyPath('m2', 42), false, 'non-string path rejected');
  S.clearProxies();
  assert.equal(S.getProxyPath('m1'), null);
});

test('ensureProxy skips non-video media and never calls the API', async () => {
  S.clearProxies();
  await withFakeWindow({ proxy: async () => { throw new Error('must not be called'); } }, async () => {
    assert.equal(await S.ensureProxy({ id: 'a', kind: 'image', hasVideo: false, path: 'C:/m/x.png' }), null);
    assert.equal(await S.ensureProxy({ id: 'b', kind: 'audio', hasVideo: false, path: 'C:/m/x.mp3' }), null);
    assert.equal(await S.ensureProxy({ id: 'c', kind: 'video', hasVideo: true }), null, 'no path');
    assert.equal(await S.ensureProxy(null), null);
    assert.equal(await S.ensureProxy({}), null);
  });
});

test('ensureProxy without window.api degrades to null', async () => {
  S.clearProxies();
  // no globalThis.window at all (headless runner)
  assert.equal(await S.ensureProxy({ id: 'm4', kind: 'video', hasVideo: true, path: 'C:/m/clip4.mp4' }), null);
});

test('ensureProxy resolves via window.api.proxy and caches per mediaId', async () => {
  S.clearProxies();
  let calls = 0;
  await withFakeWindow({
    proxy: async (src, mediaId) => {
      calls++;
      assert.equal(src, 'C:/m/clip1.mp4');
      assert.equal(mediaId, 'm1');
      return { outPath: 'C:/ud/proxies/xyz.mp4', cached: false, seconds: 1.5 };
    }
  }, async () => {
    const m = { id: 'm1', kind: 'video', hasVideo: true, path: 'C:/m/clip1.mp4' };
    assert.equal(await S.ensureProxy(m), 'C:/ud/proxies/xyz.mp4');
    // second call: registry hit, no new IPC round-trip
    assert.equal(await S.ensureProxy(m), 'C:/ud/proxies/xyz.mp4');
    assert.equal(calls, 1);
    assert.equal(S.getProxyPath('m1'), 'C:/ud/proxies/xyz.mp4');
  });
});

test('ensureProxy dedupes concurrent calls per mediaId', async () => {
  S.clearProxies();
  let calls = 0;
  let release;
  const gate = new Promise((r) => { release = r; });
  await withFakeWindow({
    proxy: async () => {
      calls++;
      await gate;
      return { outPath: 'C:/ud/proxies/dedup.mp4', cached: true, seconds: 0 };
    }
  }, async () => {
    const m = { id: 'm2', kind: 'video', hasVideo: true, path: 'C:/m/clip2.mp4' };
    const results = Promise.all([S.ensureProxy(m), S.ensureProxy(m), S.ensureProxy(m)]);
    release();
    const [r1, r2, r3] = await results;
    assert.equal(calls, 1, 'one IPC render for three concurrent requests');
    assert.equal(r1, 'C:/ud/proxies/dedup.mp4');
    assert.equal(r2, r1);
    assert.equal(r3, r1);
  });
});

test('ensureProxy resolves null on IPC failure and retries later', async () => {
  S.clearProxies();
  let mode = 'fail';
  await withFakeWindow({
    proxy: async () => {
      if (mode === 'fail') throw new Error('ffmpeg died');
      return { outPath: 'C:/ud/proxies/m3.mp4', cached: true, seconds: 0 };
    }
  }, async () => {
    const m = { id: 'm3', kind: 'video', hasVideo: true, path: 'C:/m/clip3.mp4' };
    assert.equal(await S.ensureProxy(m), null, 'failure degrades silently');
    assert.equal(S.getProxyPath('m3'), null);
    // the failed job must not stick in-flight: a later call retries
    mode = 'ok';
    assert.equal(await S.ensureProxy(m), 'C:/ud/proxies/m3.mp4');
  });
});

test('newProject and deserialize drop the session proxy registry', () => {
  S.clearProxies();
  S.newProject();
  S.setProxyPath('m1', 'C:/ud/proxies/x.mp4');
  assert.equal(S.getProxyPath('m1'), 'C:/ud/proxies/x.mp4');
  S.newProject();
  assert.equal(S.getProxyPath('m1'), null, 'newProject clears proxies');
  S.setProxyPath('m9', 'C:/ud/proxies/y.mp4');
  S.deserialize(JSON.stringify({ format: 'novacut-project', version: 2, project: {
    tracks: [{ id: 't', kind: 'video', name: 'V', clips: [] }],
    media: [], subtitles: [], subtitleStyle: {},
  } }));
  assert.equal(S.getProxyPath('m9'), null, 'deserialize clears proxies');
});

test('removeMedia drops the proxy entry of the removed media', () => {
  S.newProject();
  const m = S.addMediaInfo({
    path: 'C:/m/clip1.mp4', name: 'clip1.mp4', kind: 'video', duration: 10,
    width: 1920, height: 1080, fps: 30, hasVideo: true, hasAudio: true
  });
  S.setProxyPath(m.id, 'C:/ud/proxies/x.mp4');
  assert.equal(S.removeMedia(m.id), true);
  assert.equal(S.getProxyPath(m.id), null);
});

test('proxyPath is session-only: it never lands in the serialized project', () => {
  S.newProject();
  const m = S.addMediaInfo({
    path: 'C:/m/clip1.mp4', name: 'clip1.mp4', kind: 'video', duration: 10,
    width: 1920, height: 1080, fps: 30, hasVideo: true, hasAudio: true
  });
  S.setProxyPath(m.id, 'C:/ud/proxies/x.mp4');
  // even with a proxy registered, the media object itself stays clean
  assert.equal(Object.prototype.hasOwnProperty.call(m, 'proxyPath'), false);
  assert.ok(!S.serialize().includes('proxies'), 'serialize() must not leak proxy paths');
});