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

// =====================================================================
// Sprint 19B (task-44) - A11y round 2 + theming. Same hermetic, static
// DOM-assert pattern as the S8 block above: read the shipped files, assert
// the a11y contract holds. Nothing here launches Electron.
// =====================================================================
const css = read('renderer/css/style.css');

test('S19-B: toasts announce through a polite aria-live region', () => {
  const m = html.match(/<div id="toast-wrap"([^>]*)>/);
  assert.ok(m, '#toast-wrap missing');
  assert.match(m[1], /role="status"/, 'toast wrap needs role="status"');
  assert.match(m[1], /aria-live="polite"/, 'toast wrap needs aria-live="polite" (announce without stealing focus)');
});

test('S19-B: semantic theme token set is defined and re-pointed for high contrast', () => {
  // the pragmatic --nc-* subset the theming sprint documents
  for (const tok of ['--nc-bg', '--nc-surface', '--nc-panel', '--nc-text', '--nc-text-soft',
    '--nc-text-muted', '--nc-accent', '--nc-accent-deep', '--nc-on-accent', '--nc-border',
    '--nc-border-strong', '--nc-danger', '--nc-focus', '--nc-focus-ring', '--nc-scrim']) {
    assert.ok(css.includes(tok + ':'), 'token ' + tok + ' not defined');
  }
  // prefers-contrast: more re-points the core tokens at the high-contrast set
  const hc = css.match(/@media \(prefers-contrast: more\) \{([\s\S]*?)\n\}/);
  assert.ok(hc, 'no prefers-contrast: more block');
  for (const tok of ['--nc-bg', '--nc-text', '--nc-accent', '--nc-border', '--nc-focus']) {
    assert.ok(hc[1].includes(tok + ':'), 'high-contrast block must re-define ' + tok);
  }
  // the light-theme stance: color-scheme pins UA controls to light
  assert.match(css, /color-scheme: light/, 'missing color-scheme: light stance');
});

test('S19-B: focus-visible rings cover every interactive control class (S8 rule + S19-B surfaces)', () => {
  assert.match(css, /:where\(button, select, input, textarea, \[tabindex\]\):focus-visible/,
    'the generic focus ring must cover buttons/inputs/[tabindex] (media items + ctx items are tabindex surfaces)');
  assert.match(css, /\.tbtn:focus-visible/, '.tbtn ring missing');
  assert.match(css, /--nc-focus\b/, 'focus ring should ride the --nc-focus token so high contrast can re-point it');
  // S19-B made these focusable - they need hover-style focus highlights too
  assert.match(css, /\.media-item:focus-visible/, '.media-item focus highlight missing');
  assert.match(css, /\.ctx-item:focus-visible/, '.ctx-item focus highlight missing');
});

test('S19-B: modal focus management is wired (open/trap/restore + Esc)', () => {
  assert.match(appJs, /function wireModalFocus\(\)/, 'wireModalFocus missing');
  assert.match(appJs, /MODAL_ROOT_SELECTOR = '\.modal, \.overlay, #tour'/, 'modal roots must cover modals, the welcome overlay and the tour');
  assert.match(appJs, /e\.key !== 'Tab'/, 'Tab trap missing');
  assert.match(appJs, /function restoreModalFocus\(/, 'focus restore missing');
  assert.match(appJs, /wireModalFocus\(\);/, 'boot must call wireModalFocus');
  // explicit autofocus targets for the dialogs that know better than "first control"
  for (const id of ['bulk-input', 'welcome-start', 'tour-next']) {
    const m = html.match(new RegExp('<[^>]*id="' + id + '"[^>]*>'));
    assert.ok(m && /data-autofocus/.test(m[0]), '#' + id + ' should carry data-autofocus');
  }
});

test('S19-B: context-menu items are keyboard-operable', () => {
  assert.match(html, /<div id="ctxmenu"[^>]*role="menu"/, '#ctxmenu needs role="menu"');
  assert.match(appJs, /function upgradeCtxMenu\(/, 'ctx menu upgrade missing');
  assert.match(appJs, /it\.setAttribute\('role', 'menuitem'\)/, 'ctx items need role="menuitem"');
  assert.match(appJs, /e\.key === 'ArrowDown'/, 'ctx menu arrow navigation missing');
  assert.match(appJs, /wireCtxMenu\(\);/, 'boot must call wireCtxMenu');
});

test('S19-B: media bin is keyboard-discoverable and operable', () => {
  assert.match(html, /<div id="media-list" role="list">/, '#media-list needs role="list"');
  assert.match(appJs, /item\.tabIndex = 0/, 'media items must be focusable');
  assert.match(appJs, /item\.setAttribute\('role', 'listitem'\)/, 'media items need role="listitem"');
  assert.match(appJs, /media\.item\.keys\.aria/, 'media item keyboard hint must route through t()');
  // Enter = add at playhead, Space = select (the click action), with focus handed back
  assert.match(appJs, /if \(e\.key === 'Enter'\) \{[\s\S]{0,120}addMediaAtPlayhead\(m\)/, 'Enter must add at the playhead');
  assert.match(appJs, /if \(again\) again\.focus\(\);/, 'Space re-render must hand focus back');
});

test('S19-B: S13-S18 list surfaces carry list semantics', () => {
  for (const id of ['sa-results', 'sa-albums', 'dk-table', 'vs-list', 'rv-list']) {
    const m = html.match(new RegExp('<div id="' + id + '"([^>]*)>'));
    assert.ok(m && /role="list"/.test(m[1]), '#' + id + ' needs role="list"');
  }
  const listitems = (appJs.match(/setAttribute\('role', 'listitem'\)/g) || []).length;
  assert.ok(listitems >= 5, `expected listitem roles on the album/disk/versions/review/media rows, got ${listitems}`);
  // the disk-report column header is visual scaffolding; rows carry composed aria-labels
  assert.match(appJs, /head\.setAttribute\('aria-hidden', 'true'\)/, 'dk head should be aria-hidden');
  assert.match(appJs, /row\.setAttribute\('aria-label',[\s\S]{0,80}r\.name/, 'dk rows need a composed aria-label');
});

test('S19-B: async status lines are polite live regions', () => {
  const live = (html.match(/id="(ac-status|sc-status|sh-status|dk-status|vs-status|sa-count|mc-status|mc-selection)"[^>]*aria-live="polite"|aria-live="polite"[^>]*id="(ac-status|sc-status|sh-status|dk-status|vs-status|sa-count|mc-status|mc-selection)"/g) || []).length;
  assert.ok(live >= 6, `expected polite live regions on the async status nodes, got ${live}`);
});

test('S19-B: slider/input labels are wired (for= pairs across modals + inspector)', () => {
  for (const pair of [
    ['lbl-mg-shot', 'mg-shot'], ['lbl-ac-threshold', 'ac-threshold'], ['lbl-sc-media', 'sc-media'],
    ['lbl-sh-count', 'sh-count'], ['lbl-tpl-duration', 'tpl-duration'], ['lbl-exp-format', 'exp-format'],
    ['lbl-prop-start', 'prop-start'], ['lbl-prop-opacity', 'prop-opacity'], ['lbl-prop-trans-duration', 'prop-trans-duration']
  ]) {
    assert.ok(html.includes(`id="${pair[0]}" for="${pair[1]}"`), `label ${pair[0]} must be wired for="${pair[1]}"`);
  }
  // the W × H pair shares one label via aria-labelledby (two inputs, one name)
  assert.ok((html.match(/aria-labelledby="lbl-exp-custom"/g) || []).length === 2,
    'both custom-resolution inputs must reference the shared W × H label');
});

test('S19-B: reduced motion round 2 - S8 universal kill still stands, JS confetti still gated', () => {
  assert.match(css, /@media \(prefers-reduced-motion: reduce\) \{[\s\S]*?\*, \*::before, \*::after \{[\s\S]*?animation-duration: \.01ms !important;/,
    'the universal reduced-motion collapse must survive the S13-S18 additions');
  assert.match(appJs, /if \(!host \|\| prefersReducedMotion\(\)\) return;/, 'confetti() must stay gated on prefers-reduced-motion');
});

test('S19-B: global shortcuts never double-fire on a focused button (S19-B Space/Enter guard)', () => {
  // wireKeys must skip Space/Enter when the event target is a native control
  // (button/link/menuitem) - otherwise activating a focused toolbar button
  // also toggles playback / splits, etc.
  assert.match(appJs, /actTag === 'button'[\s\S]{0,160}e\.key === ' ' \|\| e\.key === 'Enter'/,
    'the interactive-target guard is missing from wireKeys');
});
