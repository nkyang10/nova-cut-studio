// tests/ui-wiring.test.mjs - static contract checks between the renderer DOM,
// the preload bridge and the main process. These catch the classic "renamed an
// id / forgot to expose an IPC method" bugs without launching Electron.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import nodePath from 'node:path';
import { ROOT } from './helpers.mjs';

const read = (rel) => fs.readFileSync(nodePath.join(ROOT, rel), 'utf8');

const html = read('renderer/index.html');
const appJs = read('renderer/js/app.js');
const propsJs = read('renderer/js/props.js');
const timelineJs = read('renderer/js/timeline.js');
const previewJs = read('renderer/js/preview.js');
const preload = read('preload.js');
const main = read('main.js');

const htmlIds = new Set([...html.matchAll(/\bid="([^"]+)"/g)].map(m => m[1]));

// Elements the renderer creates at runtime rather than declaring in HTML.
const RUNTIME_IDS = new Set(['media-pool', 'sec-multi', 'multi-count', 'tl-tooltip']);

test('every element id the UI code looks up exists in index.html', () => {
  const missing = [];
  for (const [file, src] of [['app.js', appJs], ['props.js', propsJs], ['timeline.js', timelineJs], ['preview.js', previewJs]]) {
    for (const m of src.matchAll(/(?:\$|getElementById)\(\s*'([^']+)'\s*\)/g)) {
      const id = m[1];
      if (RUNTIME_IDS.has(id)) continue;
      if (!htmlIds.has(id)) missing.push(`${file}: #${id}`);
    }
  }
  assert.deepEqual(missing, [], 'missing ids:\n' + missing.join('\n'));
});

test('every id referenced from HTML handlers exists', () => {
  // onclick="...('id')" style hooks and label/for pairs
  const missing = [];
  for (const m of html.matchAll(/\bfor="([^"]+)"/g)) {
    if (!htmlIds.has(m[1])) missing.push(`label for=${m[1]}`);
  }
  assert.deepEqual(missing, []);
});

test('every window.api method used by the renderer is exposed by preload', () => {
  const exposed = new Set();
  const block = preload.match(/contextBridge\.exposeInMainWorld\(\s*'api'\s*,\s*\{([\s\S]*?)\n\}\);/);
  assert.ok(block, 'preload exposes window.api');
  for (const m of block[1].matchAll(/^\s*([A-Za-z_$][\w$]*)\s*[:(]/gm)) exposed.add(m[1]);
  assert.ok(exposed.size > 10, `only found ${exposed.size} api members`);

  const used = new Set();
  for (const [file, src] of [['app.js', appJs], ['props.js', propsJs], ['timeline.js', timelineJs], ['preview.js', previewJs]]) {
    for (const m of src.matchAll(/window\.api\.([A-Za-z_$][\w$]*)/g)) used.add(m[1] + ' (' + file + ')');
    for (const m of src.matchAll(/window\.api\s*&&\s*typeof\s+window\.api\.([A-Za-z_$][\w$]*)/g)) used.add(m[1] + ' (' + file + ')');
  }
  const missing = [...used].filter(u => !exposed.has(u.split(' ')[0]));
  assert.deepEqual(missing, [], 'renderer calls missing from preload: ' + missing.join(', '));
});

test('every IPC channel the renderer subscribes to is sent by the main process', () => {
  const sent = new Set();
  for (const m of main.matchAll(/send\(\s*'([^']+)'/g)) sent.add(m[1]);
  const subscribed = new Set();
  for (const m of appJs.matchAll(/onMenu\(\s*'([^']+)'/g)) subscribed.add(m[1]);
  // app.js wires a fixed channel table; those channels must be emitted by main
  const wired = [...appJs.matchAll(/'(menu:[A-Za-z]+)':/g)].map(m => m[1]);
  const missing = wired.filter(ch => !sent.has(ch));
  assert.deepEqual(missing, [], 'menu channels not sent by main: ' + missing.join(', '));
  for (const ch of subscribed) assert.ok(ch.startsWith('menu:'), ch);
});

test('every IPC channel preload invokes has a main-process handler', () => {
  const handled = new Set();
  for (const m of main.matchAll(/handle\(\s*'([^']+)'/g)) handled.add(m[1]);
  for (const m of main.matchAll(/ipcMain\.(?:handle|on)\(\s*'([^']+)'/g)) handled.add(m[1]);
  const invoked = new Set();
  for (const m of preload.matchAll(/ipcRenderer\.(?:invoke|send)\(\s*'([^']+)'/g)) invoked.add(m[1]);
  assert.ok(invoked.size > 10, `only found ${invoked.size} preload channels`);
  const missing = [...invoked].filter(ch => !handled.has(ch));
  assert.deepEqual(missing, [], 'channels without a main handler: ' + missing.join(', '));
});

test('the renderer never uses inline event handlers or eval (CSP-safe)', () => {
  assert.ok(!/\son\w+\s*=\s*"/.test(html), 'no inline on* attributes in index.html');
  assert.ok(!/\beval\s*\(/.test(appJs + propsJs + timelineJs + previewJs), 'no eval in renderer modules');
  assert.ok(!/new\s+Function\s*\(/.test(appJs + propsJs + timelineJs + previewJs), 'no new Function in renderer modules');
});

test('icon-only buttons in index.html carry an accessible name (a11y, S8)', () => {
  // A button whose visible content is only symbols/emoji (no letters or digits)
  // must expose aria-label or title, or screen readers announce nothing.
  const btnRe = /<button\b([^>]*)>([\s\S]*?)<\/button>/g;
  const missing = [];
  let m;
  while ((m = btnRe.exec(html))) {
    const attrs = m[1];
    const text = m[2].replace(/<[^>]*>/g, '').trim();
    if (!text) continue; // no visible content to name
    if (/[A-Za-z0-9]/.test(text)) continue; // readable words already
    if (!/aria-label\s*=\s*"/.test(attrs) && !/\btitle\s*=\s*"/.test(attrs)) {
      const id = (attrs.match(/id="([^"]+)"/) || [, '?'])[1];
      missing.push(`#${id} (${text})`);
    }
  }
  assert.deepEqual(missing, [], 'icon-only buttons without aria-label/title: ' + missing.join(', '));
});

test('stylesheet honours reduced motion and keyboard focus visibility (a11y, S8)', () => {
  const css = read('renderer/css/style.css');
  assert.match(css, /prefers-reduced-motion/, 'no prefers-reduced-motion media query');
  assert.match(css, /:focus-visible/, 'no :focus-visible styling');
});

test('assets referenced by the UI are shipped in renderer/assets', () => {
  const refs = new Set();
  for (const m of html.matchAll(/(?:src|href)="((?:assets|\.\.\/assets)\/[^"]+)"/g)) refs.add(m[1]);
  for (const m of appJs.matchAll(/['"]((?:assets\/)[^'"]+\.(?:png|ttf|svg))['"]/g)) refs.add(m[1]);
  assert.ok(refs.size > 0);
  const missing = [];
  for (const rel of refs) {
    const clean = rel.replace(/^\.\.\//, '').split('?')[0];
    const p = nodePath.join(ROOT, 'renderer', clean);
    if (!fs.existsSync(p)) missing.push(rel);
  }
  assert.deepEqual(missing, [], 'missing assets: ' + missing.join(', '));
  // the three OFL fonts are what drawtext/preview rely on
  for (const font of ['Fredoka.ttf', 'Nunito.ttf', 'Sniglet-ExtraBold.ttf']) {
    assert.ok(fs.existsSync(nodePath.join(ROOT, 'renderer', 'assets', 'fonts', font)), 'missing font ' + font);
  }
});
