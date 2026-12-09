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

// =====================================================================
// task-45 - the timeline context-menu rename dialog. The "Rename Marker…" /
// "Rename Track…" items used window.prompt(), which THROWS in Electron
// ("prompt() is not supported") - both menu items were dead. They now emit
// 'rename-marker' / 'rename-track' and app.js collects the new name in one
// runtime-built modal that reuses the S19-B focus manager. Same hermetic,
// static-assert pattern as the blocks above; nothing here launches Electron.
// =====================================================================
const I18N = await import('../renderer/js/i18n.js');

// Every string the rename dialog shows, in the order app.js serves them.
const RENAME_KEYS = [
  'rename.marker.title', 'rename.marker.label',
  'rename.track.title', 'rename.track.label',
  'rename.confirm', 'rename.cancel',
  'rename.close.aria', 'rename.close.title',
  'rename.empty'
];

test('task-45: window.prompt is gone from timeline.js (Electron throws on it)', () => {
  // Source-level pin on CODE (comments stripped first - the fix documents the
  // Electron prompt() throw in prose): a bare prompt( call would dead-end both
  // ctx-menu items again. confirm() is fine (Electron supports it) and stays.
  const tlCode = timelineJs.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
  assert.ok(!/\bprompt\s*\(/.test(tlCode),
    'timeline.js must not call prompt() - the rename items emit to the app.js dialog instead');
  // both menu items still exist and now route through the event bus
  assert.match(timelineJs, /push\('Rename Marker…'[\s\S]{0,400}emit\('rename-marker', \{ id: hit\.marker\.id, label: hit\.marker\.label \|\| '' \}\)/,
    'the marker rename item must emit rename-marker with the marker snapshot');
  assert.match(timelineJs, /push\('Rename Track…'[\s\S]{0,400}emit\('rename-track', \{ id: track\.id, name: track\.name \}\)/,
    'the track rename item must emit rename-track with the track snapshot');
});

test('task-45: the rename dialog is wired (root, autofocus, label, keyboard loop)', () => {
  // ONE modal reused for both targets, created at runtime in app.js (index.html
  // is out of the task's write scope) - the root must match the S19-B modal
  // root selector ('.modal, .overlay, #tour') so the focus manager adopts it.
  assert.match(appJs, /root\.id = 'rename-modal';/, 'the dialog root needs id rename-modal');
  assert.match(appJs, /root\.className = 'modal hidden';/, 'the dialog root must be a .modal, hidden at build time');
  assert.match(appJs, /root\.setAttribute\('role', 'dialog'\);/, 'the dialog needs role=dialog');
  assert.match(appJs, /root\.setAttribute\('aria-modal', 'true'\);/, 'the dialog needs aria-modal');
  // the input is the autofocus target and carries a real label (for= pair)
  assert.match(appJs, /input\.id = 'rename-input';/, 'the dialog input needs id rename-input');
  assert.match(appJs, /input\.setAttribute\('data-autofocus', ''\);/, 'the input must carry data-autofocus');
  assert.match(appJs, /label\.setAttribute\('for', 'rename-input'\);/, 'the label must be wired to the input via for=');
  // keyboard loop: Enter confirms, Escape cancels (org-token input precedent)
  assert.match(appJs, /if \(e\.key === 'Enter'\) \{ e\.preventDefault\(\); applyRenameDialog\(\); \}/,
    'Enter in the input must confirm');
  assert.match(appJs, /else if \(e\.key === 'Escape'\) \{ e\.preventDefault\(\); closeRenameDialog\(\); \}/,
    'Escape in the input must cancel');
  // the wireKeys Esc sweep must also close it (focus can sit on a dialog button)
  assert.match(appJs, /if \(renameDlg && !renameDlg\.root\.classList\.contains\('hidden'\)\) closeRenameDialog\(\);/,
    'the global Esc sweep must close the runtime-built dialog');
  // app.js listens for both events the timeline menu emits
  assert.match(appJs, /on\('rename-marker', \(payload\) => openRenameDialog\('marker', payload\)\);/, 'rename-marker listener missing');
  assert.match(appJs, /on\('rename-track', \(payload\) => openRenameDialog\('track', payload\)\);/, 'rename-track listener missing');
  // built BEFORE wireModalFocus() so the S19-B MutationObserver adopts the root
  const build = appJs.indexOf('wireRenameDialog();');
  const focus = appJs.indexOf('wireModalFocus();');
  assert.ok(build > 0 && focus > 0 && build < focus,
    'wireRenameDialog() must run before wireModalFocus() in boot()');
});

test('task-45: rename respects the store/validate length contract and undo pattern', () => {
  // marker labels: store.updateMarker AND validate.js both slice at 120 - the
  // input mirrors the cap client-side; track names carry no cap in the contract.
  assert.match(appJs, /const RENAME_MARKER_LABEL_MAX = 120;/, 'the marker label cap must mirror store/validate (120)');
  assert.match(appJs, /if \(isMarker\) d\.input\.maxLength = RENAME_MARKER_LABEL_MAX;\s*\n\s*else d\.input\.removeAttribute\('maxlength'\);/,
    'marker mode caps the input at 120; track mode stays uncapped (no cap in the contract)');
  assert.match(appJs, /const label = next\.slice\(0, RENAME_MARKER_LABEL_MAX\);/, 'the applied label must be sliced to the cap');
  // marker rename rides the existing store API (updateMarker = pushHistory + emit)
  assert.match(appJs, /updateMarker\(d\.targetId, \{ label \}\)/, 'marker rename must go through store.updateMarker');
  // track rename has NO store API - the house pattern is pushHistory + patch + emit
  assert.match(appJs, /pushHistory\(\);\s*\n\s*track\.name = next;\s*\n\s*emit\('change'\);/,
    'track rename must follow the house bulk pattern (snapshot before the change)');
});

test('task-45: rename dialog strings resolve in both locales', async () => {
  // every key the dialog can show exists and is non-empty in en AND zh-CN
  const missing = [];
  for (const k of RENAME_KEYS) {
    for (const loc of ['en', 'zh-CN']) {
      const v = I18N.CATALOGS[loc][k];
      if (typeof v !== 'string' || v === '') missing.push(`${loc}:${k}`);
    }
  }
  assert.deepEqual(missing, [], 'rename keys missing from the catalogs');
  // no drift: every quoted 'rename.*' literal in app.js (direct t() calls AND
  // the RENAME_COPY per-mode table) is a known dialog string
  const used = new Set();
  for (const m of appJs.matchAll(/'(rename\.[\w.]+)'/g)) used.add(m[1]);
  assert.deepEqual([...used].sort(), [...RENAME_KEYS].sort(),
    'app.js rename-key usage drifted from the documented rename key set');
  // and the fallback chain really serves them (t() with an explicit locale)
  try {
    I18N.setLocale('zh-CN');
    assert.equal(I18N.t('rename.marker.title'), '重命名标记');
    I18N.setLocale('en');
    assert.equal(I18N.t('rename.marker.title'), 'Rename marker');
  } finally {
    // this module instance belongs to THIS test file only - drop the explicit
    // locale so nothing leaks (the i18n.test.mjs hermetic pattern)
    I18N.resetLocale();
  }
});
