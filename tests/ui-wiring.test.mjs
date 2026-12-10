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

// =====================================================================
// Sprint 20A (task-46) - launch hardening, product half: the refreshed
// first-run tour, the generated-content sample project, the opt-in local
// crash-report toggle + view affordance, the auto-update scaffold and the
// 2.0.0 installer config. Same hermetic, static-assert pattern as the
// blocks above; nothing here launches Electron.
// =====================================================================

const S20_TOUR_SURFACES = ['#btn-multicam', '#btn-covers', '#btn-review', '#btn-albums', '#btn-locale'];
const S20_TOUR_SKELETON = ['#btn-import', '#timeline-panel', '.right-tools', '#btn-export'];

test('S20-A: the refreshed tour covers every S13-S19 surface and keeps the S8 skeleton', () => {
  for (const sel of [...S20_TOUR_SKELETON, ...S20_TOUR_SURFACES]) {
    assert.ok(appJs.includes(`target: '${sel}'`), `the tour must keep/cover ${sel}`);
  }
  // skip + never-show-again behaviour is untouched by the refresh
  assert.match(appJs, /\$\('tour-skip'\)\.addEventListener\('click', \(\) => endTour\(true\)\);/, 'skip must still end the tour');
  assert.match(appJs, /if \(markDone\) writeUiPrefs\(\{ tourDone: true \}\);/, 'the tourDone flag must still persist');
  assert.match(appJs, /if \(prefs\.tourDone === true\) return;/, 'the never-show-again gate must still stand');
  // step copy is locale-driven (titleKey/textKey -> t()), the tour card
  // re-renders when the locale switches mid-tour
  assert.match(appJs, /titleKey: 'tour\./, 'tour steps must carry catalog keys');
  assert.match(appJs, /t\(step\.titleKey\)/, 'the tour title must route through t()');
  assert.match(appJs, /t\(step\.textKey\)/, 'the tour text must route through t()');
  assert.match(appJs, /if \(tourOpen\) renderTourStep\(\);/, 'a mid-tour locale switch must re-render the step');
});

test('S20-A: every tour key resolves in both catalogs (markup + JS usage)', () => {
  const keys = new Set();
  for (const m of appJs.matchAll(/'(tour\.[\w.]+)'/g)) keys.add(m[1]);
  for (const m of html.matchAll(/data-i18n(?:-aria)?="(tour\.[\w.]+)"/g)) keys.add(m[1]);
  assert.ok(keys.size >= 25, `expected the refreshed tour key set, found ${keys.size}`);
  const missing = [];
  for (const k of keys) {
    if (typeof I18N.CATALOGS.en[k] !== 'string' || I18N.CATALOGS.en[k] === '') missing.push(`en:${k}`);
    if (typeof I18N.CATALOGS['zh-CN'][k] !== 'string' || I18N.CATALOGS['zh-CN'][k] === '') missing.push(`zh-CN:${k}`);
  }
  assert.deepEqual(missing, [], 'tour keys missing from the catalogs');
  // spot-check the chrome the markup now delegates to t()
  assert.equal(I18N.CATALOGS.en['tour.next.final'], 'Let’s go!');
  assert.equal(I18N.CATALOGS['zh-CN']['tour.next.final'], '开始吧！');
  assert.equal(I18N.CATALOGS.en['tour.counter'], 'Step {n} of {total}');
  assert.equal(I18N.CATALOGS['zh-CN']['tour.counter'], '第 {n} 步，共 {total} 步');
});

test('S20-A: the sample-project action is wired (welcome button -> generated-content flow)', () => {
  // the start-screen button exists and is i18n-wired
  const m = html.match(/<button id="welcome-sample"([^>]*)>/);
  assert.ok(m, '#welcome-sample missing from the welcome screen');
  assert.match(m[1], /data-i18n="welcome\.sample"/);
  // app.js wires it, and doNew now reports a declined unsaved-changes confirm
  assert.match(appJs, /\$\('welcome-sample'\)\.addEventListener\('click', loadSampleProject\);/);
  assert.match(appJs, /if \(!doNew\(getPreset\('shorts'\)\)\) return;/, 'the sample flow must respect a declined confirm');
  // the documented contents: preset + two drawCard cards (intro/hook) + one cue
  const body = appJs.match(/async function loadSampleProject\(\) \{([\s\S]*?)\n\}/);
  assert.ok(body, 'loadSampleProject missing');
  const src = body[1];
  assert.match(src, /layout: 'intro'/);
  assert.match(src, /layout: 'hook'/);
  assert.match(src, /window\.api\.saveCard\(/, 'cards must ride the house saveCard pipeline');
  assert.match(src, /await importMedia\(\[p1, p2\]\)/);
  assert.match(src, /insertCard\(m1\.id, 0, 3\.2/);
  assert.match(src, /addSubtitleCue\(\{ start: 0\.4, end: 5\.8, text: t\('sample\.caption'\) \}\)/, 'the sample caption cue must route through t()');
  assert.match(src, /setProjectName\(t\('sample\.name'\)\)/);
  // NO external media: the flow never opens a file dialog nor touches test media
  assert.ok(!/openMediaDialog|testmedia/.test(src), 'the sample flow must not import external media');
});

test('S20-A: sample-project + crash-report strings resolve in both locales', () => {
  const keys = [
    'welcome.sample', 'welcome.sample.title', 'welcome.sample.aria',
    'sample.name', 'sample.toast', 'sample.status', 'sample.failed',
    'sample.card1.title', 'sample.card1.subtitle',
    'sample.card2.title', 'sample.card2.subtitle', 'sample.caption',
    'help.crash.group', 'help.crash.toggle', 'help.crash.note',
    'help.crash.view', 'help.crash.view.aria',
    'crash.toast.on', 'crash.toast.off', 'crash.toast.openfail'
  ];
  const missing = [];
  for (const k of keys) {
    for (const loc of ['en', 'zh-CN']) {
      const v = I18N.CATALOGS[loc][k];
      if (typeof v !== 'string' || v === '') missing.push(`${loc}:${k}`);
    }
  }
  assert.deepEqual(missing, [], 'S20-A keys missing from the catalogs');
});

test('S20-A: the crash-report toggle + view affordance are wired (opt-in, local-only)', () => {
  // markup: the toggle + view button live in the help modal, i18n-wired
  assert.match(html, /<input type="checkbox" id="crash-toggle"/);
  assert.match(html, /<button id="crash-view"[^>]*data-i18n="help\.crash\.view"/);
  // renderer: default OFF (opt-in), persisted through the house ui-prefs pattern
  assert.match(appJs, /box\.checked = prefs\.crashReports === true;/);
  assert.match(appJs, /writeUiPrefs\(\{ crashReports: box\.checked \}\);/);
  assert.match(appJs, /wireCrashToggle\(\);/, 'boot must wire the crash toggle');
  // view opens the folder through IPC; preload exposes it; main handles it
  assert.match(appJs, /window\.api\.crashOpenLogs\(\)/);
  assert.match(preload, /crashOpenLogs: \(\) => ipcRenderer\.invoke\('crash:openLogs'\)/);
  assert.match(main, /handle\('crash:openLogs'/);
});

test('S20-A: main.js crash capture is local-only, capped and opt-in', () => {
  // process-level capture hooks (GUI mode only) + renderer-process crashes
  assert.match(main, /process\.on\('uncaughtException'/);
  assert.match(main, /process\.on\('unhandledRejection'/);
  assert.match(main, /wc\.on\('render-process-gone'/);
  // local destination + retention cap + entry cap
  assert.match(main, /CRASH_LOG_DIR_NAME = 'crash-logs'/);
  assert.match(main, /CRASH_LOG_RETENTION_CAP = 10/);
  assert.match(main, /CRASH_ENTRY_MAX_BYTES = 16 \* 1024/);
  // opt-in gate reads the house prefs file (main reads ui-prefs.json directly)
  assert.match(main, /crashReports === true/);
  assert.match(main, /ui-prefs\.json/);
  // the log header carries version + locale + timestamp, never media contents
  const fn = main.match(/function captureCrash\(kind, err\) \{([\s\S]*?)\n\}/);
  assert.ok(fn, 'captureCrash missing');
  assert.match(fn[1], /app\.getVersion\(\)/);
  assert.match(fn[1], /app\.getLocale\(\)/);
  assert.match(fn[1], /now\.toISOString\(\)/);
  // privacy: the capture path must never touch the network
  assert.ok(!/\bfetch\s*\(|\bhttps?:\/\/|net\.request|XMLHttpRequest|openExternal/.test(fn[1]),
    'crash capture must never touch the network');
});

test('S20-A: the auto-update scaffold is config-gated, dependency-optional and documented', () => {
  assert.match(main, /updateFeedUrl: null/);
  assert.match(main, /updateChannel: 'stable'/);
  assert.match(main, /async function initAutoUpdater\(\)/);
  assert.match(main, /await import\('electron-updater'\)/, 'presence detection must be a dynamic import');
  assert.match(main, /docs\/LAUNCH\.md/, 'the scaffold must point at the setup guide');
  // graceful absence: the import failure path logs and returns, never throws
  const fn = main.match(/async function initAutoUpdater\(\) \{([\s\S]*?)\n\}/);
  assert.ok(fn, 'initAutoUpdater missing');
  assert.match(fn[1], /catch \(e\) \{[\s\S]*console\.log\('\[updater\] electron-updater unavailable/);
  // and the dependency really is absent this sprint (no npm install allowed)
  const pkg = JSON.parse(read('package.json'));
  assert.ok(!pkg.dependencies || !pkg.dependencies['electron-updater'], 'electron-updater must not be a dependency yet');
  assert.ok(!pkg.devDependencies || !pkg.devDependencies['electron-updater'], 'electron-updater must not be a devDependency yet');
});

test('S20-A: package.json carries a released version with the polished NSIS installer config', () => {
  const pkg = JSON.parse(read('package.json'));
  // Version-robust pin (strict equality broke on every release bump — v2.1.0 lesson):
  // assert a valid semver at or above the phase-2 launch floor.
  const m = /^(\d+)\.(\d+)\.(\d+)$/.exec(pkg.version || '');
  assert.ok(m, `package.json version must be valid semver, got ${pkg.version}`);
  const floor = [2, 1, 0];
  const cur = [Number(m[1]), Number(m[2]), Number(m[3])];
  assert.ok(cur[0] > floor[0] || (cur[0] === floor[0] && (cur[1] > floor[1] || (cur[1] === floor[1] && cur[2] >= floor[2]))),
    `package.json version ${pkg.version} must be >= 2.1.0 (release floor)`);
  const nsis = pkg.build && pkg.build.nsis;
  assert.ok(nsis, 'nsis config missing');
  assert.equal(nsis.perMachine, false, 'per-user install stance');
  assert.equal(nsis.oneClick, false);
  assert.equal(nsis.createDesktopShortcut, true, 'desktop shortcut');
  assert.equal(nsis.createStartMenuShortcut, true, 'start-menu shortcut');
  assert.match(nsis.artifactName || '', /NovaCut-Studio-\$\{version\}/, 'installer artifact naming');
  // the portable target gets its own artifact name (no collision with the setup exe)
  const portable = pkg.build.win.target.find(t => t.target === 'portable');
  assert.match((portable && portable.artifactName) || '', /NovaCut-Studio-\$\{version\}/);
  // icon sanity
  assert.equal(pkg.build.win.icon, 'build/icon.ico');
  assert.ok(fs.existsSync(nodePath.join(ROOT, 'build', 'icon.ico')), 'build/icon.ico must exist');
  assert.ok(fs.existsSync(nodePath.join(ROOT, 'build', 'icon.png')), 'build/icon.png must exist');
});

test('S20-A: CHANGELOG carries the v2.0.0 launch entry covering the phase-2 arc', () => {
  const log = read('CHANGELOG.md');
  const m = log.match(/## v2\.0\.0[^\n]*\n([\s\S]*?)\n## v1\.4\.0/);
  assert.ok(m, 'a v2.0.0 section (above v1.4.0) is missing from CHANGELOG.md');
  const entry = m[1];
  // every phase-2 sprint pillar 13-20 is covered (13+14 share the recap section)
  for (const pat of [/Sprints 13 & 14/, /Sprint 15/, /Sprint 17/, /Sprint 18/, /Sprint 19/, /Sprint 20/]) {
    assert.match(entry, pat, `the v2.0.0 entry must cover ${pat}`);
  }
  // the launch-hardening specifics the sprint shipped
  assert.match(entry, /crash/i, 'crash reporting must be mentioned');
  assert.match(entry, /telemetry/i, 'the no-telemetry stance must be visible');
  assert.match(entry, /sample project/i, 'the sample-project action must be mentioned');
});

// =====================================================================
// Sprint 26-A follow-up (task-57) - export dialog encoder exposure:
// libaom-av1 joins EXPORTABLE_ENCODERS + the S26-A ladder/note/label
// mirror gaps close. Same hermetic static-assert pattern as the blocks
// above; nothing here launches Electron.
// =====================================================================

test('task-57: libaom-av1 + the S26-A families are wired into the export dialog', () => {
  // EXPORTABLE_ENCODERS membership (mirrors encoders.js KNOWN_ENCODERS -
  // libaom-av1 was the last member the dialog was missing; the AMF HEVC/AV1
  // variants ride HW_PREFERENCE_ALL).
  assert.match(appJs, /const EXPORTABLE_ENCODERS = new Set\(\['libx264', \.\.\.HW_PREFERENCE_ALL, 'libx265', 'libsvtav1', 'libaom-av1'\]\);/);
  // ladder mirror sync (kept in sync: exporter.js/cli.mjs S26-A additions):
  // libaom-av1 runs the -cpu-used ladder fastest-first ('8'..'0'), the AMF
  // HEVC/AV1 variants reuse the speed/balanced/quality enum.
  assert.match(appJs, /'libaom-av1': \['8', '7', '6', '5', '4', '3', '2', '1', '0'\]/);
  assert.match(appJs, /hevc_amf: \['speed', 'balanced', 'quality'\]/);
  assert.match(appJs, /av1_amf: \['speed', 'balanced', 'quality'\]/);
  // defaults: medium bucket per family (encoders.js AOM_CPU_USED/AMF_QUALITY)
  assert.match(appJs, /hevc_amf: 'balanced', av1_amf: 'balanced', 'libaom-av1': '3'/);
  // honest speed notes: software AV1 on CPU is "much slower" like libsvtav1;
  // the AMF HEVC/AV1 variants ride the ~2-3x hardware tier.
  assert.match(appJs, /libx265: 'slower', libsvtav1: 'much slower', 'libaom-av1': 'much slower'/);
  assert.match(appJs, /hevc_amf: '~2-3x', av1_amf: '~2-3x'/);
  // the dropdown routes the new families through the i18n-aware label keys
  // (the raw HW_DISPLAY/SW_DISPLAY composition stays for the pre-S15-D ids).
  assert.match(appJs, /ENCODER_LABEL_KEYS\[id\] \? t\(ENCODER_LABEL_KEYS\[id\]\) : `\$\{HW_DISPLAY\[id\] \|\| id\} \(GPU\)`/);
  assert.match(appJs, /ENCODER_LABEL_KEYS\[id\] \? t\(ENCODER_LABEL_KEYS\[id\]\) : `\$\{SW_DISPLAY\[id\] \|\| id\} - CPU`/);
});

test('task-57: the encoder label keys resolve in both catalogs', () => {
  // every value in the ENCODER_LABEL_KEYS map is pinned here AND must
  // resolve in en AND zh-CN (both catalogs are the source of truth).
  const map = appJs.match(/const ENCODER_LABEL_KEYS = \{([\s\S]*?)\};/);
  assert.ok(map, 'ENCODER_LABEL_KEYS missing from app.js');
  const used = new Set();
  for (const m of map[1].matchAll(/:\s*'([^']+)'/g)) used.add(m[1]);
  assert.deepEqual([...used].sort(), [
    'export.encoder.hw.av1-amf', 'export.encoder.hw.hevc-amf', 'export.encoder.sw.libaom'
  ].sort(), 'ENCODER_LABEL_KEYS drifted from the documented task-57 key set');
  const missing = [];
  for (const k of used) {
    for (const loc of ['en', 'zh-CN']) {
      const v = I18N.CATALOGS[loc][k];
      if (typeof v !== 'string' || v === '') missing.push(`${loc}:${k}`);
    }
  }
  assert.deepEqual(missing, [], 'task-57 encoder label keys missing from the catalogs');
  // natural zh-CN punctuation, not transliteration
  assert.equal(I18N.CATALOGS.en['export.encoder.sw.libaom'], 'AV1 (libaom) - CPU');
  assert.equal(I18N.CATALOGS['zh-CN']['export.encoder.sw.libaom'], 'AV1（libaom）- CPU');
});

// =====================================================================
// Sprint 29B (task-64) - Auto Cut Review Flow GUI: the cut review list,
// the reject -> re-plan-from-accepted-silences flow, protect-this-pause,
// sensitivity preset chips, the timeline protected-zone paint and the
// ?dev=1 hooks. Same hermetic static-assert pattern as the blocks above;
// nothing here launches Electron.
// =====================================================================

// Every S29-B catalog key the surface may show: markup data-i18n keys +
// the runtime t() families (review rows, protect toasts/aria, presets).
const S29B_KEYS = [
  // markup (index.html data-i18n)
  'autocut.presets.label', 'autocut.presets.aria',
  'autocut.preset.talkinghead', 'autocut.preset.vlog', 'autocut.preset.podcast',
  'autocut.protect.button', 'autocut.protect.hint', 'autocut.protect.empty',
  'autocut.review.title', 'autocut.review.hint', 'autocut.review.empty',
  'autocut.review.selectall', 'autocut.review.selectnone',
  // runtime (app.js t())
  'autocut.review.jump.title', 'autocut.review.row.aria', 'autocut.review.rowinfo',
  'autocut.review.trailing', 'autocut.review.skip', 'autocut.review.keep',
  'autocut.review.summary',
  'autocut.protect.noclip', 'autocut.protect.done', 'autocut.protect.dup',
  'autocut.protect.media', 'autocut.protect.remove.title',
  'autocut.protect.remove.aria', 'autocut.protect.removed',
  // help row
  'help.row.autocutreview', 'help.row.autocutreview.keys'
];

test('S29-B: the Auto Cut dialog carries the review-list + protect + preset surfaces', () => {
  for (const id of [
    'ac-review-list', 'ac-review-summary', 'ac-review-empty',
    'ac-select-all', 'ac-select-none', 'ac-protect',
    'ac-protected-list', 'ac-protected-empty', 'ac-protected-media',
    'ac-presets', 'ac-preset-talkinghead', 'ac-preset-vlog', 'ac-preset-podcast'
  ]) {
    assert.ok(htmlIds.has(id), '#' + id + ' missing from index.html');
  }
  // list semantics (S19-B contract) on both runtime-filled lists
  assert.match(html, /<div id="ac-review-list"[^>]*role="list"/, '#ac-review-list needs role="list"');
  assert.match(html, /<div id="ac-protected-list"[^>]*role="list"/, '#ac-protected-list needs role="list"');
  // the preset chip group is a labelled group; verdict changes announce politely
  assert.match(html, /<div id="ac-presets"[^>]*role="group"/, '#ac-presets needs role="group"');
  assert.match(html, /id="ac-review-summary"[^>]*aria-live="polite"/, 'the review summary must be a polite live region');
  // the min-silence slider steps 0.05 so the talkinghead preset's 0.35s is
  // representable (a 0.1 grid cannot hold it)
  assert.match(html, /id="ac-min"[^>]*step="0\.05"/, 'ac-min must step 0.05 for the preset values');
});

test('S29-B: the review flow is wired (engine review model + re-plan from accepted silences)', () => {
  // the S29-A engine review helpers + presets ride the app.js imports
  assert.match(appJs, /import \{[\s\S]*?reviewAutoCutPlan, acceptAll, rejectAll, toggleItem,[\s\S]*?\} from '\.\/autocut\.js'/,
    'the review-state helpers must be imported from autocut.js');
  assert.match(appJs, /AUTOCUT_PRESETS, presetById/, 'the preset registry + lookup must be imported');
  // the store protected-pause APIs (one history step each)
  assert.match(appJs, /addProtectedPause, removeProtectedPause, protectedPausesFor/, 'the protected-pause store APIs must be imported');
  // the fixed protect window is a documented constant
  assert.match(appJs, /const AC_PROTECT_WINDOW_SEC = 0\.5;/, 'the ±0.5s protect window must be a named constant');
  // the review session rides the engine: reviewAutoCutPlan builds the state,
  // toggleItem/acceptAll/rejectAll are the pure verdict operations
  assert.match(appJs, /acReview = reviewAutoCutPlan\(acFullPlan\);/, 'the review state must come from reviewAutoCutPlan');
  assert.match(appJs, /acReview = toggleItem\(acReview, id\);/, 'per-cut verdicts must ride toggleItem');
  assert.match(appJs, /acReview = acceptAll\(acReview\);/, 'select-all must ride acceptAll');
  assert.match(appJs, /acReview = rejectAll\(acReview\);/, 'select-none must ride rejectAll');
  // REJECT FLOW (documented in the section header): skipping a cut drops its
  // silence(s) from the WORKING map and re-derives the applied plan -
  // ops/shifts/removedSec recompute per re-plan, base detections stay intact.
  assert.match(appJs, /REJECT FLOW/, 'the reject-flow contract must be documented in code');
  assert.match(appJs, /function acWorkingSilences\(targets\) \{/, 'the working-silences derivation must exist');
  assert.match(appJs, /list\.filter\(s => !\(s\.end > reg\.start && s\.start < reg\.end\)\)/,
    'skipped cuts must drop every detection intersecting their source region');
  assert.match(appJs, /function acReplanFromAccepted\(\) \{/, 'the re-plan entry point must exist');
  assert.match(appJs, /acAppliedPlan = currentAutoCutPlan\(acWorkingSilences\(targets\)\);/,
    'the applied plan must be re-derived from the accepted silences');
  // both plans run with the per-media protected-pause map (engine contract)
  assert.match(appJs, /planAutoCut\(\{ clips, silencesByMedia: byMedia \}, \{ \.\.\.autoCutOpts\(\), protectedPauses \}\)/,
    'planAutoCut must receive the protectedPauses by-media map');
  // APPLY rides the existing applier with the accepted-silences plan (one
  // history step - store.applyAutoCutPlan pushes the single undo entry)
  assert.match(appJs, /function applyAutoCut\(\) \{[\s\S]{0,400}const plan = acAppliedPlan;/,
    'applyAutoCut must apply acAppliedPlan (the accepted-silences plan)');
  assert.match(appJs, /const applied = applyAutoCutPlan\(plan\);/, 'apply must ride store.applyAutoCutPlan');
  // protect button: playhead -> source-seconds window -> store API
  assert.match(appJs, /function protectPauseAtPlayhead\(\) \{/, 'the protect action must exist');
  assert.match(appJs, /const src = \(clip\.inPoint \|\| 0\) \+ \(state\.playhead - clip\.start\) \* speed;/,
    'the protect window must convert the playhead to source seconds via inPoint/speed');
  assert.match(appJs, /addProtectedPause\(media\.id, \{/, 'protect must ride store.addProtectedPause');
  assert.match(appJs, /removeProtectedPause\(media\.id, p\.id\)/, 'the list remove button must ride removeProtectedPause (stable id form)');
  assert.match(appJs, /protectedPausesFor\(media\.id\)/, 'the protect list must read through protectedPausesFor');
  // preset chips seed the sliders; explicit slider edits still win
  assert.match(appJs, /const AC_PRESET_CHIP_IDS = \{/, 'the preset chip id map must exist');
  assert.match(appJs, /\$\('ac-threshold'\)\.value = String\(p\.thresholdDb\);/, 'a preset click must seed the threshold slider');
  assert.match(appJs, /\$\('ac-min'\)\.value = String\(p\.minSilenceSec\);/, 'a preset click must seed the min-silence slider');
  assert.match(appJs, /function acUpdatePresetChips\(\) \{/, 'chip active-state sync must exist');
  // ?dev=1 hooks: review state + applied plan + the protect action
  assert.match(appJs, /getAutoCutReview: \(\) => acReview/, 'the dev hook must expose the review state');
  assert.match(appJs, /getAutoCutAppliedPlan: \(\) => acAppliedPlan/, 'the dev hook must expose the applied plan');
  assert.match(appJs, /protectPauseAtPlayhead,/, 'the dev hook must expose the protect action');
});

test('S29-B: protected zones paint on the timeline (LOD-gated, distinct color)', () => {
  // a distinct teal token, separate from the dark silence stripes
  assert.match(timelineJs, /protectedZone: 'rgba\(38,166,154/, 'COLORS.protectedZone must be defined');
  assert.match(timelineJs, /ctx\.fillStyle = COLORS\.protectedZone/, 'the paint must use the protected-zone color');
  // reads media.protectedPauses (the store's per-media source-second shape)
  assert.match(timelineJs, /Array\.isArray\(media\.protectedPauses\)/, 'the paint must read media.protectedPauses');
  // LOD: rides the Auto Cut stripes gate (tier 2 drops it with the stripes)
  assert.match(timelineJs, /detail\.stripes && media && Array\.isArray\(media\.protectedPauses\)/,
    'the protected-zone paint must respect the LOD stripes gate');
  // same source->timeline conversion as the silence stripes (inPoint/speed)
  assert.match(timelineJs, /clip\.start \+ \(p\.start - inPoint\) \/ speed/, 'protected zones must convert source seconds like the stripes');
  // image media never carries the stripes (Auto Cut skips images)
  assert.match(timelineJs, /acProtected && acProtected\.length && media\.kind !== 'image'/);
});

test('S29-B: the S29-B keys resolve in both catalogs and the help row is wired', () => {
  const missing = [];
  for (const k of S29B_KEYS) {
    for (const loc of ['en', 'zh-CN']) {
      const v = I18N.CATALOGS[loc][k];
      if (typeof v !== 'string' || v === '') missing.push(`${loc}:${k}`);
    }
  }
  assert.deepEqual(missing, [], 'S29-B keys missing from the catalogs');
  // no drift: every quoted autocut.review/protect/preset(s) literal in
  // app.js + index.html and the help-row key are the documented set
  const used = new Set();
  const keyRe = /['"]((?:autocut\.(?:review|protect|presets?)\.[\w.]+)|help\.row\.autocutreview(?:\.keys)?)['"]/g;
  for (const src of [appJs, html]) {
    for (const m of src.matchAll(keyRe)) used.add(m[1]);
  }
  assert.deepEqual([...used].sort(), [...S29B_KEYS].sort(),
    'S29-B key usage drifted from the documented task-64 key set');
  // the help modal carries the review-flow row (label + keys column)
  assert.match(appJs, /\[t\('help\.row\.autocutreview'\), t\('help\.row\.autocutreview\.keys'\)\]/,
    'openHelp must carry the S29-B review row');
  // natural zh-CN, not transliteration
  assert.equal(I18N.CATALOGS['zh-CN']['autocut.protect.button'], '🛡 保护此停顿');
  assert.equal(I18N.CATALOGS['zh-CN']['autocut.review.summary'], '保留 {accepted} 处 · 跳过 {rejected} 处 · 移除 {dur}');
  assert.equal(I18N.CATALOGS.en['autocut.review.skip'], 'Skip');
});

test('S29-B: the two-pane review styles exist (rows, chips, protected list)', () => {
  assert.match(css, /\.ac-two-pane \{/, 'the two-pane grid must exist');
  assert.match(css, /\.ac-cut-row \{/, 'cut review rows must be styled');
  assert.match(css, /\.ac-cut-row\.rejected \{/, 'skipped cuts must read as skipped');
  assert.match(css, /\.ac-preset-chip \{/, 'preset chips must be styled');
  assert.match(css, /\.ac-preset-chip\.active \{/, 'the active preset chip must be styled');
  assert.match(css, /\.ac-prot-row \{/, 'protected-pause rows must be styled');
  assert.match(css, /\.ac-review-summary \{/, 'the review summary line must be styled');
});

// =====================================================================
// Sprint 30B (task-66) - CJK/Bilingual Subtitle Pipeline GUI half: the
// Captions-tab profile picker + line-break preview, the profiled SRT export
// wiring, the help row, the ?dev=1 hook and the export→import ROUND-TRIP
// contract. Same hermetic static-assert pattern as the blocks above, plus
// behavioural tests that import the pure subtitle engine (subtitles.js is
// DOM-free, so it runs under plain node --test).
// =====================================================================

const SUBS = await import('../renderer/js/subtitles.js');

const S30B_KEYS = [
  // markup (index.html data-i18n)
  'subs.profile.label', 'subs.profile.aria', 'subs.profile.hint', 'subs.burnin.title',
  // runtime (app.js t())
  'subs.profile.toast', 'subs.profile.burn.badge',
  'subs.profile.preview.head', 'subs.profile.preview.cue', 'subs.profile.preview.sample',
  'subs.export.warnings',
  // help row
  'help.row.subprofile', 'help.row.subprofile.keys',
  // data-driven labels (subtitles.js SUBTITLE_PROFILES via dataLabel())
  'data.subprofile.youtubeSrt.name', 'data.subprofile.youtubeSrt.notes',
  'data.subprofile.reelsBurned.name', 'data.subprofile.reelsBurned.notes',
  'data.subprofile.genericSrt.name', 'data.subprofile.genericSrt.notes'
];

test('S30-B: the Captions tab carries the profile picker + line-break preview surfaces', () => {
  for (const id of ['sub-profile-row', 'sub-profile-preview', 'sub-profile-preview-head', 'sub-profile-preview-body']) {
    assert.ok(htmlIds.has(id), '#' + id + ' missing from index.html');
  }
  // the chip row is a labelled group (the S29-B ac-presets precedent)
  assert.match(html, /<div id="sub-profile-row"[^>]*role="group"/, '#sub-profile-row needs role="group"');
  // the burn-in checkbox explains the profile routing (the dialog/copy half
  // of the task: burned-in export already routes via project.subtitleProfile)
  assert.match(html, /<label class="chk" data-i18n-title="subs\.burnin\.title"/,
    'the burn-in label must carry the subs.burnin.title explainer');
  // the picker chip + preview styles exist
  assert.match(css, /\.sub-profile-chip \{/, 'profile chips must be styled');
  assert.match(css, /\.sub-profile-chip\.active/, 'the active profile chip must be styled');
  assert.match(css, /\.sub-profile-badge\.burn \{/, 'the burn-in badge must be styled');
  assert.match(css, /\.sub-preview-line \+ \.sub-preview-line \{/, 'wrapped preview lines need visible separators');
});

test('S30-B: the profile picker + preview are wired to the store and the S30-A engine', () => {
  // the store write API rides the app.js imports
  assert.match(appJs, /setSubtitleProfile, \/\/ Sprint 30B/, 'setSubtitleProfile must be imported from store.js');
  // the S30-A engine surface the GUI consumes
  assert.match(appJs, /cuesToSrtProfiled, SUBTITLE_PROFILES, SUBTITLE_PROFILE_IDS,/,
    'the profile registry + profiled generator must be imported');
  assert.match(appJs, /profileById, profileMaxLineChars, breakCjkLine, hasCjk/,
    'the lookup/preview helpers must be imported');
  // the picker renders the registry and persists through the store
  assert.match(appJs, /function renderSubtitleProfiles\(\) \{/, 'the profile picker renderer must exist');
  assert.match(appJs, /for \(const id of SUBTITLE_PROFILE_IDS\) \{/, 'the picker must render every registry id');
  assert.match(appJs, /if \(!setSubtitleProfile\(id\)\) return;/, 'chip clicks must persist via store.setSubtitleProfile');
  // the preview wraps with the engine breaker at the profile's per-script limit
  assert.match(appJs, /function renderSubProfilePreview\(\) \{/, 'the line-break preview must exist');
  assert.match(appJs, /breakCjkLine\(line, profileMaxLineChars\(profile, line\)\)/,
    'the preview must ride breakCjkLine at the per-script limit (the cuesToSrtProfiled per-line logic)');
  assert.match(appJs, /const SUBPROFILE_PREVIEW_SAMPLE = 'Hello 为什么字幕需要断行「禁则处理」，让排版更专业。';/,
    'the mixed EN+zh sample must be pinned');
  // both surfaces re-render from renderSubs (cue/profile changes) and from the
  // locale switch (t()-driven JS-built DOM)
  assert.match(appJs, /renderSubtitleProfiles\(\);\s*\n\s*renderSubProfilePreview\(\);/,
    'renderSubs must re-render the picker + preview');
  assert.match(appJs, /if \(subsTab === 'subs'\) \{ renderSubtitleProfiles\(\); renderSubProfilePreview\(\); \}/,
    'the locale switch must re-render the picker + preview');
  // ⬇ Export: the SRT path rides cuesToSrtProfiled with the selected profile;
  // engine warnings surface as toasts (VTT stays the plain generator - the
  // S30-A engine ships no profiled VTT variant, documented in exportCaptions)
  assert.match(appJs, /cuesToSrtProfiled\(cues, state\.project\.subtitleProfile, warnings\)/,
    'exportCaptions must ride cuesToSrtProfiled with project.subtitleProfile');
  assert.match(appJs, /t\('subs\.export\.warnings'/, 'export warnings must surface through t()');
  // ?dev=1 hooks: the profile APIs + the preview re-render
  assert.match(appJs, /setSubtitleProfile, renderSubtitleProfiles, renderSubProfilePreview,/,
    'the dev hook must expose the profile APIs');
  // the help modal carries the profile row (label + keys column)
  assert.match(appJs, /\[t\('help\.row\.subprofile'\), t\('help\.row\.subprofile\.keys'\)\]/,
    'openHelp must carry the S30-B profile row');
});

test('S30-B: the S30-B keys resolve in both catalogs and the usage set is exactly the documented one', () => {
  const missing = [];
  for (const k of S30B_KEYS) {
    for (const loc of ['en', 'zh-CN']) {
      const v = I18N.CATALOGS[loc][k];
      if (typeof v !== 'string' || v === '') missing.push(`${loc}:${k}`);
    }
  }
  // every registry profile carries resolvable data-label keys (name + notes):
  // the records stay pure data (subtitles.js), the labels resolve at render time
  assert.equal(SUBS.SUBTITLE_PROFILE_IDS.length, 3, 'the picker offers exactly the three shipped profiles');
  for (const id of SUBS.SUBTITLE_PROFILE_IDS) {
    for (const part of ['name', 'notes']) {
      for (const loc of ['en', 'zh-CN']) {
        const v = I18N.CATALOGS[loc][`data.subprofile.${id}.${part}`];
        if (typeof v !== 'string' || v === '') missing.push(`${loc}:data.subprofile.${id}.${part}`);
      }
    }
  }
  assert.deepEqual(missing, [], 'S30-B keys missing from the catalogs');
  // no drift: every quoted profile/preview/label literal in app.js + index.html
  // is the documented set (data.subprofile.* keys resolve through the registry
  // loop above, not through quoted literals)
  const used = new Set();
  const keyRe = /['"]((?:subs\.profile\.[\w.]+)|subs\.burnin\.title|subs\.export\.warnings|help\.row\.subprofile(?:\.keys)?)['"]/g;
  for (const src of [appJs, html]) {
    for (const m of src.matchAll(keyRe)) used.add(m[1]);
  }
  const literalKeys = S30B_KEYS.filter(k => !k.startsWith('data.'));
  assert.deepEqual([...used].sort(), [...literalKeys].sort(),
    'S30-B key usage drifted from the documented task-66 key set');
  // natural zh-CN, not transliteration
  assert.equal(I18N.CATALOGS['zh-CN']['subs.profile.preview.head'], '断行预览 · {name} · 每行 {latin}/{cjk} 字');
  assert.equal(I18N.CATALOGS['zh-CN']['data.subprofile.genericSrt.name'], '通用 SRT');
  assert.equal(I18N.CATALOGS['zh-CN']['subs.profile.burn.badge'], '烧录');
  assert.equal(I18N.CATALOGS.en['subs.profile.label'], 'Profile');
});

test('S30-B: ROUND-TRIP - a profiled .srt export re-imports to the same cue text (table-stakes)', () => {
  // The GUI contract (documented here per the task brief): ⬇ Export (.srt,
  // cuesToSrtProfiled) → the existing subtitle-import path (parseSubtitles) →
  // cue text unchanged. The profiled generator re-wraps long lines, so the
  // contract is:
  //   - a cue that FITS the profile comes back BYTE-identically;
  //   - a cue that wraps comes back with the profile's line breaks as the only
  //     difference: the code-point sequence is preserved (whitespace-insensitive
  //     equality - a Latin break consumes the boundary space, a CJK break
  //     inserts a newline between characters with no space);
  //   - cue count + start/end times ride exactly (millisecond precision).
  // Lives HERE (ui-wiring) rather than creator.test.mjs because it pins the
  // GUI export→import pair, not the engine in isolation (the engine's own
  // S30-A generator tests live in creator.test.mjs / exporter.test.mjs).
  const fit = [{ start: 1, end: 3.5, text: 'fits fine 完全放得下' }];
  const wraps = [
    { start: 0, end: 2.5, text: 'Short latin line' },
    { start: 2.5, end: 5, text: '欢迎收看 NovaCut Studio 的字幕教程' },
    { start: 5, end: 9, text: 'A bilingual line 双语字幕断行示例，「禁则」与 CJK 规则都会生效。Hello world.' }
  ];
  const norm = (s) => s.replace(/\s+/g, '');
  for (const id of SUBS.SUBTITLE_PROFILE_IDS) {
    // fitting cues: byte-identical across every profile
    const fitSrt = SUBS.cuesToSrtProfiled(fit, id, []);
    const fitBack = SUBS.parseSubtitles(fitSrt, '.srt');
    assert.equal(fitBack.length, 1, id);
    assert.equal(fitBack[0].text, fit[0].text, `${id}: a fitting cue must round-trip byte-identically`);
    // wrapping cues: text modulo line breaks + exact times
    const warnings = [];
    const srt = SUBS.cuesToSrtProfiled(wraps, id, warnings);
    assert.deepEqual(warnings, [], id + ': known ids must not warn');
    const back = SUBS.parseSubtitles(srt, '.srt');
    assert.equal(back.length, wraps.length, id);
    for (let i = 0; i < wraps.length; i++) {
      assert.equal(norm(back[i].text), norm(wraps[i].text), `${id}: cue ${i} lost/duplicated code points`);
      assert.ok(back[i].text.length >= wraps[i].text.length, `${id}: cue ${i} shrank`);
      assert.equal(back[i].start, wraps[i].start, `${id}: cue ${i} start drifted`);
      assert.equal(back[i].end, wraps[i].end, `${id}: cue ${i} end drifted`);
    }
    // the feature is active: the zh + bilingual cues genuinely wrapped
    assert.ok(back[1].text.includes('\n'), `${id}: the zh cue must wrap`);
    assert.ok(back[2].text.includes('\n'), `${id}: the bilingual cue must wrap`);
    assert.ok(!back[0].text.includes('\n'), `${id}: the fitting latin cue must not wrap`);
  }
});

test('S30-B: the preview sample fires kinsoku under every profile (compliance + visibility)', () => {
  // Pinned against the app.js constant (drift-checked above): the sample must
  // (a) preserve every code point through breaking, (b) produce kinsoku-compliant
  // lines (no line-initial closing mark, no line-final opening bracket) and
  // (c) VISIBLY adjust under all three profiles - reelsBurned rule B pushes 「
  // off line 1; youtubeSrt/genericSrt rule A pulls the closing marks back onto
  // an overflowing line 1 - so the kinsoku behaviour is demoable from the
  // sample alone (the engine's own breaking tests live in creator.test.mjs).
  const m = appJs.match(/const SUBPROFILE_PREVIEW_SAMPLE = '([^']+)';/);
  assert.ok(m, 'the sample constant must be findable in app.js');
  const sample = m[1];
  const noStart = [...SUBS.KINSOKU_NO_START];
  const noEnd = [...SUBS.KINSOKU_NO_END];
  for (const id of SUBS.SUBTITLE_PROFILE_IDS) {
    const p = SUBS.SUBTITLE_PROFILES[id];
    const lines = SUBS.breakCjkLine(sample, SUBS.profileMaxLineChars(p, sample));
    assert.equal(lines.join(''), sample, `${id}: breaking must preserve the code-point sequence`);
    for (const l of lines) {
      const first = [...l][0];
      const last = [...l].pop();
      assert.ok(!noStart.includes(first), `${id}: line starts with a kinsoku no-start char: ${l}`);
      assert.ok(!noEnd.includes(last), `${id}: line ends with a kinsoku no-end char: ${l}`);
    }
  }
  // visibility: reelsBurned (16) pushes 「 onto line 2 (rule B); the 20/21-limit
  // profiles pull the closing mark back onto an overflowing line 1 (rule A).
  const reels = SUBS.breakCjkLine(sample, 16);
  assert.ok(reels[1].startsWith('「'), 'reelsBurned: rule B must move the opening bracket to the next line');
  const yt = SUBS.breakCjkLine(sample, 20);
  assert.ok([...yt[0]].length > 20, 'youtubeSrt: rule A must overflow line 1 rather than start with a closing mark');
  assert.ok(yt[0].endsWith('，'), 'youtubeSrt: the pulled-back closing mark lands at the end of line 1');
});

// =====================================================================
// Sprint 35 (task-71): S35 audit wiring pins.
//  - item 5: the SRT/VTT round-trip extends to VTT (the S30-B profiled-SRT
//    round-trip above must keep holding - it is re-pinned by the suite run).
//  - static wiring for the S35 surfaces: queue-survives-restart, shortcut
//    editor, autosave indicator, auto-proxy toggle, import robustness.
// =====================================================================

test('S35: VTT round-trip - cuesToVtt re-imports to the same cue text + times', () => {
  // The cheap VTT extension of the S30-B SRT contract: export (cuesToVtt) ->
  // the existing subtitle-import path (parseSubtitles, .vtt) -> cue text and
  // millisecond times unchanged. Cues stay >= 0.5s long: parseSubtitles
  // clamps end to start + 0.5s (the documented engine contract), so shorter
  // cues legitimately drift and are out of the round-trip contract.
  const cues = [
    { id: 'a', start: 0, end: 2.5, text: 'Hello there' },
    { id: 'b', start: 2.5, end: 6, text: 'This is a *huge* deal 完全放得下' },
    { id: 'c', start: 6.25, end: 9.75, text: 'line with an accent: café ☕' }
  ];
  const vtt = SUBS.cuesToVtt(cues);
  assert.ok(vtt.startsWith('WEBVTT'), 'the header rides');
  const back = SUBS.parseSubtitles(vtt, '.vtt');
  assert.equal(back.length, cues.length);
  for (let i = 0; i < cues.length; i++) {
    assert.equal(back[i].text, cues[i].text, `cue ${i}: text must round-trip byte-identically`);
    assert.equal(back[i].start, cues[i].start, `cue ${i}: start drifted`);
    assert.equal(back[i].end, cues[i].end, `cue ${i}: end drifted`);
  }
  // multi-line cue text survives (the parser joins the cue's lines back)
  const multi = [{ id: 'm', start: 0, end: 3, text: 'line one\nline two' }];
  const mBack = SUBS.parseSubtitles(SUBS.cuesToVtt(multi), '.vtt');
  assert.equal(mBack.length, 1);
  assert.equal(mBack[0].text, 'line one\nline two');
  // empty list: the VTT header parses back to zero cues (no phantom cue)
  assert.equal(SUBS.parseSubtitles(SUBS.cuesToVtt([]), '.vtt').length, 0);
});

test('S35: queue survives restart - persistence + restore wiring is present', () => {
  // the ui-prefs key, the debounced writer, the restore reader and the
  // interrupted dock section must all exist and be wired (the live kill-mid-
  // queue measurement needs Electron; this pins the contract statically)
  assert.match(appJs, /writeUiPrefs\(\{ exportQueue: jobs \}\)/, 'queue snapshot persists through ui-prefs');
  assert.match(appJs, /normalizePersistedQueue\(prefs\.exportQueue\)/, 'boot restore reads the ui-prefs key');
  assert.match(appJs, /scheduleQueuePersist\(\)/, 'queue events re-arm the debounced writer');
  assert.match(appJs, /\(j\.status !== 'queued' && j\.status !== 'rendering'\)/, 'only pending jobs persist');
  assert.match(appJs, /if \(j\.project\) continue/, 'snapshot jobs are documented as non-restorable');
  assert.match(appJs, /interruptedJobs\.splice/, 'requeue/discard mutate the restored list');
  // S53-B (task-96) update: the contract stands - Requeue is the ONLY path
  // back (user action, never automatic) - but the call site moved from the
  // raw enqueueExports to the v2 scheduler funnel (enqueueQueueJobs), which
  // carries the restored priority/dependsOn meta like any fresh job.
  assert.match(appJs, /enqueueQueueJobs\(\[\{\s*\n\s*label: job\.label, path: job\.path, settings: job\.settings,/, 'requeue is the only path back (user action), now riding the S53-B funnel');
  assert.ok(htmlIds.has('eq-restore'), '#eq-restore must exist in the dock');
  assert.match(appJs, /interrupted: 'queue\.state\.interrupted'/, 'the interrupted chip is in EQ_STATE_TEXT');
  assert.match(appJs, /renderInterruptedQueue\(\)/, 'the restore renderer is wired');
});

test('S35: shortcut editor - modal, ui-prefs persistence, conflict + reset wiring', () => {
  assert.ok(htmlIds.has('shortcuts-modal'), '#shortcuts-modal must exist');
  assert.ok(htmlIds.has('sc-list') && htmlIds.has('sc-status') && htmlIds.has('sc-reset'), 'editor ids missing');
  assert.ok(htmlIds.has('btn-shortcuts'), 'the help-modal entry button must exist');
  assert.match(appJs, /const DEFAULT_SHORTCUTS = Object\.freeze\(\{/, 'the default map must exist');
  assert.match(appJs, /writeUiPrefs\(\{ shortcuts: \{ \.\.\.shortcutOverrides \} \}\)/, 'overrides persist via ui-prefs');
  assert.match(appJs, /readUiPrefs\(\)[\s\S]{0,400}prefs\.shortcuts/, 'overrides load from ui-prefs');
  assert.match(appJs, /shortcutConflictFor/, 'conflict detection exists');
  assert.match(appJs, /RESERVED_SHORTCUT_COMBOS/, 'reserved combos are pinned');
  assert.match(appJs, /writeUiPrefs\(\{ shortcuts: \{\} \}\)/, 'reset-to-defaults persists an empty override map');
  assert.match(appJs, /buildShortcutMap\(\)/, 'the dispatch map is rebuilt on change');
  assert.match(appJs, /shortcutMap\.has\(combo\)/, 'wireKeys dispatches through the map');
});

test('S35: autosave trust - failure streak warning + visible indicator', () => {
  assert.ok(htmlIds.has('status-autosave'), '#status-autosave must exist in the status bar');
  assert.match(appJs, /autosaveFailStreak\+\+/, 'consecutive failures are counted');
  assert.match(appJs, /autosaveFailStreak >= 3 && !autosaveWarnedThisStreak/, 'one warning per streak');
  assert.match(appJs, /updateAutosaveIndicator\(\)/, 'the indicator refreshes on success');
  // the old silent-skip guard is gone: dirty is the only gate
  assert.ok(!/if \(!allClips\(\)\.length\) return;/.test(appJs), 'the allClips autosave guard must be gone');
});

test('S35: auto-proxy - toggle, threshold import, open/import triggers', () => {
  assert.ok(htmlIds.has('proj-autoproxy'), 'the studio toggle must exist');
  assert.match(appJs, /shouldAutoProxy/, 'the store threshold is imported + used');
  assert.match(appJs, /writeUiPrefs\(\{ autoProxies: box\.checked \}\)/, 'the toggle persists via ui-prefs');
  assert.match(appJs, /maybeAutoProxy\('open'\)/, 'project open triggers the pass');
  assert.match(appJs, /maybeAutoProxy\('import'\)/, 'import triggers the pass');
  assert.match(appJs, /readAutoProxyPref/, 'the pref reader exists (default ON)');
});

test('S35: import robustness - fps snap warnings + probe hints', () => {
  assert.match(appJs, /toast\.import\.fps/, 'the snap warning exists');
  assert.match(appJs, /toast\.import\.vfr/, 'the VFR warning exists');
  assert.match(appJs, /toast\.import\.bit10/, 'the 10-bit hint exists');
  assert.match(appJs, /snapImportFps|addMediaInfo\(info\)/, 'the store applies the snap');
  assert.match(main, /probeFrameRateInfo/, 'the probe parse is the shared mirror helper');
  assert.match(main, /vfr: fr\.vfr/, 'the probe result carries the VFR hint');
  assert.match(main, /bitDepth: fr\.bitDepth/, 'the probe result carries the bit-depth hint');
});

// =====================================================================
// Sprint 37B (task-76): Find-moment GUI wiring pins.
//  - modal ids + result-list element pins (the file's static-htmlIds/appJs
//    regex pattern), engine import + boot/Esc wiring
//  - the innerHTML-safety contract: fmMarkContext (the REAL app.js function,
//    extracted + run here) escapes everything but the engine's *term*
//    markers, and the S37-A engine really does hand plain *marked* snippets
//  - the add-at-playhead API (addMediaAtPlayhead - the media-bin path) and
//    the lazy samplesByMedia PCM decision (getWordAudio/wordAudioCache)
//  - the find.* key family resolves in BOTH catalogs + the ?dev=1 hooks
// =====================================================================

const FS37 = await import('../renderer/js/footageSearch.js');

test('S37-B: find-moment modal ids + result-list element pins exist', () => {
  for (const id of [
    'btn-findmoment', 'find-modal', 'fm-close', 'fm-cancel', 'fm-query', 'fm-ww',
    'fm-count', 'fm-results', 'fm-warnings', 'fm-index', 'fm-unindexed',
    'fm-broll', 'fm-broll-empty'
  ]) {
    assert.ok(htmlIds.has(id), `#${id} must exist in index.html`);
  }
  // the result list is a role=list host; rows are JS-built listitems
  assert.match(html, /<div id="fm-results" class="fm-results" role="list"/, 'the results host carries role=list');
  assert.match(appJs, /row\.setAttribute\('role', 'listitem'\)/, 'hit rows are listitems');
  assert.match(appJs, /row\.dataset\.fmid = hit\.mediaId/, 'hit rows pin their media id (dataset, not selector)');
});

test('S37-B: engine import + boot/Esc/toolbar wiring is present', () => {
  assert.match(appJs, /import \{ buildSearchIndex, querySearch, suggestBrollFromQuery \} from '\.\/footageSearch\.js';/, 'the S37-A engine is imported');
  assert.match(appJs, /wireFindMoment\(\); {2}\/\/ Sprint 37B/, 'boot() wires the dialog');
  assert.match(appJs, /\$\('find-modal'\)\.classList\.add\('hidden'\); \/\/ Sprint 37B/, 'the Esc sweep closes the find dialog');
  assert.match(appJs, /\$\('btn-findmoment'\)\.addEventListener\('click', openFindMoment\)/, 'the toolbar button opens the dialog');
  assert.match(appJs, /const FM_DEBOUNCE_MS = 250;/, 'the live query debounces at ~250ms');
  assert.match(appJs, /buildSearchIndex\(state\.project\)/, 'the index is rebuilt from the live project');
  assert.match(appJs, /querySearch\(index, state\.project, query, \{ wholeWord \}\)/, 'queries ride the engine (whole-word toggle wired)');
  assert.match(appJs, /suggestBrollFromQuery\(index, state\.project\.media \|\| \[\], query, \{ limit: FM_BROLL_LIMIT \}\)/, 'the b-roll strip rides the engine');
});

test('S37-B: fmMarkContext escapes everything but the engine *terms* (the real function)', () => {
  // Extract the SHIPPED function from app.js and run it here (app.js itself
  // is DOM-bound and not importable; the function body is pure).
  const m = appJs.match(/function fmMarkContext\(context\) \{[\s\S]*?\n\}/);
  assert.ok(m, 'fmMarkContext must exist in app.js');
  const fmMarkContext = new Function(`${m[0]}; return fmMarkContext;`)();
  const hostile = '<img src=x onerror="alert(1)"> & "quoted" *launch* day';
  const out = fmMarkContext(hostile);
  assert.ok(!out.includes('<img'), 'raw tags must be escaped');
  assert.ok(!out.includes('onerror="'), 'attribute quotes must be escaped');
  assert.match(out, /&lt;img src=x onerror=&quot;alert\(1\)&quot;&gt;/, 'the hostile snippet rides as text');
  assert.match(out, /&amp;/, 'ampersands escape (no double-escape of the entities)');
  assert.match(out, /<mark>launch<\/mark>/, 'the engine term markers become <mark>');
  // the ONLY tag the function can produce is <mark>
  const tags = out.match(/<\/?[a-zA-Z][^>]*>/g) || [];
  assert.deepEqual(tags, ['<mark>', '</mark>'], 'no markup other than <mark> may ever be produced');
  // null/undefined degrade to empty text (the engine never emits junk, but)
  assert.equal(fmMarkContext(null), '');
  assert.equal(fmMarkContext(undefined), '');
});

test('S37-B: the hit rows are the section\'s only innerHTML site, via fmMarkContext', () => {
  // the context snippet assignment must route through the escaper
  assert.match(appJs, /ctx\.innerHTML = fmMarkContext\(hit\.context\);/, 'the snippet innerHTML is escaper-routed');
  // the find section never assigns innerHTML from raw engine/project text
  const section = appJs.match(/\/\/ ---------- Sprint 37B[\s\S]*?function openShorts\(\)/);
  assert.ok(section, 'the find-moment section must be locatable');
  const assigns = [...section[0].matchAll(/\.innerHTML\s*=\s*([^;]+);/g)].map(x => x[1].trim());
  for (const a of assigns) {
    assert.ok(a === "''" || a === 'fmMarkContext(hit.context)', `unexpected innerHTML assignment: ${a}`);
  }
});

test('S37-B: jump-to-moment rides the store seek + add uses the media-bin path', () => {
  assert.match(appJs, /function fmJumpToHit\(hit\) \{\r?\n  setPlayhead\(hit\.time\);/, 'the hit jump is the setPlayhead store seek');
  assert.match(appJs, /selectClip\(hit\.clipId, false\)/, 'the clip highlight is the cheap flash');
  assert.match(appJs, /window\.__ncTL/, 'the timeline scroll nudge rides the timeline.js export hook');
  assert.match(appJs, /addMediaAtPlayhead\(media\);/, 'add-at-playhead is the media-bin double-click path');
  assert.match(appJs, /function fmAddHitMedia\(mediaId\) \{/, 'the add helper exists for hits + b-roll rows');
});

test('S37-B: samplesByMedia is wired lazily through the S33-B getWordAudio path', () => {
  assert.match(appJs, /await getWordAudio\(media\); \/\/ cached per mediaId/, 'the PCM provider reuses getWordAudio');
  assert.match(appJs, /wordAudioCache\.has\(mediaId\)/, 'already-decoded media are never re-decoded');
  assert.match(appJs, /fmPcmTried\.add\(id\)/, 'a failed decode is tried once per media per session');
  assert.match(appJs, /samplesByMedia\.set\(mediaId, rec\)/, 'decoded PCM rides the engine provider');
  assert.match(appJs, /entry\.estimated && !wordAudioCache\.has/, 'only estimated media trigger the decode pass');
});

test('S37-B: the engine hands the GUI plain *marked* snippets (contract the escaper pins)', () => {
  // The GUI's escape-then-mark contract only makes sense if the engine's
  // context is plain display text with *asterisk* markers - pin that shape
  // here (the engine's own tests live in footageSearch.test.mjs).
  const project = {
    media: [{ id: 'm1', name: 'A-roll', kind: 'video', hasAudio: true, tags: ['launch'], keywords: [] }],
    tracks: [{ id: 't1', kind: 'video', clips: [{ id: 'c1', mediaId: 'm1', start: 0, duration: 30, speed: 1, inPoint: 0 }] }],
    subtitles: [{ id: 's1', start: 2, end: 6, text: 'the *launch* day was <b>huge</b>' }]
  };
  const index = FS37.buildSearchIndex(project);
  const res = FS37.querySearch(index, project, 'launch', {});
  assert.equal(res.hits.length, 1);
  const hit = res.hits[0];
  assert.equal(hit.mediaId, 'm1');
  assert.equal(hit.clipId, 'c1');
  assert.ok(hit.context.includes('*launch*'), 'the context carries the engine term markers');
  assert.ok(hit.context.includes('<b>huge</b>'), 'raw text rides verbatim (the GUI escaper handles it)');
  assert.deepEqual(res.warnings, [], 'a clean project must not warn');
  const broll = FS37.suggestBrollFromQuery(index, project.media, 'launch', { limit: 6 });
  assert.equal(broll.suggestions.length, 1);
  assert.equal(broll.suggestions[0].id, 'm1');
  assert.equal(broll.suggestions[0].indexed, true);
});

test('S37-B: the find.* key family resolves in both catalogs + the dev hooks exist', () => {
  const keys = [
    'toolbar.findmoment', 'toolbar.findmoment.title', 'find.aria', 'find.title',
    'find.close.aria', 'find.close.title', 'find.query.label', 'find.query.ph',
    'find.query.aria', 'find.wholeword', 'find.results.head', 'find.results.noquery',
    'find.results.empty', 'find.count.one', 'find.count.many', 'find.count.none',
    'find.warnings', 'find.jump.title', 'find.jumped', 'find.add', 'find.add.title',
    'find.added', 'find.mediagone', 'find.index.head', 'find.index.empty',
    'find.badge.timed', 'find.badge.estimated', 'find.badge.none',
    'find.unindexed.head', 'find.broll.head', 'find.broll.empty',
    'find.broll.indexed', 'find.broll.notindexed', 'find.pcm.status',
    'find.pcm.done', 'find.pcm.fail', 'help.row.findmoment', 'help.row.findmoment.keys'
  ];
  const missing = [];
  for (const k of keys) {
    for (const loc of ['en', 'zh-CN']) {
      const v = I18N.CATALOGS[loc][k];
      if (typeof v !== 'string' || v === '') missing.push(`${loc}:${k}`);
    }
  }
  assert.deepEqual(missing, [], 'S37-B keys missing from the catalogs');
  // natural zh-CN, not transliteration
  assert.equal(I18N.CATALOGS['zh-CN']['toolbar.findmoment'], '🔍 找瞬间');
  assert.equal(I18N.CATALOGS['zh-CN']['find.wholeword'], '全词匹配');
  assert.equal(I18N.CATALOGS['zh-CN']['find.badge.timed'], '词级时间');
  assert.notEqual(I18N.CATALOGS['zh-CN']['find.count.many'], '{n} moments found');
  // the unindexed guidance reuses the S34 🎙 ASR-audio hand-off hint
  assert.match(appJs, /hint\.textContent = t\('subs\.asr\.next'\);/, 'the ASR hand-off hint is reused');
  // ?dev=1 automation hooks
  assert.match(appJs, /openFindMoment, closeFindMoment,/, 'the dev hooks expose open/close');
  assert.match(appJs, /getFindMomentResults: \(\) => fmLastResults,/, 'the dev hooks expose the last results');
  assert.match(appJs, /getFindMomentIndex: \(\) => fmLastIndex,/, 'the dev hooks expose the last index');
  // the help row is in the creator group
  assert.match(appJs, /\[t\('help\.row\.findmoment'\), t\('help\.row\.findmoment\.keys'\)\],/, 'the help row exists');
});

// =====================================================================
// Sprint 38B (task-77): beat-synced cutting GUI wiring pins.
//  - the beat-grid lane: timeline.js paint reads state.beatGrids behind
//    the S29 stripes LOD gate (+ the badge gate for the bpm/confidence
//    chip); app.js fills the cache through the S33-B getWordAudio PCM
//    path -> beat.js beatGrid, fire-and-forget, cleared on project change
//  - the 🥁 snap flow: pure snapClipBoundaries preview rows + ONE history
//    step via the store's setClipProp 'start' (the clip-move API)
//  - the ⚡ auto-montage flow: montageToBeats plan + beatCoverage preview
//    + the S7 applyMontage applier path (buildMontage shape)
//  - the bs.* + help key family resolves in BOTH catalogs + ?dev=1 hooks
// =====================================================================

test('S38-B: beat-grid lane - ids + timeline paint gates + app.js cache flow', () => {
  for (const id of [
    'btn-snapbeats', 'btn-bs-montage', 'bs-snap-modal', 'bs-snap-close',
    'bs-snap-cancel', 'bs-snap-apply', 'bs-snap-list', 'bs-snap-summary',
    'bs-montage-modal', 'bs-mg-close', 'bs-mg-cancel', 'bs-music',
    'bs-all', 'bs-none', 'bs-clip-list', 'bs-shot', 'bs-shot-val',
    'bs-addmusic', 'bs-summary', 'bs-go'
  ]) {
    assert.ok(htmlIds.has(id), `#${id} must exist in index.html`);
  }
  // the lane paint reads the session cache and rides the documented LOD gates
  assert.match(timelineJs, /const bsGrid = state\.beatGrids && media && media\.kind === 'audio'/, 'the lane reads state.beatGrids for audio clips only');
  assert.match(timelineJs, /if \(detail\.stripes\) \{\r?\n[\s\S]*?bsGrid\.beats/, 'the beat ticks ride the S29 stripes LOD gate');
  assert.match(timelineJs, /if \(detail\.badge && w >= 72\)/, 'the bpm/confidence chip rides the badge gate');
  assert.match(timelineJs, /clip\.start \+ \(b - bsIn\) \/ bsSpeed/, 'the source->timeline conversion matches the stripes');
  // app.js: the cache is filled through the S33-B PCM path + beatGrid, once per media
  assert.match(appJs, /if \(!state\.beatGrids\) state\.beatGrids = \{\};/, 'the session cache initializes on state (autoCut precedent)');
  assert.match(appJs, /const rec = await getWordAudio\(media\); \/\/ cached per mediaId/, 'the lane decodes through getWordAudio');
  assert.match(appJs, /state\.beatGrids\[mediaId\] = beatGrid\(rec\.samples, rec\.sampleRate\);/, 'beatGrid analyses the decoded PCM');
  assert.match(appJs, /bsTried\.add\(mediaId\); \/\/ a failed decode is never retried/, 'a failed decode is tried once per media');
  assert.match(appJs, /clearBeatGrids\(\); \/\/ Sprint 38B: the beat-grid lane cache is session-local too/, 'project open clears the cache');
  assert.match(appJs, /clearBeatGrids\(\); \/\/ Sprint 38B: a new project has no beat grids yet/, 'new project clears the cache');
  assert.match(appJs, /on\('media', \(\) => \{ renderMediaBin\(\); renderBrandPicker\(\); bsScheduleLaneScan\(\); \}\)/, 'the lane scan kicks off on media events');
});

test('S38-B: snap flow - pure preview rows + ONE history step via setClipProp start', () => {
  assert.match(appJs, /import \{ detectBeats, snapClipBoundaries, beatCoverage \} from '\.\/beat\.js';/, 'the pure helpers are imported');
  assert.match(appJs, /const rows = snapClipBoundaries\(clips, \{ beats \}\); \/\/ pure helper \(beat\.js\)/, 'the preview rides the pure helper');
  assert.match(appJs, /function renderSnapPreview\(rows\)/, 'the preview renders rows');
  assert.match(appJs, /badge\.textContent = t\(r\.snapped \? 'bs\.snap\.badge\.snapped' : 'bs\.snap\.badge\.kept'\)/, 'rows carry the snapped/kept badge');
  // apply: ONE pushHistory + setClipProp 'start' commit=false + one emit
  assert.match(appJs, /pushHistory\(\);\r?\n  let moved = 0;\r?\n  for \(const r of movable\) \{\r?\n    if \(setClipProp\(r\.clipId, 'start', r\.newTime, false\)\) moved\+\+;\r?\n  \}\r?\n  emit\('change'\);/, 'the batch is ONE history step via the clip-move API');
  assert.match(appJs, /\$\('bs-snap-modal'\)\.classList\.remove\('hidden'\);/, 'the confirm dialog opens with the preview');
  // the grid source: timeline-time beats collected from the lane cache
  assert.match(appJs, /function bsCollectTimelineBeats\(\)/, 'the snap grid collector exists');
  assert.match(appJs, /start \+ \(Number\(b\) - inPoint\) \/ speed/, 'the collector maps source beats through the clip');
});

test('S38-B: auto-montage flow - montageToBeats plan + coverage preview + applyMontage', () => {
  assert.match(appJs, /import \{ planMontage, shotLengthForBpm, montageToBeats \} from '\.\/montage\.js';/, 'the S38-A planner is imported');
  assert.match(appJs, /return montageToBeats\(\{\r?\n    beatTimes: grid\.beats,/, 'the plan rides montageToBeats');
  assert.match(appJs, /const cov = beatCoverage\(plan, grid\.beats\); \/\/ pure helper \(beat\.js\)/, 'the preview scores beat coverage');
  assert.match(appJs, /const created = applyMontage\(track\.id, plan\);/, 'materialization is the S7 applier');
  assert.match(appJs, /const track = addTrack\('video'\);\r?\n  track\.name = 'Beat montage';/, 'the plan lands on a fresh video track (buildMontage shape)');
  assert.match(appJs, /\$\('bs-montage-modal'\)\.classList\.remove\('hidden'\);/, 'the montage dialog opens');
  assert.match(appJs, /updateBeatMontagePreview\(\); \/\/ the open dialog's preview fills in/, 'a late grid re-renders the open preview');
});

test('S38-B: bs.* + help key family resolves in both catalogs + dev hooks + help rows', () => {
  const keys = [
    'timeline.snapbeats', 'timeline.snapbeats.title',
    'studio.beats.bsmontage', 'studio.beats.bsmontage.title',
    'bs.snap.aria', 'bs.snap.title', 'bs.snap.close.aria', 'bs.snap.close.title',
    'bs.snap.hint', 'bs.snap.head.cut', 'bs.snap.head.move', 'bs.snap.head.status',
    'bs.snap.badge.snapped', 'bs.snap.badge.kept', 'bs.snap.summary', 'bs.snap.apply',
    'bs.snap.nogrid', 'bs.snap.noclip', 'bs.snap.nothing', 'bs.snap.done',
    'bs.snap.status', 'bs.lane.decodefail',
    'bs.montage.aria', 'bs.montage.title', 'bs.montage.close.aria',
    'bs.montage.close.title', 'bs.montage.pool', 'bs.montage.music',
    'bs.montage.shot', 'bs.montage.build', 'bs.montage.needmusic',
    'bs.montage.analysing', 'bs.montage.nobeats', 'bs.montage.coverage',
    'bs.montage.bpmhint', 'bs.montage.done', 'bs.montage.status',
    'help.row.snapbeats', 'help.row.snapbeats.keys',
    'help.row.bsmontage', 'help.row.bsmontage.keys'
  ];
  const missing = [];
  for (const k of keys) {
    for (const loc of ['en', 'zh-CN']) {
      const v = I18N.CATALOGS[loc][k];
      if (typeof v !== 'string' || v === '') missing.push(`${loc}:${k}`);
    }
  }
  assert.deepEqual(missing, [], 'S38-B keys missing from the catalogs');
  // natural zh-CN, not transliteration
  assert.equal(I18N.CATALOGS['zh-CN']['timeline.snapbeats'], '🥁 对齐节拍剪辑');
  assert.equal(I18N.CATALOGS['zh-CN']['bs.snap.badge.snapped'], '已对齐');
  assert.notEqual(I18N.CATALOGS['zh-CN']['bs.snap.summary'], '{n} of {total} cut points move onto beats');
  // ?dev=1 automation hooks
  assert.match(appJs, /openSnapPreview, openBeatMontage,/, 'the dev hooks expose the dialog openers');
  assert.match(appJs, /getBeatGrids: \(\) => state\.beatGrids,/, 'the dev hooks expose the lane cache');
  assert.match(appJs, /getSnapPreview: \(\) => bsSnapRows,/, 'the dev hooks expose the last snap preview');
  assert.match(appJs, /getBeatMontagePlan: \(\) => bsMontagePlan,/, 'the dev hooks expose the last montage plan');
  // the help rows are in the creator group
  assert.match(appJs, /\[t\('help\.row\.snapbeats'\), t\('help\.row\.snapbeats\.keys'\)\],/, 'the snap help row exists');
  assert.match(appJs, /\[t\('help\.row\.bsmontage'\), t\('help\.row\.bsmontage\.keys'\)\],/, 'the montage help row exists');
  // boot wires the section + the Esc sweep closes both dialogs
  assert.match(appJs, /wireBeatSync\(\); {4}\/\/ Sprint 38B/, 'boot() wires the beat-sync section');
  assert.match(appJs, /\$\('bs-snap-modal'\)\.classList\.add\('hidden'\); \/\/ Sprint 38B/, 'the Esc sweep closes the snap dialog');
  assert.match(appJs, /\$\('bs-montage-modal'\)\.classList\.add\('hidden'\); \/\/ Sprint 38B/, 'the Esc sweep closes the montage dialog');
});

// =====================================================================
// Sprint 39B (task-78): Retention & Pacing Toolkit GUI wiring pins.
//  - the 📈 Pacing Studio card + the toolbar overlay checkbox ids exist
//  - timeline.js paint appends: hold shading behind detail.stripes + the
//    state.pacing.show gate; suggestion diamonds behind the comment-pin LOD
//    gate (lodTierNow <= 1) + the show gate; the type->colour map
//  - app.js: the pure pacing helpers imported; the silence-source decision
//    (autoCut cache first, window.api.silences on demand, the cache is NEVER
//    written by the pacing pass); the apply wirings (kenBurnsPunchIn +
//    setClipProp keyframes; splitClipAt + transform.scale commit=false;
//    setPlayhead + openFindMoment/openTemplates); clearPacing on open/new;
//    the marker click + popover; ?dev=1 hooks; help rows; Esc close; boot
//  - the pacing.* + studio.pacing + help key family resolves in BOTH catalogs
// =====================================================================

test('S39-B: pacing surface - ids + timeline paint gates', () => {
  for (const id of [
    'btn-pacing-analyse', 'pacing-window', 'pacing-silence', 'pacing-verdict-row',
    'pacing-verdict-badge', 'pacing-verdict-text', 'pacing-hints',
    'pacing-histogram', 'pacing-suggestions-head', 'pacing-suggestions',
    'pacing-empty', 'chk-pacing'
  ]) {
    assert.ok(htmlIds.has(id), `#${id} must exist in index.html`);
  }
  // the hold shading reads the session cache per clip, behind the stripes gate
  assert.match(timelineJs, /const pcHolds = detail\.stripes && state\.pacing && state\.pacing\.show && Array\.isArray\(state\.pacing\.holds\)/, 'the hold shading rides the stripes gate + the overlay checkbox');
  assert.match(timelineJs, /state\.pacing\.holds\.filter\(h => h && h\.clipId === clip\.id\)/, 'the shading filters the session holds per clip');
  // the suggestion diamonds ride the comment-pin LOD gate + the overlay gate
  assert.match(timelineJs, /if \(lodTierNow <= 1 && state\.pacing && state\.pacing\.show && Array\.isArray\(state\.pacing\.suggestions\)\)/, 'the diamonds ride the comment-pin gate');
  assert.match(timelineJs, /PACING_SUGG_COLORS\[s\.type\] \|\| COLORS\.suggGraphic/, 'the diamonds are type-coloured');
  assert.match(timelineJs, /holdShade: 'rgba\(129,140,248,\.32\)'/, 'the hold shading colour is registered in COLORS');
});

test('S39-B: analysis flow - pure helpers + the silence-source decision', () => {
  assert.match(appJs, /import \{ PACING_DEFAULTS, analysePacing, pacingSilenceTargets, resolveSuggestionTarget \} from '\.\/pacing\.js';/, 'the pure helpers are imported');
  assert.match(appJs, /if \(!state\.pacing\) state\.pacing = pacingFreshSession\(\);/, 'the session cache initializes on state (beatGrids precedent)');
  assert.match(appJs, /const targets = pacingSilenceTargets\(state\.project\); \/\/ pure helper \(pacing\.js\)/, 'the silence targets ride the pure helper');
  assert.match(appJs, /const sil = state\.autoCut && state\.autoCut\.byMedia \? state\.autoCut\.byMedia\[id\] : null;/, 'the Auto Cut cache is the first silence source');
  assert.match(appJs, /const det = await pacingDetectSilences\(missing\);/, 'missing media get the on-demand detection run');
  assert.match(appJs, /const res = await window\.api\.silences\(m\.path, \{/, 'detection rides the existing window.api.silences IPC');
  assert.match(appJs, /const res = analysePacing\(state\.project, \{ windowSec, silencesByMedia \}\); \/\/ pure helper \(pacing\.js\)/, 'the analysis is the pure composition');
  // the documented decision: the pacing pass NEVER writes the Auto Cut cache
  const secStart = appJs.indexOf('// ---------- Sprint 39B (task-78)');
  const secEnd = appJs.indexOf('// ---------- auto cut (silence / dead air removal) ----------');
  assert.ok(secStart > 0 && secEnd > secStart, 'the S39-B section is delimited');
  const sec = appJs.slice(secStart, secEnd);
  assert.ok(!/setAutoCutSilences/.test(sec), 'the pacing section never writes the Auto Cut cache');
});

test('S39-B: apply wirings - every suggestion type rides an existing mechanism', () => {
  assert.match(appJs, /import \{ KEYFRAME_PROPS, addKeyframe, resolveTransform, kenBurnsPunchIn \} from '\.\/keyframes\.js';/, 'the punch-in builder is imported');
  // zoom-in: the S9 keyframe commit path (the props.js preset precedent)
  assert.match(appJs, /const r = kenBurnsPunchIn\(\{ duration: span, width, height \}\);/, 'the punch-in rides the shipped builder');
  assert.match(appJs, /if \(setClipProp\(clip\.id, 'keyframes', kept\.concat\(keys\)\)\) \{/, 'the keys commit through setClipProp (ONE undo step)');
  // cut-in: split+scale in ONE undo step (the S38-B batch pattern)
  assert.match(appJs, /const second = splitClipAt\(clip, time\);/, 'the cut-in splits with the razor API');
  assert.match(appJs, /setClipProp\(second\.id, 'transform\.scale', 1\.15, false\);/, 'the scale rides commit=false (no second history step)');
  // broll/graphic: jump-to-time + the relevant dialog
  assert.match(appJs, /setPlayhead\(Math\.max\(0, Number\(s\.time\)\)\);\r?\n    openFindMoment\(\);/, 'broll jumps + opens Find moment');
  assert.match(appJs, /setPlayhead\(Math\.max\(0, Number\(s\.time\)\)\);\r?\n    openTemplates\(\);/, 'graphic jumps + opens Templates');
  // targeting: the pure helper resolves clip + hold
  assert.match(appJs, /const target = resolveSuggestionTarget\(s, state\.project, state\.pacing \? state\.pacing\.holds : \[\]\); \/\/ pure helper \(pacing\.js\)/, 'the apply targeting rides the pure helper');
});

test('S39-B: session lifecycle + marker click + popover + dev hooks', () => {
  assert.match(appJs, /clearPacing\(\); \/\/ Sprint 39B: the pacing session is session-local to the old project/, 'project open clears the session');
  assert.match(appJs, /clearPacing\(\); \/\/ Sprint 39B: a new project has no pacing session yet/, 'new project clears the session');
  assert.match(appJs, /bsScheduleLaneScan\(\); pacingRescanPure\(\); \}\);/, 'every edit re-runs the pure pacing analysis');
  assert.match(appJs, /canvasEl\.addEventListener\('click', \(e\) => \{/, 'the suggestion marker click rides the canvas');
  assert.match(appJs, /if \(moved > 5\) return;/, 'a ruler scrub never pops the popover');
  assert.match(appJs, /openPacingPopover\(s, e\.clientX, e\.clientY\); return;/, 'a diamond hit opens the detail popover');
  assert.match(appJs, /if \(pacingPopover\) closePacingPopover\(\);/, 'Esc closes the popover');
  // ?dev=1 automation hooks
  assert.match(appJs, /runPacingAnalysis,/, 'the dev hooks expose the analysis run');
  assert.match(appJs, /getPacingSession: \(\) => state\.pacing,/, 'the dev hooks expose the session cache');
  assert.match(appJs, /pacingApplySuggestion,/, 'the dev hooks expose the apply entry point');
  // boot wires the section
  assert.match(appJs, /wirePacing\(\);\s*\/\/ Sprint 39B/, 'boot() wires the pacing section');
});

test('S39-B: pacing key family resolves in both catalogs + help rows', () => {
  const keys = [
    'studio.pacing', 'pacing.hint', 'pacing.window', 'pacing.window.title',
    'pacing.analyse', 'pacing.analyse.title', 'pacing.overlay', 'pacing.overlay.title',
    'pacing.verdict.fast', 'pacing.verdict.slow', 'pacing.verdict.mixed',
    'pacing.empty', 'pacing.silence.cache', 'pacing.silence.detected',
    'pacing.silence.none', 'pacing.silence.unavailable', 'pacing.detecting',
    'pacing.medfail', 'pacing.histogram.aria', 'pacing.histogram.head',
    'pacing.histogram.window', 'pacing.histogram.cuts', 'pacing.histogram.silences',
    'pacing.suggestions.head', 'pacing.suggestions.none',
    'pacing.type.zoomin', 'pacing.type.cutin', 'pacing.type.broll', 'pacing.type.graphic',
    'pacing.apply', 'pacing.jump', 'pacing.apply.zoomin', 'pacing.apply.cutin',
    'pacing.apply.broll', 'pacing.apply.graphic', 'pacing.done.zoomin',
    'pacing.done.cutin', 'pacing.done.broll', 'pacing.done.graphic',
    'pacing.noclip', 'pacing.locked', 'pacing.nosplit', 'pacing.analysed',
    'pacing.status', 'pacing.popover.close.aria',
    'help.row.pacing', 'help.row.pacing.keys'
  ];
  const missing = [];
  for (const k of keys) {
    for (const loc of ['en', 'zh-CN']) {
      const v = I18N.CATALOGS[loc][k];
      if (typeof v !== 'string' || v === '') missing.push(`${loc}:${k}`);
    }
  }
  assert.deepEqual(missing, [], 'S39-B keys missing from the catalogs');
  // natural zh-CN, not transliteration
  assert.equal(I18N.CATALOGS['zh-CN']['studio.pacing'], '📈 节奏');
  assert.equal(I18N.CATALOGS['zh-CN']['pacing.type.broll'], '空镜');
  assert.notEqual(I18N.CATALOGS['zh-CN']['pacing.analysed'], 'Pacing analysed — {windows} windows · {holds} holds · {suggestions} suggestions');
  // the help row is in the creator group
  assert.match(appJs, /\[t\('help\.row\.pacing'\), t\('help\.row\.pacing\.keys'\)\],/, 'the pacing help row exists');
});

// =====================================================================
// Sprint 40B (task-79): Audio Chain Builder GUI wiring pins.
//  - the 🎛 Audio chain Studio card ids exist (the stage rows are
//    runtime-built under the container delegation - no extra ids)
//  - app.js: the engine + pure-helper imports; the store save/clear APIs
//    (ONE history step each); the bypass-SKIP preview; the canonical dirty
//    comparison; the one-stage-per-type GUI enforcement; the session
//    lifecycle (open/new reset, the builder's OWN 'change' subscriber so the
//    pinned S38-B/S39-B on('change') line stays untouched, locale
//    re-render); ?dev=1 hooks; the help row; boot wire
//  - exporter.js: the chainToFilters import + the per-track splice (after
//    the S5 denoise, before ducking) + the legacy-absent reader
//  - the acb.* + help key family resolves in BOTH catalogs
// =====================================================================

test('S40-B: chain-builder surface - ids + runtime-delegation contract', () => {
  for (const id of [
    'acb-card', 'acb-track', 'acb-preset', 'acb-stages', 'acb-empty',
    'acb-add-type', 'acb-add', 'acb-copy', 'acb-preview', 'acb-dirty',
    'acb-clear', 'acb-save'
  ]) {
    assert.ok(htmlIds.has(id), `#${id} must exist in index.html`);
  }
  // the empty-state message is dynamic (no stages vs no tracks) - it must
  // NOT ride the data-i18n walker
  const emptyTag = html.match(/<div id="acb-empty"[^>]*>/)[0];
  assert.ok(!emptyTag.includes('data-i18n='), '#acb-empty is t()-at-render');
  // stage rows are built at runtime under the container delegation
  assert.match(appJs, /acbStages\.forEach\(\(stage, i\) => host\.appendChild\(acbBuildStageRow\(stage, i\)\)\);/, 'stage rows ride the container');
  assert.match(appJs, /stages\.addEventListener\('click', acbOnStageEvent\);/, 'click delegation');
  assert.match(appJs, /stages\.addEventListener\('change', acbOnStageEvent\);/, 'change delegation');
  assert.match(appJs, /stages\.addEventListener\('input', acbOnStageEvent\);/, 'input delegation');
});

test('S40-B: builder state flow - store APIs, bypass-SKIP preview, dirty comparison', () => {
  // the engine + S40-B pure-helper import
  assert.match(appJs, /CHAIN_STAGES, CHAIN_STAGE_IDS, CHAIN_PRESET_IDS, presetChain, chainToFilters,\s+acbEffectiveChain, acbParamStep, acbDirtyJson\s+\} from '\.\/audiochain\.js';/,
    'the engine + pure helpers are imported');
  // save/clear ride the store APIs (ONE history step each - they exist)
  assert.match(appJs, /setTrackAudioChain, getTrackAudioChain, clearTrackAudioChain/, 'the store chain APIs are imported');
  assert.match(appJs, /const ok = setTrackAudioChain\(acbTrackId, effective\);/, 'save = ONE store call');
  assert.match(appJs, /if \(!clearTrackAudioChain\(acbTrackId\)\)/, 'clear = ONE store call');
  // the preview is the effective chain through the engine emitter
  assert.match(appJs, /const filters = acbTrackId \? chainToFilters\(acbEffectiveChain\(acbStages\)\) : '';/,
    'the preview maps bypass -> skip through the engine');
  // the dirty indicator compares canonical JSON (store no-op parity)
  assert.match(appJs, /return acbDirtyJson\(acbStages\) !== acbDirtyJson\(getTrackAudioChain\(acbTrackId\)\);/,
    'the dirty comparison is canonical');
  // one stage per type is enforced up front (the engine's dedupe policy)
  assert.match(appJs, /for \(const o of sel\.options\) o\.disabled = inChain\.has\(o\.value\);/,
    'duplicate stage types are disabled in the add select');
});

test('S40-B: session lifecycle + dev hooks + help row + boot wire', () => {
  assert.match(appJs, /acbResetSession\(\); \/\/ Sprint 40B: the chain-builder session is session-local too/, 'project open resets the session');
  assert.match(appJs, /acbResetSession\(\); \/\/ Sprint 40B: a new project has no chain-builder session yet/, 'new project resets the session');
  assert.match(appJs, /on\('change', acbOnStoreChange\); \/\/ Sprint 40B: the bus stacks subscribers/,
    'the builder owns its change subscriber (the pinned S38-B/S39-B line stays untouched)');
  assert.match(appJs, /onLocaleChange\(\(\) => \{ renderAcbAll\(\); \}\); \/\/ Sprint 40B: t\(\)-driven DOM/,
    'the locale switch re-renders the card');
  // ?dev=1 automation hooks
  assert.match(appJs, /getAudioChainSession: \(\) => \(\{ trackId: acbTrackId, stages: acbStages \}\),/,
    'the dev hooks expose the session');
  assert.match(appJs, /acbApplyPreset,\s+acbSaveChain,/, 'the dev hooks expose the preset/save entry points');
  // the help row is in the creator group
  assert.match(appJs, /\[t\('help\.row\.acb'\), t\('help\.row\.acb\.keys'\)\],/, 'the chain-builder help row exists');
  // boot wires the section
  assert.match(appJs, /wireAudioChainBuilder\(\); \/\/ Sprint 40B/, 'boot() wires the chain builder');
  // the bypass semantics are documented in BOTH modules (SKIP, not pass-through)
  assert.match(appJs, /SKIP semantics/, 'the app-side bypass docs exist');
  assert.match(read('renderer/js/audiochain.js'), /SKIP, not pass-through/, 'the engine-side bypass docs exist');
});

test('S40-B: exporter splice - import + the per-track integration point', () => {
  const exporterJs = read('renderer/js/exporter.js');
  assert.match(exporterJs, /import \{ chainToFilters \} from '\.\/audiochain\.js';/, 'the engine emitter is imported');
  assert.match(exporterJs, /function trackChainFilters\(project, track\) \{/, 'the legacy-absent reader exists');
  assert.match(exporterJs, /const trackChain = trackChainFilters\(project, track\);/, 'the splice reads the track chain');
  assert.match(exporterJs, /const chainLabel = `ach\$\{audioTrackOut\.length\}`;/, 'the chain label follows the nr convention');
  assert.match(exporterJs, /chains\.push\(`\[\$\{cur\}\]\$\{trackChain\}\[\$\{chainLabel\}\]`\);/, 'the splice description shape');
});

test('S40-B: acb key family resolves in both catalogs + natural zh-CN', () => {
  const keys = [
    'acb.title', 'acb.hint', 'acb.track', 'acb.track.title', 'acb.track.none',
    'acb.track.haschain', 'acb.preset', 'acb.preset.title', 'acb.preset.pick',
    'acb.preset.podcastVoice', 'acb.preset.punchy', 'acb.preset.asmr',
    'acb.preset.broadcast', 'acb.applied', 'acb.add', 'acb.add.title',
    'acb.add.stage', 'acb.add.type.title', 'acb.nodup', 'acb.empty.stages',
    'acb.bypass', 'acb.bypass.hint', 'acb.up', 'acb.down', 'acb.remove',
    'acb.stage.gate', 'acb.stage.noiseRemove', 'acb.stage.eq',
    'acb.stage.compressor', 'acb.stage.loudnorm', 'acb.stage.volume',
    'acb.param.thresholdDb', 'acb.param.ratio', 'acb.param.attackMs',
    'acb.param.releaseMs', 'acb.param.makeup', 'acb.param.detection',
    'acb.param.noiseFloorDb', 'acb.param.reductionDb', 'acb.param.trackNoise',
    'acb.param.bassGainDb', 'acb.param.bassFreqHz', 'acb.param.trebleGainDb',
    'acb.param.trebleFreqHz', 'acb.param.targetLufs', 'acb.param.truePeakDb',
    'acb.param.lra', 'acb.param.linear', 'acb.param.gain',
    'acb.enum.rms', 'acb.enum.peak', 'acb.preview', 'acb.preview.empty',
    'acb.copy', 'acb.copy.aria', 'acb.copy.title', 'acb.copied',
    'acb.copy.select', 'acb.copy.fail', 'acb.dirty', 'acb.save',
    'acb.save.title', 'acb.saved', 'acb.saved.empty', 'acb.clear',
    'acb.clear.title', 'acb.cleared', 'acb.noop',
    'help.row.acb', 'help.row.acb.keys'
  ];
  const missing = [];
  for (const k of keys) {
    for (const loc of ['en', 'zh-CN']) {
      const v = I18N.CATALOGS[loc][k];
      if (typeof v !== 'string' || v === '') missing.push(`${loc}:${k}`);
    }
  }
  assert.deepEqual(missing, [], 'S40-B keys missing from the catalogs');
  // natural zh-CN, not transliteration
  assert.equal(I18N.CATALOGS['zh-CN']['acb.title'], '🎛 音频链路');
  assert.equal(I18N.CATALOGS['zh-CN']['acb.bypass'], '旁通');
  assert.equal(I18N.CATALOGS['zh-CN']['acb.stage.compressor'], '压缩器');
  assert.notEqual(I18N.CATALOGS['zh-CN']['acb.save'], '💾 Save');
  assert.notEqual(I18N.CATALOGS['zh-CN']['help.row.acb'],
    'Audio chain builder — per-track processing chains: stages, presets, bypass and a live FFmpeg filter preview');
});
// =====================================================================
// Sprint 41 (task-80): phase-4 backlog bundle wiring pins - the five
// documented gaps (sample-load idempotence, JPEG cover writes, plan-cover
// registry, profiled VTT, motion-aware cropX). Static contract checks in
// the house style; the engine/registry semantics live in the module suites
// (covers/store/validate/shortspipeline/creator/motion).
// =====================================================================

const storeJs41 = read('renderer/js/store.js');
const coversJs41 = read('renderer/js/covers.js');
const validateJs41 = read('renderer/js/validate.js');
const subtitlesJs41 = read('renderer/js/subtitles.js');
const highlightsJs41 = read('renderer/js/highlights.js');
const shortspipelineJs41 = read('renderer/js/shortspipeline.js');

test('S41 item 1: loadSampleProject is idempotent - the re-entry guard makes the double-call hang impossible', () => {
  // root cause (v2.2.0 gate): the first call's sample import marks the project
  // dirty, so a second call reaching doNew hits the synchronous unsaved-changes
  // confirm() - a modal nobody answers under automation. The guard coalesces
  // re-entry onto ONE in-flight load BEFORE doNew can run.
  assert.match(appJs, /let sampleLoadInFlight = null;/);
  const body = appJs.match(/async function loadSampleProject\(\) \{([\s\S]*?)\n\}/);
  assert.ok(body, 'loadSampleProject missing');
  const fn = body[1];
  assert.match(fn, /^\s*\n\s*if \(sampleLoadInFlight\) return sampleLoadInFlight;/,
    'the re-entry guard must be the FIRST statement');
  assert.ok(fn.indexOf('if (sampleLoadInFlight) return') < fn.indexOf('doNew(getPreset'),
    'the guard must run before doNew (the sample-import dirty-state re-entry path)');
  assert.match(fn, /sampleLoadInFlight = \(async \(\) => \{/, 'the flow is wrapped in the in-flight IIFE');
  assert.match(fn, /if \(!doNew\(getPreset\('shorts'\)\)\) return;/, 'the flow still respects a declined confirm');
  assert.match(fn, /finally \{\s*\n\s*sampleLoadInFlight = null;/,
    'the flag clears in finally so a later deliberate call still loads fresh');
  // the dev hook exposes the flow (the v2.2.0 repro path) - safe under the guard
  assert.match(appJs, /closeWelcome, loadSampleProject, saveFrame,/, 'the dev hook exposes loadSampleProject');
  // the welcome button still routes through the guarded function
  assert.match(appJs, /\$\('welcome-sample'\)\.addEventListener\('click', loadSampleProject\);/);
});

test('S41 item 2: JPEG cover writes - the S35 budget walk produces the file', () => {
  // main.js: the format hint + magic-byte extension (frozen PNG behavior for
  // every pre-S41 caller; a jpeg hint over non-JPEG bytes is a caller error)
  assert.match(main, /handle\('media:saveCard', async \(_e, \{ data, name, format \}\)/);
  assert.match(main, /buf\[0\] === 0xFF && buf\[1\] === 0xD8 && buf\[2\] === 0xFF/, 'JPEG magic bytes decide the extension');
  assert.match(main, /format "jpeg" received non-JPEG image data/);
  assert.match(main, /const ext = isJpeg \? 'jpg' : 'png';/);
  // preload: the third argument rides through
  assert.match(preload, /saveCard: \(data, name, format\) => ipcRenderer\.invoke\('media:saveCard', \{ data, name, format \}\)/);
  // app.js: the budget walk drives the S35 helpers (ladder + measure + step)
  assert.match(appJs, /function cvRenderJpegUnderBudget\(plan\)/);
  assert.match(appJs, /cv\.toDataURL\('image\/jpeg', spec\.qualityLadder\[idx\]\)/, 'the canvas encodes at the ladder rung');
  assert.match(appJs, /step = nextCoverExportQuality\(coverDataUrlBytes\(dataUrl\), cvSizeId, idx\)/,
    'the S35 walk helpers drive the ladder');
  assert.match(appJs, /if \(step\.fits \|\| step\.exhausted\) break;/);
  // both covers-modal export paths ride the walk + the jpeg format hint
  assert.match(appJs, /window\.api\.saveCard\(render\.dataUrl, coverFileName\(plan, cvSizeId\), 'jpeg'\)/);
  assert.match(appJs, /window\.api\.saveCard\(render\.dataUrl, coverVariantFileName\(v, cvSizeId\), 'jpeg'\)/);
  // honest status lines (the PNG wording no longer lies on the JPEG path)
  assert.match(appJs, /t\('covers\.exported\.jpeg\.one'\)/);
  assert.match(appJs, /t\('covers\.exported\.jpeg\.many', \{ n: saved \}\)/);
  // the superseded PNG-only budget check is gone
  assert.ok(!/cvWithinBudget/.test(appJs), 'cvWithinBudget is superseded by the walk');
});

test('S41 item 3: plan-cover registry - store + validate + Cover Studio UI + shorts resolution', () => {
  // store.js: the seeded container + the write/read APIs (audioChains precedent)
  assert.match(storeJs41, /coverPlans: \{\},/, 'newProject seeds the empty registry');
  assert.match(storeJs41, /export function saveCoverPlan\(planId, fields\)/);
  assert.match(storeJs41, /export function getCoverPlan\(planId\)/);
  assert.match(storeJs41, /export function listCoverPlanIds\(\)/);
  assert.match(storeJs41, /export function removeCoverPlan\(planId\)/);
  // validate.js: absent-stays-absent normalization + the shared cap
  assert.match(validateJs41, /if \('coverPlans' in project\) \{/);
  assert.match(validateJs41, /coverPlans: COVER_PLAN_LIMIT/, 'LIMITS rides covers.js as the single source');
  // covers.js: the shared normalizers (write path + load path parity)
  assert.match(coversJs41, /export function normalizeCoverPlanRecord\(raw\)/);
  assert.match(coversJs41, /export function normalizeCoverPlanId\(raw\)/);
  // the Cover Studio UI is runtime-built (index.html stays untouched)
  assert.match(appJs, /function renderCvPlanSection\(\)/);
  assert.match(appJs, /renderCvPlanSection\(\);\s*\/\/ Sprint 41/, 'openCovers builds the section');
  assert.match(appJs, /function saveCvPlanFromUi\(\)/);
  assert.match(appJs, /function loadCvPlanFromRegistry\(id\)/);
  assert.match(appJs, /function removeCvPlanFromRegistry\(id\)/);
  assert.match(appJs, /renderCvContextChips\(\);\s*\n\s*renderCvPlanSection\(\);/,
    'the locale switch re-renders the t()-driven section');
  // shorts: the registry resolves coverSource 'plan' at export time - the
  // S32-B fallback warning fires ONLY on an unresolved plan id
  assert.match(appJs, /if \(cover\.type === 'plan' && !getCoverPlan\(cover\.planId\)\)/);
  assert.match(appJs, /const record = getCoverPlan\(cover\.planId\);/, 'generateShortCoverData renders the resolved record');
  assert.match(appJs, /t\('shorts\.cover\.plan\.resolved'\)/, 'the S32-B "cannot resolve yet" note is superseded');
  // the dev hook exposes the registry for automation parity
  assert.match(appJs, /listCoverPlans: \(\) => listCoverPlanIds\(\)/);
});

test('S41 item 4: profiled VTT - both export paths ride cuesToVttProfiled', () => {
  assert.match(subtitlesJs41, /export function cuesToVttProfiled\(cues, profileId, warnings\)/);
  assert.match(appJs, /cuesToVttProfiled,\s*\n\s*profileById/, 'the import rides the S30-B import block');
  assert.match(appJs, /cuesToVttProfiled\(cues, state\.project\.subtitleProfile, warnings\)/,
    'exportCaptions VTT rides the profiled generator');
  assert.match(appJs, /cuesToVttProfiled\(cues, profileId, warnings\)/,
    'queuePublishPack subsVtt rides the profiled generator');
  // the plain generator stays golden-pinned in creator.test.mjs; app.js no
  // longer calls it directly (the S30-B "VTT stays plain" stance is superseded)
  assert.ok(!/[^d]cuesToVtt\(/.test(appJs.replace(/cuesToVttProfiled/g, '')),
    'app.js no longer calls the plain cuesToVtt');
});

test('S41 item 5: motion-aware cropX - engine + IPC + GUI chain + engine consumption', () => {
  // highlights.js: the pure engine (append-only sprint block)
  assert.match(highlightsJs41, /export const MOTION_ANALYSIS_DEFAULTS/);
  assert.match(highlightsJs41, /export function columnEnergyFromGrayFrames/);
  assert.match(highlightsJs41, /export function centroidFromColumnEnergy/);
  assert.match(highlightsJs41, /export function motionBiasFromCentroid/);
  // main.js: the motion:analyze IPC (binary-safe temp-file rawvideo, gray frames)
  assert.match(main, /handle\('motion:analyze'/);
  assert.match(main, /'-pix_fmt', 'gray'/);
  assert.match(main, /'rawvideo'/);
  // preload: the bridge
  assert.match(preload, /motionAnalyze: \(payload\) => ipcRenderer\.invoke\('motion:analyze', payload\)/);
  // app.js: the GUI chain (decode -> energy -> centroid -> hint) + the Auto state
  assert.match(appJs, /columnEnergyFromGrayFrames\(bytes, res\.width, res\.height, res\.frames\)/);
  assert.match(appJs, /centroidFromColumnEnergy\(energy\)/);
  assert.match(appJs, /motionBiasFromCentroid\(centroid, warnings\)/);
  assert.match(appJs, /async function runMotionAnalysis\(\)/);
  assert.match(appJs, /shReframeBias === 'auto'/, 'the Auto chip state exists');
  assert.match(appJs, /opts\.motionBias = shMotionHint/, 'Auto omits reframeBias and rides the hint');
  assert.match(appJs, /runMotionAnalysis,\s*\n\s*getShortsMotionHint/, 'the dev hook exposes the analysis');
  // shortspipeline.js: the S41 resolution order + the additive biasSource field
  assert.match(shortspipelineJs41, /let biasSource = null;/);
  assert.match(shortspipelineJs41, /biasSource = 'user';/);
  assert.match(shortspipelineJs41, /biasSource = 'motion';/);
  assert.match(shortspipelineJs41, /invalid motion bias hint/);
});

test('S41: the new key family resolves in both catalogs', () => {
  const keys = [
    'covers.exported.jpeg.one', 'covers.exported.jpeg.many',
    'covers.plan.head', 'covers.plan.name', 'covers.plan.name.ph', 'covers.plan.save',
    'covers.plan.saved', 'covers.plan.saved.status', 'covers.plan.loaded', 'covers.plan.loaded.status',
    'covers.plan.removed', 'covers.plan.none', 'covers.plan.noname', 'covers.plan.loadfail',
    'covers.plan.load.aria', 'covers.plan.remove.aria',
    'shorts.bias.auto', 'shorts.motion.analyze', 'shorts.motion.running', 'shorts.motion.done',
    'shorts.motion.none', 'shorts.motion.fail', 'shorts.motion.needplan', 'shorts.motion.unavailable',
    'shorts.motion.note', 'shorts.cover.plan.resolved'
  ];
  const missing = [];
  for (const k of keys) {
    for (const loc of ['en', 'zh-CN']) {
      const v = I18N.CATALOGS[loc][k];
      if (typeof v !== 'string' || v === '') missing.push(`${loc}:${k}`);
    }
  }
  assert.deepEqual(missing, [], 'S41 keys missing from the catalogs');
});

// =====================================================================
// Sprint 42 (task-81) - Transcript Round 2: bulk auto-timing (ONE undo
// step + cancelable progress), the Overdub-style voice replace (overlay on
// a dedicated track, existing TTS IPC only) and the cue-scoped transcript
// search. Same hermetic static-assert pattern: read the shipped files,
// pin the contracts. Nothing launches Electron.
// =====================================================================

test('S42: the transcript round-2 controls exist in index.html AND are wired in app.js', () => {
  const ids = ['tr-estimate', 'tr-bulk-progress', 'tr-bulk-text', 'tr-bulk-cancel',
    'tr-search', 'tr-search-count', 'tr-replace-text', 'tr-replace'];
  const missingHtml = ids.filter(id => !htmlIds.has(id));
  assert.deepEqual(missingHtml, [], 'S42 ids missing from index.html');
  const missingWire = ids.filter(id => !appJs.includes(`$('${id}')`));
  assert.deepEqual(missingWire, [], 'S42 ids never looked up by app.js');
  // the bulk cancel actually flips the cancel flag the batch checks
  assert.match(appJs, /\$\('tr-bulk-cancel'\)\.addEventListener\('click', \(\) => \{ trSession\.bulkCancel = true; \}\)/);
  // the search box debounces (~250ms, the Find moment cadence) and Enter runs now
  assert.match(appJs, /TR_SEARCH_DEBOUNCE_MS = 250/);
  assert.match(appJs, /\$\('tr-search'\)\.addEventListener\('input'/);
});

test('S42: the bulk estimation batch is ONE history step (static contract)', () => {
  // extract the runner body: lazy match to the first column-0 closing brace
  const m = appJs.match(/async function trEstimateAllTimings\(\) \{([\s\S]*?)\n\}/);
  assert.ok(m, 'trEstimateAllTimings not found in app.js');
  const body = m[1];
  const pushes = (body.match(/pushHistory\(\)/g) || []).length;
  assert.equal(pushes, 1, `the whole batch must push exactly ONE history step (got ${pushes})`);
  // the pure driver carries the batch semantics (hooks + one result object)
  assert.match(body, /runBulkEstimation\(targets, estimateOne, \{/);
  assert.match(body, /onProgress: \(done, total\) => trShowBulkProgress\(done, total\)/);
  assert.match(body, /isCancelled: \(\) => trSession\.bulkCancel/);
  // the PCM envelope path: findSpeechClip + sliceCueWindow + estimateWordTimings
  assert.match(body, /findSpeechClip\(target\.start, target\.end\)/);
  assert.match(body, /sliceCueWindow\(audio, found, target\.start, target\.end\)/);
  assert.match(body, /estimateWordTimings\(\{/);
  // a failed decode is never retried within the run (timeAllCues precedent)
  assert.match(body, /failedMedia\.has\(found\.media\.id\)/);
  assert.match(body, /failedMedia\.add\(found\.media\.id\)/);
  // patches land by cue id, then ONE emit
  assert.match(body, /cues\.find\(c => c && c\.id === p\.id\)/);
  assert.equal((body.match(/emit\('change'\)/g) || []).length, 1, 'exactly one emit for the batch');
  // the targets come from the pure engine helper
  assert.match(body, /bulkTimingTargets\(state\.project\)/);
});

test('S42: the voice replace ships the overlay variant on the dedicated Overdub track', () => {
  const m = appJs.match(/async function trReplaceWithVoice\(\) \{([\s\S]*?)\n\}/);
  assert.ok(m, 'trReplaceWithVoice not found in app.js');
  const body = m[1];
  // the S12 TTS kit surface (no new IPC: main.js/preload.js stay untouched)
  assert.match(body, /window\.api\.ttsSpeak\(\{ text: clean\.text, outPath, rate: 0, pitch: 0 \}\)/);
  assert.match(body, /userData\/tts|\/tts\/overdub-/, 'the wav rides the userData/tts confinement');
  assert.match(body, /importMedia\(\[res\.outPath\]\)/);
  // dedicated track: reuse by name, create once (track + clip = ONE step)
  assert.match(appJs, /const OVERDUB_TRACK_NAME = 'Overdub'/);
  assert.match(appJs, /function findOverdubTrack\(\)/);
  const pushes = (body.match(/pushHistory\(\)/g) || []).length;
  assert.equal(pushes, 1, `track creation must push exactly ONE history step (got ${pushes})`);
  assert.match(body, /addClipToTrack\(track\.id, m\.id, start\)/, 'the reuse path rides the store call');
  // alignment: the selection's first word start
  assert.match(body, /model\.words\[sel\.from\]/);
  // NO destructive surgery anywhere in the path
  assert.ok(!/applyTranscriptPlan|splitClipAt|deleteWordRange/.test(body),
    'the stretch must stay a non-destructive overlay');
});

test('S42: the transcript search reuses the S37 engine and paints cue highlights', () => {
  assert.match(appJs, /function trRunSearch\(\)/);
  const m = appJs.match(/function trRunSearch\(\) \{([\s\S]*?)\n\}/);
  assert.ok(m, 'trRunSearch body not found');
  const body = m[1];
  // fresh index per query (the fmRunSearch freshness precedent) + the engine
  assert.match(body, /buildSearchIndex\(state\.project\)/);
  assert.match(body, /querySearch\(index, state\.project, query/);
  assert.match(body, /hitsToCueIndexes\(res\.hits, state\.project\)/);
  // the chip flow paints the match + scrolls to the first hit
  assert.match(appJs, /search\.cueIndexes\.has\(word\.cueIndex\)/);
  assert.match(appJs, /classList\.add\('search-hit'\)/);
  assert.match(appJs, /function trScrollToFirstMatch\(/);
  // the css actually defines the highlight
  assert.match(css, /\.tr-chip\.search-hit/);
});

test('S42: the new key family resolves in both catalogs (natural zh, not transliteration)', () => {
  const keys = [
    'transcript.search', 'transcript.search.ph', 'transcript.search.aria', 'transcript.search.title',
    'tr.search.count', 'tr.search.nomatch',
    'transcript.estimate', 'transcript.estimate.title', 'transcript.estimate.progress',
    'transcript.estimate.cancel', 'transcript.estimate.cancel.aria',
    'tr.toast.bulk.none', 'tr.toast.bulk.nofit', 'tr.toast.bulk.cancelled',
    'tr.toast.bulk.cancelled.partial', 'tr.toast.bulk.done.one', 'tr.toast.bulk.done.many',
    'transcript.replace', 'transcript.replace.title', 'transcript.replace.ph', 'transcript.replace.aria',
    'tr.toast.replace.noselection', 'tr.toast.replace.needtext', 'tr.toast.replace.generating',
    'tr.toast.replace.status', 'tr.toast.replace.added', 'tr.toast.replace.overlay',
    'tr.toast.replace.done', 'tr.toast.replace.fail',
    'help.row.transcript2', 'help.row.transcript2.keys'
  ];
  const missing = [];
  for (const k of keys) {
    for (const loc of ['en', 'zh-CN']) {
      const v = I18N.CATALOGS[loc][k];
      if (typeof v !== 'string' || v === '') missing.push(`${loc}:${k}`);
    }
  }
  assert.deepEqual(missing, [], 'S42 keys missing from the catalogs');
  // headline terms in natural product Chinese
  assert.equal(I18N.CATALOGS.en['transcript.estimate'], '⏱ Estimate all timings');
  assert.equal(I18N.CATALOGS['zh-CN']['transcript.estimate'], '⏱ 估算全部时间');
  assert.equal(I18N.CATALOGS['zh-CN']['transcript.replace'], '🔊 用配音替换');
  assert.notEqual(I18N.CATALOGS['zh-CN']['tr.toast.bulk.done.many'], I18N.CATALOGS.en['tr.toast.bulk.done.many']);
  // the help row is wired into the help dialog
  assert.match(appJs, /t\('help\.row\.transcript2'\), t\('help\.row\.transcript2\.keys'\)/);
  // ?dev=1 automation parity: the round-2 entry points are exposed
  assert.match(appJs, /trEstimateAllTimings, trReplaceWithVoice, trRunSearch,/);
});

// =====================================================================
// Sprint 43 (task-82) - i18n + A11y ROUND 3: the pre-gate polish pass over
// ALL phase-5 surfaces (S37-B find-moment, S38-B beat lane + snap/montage
// dialogs, S39-B pacing panel + popovers, S40-B audio chain card, S41 cover
// plans + motion row, S42 bulk progress + voice replace + transcript search).
// Same hermetic static-assert pattern: read the shipped files, pin the
// contracts. Nothing launches Electron.
// =====================================================================

test('S43: the Esc sweep + the S19-B focus manager cover every phase-5 modal', () => {
  // wireKeys' Esc close-sweep must hide all three phase-5 modals AND close the
  // runtime-built pacing popover (the task-45 rename-dialog precedent)
  assert.match(appJs, /\$\('find-modal'\)\.classList\.add\('hidden'\); \/\/ Sprint 37B/);
  assert.match(appJs, /\$\('bs-snap-modal'\)\.classList\.add\('hidden'\); \/\/ Sprint 38B/);
  assert.match(appJs, /\$\('bs-montage-modal'\)\.classList\.add\('hidden'\); \/\/ Sprint 38B/);
  assert.match(appJs, /if \(pacingPopover\) closePacingPopover\(\);/, 'the sweep closes the runtime-built popover');
  // the MutationObserver focus manager adopts every .modal/.overlay root - the
  // phase-5 dialogs ship with that class, so open/close focus flow + the Tab
  // trap ride it unchanged
  assert.match(appJs, /const MODAL_ROOT_SELECTOR = '\.modal, \.overlay, #tour';/);
  for (const id of ['find-modal', 'bs-snap-modal', 'bs-montage-modal']) {
    assert.match(html, new RegExp('<div id="' + id + '" class="modal hidden" role="dialog" aria-modal="true"'),
      `#${id} must be a .modal hidden root with dialog semantics for the focus manager`);
  }
  // the find-moment query input is the explicit autofocus target (the S19-B
  // pattern); the snap/montage dialogs fall through to their first control
  assert.match(html, /id="fm-query" data-autofocus/);
});

test('S43: find-moment result rows are keyboard-operable (Tab + Enter/Space)', () => {
  // the hit rows are focusable listitems with a documented Enter/Space jump
  // (the media-bin row precedent: nested controls own their keys, the global
  // Space shortcut must not double-fire)
  assert.match(appJs, /row\.setAttribute\('role', 'listitem'\);\s*\n\s*row\.tabIndex = 0;/);
  assert.match(appJs, /if \(e\.key === 'Enter' \|\| e\.key === ' '\) \{ e\.preventDefault\(\); e\.stopPropagation\(\); jump\(\); \}/);
  assert.match(appJs, /add\.addEventListener\('click', \(e\) => \{ e\.stopPropagation\(\); fmAddHitMedia\(hit\.mediaId\); \}\)/);
  // the results list carries list semantics + the query label
  assert.match(html, /id="fm-results" class="fm-results" role="list" aria-labelledby="lbl-fm-query"/);
});

test('S43: the pacing popover has a keyboard entry (focus lands inside on open)', () => {
  const m = appJs.match(/function openPacingPopover\(s, clientX, clientY\) \{([\s\S]*?)\n\}/);
  assert.ok(m, 'openPacingPopover body not found');
  assert.match(m[1], /root\.setAttribute\('role', 'dialog'\);/);
  assert.match(m[1], /close\.focus\(\{ preventScroll: true \}\)/,
    'the popover must move focus inside on open (Tab starts within it; Esc rides the wireKeys sweep)');
  // the keyboard-only route stays the DOM suggestion list (canvas diamonds are
  // paint-only) - every row carries real Jump + Apply buttons
  assert.match(appJs, /jump\.addEventListener\('click', \(\) => \{\s*\n\s*setPlayhead\(Math\.max\(0, Number\(s\.time\)\)\);\s*\n\s*closePacingPopover\(\);\s*\n\s*\}\);/);
});

test('S43: the audio chain builder names every schema-driven control', () => {
  // the visible param label is a bare span (layout), so the enum select and
  // the range/number pair carry the accessible name themselves
  assert.match(appJs, /const paramName = labEl\.textContent;/);
  assert.match(appJs, /sel\.setAttribute\('aria-label', paramName\);/);
  assert.match(appJs, /range\.setAttribute\('aria-label', paramName\);/);
  assert.match(appJs, /num\.setAttribute\('aria-label', paramName\);/);
  // the icon-only reorder/remove buttons keep the S8 aria-label convention
  assert.match(appJs, /b\.setAttribute\('aria-label', label\); \/\/ icon-only: a11y name \(S8 convention\)/);
});

test('S43: canvas-painted beat/pacing aids keep DOM equivalents for every action', () => {
  // the beat lane + suggestion diamonds are canvas paint (timeline.js is
  // paint-only by contract) - every ACTIONABLE part has a DOM control
  for (const id of ['btn-snapbeats', 'chk-beats', 'btn-bs-montage', 'chk-pacing', 'btn-pacing-analyse', 'btn-findmoment']) {
    assert.ok(htmlIds.has(id), `#${id} must exist in index.html (the DOM route to the canvas aid)`);
  }
  // the pacing suggestion LIST is the readable/operable surface next to the
  // ruler diamonds, and the transcript flow is Tab-reachable with a name
  assert.match(html, /id="pacing-suggestions" class="pacing-suggestions" role="list"/);
  assert.match(html, /id="tr-flow" class="tr-flow" tabindex="0"/);
  assert.match(html, /id="tr-bulk-progress" class="tr-bulk hidden" role="status"/);
});

test('S43: contrast - every phase-5 badge ink holds WCAG AA on its real background', () => {
  // S43 measured every text-adjacent phase-5 color against its ACTUAL
  // background (the rgba wash over the card surface / snap-row tint) and
  // darkened the inks that fell under 4.5:1. This pin recomputes the ratio
  // from the shipped CSS so a future color edit cannot silently regress it.
  const lum = (r, g, b) => {
    const f = (c) => { c /= 255; return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4); };
    return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
  };
  const ratio = (fg, bg) => {
    const a = Math.max(lum(...fg), lum(...bg)), b = Math.min(lum(...fg), lum(...bg));
    return (a + 0.05) / (b + 0.05);
  };
  const hex = (h) => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];
  const blend = (fg, alpha, bg) => fg.map((c, i) => Math.round(c * alpha + bg[i] * (1 - alpha)));
  // var() resolution through the :root token chain (kept badge rides soft ink)
  const resolve = (v) => {
    const varM = v.match(/^var\((--[\w-]+)\)$/);
    if (!varM) return v.trim();
    const m = css.match(new RegExp('--' + varM[1].slice(2) + ':\\s*([^;]+);'));
    assert.ok(m, `token ${varM[1]} must be defined in :root`);
    return resolve(m[1]);
  };
  const WHITE = hex('#FFFFFF');
  const BLUSH = hex('#FFF0F7'); // the odd snap rows ride blush-50 (the worst case)
  // each pair rides its REAL background: the snap badges sit on the blush/surface
  // zebra rows; the pacing badges sit on the white Studio card
  const pairs = [
    { sel: '.bs-badge.snapped', surfaces: [WHITE, BLUSH] },
    { sel: '.bs-badge.kept', surfaces: [WHITE, BLUSH] },
    { sel: '.pacing-badge.fast', surfaces: [WHITE] },
    { sel: '.pacing-badge.slow', surfaces: [WHITE] },
    { sel: '.pacing-badge.mixed', surfaces: [WHITE] },
    { sel: '.pacing-badge-zoom-in', surfaces: [WHITE] },
    { sel: '.pacing-badge-cut-in', surfaces: [WHITE] },
    { sel: '.pacing-badge-broll', surfaces: [WHITE] },
    { sel: '.pacing-badge-graphic', surfaces: [WHITE] }
  ];
  for (const { sel, surfaces } of pairs) {
    const rule = css.match(new RegExp(sel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*\\{([^}]*)\\}'));
    assert.ok(rule, `${sel} rule missing from style.css`);
    const bgM = rule[1].match(/background:\s*rgba\((\d+),\s*(\d+),\s*(\d+),\s*\.(\d+)\)/);
    assert.ok(bgM, `${sel} must declare an rgba wash`);
    const fgM = rule[1].match(/color:\s*([^;]+);/);
    assert.ok(fgM, `${sel} must declare a color`);
    const fg = hex(resolve(fgM[1].startsWith('#') ? fgM[1] : fgM[1]));
    const alpha = parseInt(bgM[4], 10) / 100;
    for (const surface of surfaces) {
      const eff = blend([+bgM[1], +bgM[2], +bgM[3]], alpha, surface);
      const r = ratio(fg, eff);
      assert.ok(r >= 4.5, `${sel} ink vs wash-on-${surface === WHITE ? 'surface' : 'blush'} = ${r.toFixed(2)} < 4.5 (WCAG AA)`);
    }
  }
});

test('S43: reduced motion - the universal collapse stands, fm-flash keeps its gated fallback, no new keyframes slip in', () => {
  assert.match(css, /@media \(prefers-reduced-motion: reduce\) \{[\s\S]*?\*, \*::before, \*::after \{[\s\S]*?animation-duration: \.01ms !important;/,
    'the universal reduced-motion collapse must survive the phase-5 additions');
  // the ONLY phase-5 keyframe carries its own gate + a static ring fallback
  assert.match(css, /@media \(prefers-reduced-motion: reduce\) \{ \.fm-flash \{ animation: none; box-shadow: 0 0 0 2px var\(--nc-accent\); \} \}/);
  // the keyframe roster: any NEW @keyframes name outside the allowed set must
  // be reviewed against the gate (the S19-B audit comment documents the stance)
  const allowed = new Set(['floaty', 'recpulse', 'fadeIn', 'popIn', 'toastIn', 'toastOut', 'confettiFall', 'sc-pulse', 'fm-flash-anim']);
  const names = [...css.matchAll(/@keyframes\s+([\w-]+)\s*\{/g)].map(m => m[1]);
  const unknown = names.filter(n => !allowed.has(n));
  assert.deepEqual(unknown, [], 'new keyframes must be reviewed against the reduced-motion gate');
});

test('S43: zh-CN naturalness - house quote style, no sprint tokens, product Chinese', () => {
  const zh = I18N.CATALOGS['zh-CN'];
  // house quote style: interpolated names ride 「」 - never ASCII straight
  // quotes (the S43 pass normalized find.pcm.fail / bs.lane.decodefail /
  // pacing.medfail / find.query.ph)
  const SQ = String.fromCharCode(34);
  const sqOffenders = Object.entries(zh).filter(([, v]) => v.includes(SQ)).map(([k]) => k);
  assert.deepEqual(sqOffenders, [], 'zh-CN values must use 「」 (or “”), never ASCII straight quotes');
  // no internal sprint tokens leak into user-facing copy (the S43 pass
  // de-S9'd pacing.apply.zoomin and de-Round-2'd help.row.transcript2)
  const tokenRe = /\bS\d{1,2}[A-C]?\b/;
  const leaks = [];
  for (const [k, v] of Object.entries(I18N.CATALOGS.en)) if (tokenRe.test(v)) leaks.push('en:' + k);
  for (const [k, v] of Object.entries(zh)) if (tokenRe.test(v)) leaks.push('zh:' + k);
  assert.deepEqual(leaks, [], 'internal sprint tokens in user-facing strings');
  // the naturalness fixes themselves (en + zh pairs)
  assert.equal(zh['find.query.ph'], '说过的话…（例如「发布日」）');
  assert.equal(zh['find.pcm.fail'], '「{name}」音频解码失败 — 估算词时间改为均匀分布');
  assert.equal(zh['help.row.transcript2'], '文字稿工具 — 批量估算时间、字幕搜索、配音替换');
  assert.equal(I18N.CATALOGS.en['help.row.transcript2'], 'Transcript tools — bulk timing, cue search, voice replace');
  assert.equal(zh['pacing.apply.zoomin'], '在停留段上施加推近（关键帧运动）');
  assert.equal(I18N.CATALOGS.en['pacing.apply.zoomin'], 'Punch-in across the hold (keyframe motion)');
  assert.ok(zh['shorts.motion.needplan'].includes('素材'), 'house term: 素材 for media, not 媒体');
  assert.ok(zh['tr.toast.replace.overlay'].startsWith('覆盖式替换，而非破坏性剪辑：'));
  assert.ok(zh['tr.toast.bulk.nofit'].includes('字幕下方未找到音频'));
  // coverage headroom check: the audit drove nothing below the bar - the
  // S19-A baseline pin (pct === 100) in i18n.test.mjs still holds
  assert.equal(I18N.coverageReport().pct, 100);
});

/* -------------------------------------------------------------------- S46
   Muted-token contrast sprint (task-84, pays down the S43 deferral #3 - the
   house-wide muted text token). Audit: --nc-text-muted (--muted) rides the
   hints / empty-states / durations / counts on EVERY sprint surface; it
   measured 3.57:1 on the blush-50 rows+chips (kf-chip, eq/sc/sfx/ac/dk/
   pacing rows, fm-badge.none) and 3.94:1 on white/panel - AA needs 4.5.
   S46 darkened --muted LIGHTNESS-only (#8A7B93 -> #74667C, H 277.5 / S 10%
   preserved). These pins recompute the ratios from the shipped CSS (the S43
   pattern): resolve the var() chain through :root (first definition in file
   order wins = the default theme; prefers-contrast: more re-points later),
   blend the translucent surfaces over what is under them, assert AA. */
test('S46: contrast - the muted text tier holds WCAG AA on every real surface it rides', () => {
  const lum = (r, g, b) => {
    const f = (c) => { c /= 255; return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4); };
    return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
  };
  const ratio = (fg, bg) => {
    const a = Math.max(lum(...fg), lum(...bg)), b = Math.min(lum(...fg), lum(...bg));
    return (a + 0.05) / (b + 0.05);
  };
  const hex6 = (h) => {
    const s = h.trim();
    const x = s.length === 4 ? '#' + s[1] + s[1] + s[2] + s[2] + s[3] + s[3] : s;
    return [parseInt(x.slice(1, 3), 16), parseInt(x.slice(3, 5), 16), parseInt(x.slice(5, 7), 16)];
  };
  const blend = (fg, alpha, bg) => fg.map((c, i) => Math.round(c * alpha + bg[i] * (1 - alpha)));
  // var() resolution through the :root token chain (S43 pattern - the first
  // definition in file order wins, which is the default theme)
  const resolve = (v) => {
    const varM = v.match(/^var\((--[\w-]+)\)$/);
    if (!varM) return v.trim();
    const m = css.match(new RegExp('--' + varM[1].slice(2) + ':\\s*([^;]+);'));
    assert.ok(m, `token ${varM[1]} must be defined in :root`);
    return resolve(m[1]);
  };
  const ruleOf = (sel) => {
    const rule = css.match(new RegExp(sel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*\\{([^}]*)\\}'));
    assert.ok(rule, `${sel} rule missing from style.css`);
    return rule[1];
  };
  // rgba() parse that copes with both .9 and .10 alpha spellings
  const rgbaOf = (v) => {
    const m = v.match(/rgba\((\d+),\s*(\d+),\s*(\d+),\s*([\d.]+)\)/);
    assert.ok(m, `expected an rgba() value, got: ${v}`);
    const aStr = m[4];
    return { rgb: [+m[1], +m[2], +m[3]], alpha: aStr.startsWith('.') ? parseFloat('0' + aStr) : parseFloat(aStr) };
  };

  // ---- the four REAL surfaces the muted tier rides (house-wide audit) ----
  const WHITE = hex6(resolve('var(--nc-surface)'));   // cards / panels / dialogs / chips
  const CREAM = hex6(resolve('var(--cream)'));        // page bg - #timeline-scroll rides it directly
  const BLUSH = hex6(resolve('var(--blush-50)'));     // rows + chips - the worst case
  const panel = rgbaOf(resolve('var(--nc-panel)'));   // rgba(255,255,255,.96) over cream
  const PANEL = blend(panel.rgb, panel.alpha, CREAM);
  const surfaces = [['surface', WHITE], ['cream', CREAM], ['blush-50', BLUSH], ['panel', PANEL]];

  // ---- token level: every text tier clears AA on every real surface ----
  // (--ink-soft 5.30-6.28 and --ink 8.69-10.30 already held AA - untouched
  // by S46; this loop is what keeps them honest.)
  for (const [name, tok] of [['--nc-text', '--nc-text'], ['--nc-text-soft', '--nc-text-soft'], ['--nc-text-muted', '--nc-text-muted']]) {
    const fg = hex6(resolve('var(' + tok + ')'));
    for (const [sname, bg] of surfaces) {
      const r = ratio(fg, bg);
      assert.ok(r >= 4.5, `${name} vs ${sname} = ${r.toFixed(2)} < 4.5 (WCAG AA)`);
    }
  }

  // ---- selector pins: muted ink on its declared backgrounds ----
  const colorOf = (sel) => {
    const m = ruleOf(sel).match(/color:\s*([^;]+);/);
    assert.ok(m, `${sel} must declare a color`);
    return hex6(resolve(m[1]));
  };
  const bgHexOf = (sel) => {
    const m = ruleOf(sel).match(/background:\s*([^;]+);/);
    assert.ok(m, `${sel} must declare a background`);
    return hex6(resolve(m[1]));
  };
  for (const sel of ['.fm-badge.none', '.tpl-kind']) {
    const r = ratio(colorOf(sel), bgHexOf(sel));
    assert.ok(r >= 4.5, `${sel} ink vs declared bg = ${r.toFixed(2)} < 4.5 (WCAG AA)`);
  }
  // muted ink riding a blush-50 row/chip - the ink lives on the child rule,
  // the background on the container rule (the cross-rule pairing S43 could
  // not see). Worst variant wins: eq-row default is blush (rendering/
  // interrupted are surface), pacing-sugg rows zebra blush/white.
  const rowPairs = [
    ['.kf-chip-v', '.kf-chip'],
    ['.eq-meta', '.eq-row'],
    ['.sc-broll-sub', '.sc-broll-row'],
    ['.sfx-dur', '.sfx-row'],
    ['.pacing-sugg-reason', '.pacing-sugg-row'],
    ['.dk-c-clips', '.dk-row']
  ];
  for (const [inkSel, bgSel] of rowPairs) {
    const r = ratio(colorOf(inkSel), bgHexOf(bgSel));
    assert.ok(r >= 4.5, `${inkSel} ink on ${bgSel} = ${r.toFixed(2)} < 4.5 (WCAG AA)`);
  }
  // the empty-timeline state rides #timeline-scroll DIRECTLY (var(--nc-bg)
  // cream, not a white panel) - the cream surface must hold muted ink
  assert.match(ruleOf('#timeline-scroll'), /background:\s*var\(--nc-bg\)/,
    '#timeline-scroll must keep riding --nc-bg (the cream pin below depends on it)');
  const rTimeline = ratio(colorOf('.timeline-empty span'), CREAM);
  assert.ok(rTimeline >= 4.5, `.timeline-empty span vs cream = ${rTimeline.toFixed(2)} < 4.5 (WCAG AA)`);

  // ---- soft tier on gradient / translucent surfaces (worst gradient stop) ----
  const gradientStops = (sel) => {
    const m = ruleOf(sel).match(/background:\s*linear-gradient\(([^;]*)\)/);
    assert.ok(m, `${sel} must declare a linear-gradient background`);
    return m[1].split(',').slice(1).map(s => hex6(resolve(s.trim()))); // drop the angle
  };
  for (const sel of ['.export-summary', '.help-tip', '.recovery-bar']) {
    for (const stop of gradientStops(sel)) {
      const r = ratio(colorOf(sel), stop);
      assert.ok(r >= 4.5, `${sel} soft ink vs gradient stop rgb(${stop.join(',')}) = ${r.toFixed(2)} < 4.5 (WCAG AA)`);
    }
  }
  // #statusbar: rgba(255,255,255,.9) over the cream page
  const sb = rgbaOf(ruleOf('#statusbar').match(/background:\s*([^;]+);/)[1]);
  const rStatus = ratio(colorOf('#statusbar'), blend(sb.rgb, sb.alpha, CREAM));
  assert.ok(rStatus >= 4.5, `#statusbar ink vs wash-on-cream = ${rStatus.toFixed(2)} < 4.5 (WCAG AA)`);

  // ---- the high-contrast theme must keep re-pointing the muted tier ----
  const hc = css.match(/@media \(prefers-contrast: more\) \{([\s\S]*?)\n\}/);
  assert.ok(hc && /--nc-text-muted:\s*#[0-9A-Fa-f]{6};/.test(hc[1]),
    'prefers-contrast: more must re-point --nc-text-muted (the S19-B stance)');

  // ---- S46 stance locks: hue survives, tiers stay ordered ----
  // lightness-only fix: the Sugar Studio hue (H 277.5) must not drift
  const mutedRgb = hex6(resolve('var(--muted)'));
  const d = Math.max(...mutedRgb) - Math.min(...mutedRgb);
  let hue = 0;
  if (d && mutedRgb[2] === Math.max(...mutedRgb)) hue = 60 * ((mutedRgb[0] - mutedRgb[1]) / d + 4); // blue-max branch
  assert.ok(Math.abs(hue - 277.5) <= 3, `--muted hue drifted to ${hue.toFixed(1)}deg - S46 adjusted LIGHTNESS only`);
  // tier order on white: ink darkest, then soft, then muted lightest
  const rw = (tok) => ratio(hex6(resolve(tok)), WHITE);
  assert.ok(rw('var(--nc-text)') > rw('var(--nc-text-soft)') && rw('var(--nc-text-soft)') > rw('var(--nc-text-muted)'),
    'the text tiers must stay ordered ink > soft > muted (contrast, not inversion)');
});

// =====================================================================
// Sprint 47 (task-85) - DESTRUCTIVE OVERDUB REPLACEMENT: the in-place
// "🔊 Replace (destructive)" action beside the S42 overlay variant, the
// house confirm modal (the S41 lesson - never native confirm()), the store
// segment-swap call shape (ONE history step owned by the store) and the
// i18n / help-row / ?dev=1 / CSS surfaces. Same hermetic static-assert
// pattern: read the shipped files, pin the contracts. Nothing launches
// Electron.
// =====================================================================

test('S47: the destructive button exists in index.html beside the overlay variant AND is wired', () => {
  assert.ok(htmlIds.has('tr-replace-destr'), '#tr-replace-destr must exist in index.html');
  assert.ok(appJs.includes(`$('tr-replace-destr')`), 'app.js must look up the button');
  assert.match(appJs, /\$\('tr-replace-destr'\)\.addEventListener\('click', \(\) => \{ trReplaceDestructive\(\); \}\)/);
  // it sits right beside the S42 overlay button in the transcript actions
  assert.match(html, /id="tr-replace"[\s\S]*?id="tr-replace-destr"/);
});

test('S47: the destructive flow confirms in-app (house modal), never native confirm', () => {
  const m = appJs.match(/function trReplaceDestructive\(\) \{([\s\S]*?)\n\}/);
  assert.ok(m, 'trReplaceDestructive not found in app.js');
  const body = m[1];
  // the S41 lesson: no native confirm() anywhere in the destructive path
  assert.ok(!/\bconfirm\s*\(/.test(body), 'the destructive flow must not use native confirm()');
  const applyM = appJs.match(/async function trApplyDestructiveReplace\(\) \{([\s\S]*?)\n\}/);
  assert.ok(applyM, 'trApplyDestructiveReplace not found in app.js');
  assert.ok(!/\bconfirm\s*\(/.test(applyM[1]), 'nor in the apply path');
  // the validation chain: wordtiming bound pair + single-clip resolution
  assert.match(body, /wordRangeBounds\(model\.words, sel\.from, sel\.to\)/);
  assert.match(body, /clipIds\.size > 1/, 'multi-clip selections refuse (the API is single-clip)');
  assert.match(body, /tr\.toast\.destr\.multiclip/);
  assert.match(body, /openOvdConfirm\(/, 'the validated payload opens the house confirm modal');
  // the apply path: the S12 TTS kit (no new IPC) + the store segment-swap
  assert.match(applyM[1], /window\.api\.ttsSpeak\(\{ text: p\.text, outPath, rate: 0, pitch: 0 \}\)/);
  assert.match(applyM[1], /\/tts\/overdub-destr-/, 'the wav rides the userData/tts confinement');
  assert.match(applyM[1], /importMedia\(\[res\.outPath\]\)/);
  assert.match(applyM[1], /replaceSegmentWithAudio\(p\.clipId, p\.start, p\.end, m\.id, \{ overdubTrackName: OVERDUB_TRACK_NAME \}\)/);
  // ONE history step is the STORE's contract: the GUI never wraps the surgery
  // in its own pushHistory (unlike the S42 overlay's track-creation exception)
  const pushes = (applyM[1].match(/pushHistory\(\)/g) || []).length;
  assert.equal(pushes, 0, 'the store call carries the ONE history step');
  // the undo hint rides the confirm modal (trim + mute variants)
  assert.match(appJs, /p\.trim \? t\('ovd\.confirm\.trim'\) : t\('ovd\.confirm\.mute'\)/);
});

test('S47: the confirm dialog is a runtime-built house modal (S19-B adoption + Esc)', () => {
  assert.match(appJs, /root\.id = 'ovd-confirm-modal'/);
  assert.match(appJs, /root\.setAttribute\('role', 'dialog'\);\s*\n\s*root\.setAttribute\('aria-modal', 'true'\);/);
  // built BEFORE wireModalFocus() so the MutationObserver adopts it (the
  // rename-dialog precedent), and closed through its module reference in the
  // wireKeys Esc sweep
  assert.match(appJs, /wireOvdConfirm\(\);/);
  assert.match(appJs, /if \(ovdConfirmDlg && !ovdConfirmDlg\.root\.classList\.contains\('hidden'\)\) closeOvdConfirm\(\);/);
  // the safe default: cancel takes the opening focus (data-autofocus)
  assert.match(appJs, /cancelBtn\.setAttribute\('data-autofocus', ''\)/);
  // the dialog's own keydown intercepts Esc so the transcript modal behind
  // stays open (stopPropagation keeps it out of the close-everything sweep)
  assert.match(appJs, /root\.addEventListener\('keydown', \(e\) => \{\s*\n\s*if \(e\.key === 'Escape'\) \{ e\.preventDefault\(\); e\.stopPropagation\(\); closeOvdConfirm\(\); \}/);
});

test('S47: the new key family resolves in both catalogs (natural zh, not transliteration)', () => {
  const keys = [
    'transcript.replace.destr', 'transcript.replace.destr.title',
    'ovd.confirm.title', 'ovd.confirm.close.aria', 'ovd.confirm.win',
    'ovd.confirm.trim', 'ovd.confirm.mute', 'ovd.confirm.text',
    'ovd.confirm.cancel', 'ovd.confirm.ok',
    'tr.toast.destr.noselection', 'tr.toast.destr.multiclip', 'tr.toast.destr.status',
    'tr.toast.destr.done', 'tr.toast.destr.done.status', 'tr.toast.destr.trim',
    'tr.toast.destr.mute', 'tr.toast.destr.overhang', 'tr.toast.destr.noswap',
    'tr.toast.destr.fail',
    'help.row.transcript3', 'help.row.transcript3.keys'
  ];
  const missing = [];
  for (const k of keys) {
    for (const loc of ['en', 'zh-CN']) {
      const v = I18N.CATALOGS[loc][k];
      if (typeof v !== 'string' || v === '') missing.push(`${loc}:${k}`);
    }
  }
  assert.deepEqual(missing, [], 'S47 keys missing from the catalogs');
  assert.equal(I18N.CATALOGS.en['transcript.replace.destr'], '🔊 Replace (destructive)');
  assert.equal(I18N.CATALOGS['zh-CN']['transcript.replace.destr'], '🔊 替换（破坏性）');
  assert.notEqual(I18N.CATALOGS['zh-CN']['ovd.confirm.ok'], I18N.CATALOGS.en['ovd.confirm.ok']);
  // the help row is wired into the help dialog
  assert.match(appJs, /t\('help\.row\.transcript3'\), t\('help\.row\.transcript3\.keys'\)/);
  // ?dev=1 automation parity: the destructive entry points are exposed on
  // their own line (the S42 hook line stays byte-identical)
  assert.match(appJs, /trReplaceDestructive, openOvdConfirm, closeOvdConfirm,/);
  assert.match(appJs, /trEstimateAllTimings, trReplaceWithVoice, trRunSearch,/);
  // the CSS block is namespaced .ovd-* and present in the shipped stylesheet
  assert.match(css, /\.ovd-confirm-mode/);
  assert.match(css, /\.ovd-destr/);
});

// =====================================================================
// Sprint 48 (task-86) - COVER-PLANS CAP UX + SAMPLE-RELOAD ERGONOMICS
// (backlog #4+#5). The silent 64-cap gets a visible verdict (count chip +
// disable + explain; overwriting an existing name always stays allowed) and
// the sequential dirty sample reload rides an in-app house modal instead of
// doNew's native dialog (the S41/S47 lesson: native dialogs block under
// automation). Same hermetic static-assert pattern: read the shipped files,
// pin the contracts. Nothing launches Electron.
// =====================================================================

test('S48 item 1: the cap verdict is a pure covers.js helper; the store stays cap-free', () => {
  assert.match(coversJs41, /export function coverPlanSaveVerdict\(planId, existingIds\)/);
  // the store write API keeps the S41 no-op policy - no cap rejection rides
  // there (validate.js trims overlong registries on load; the GUI is the cap
  // surface). store.js must stay free of the cap constant.
  assert.ok(!/COVER_PLAN_LIMIT/.test(storeJs41),
    'store.js stays cap-free (the cap is a GUI + load-time stance)');
  // app.js imports the verdict + the cap constant
  assert.match(appJs, /COVER_PLAN_LIMIT, coverPlanSaveVerdict/);
});

test('S48 item 1: the Cover Studio section surfaces the cap (count chip + disable + explain)', () => {
  const m = appJs.match(/function renderCvPlanSection\(\) \{([\s\S]*?)\n\}/);
  assert.ok(m, 'renderCvPlanSection not found');
  const body = m[1];
  // the live count chip mirrors the cap
  assert.match(body, /t\('covers\.plan\.count', \{ n: ids\.length, max: COVER_PLAN_LIMIT \}\)/);
  // the verdict mirror: every input event + every re-render re-reads it
  assert.match(body, /input\.addEventListener\('input', \(\) => \{ cvPlanNameDraft = input\.value; updateCvPlanSaveState\(\); \}\)/);
  assert.match(body, /cvPlanSection = \{ root, input, list, saveBtn, capHint \}/);
  assert.match(appJs, /function updateCvPlanSaveState\(\) \{/);
  const upd = appJs.match(/function updateCvPlanSaveState\(\) \{([\s\S]*?)\n\}/);
  assert.ok(upd, 'updateCvPlanSaveState not found');
  assert.match(upd[1], /coverPlanSaveVerdict\(cvPlanSection\.input\.value, listCoverPlanIds\(\)\)/);
  assert.match(upd[1], /cvPlanSection\.saveBtn\.disabled = verdict === 'cap'/);
  assert.match(upd[1], /cvPlanSection\.capHint\.classList\.toggle\('hidden', verdict !== 'cap'\)/);
  // the cap explanation element rides the section (role=status, .export-hint ink)
  assert.match(body, /capHint\.className = 'export-hint cv-plan-cap'/);
  assert.match(body, /capHint\.setAttribute\('role', 'status'\)/);
  // the save handler re-checks the verdict BEFORE the write (defense in depth)
  const save = appJs.match(/function saveCvPlanFromUi\(\) \{([\s\S]*?)\n\}/);
  assert.ok(save, 'saveCvPlanFromUi not found');
  assert.match(save[1], /if \(coverPlanSaveVerdict\(name, listCoverPlanIds\(\)\) === 'cap'\)/);
  assert.match(save[1], /toast\(t\('covers\.plan\.cap\.toast'\), 'warn', 5200\)/);
  assert.ok(save[1].indexOf('coverPlanSaveVerdict') < save[1].indexOf('saveCoverPlan(name, cvOpts())'),
    'the cap re-check rides before the store write');
});

test('S48 item 2: the sequential sample reload asks IN-APP - no native dialog on the path', () => {
  const m = appJs.match(/async function loadSampleProject\(\) \{([\s\S]*?)\n\}/);
  assert.ok(m, 'loadSampleProject not found');
  const fn = m[1];
  // the S41/S47 lesson: no native dialog anywhere on the sample path
  assert.ok(!/\bconfirm\s*\(/.test(fn), 'the sample-reload path must not use the native dialog');
  // the S41 guard survives: first statement + coalescing after the await window
  assert.match(fn, /^\s*\n\s*if \(sampleLoadInFlight\) return sampleLoadInFlight;/);
  assert.match(fn, /if \(state\.dirty && !\(await openSampleReloadConfirm\(\)\)\) return;/);
  assert.match(fn, /if \(sampleLoadInFlight\) return sampleLoadInFlight;\s*\n\s*sampleReloadConsent = true;/,
    'the coalescing guard re-runs after the await (the re-entry window)');
  assert.match(fn, /sampleReloadConsent = false; \/\/ belt-and-braces/, 'the one-shot flag clears in finally too');
  // doNew keeps the native dialog for EVERY other caller, gated one-shot
  const dn = appJs.match(/function doNew\(preset = null\) \{([\s\S]*?)\n\}/);
  assert.ok(dn, 'doNew not found');
  assert.match(dn[1], /const viaSample = sampleReloadConsent;/);
  assert.match(dn[1], /sampleReloadConsent = false; \/\/ one-shot/, 'the flag is consumed by every call');
  assert.match(dn[1], /if \(state\.dirty && !viaSample && !confirm\(t\('proj\.unsaved'\)\)\) return false;/);
});

test('S48 item 2: the dialog is a runtime-built house modal (S19-B adoption + Esc + sweep)', () => {
  const b = appJs.match(/function buildSampleConfirmDialog\(\) \{([\s\S]*?)\n\}/);
  assert.ok(b, 'buildSampleConfirmDialog not found');
  assert.match(b[1], /root\.id = 'sample-confirm-modal'/);
  assert.match(b[1], /root\.setAttribute\('role', 'dialog'\);\s*\n\s*root\.setAttribute\('aria-modal', 'true'\);/);
  assert.match(b[1], /cancelBtn\.setAttribute\('data-autofocus', ''\)/, 'cancel takes the opening focus');
  assert.ok(!/\bconfirm\s*\(/.test(b[1]), 'the dialog build never rides the native dialog');
  // built BEFORE wireModalFocus() in boot() - S19-B adoption
  assert.match(appJs, /wireSampleConfirm\(\);/);
  // the wireKeys sweep closes it through the module reference (cancel semantics)
  assert.match(appJs, /if \(sampleConfirmDlg && !sampleConfirmDlg\.root\.classList\.contains\('hidden'\)\) closeSampleConfirm\(\);/);
  // the pending decision coalesces: a second open joins the same promise
  const open = appJs.match(/function openSampleReloadConfirm\(\) \{([\s\S]*?)\n\}/);
  assert.ok(open, 'openSampleReloadConfirm not found');
  assert.match(open[1], /if \(sampleConfirmPromise\) return sampleConfirmPromise;/);
  assert.match(open[1], /t\('sample\.confirm\.title'\)/, 'the catalog is re-read on every open');
  // the dev hook exposes the decision + the verdict for automation parity
  assert.match(appJs, /openSampleReloadConfirm, closeSampleConfirm, coverPlanSaveVerdict,/);
});

test('S48: the new key family resolves in both catalogs (natural zh, not transliteration)', () => {
  const keys = [
    'covers.plan.count', 'covers.plan.cap.hint', 'covers.plan.cap.toast',
    'sample.confirm.title', 'sample.confirm.text', 'sample.confirm.ok',
    'sample.confirm.cancel', 'sample.confirm.close.aria',
    'help.row.coverplans', 'help.row.coverplans.keys',
    'help.row.sample2', 'help.row.sample2.keys'
  ];
  const missing = [];
  for (const k of keys) {
    for (const loc of ['en', 'zh-CN']) {
      const v = I18N.CATALOGS[loc][k];
      if (typeof v !== 'string' || v === '') missing.push(`${loc}:${k}`);
    }
  }
  assert.deepEqual(missing, [], 'S48 keys missing from the catalogs');
  assert.notEqual(I18N.CATALOGS['zh-CN']['sample.confirm.ok'], I18N.CATALOGS.en['sample.confirm.ok']);
  assert.notEqual(I18N.CATALOGS['zh-CN']['covers.plan.cap.hint'], I18N.CATALOGS.en['covers.plan.cap.hint']);
  // the help rows are wired into the help dialog
  assert.match(appJs, /t\('help\.row\.coverplans'\), t\('help\.row\.coverplans\.keys'\)/);
  assert.match(appJs, /t\('help\.row\.sample2'\), t\('help\.row\.sample2\.keys'\)/);
  // the CSS block is namespaced .cv-plan-* / .sample-confirm-* and shipped
  assert.match(css, /\.cv-plan-count/);
  assert.match(css, /\.sample-confirm-box/);
});

/* -------------------------------------------------------------------- S49
   Recent Projects + Project Switcher (task-87, research signal N32: project
   file management / recent projects is everyday NLE pain). The pins below
   mirror the S47/S48 blocks: static contract checks over app.js / index.html
   / style.css / the catalogs. Documented decisions the pins enforce:
   - STATE HOME: the recent list rides the house ui-prefs file (key
     'recentProjects') via readUiPrefs/writeUiPrefs - NOT store.js, NOT the
     session slot (the legacy cap-8 session list is left untouched).
   - SWITCHER PLACEMENT: a 🕘 Recent button in the New/Open/Save toolbar
     group toggling a runtime-built popover (the pacing-popover precedent).
   - UNSAVED-CHANGES GUARD: an IN-APP house modal (the S48 sample-confirm
     pattern) with save & switch / discard & switch / cancel - NO native
     confirm anywhere on the quick-open path. */

test('S49: the recent list rides the house ui-prefs pattern (cap 12, junk-tolerant, dedupe)', () => {
  assert.match(appJs, /const RECENT_PROJECTS_MAX = 12;/, 'the cap is ~12 (task-87 spec)');
  // the write side: the ui-prefs key, dedupe-by-resolved-path, newest first
  const rr = appJs.match(/async function rememberRecentProject\(\) \{([\s\S]*?)\n\}/);
  assert.ok(rr, 'rememberRecentProject not found');
  assert.match(rr[1], /writeUiPrefs\(\{ recentProjects: next \}\)/, 'the list persists through the house ui-prefs pattern');
  assert.match(rr[1], /recentPathKey\(state\.currentFile\)/, 'the current entry dedupes by the resolved-path key');
  assert.match(rr[1], /\.filter\(r => recentPathKey\(r\.path\) !== key\)/);
  assert.match(rr[1], /\.slice\(0, RECENT_PROJECTS_MAX\)/, 'the cap is enforced on write');
  // the resolved-path key: separators unified + case-folded (the renderer has
  // no realpath IPC; documented trade-off)
  const pk = appJs.match(/function recentPathKey\(p\) \{([\s\S]*?)\n\}/);
  assert.ok(pk, 'recentPathKey not found');
  assert.match(pk[1], /replace\(\/\\\\\/g, '\/'\)/);
  assert.match(pk[1], /toLowerCase\(\)/);
  // the read side: junk tolerance (non-array / junk entries / junk stamps)
  const rd = appJs.match(/async function readRecentProjects\(\) \{([\s\S]*?)\n\}/);
  assert.ok(rd, 'readRecentProjects not found');
  assert.match(rd[1], /readUiPrefs\(\)/, 'the list reads through the house ui-prefs pattern');
  assert.match(rd[1], /if \(!Array\.isArray\(raw\)\) return \[\];/, 'a junk/corrupt value degrades to an empty list');
  assert.match(rd[1], /typeof item\.path !== 'string' \|\| !item\.path\.trim\(\)/, 'junk entries are dropped');
  assert.match(rd[1], /Number\.isFinite\(Number\(item\.at\)\) \? Number\(item\.at\) : 0/, 'junk timestamps coerce to 0');
  assert.match(rd[1], /out\.sort\(\(a, b\) => b\.at - a\.at\)/, 'newest-first');
  assert.match(rd[1], /\.slice\(0, RECENT_PROJECTS_MAX\)/, 'the cap is enforced on read too');
  // recording rides rememberProject (the single bookkeeping call site -
  // openProjectPath AND doSave both call it, so open + save are covered)
  const rp = appJs.match(/async function rememberProject\(\) \{([\s\S]*?)\n\}/);
  assert.ok(rp, 'rememberProject not found');
  assert.match(rp[1], /await rememberRecentProject\(\);/);
  // the legacy session slot is untouched (compatibility)
  assert.match(appJs, /window\.api\.sessionSet\(\{ recent \}\)/);
  // NOT a store.js slice: store.js is out of the S49 diff (ui-prefs decision)
  assert.ok(!/recentProjects/.test(read('renderer/js/store.js')), 'the recent list must NOT live in store.js (ui-prefs decision)');
});

test('S49: quick-open - welcome list + toolbar switcher share one flow', () => {
  // the welcome list rides the SAME ui-prefs source (no session read here)
  const rn = appJs.match(/async function renderRecent\(\) \{([\s\S]*?)\n\}/);
  assert.ok(rn, 'renderRecent not found');
  assert.match(rn[1], /await readRecentProjects\(\)/, 'the welcome list reads the S49 list');
  assert.match(rn[1], /void openRecentProject\(item\.path\);/, 'the click rides the shared quick-open flow');
  assert.ok(!/readSession\(\)/.test(rn[1]), 'the welcome list no longer reads the legacy session slot');
  // the toolbar switcher: #btn-recent in the New/Open/Save group (the
  // project-file family) + a runtime-built popover (module ref, not $())
  assert.match(html, /<button id="btn-recent" class="tbtn"/, 'the switcher button ships in index.html');
  assert.match(html, /data-i18n="toolbar\.recent"/);
  assert.match(appJs, /const btn = \$\('btn-recent'\);[\s\S]{0,120}btn\.addEventListener\('click', toggleRecentSwitcher\)/);
  assert.match(appJs, /let recentSwitcher = null;\s*\/\/ runtime-built popover \(module ref, not \$\(\)\)/);
  // the popover shares the list + the click flow
  const os = appJs.match(/async function openRecentSwitcher\(\) \{([\s\S]*?)\n\}/);
  assert.ok(os, 'openRecentSwitcher not found');
  assert.match(os[1], /await readRecentProjects\(\)/);
  assert.match(os[1], /void openRecentProject\(item\.path\)/);
  assert.match(os[1], /t\('recent\.switcher\.empty'\)/, 'the empty state is catalog-driven');
  // Esc + outside-click close (the pacing-popover precedent) + boot wiring
  assert.match(appJs, /if \(recentSwitcher\) closeRecentSwitcher\(\);/, 'the wireKeys sweep closes the popover');
  assert.match(appJs, /wireRecentSwitcher\(\);/, 'boot wires the switcher');
  assert.match(appJs, /wireRecentSwitchGuard\(\);/, 'boot wires the guard dialog');
  // the ?dev=1 hooks
  assert.match(appJs, /getRecentProjects: readRecentProjects, RECENT_PROJECTS_MAX,/);
  assert.match(appJs, /openRecentProject, openRecentSwitchGuard, closeRecentSwitchGuard,/);
});

test('S49: the unsaved-changes guard is an IN-APP house modal - NO native confirm on the switch path', () => {
  // the quick-open entry point: guard first, save via the EXISTING doSave,
  // cancel leaves everything untouched
  const op = appJs.match(/async function openRecentProject\(p\) \{([\s\S]*?)\n\}/);
  assert.ok(op, 'openRecentProject not found');
  assert.match(op[1], /const decision = await openRecentSwitchGuard\(\);/);
  assert.match(op[1], /if \(decision === 'cancel'\) return false;/);
  assert.match(op[1], /if \(decision === 'save' && !\(await doSave\(\)\)\) return false;/,
    'save rides the existing doSave flow; a cancelled/failed save keeps the project in place');
  assert.ok(!/\bconfirm\s*\(/.test(op[1]), 'the quick-open path must not use the native dialog');
  // the dialog: the S48 house-modal pattern (role=dialog + aria-modal, cancel
  // takes the opening focus, Esc via the root keydown + the sweep close)
  const b = appJs.match(/function buildRecentSwitchGuardDialog\(\) \{([\s\S]*?)\n\}/);
  assert.ok(b, 'buildRecentSwitchGuardDialog not found');
  assert.match(b[1], /root\.id = 'recent-switch-modal'/);
  assert.match(b[1], /root\.setAttribute\('role', 'dialog'\);\s*\n\s*root\.setAttribute\('aria-modal', 'true'\);/);
  assert.match(b[1], /cancelBtn\.setAttribute\('data-autofocus', ''\)/, 'cancel takes the opening focus');
  assert.match(b[1], /recent-switch-save/);
  assert.match(b[1], /recent-switch-discard/);
  assert.match(b[1], /recent-switch-cancel/);
  assert.ok(!/\bconfirm\s*\(/.test(b[1]), 'the dialog build never rides the native dialog');
  // the open: coalesced (a pending decision is joined, never stacked), the
  // catalog re-read on every open, three decisions
  const og = appJs.match(/function openRecentSwitchGuard\(\) \{([\s\S]*?)\n\}/);
  assert.ok(og, 'openRecentSwitchGuard not found');
  assert.match(og[1], /if \(recentSwitchPromise\) return recentSwitchPromise;/);
  assert.match(og[1], /if \(!recentSwitchDlg\) return Promise\.resolve\('cancel'\);/, 'dialog unavailable: refuse safely');
  assert.match(og[1], /t\('recent\.guard\.title'\)/, 'the catalog is re-read on every open');
  assert.match(og[1], /recentSwitchSettle = \(decision\) => \{/);
  assert.match(appJs, /recentSwitchSettle\('save'\)/);
  assert.match(appJs, /recentSwitchSettle\('discard'\)/);
  // the wireKeys sweep closes it through the module reference (cancel semantics)
  assert.match(appJs, /if \(recentSwitchDlg && !recentSwitchDlg\.root\.classList\.contains\('hidden'\)\) closeRecentSwitchGuard\(\);/);
  // the welcome-list click handler no longer rides the native confirm
  const rn = appJs.match(/async function renderRecent\(\) \{([\s\S]*?)\n\}/);
  assert.ok(!/\bconfirm\s*\(/.test(rn[1]), 'the welcome recent-item handler must not use the native dialog');
  // built BEFORE wireModalFocus() in boot() - S19-B adoption (build order)
  const bootIdx = appJs.indexOf('wireRecentSwitchGuard();');
  const focusIdx = appJs.indexOf('wireModalFocus(); // S19-B');
  assert.ok(bootIdx > 0 && focusIdx > bootIdx, 'the guard dialog must be built before wireModalFocus() in boot()');
  // the CSS block is namespaced and shipped
  assert.match(css, /\.recent-switcher \{/);
  assert.match(css, /\.recent-guard-box/);
});

test('S49: the new key family resolves in both catalogs (natural zh, not transliteration)', () => {
  const keys = [
    'toolbar.recent', 'toolbar.recent.title', 'toolbar.recent.aria',
    'recent.switcher.title', 'recent.switcher.close.aria', 'recent.switcher.empty',
    'recent.switcher.browse',
    'recent.guard.title', 'recent.guard.text', 'recent.guard.save',
    'recent.guard.discard', 'recent.guard.cancel', 'recent.guard.close.aria',
    'help.row.recent', 'help.row.recent.keys'
  ];
  const missing = [];
  for (const k of keys) {
    for (const loc of ['en', 'zh-CN']) {
      const v = I18N.CATALOGS[loc][k];
      if (typeof v !== 'string' || v === '') missing.push(`${loc}:${k}`);
    }
  }
  assert.deepEqual(missing, [], 'S49 keys missing from the catalogs');
  assert.notEqual(I18N.CATALOGS['zh-CN']['recent.guard.save'], I18N.CATALOGS.en['recent.guard.save']);
  assert.notEqual(I18N.CATALOGS['zh-CN']['toolbar.recent'], I18N.CATALOGS.en['toolbar.recent']);
  // the help row is wired into the projects group of the help dialog
  assert.match(appJs, /t\('help\.row\.recent'\), t\('help\.row\.recent\.keys'\)/);
  // the guard copy is product Chinese, not transliteration
  assert.equal(I18N.CATALOGS['zh-CN']['recent.guard.save'], '💾 保存并切换');
  assert.equal(I18N.CATALOGS['zh-CN']['recent.guard.discard'], '🗑 放弃并切换');
});

/* -------------------------------------------------------------------- S50
   Media-Bin Organization Polish (task-88, research signal N32: bins/folder
   organization is everyday media-management pain). CHOSEN IMPROVEMENT: the
   color-coded collapsible media-bin groups (by kind / tag) with count badges
   - the pure grouping decision lives in mediaorg.js groupMedia() (pinned in
   tests/mediaorg.test.mjs), the GUI in app.js. WATCH-FOLDER AUTO-IMPORT was
   considered and DEFERRED (it needs new main-process fs.watch IPC + preload
   surface - a different risk class than this renderer-only polish). Static
   contract checks over app.js / index.html / style.css / the catalogs, the
   S47-S49 pattern. Nothing launches Electron. */

test('S50: the Group picker ships in index.html and is wired in app.js', () => {
  assert.ok(htmlIds.has('media-group-bar'), '#media-group-bar must exist in index.html');
  assert.ok(htmlIds.has('media-group-mode'), '#media-group-mode must exist in index.html');
  // the three options carry the pinned mode values + catalog labels
  assert.match(html, /<option value="none" data-i18n="media\.group\.mode\.none"/);
  assert.match(html, /<option value="kind" data-i18n="media\.group\.mode\.kind"/);
  assert.match(html, /<option value="tag" data-i18n="media\.group\.mode\.tag"/);
  // the picker row sits between the media toolbar and the bulk bar
  assert.match(html, /id="media-group-bar"[\s\S]*?id="media-bulk-bar"/);
  // app.js validates the select value against the pinned enum
  assert.match(appJs, /mediaGroupMode = MEDIA_GROUP_MODES\.includes\(v\) \? v : 'none';/);
  // boot restores the preference BEFORE the first bin render (the initial
  // paint already honours the saved mode + collapsed groups)
  assert.match(appJs, /try \{ await loadMediaGroupPrefs\(\); \} catch \(e\) \{ \/\* defaults: Off \*\/ \}/);
  const bootM = appJs.match(/try \{ await loadMediaGroupPrefs\(\); \} catch/);
  const renderM = appJs.match(/renderMediaBin\(\);\s*\n\s*renderStudio\(\);\s*\n\s*renderSubs\(\);/);
  assert.ok(bootM && renderM && renderM.index > bootM.index,
    'loadMediaGroupPrefs must run before the first renderMediaBin()');
});

test('S50: renderMediaBin folds the bin through groupMedia sections (one shared item path)', () => {
  // the engine import rides the S18B mediaorg block
  assert.match(appJs, /groupMedia, MEDIA_GROUP_MODES[\s\S]*?\} from '\.\/mediaorg\.js';/);
  // the sections helper + the header renderer exist
  assert.match(appJs, /function mediaGroupSections\(media\) \{/);
  assert.match(appJs, /function renderMediaGroupHead\(sec\) \{/);
  // the bin loop is section-driven ('none' = one header-less flat section)
  assert.match(appJs, /for \(const sec of mediaGroupSections\(media\)\) \{/);
  assert.match(appJs, /if \(sec\.key !== null\) \{\s*\n\s*list\.appendChild\(renderMediaGroupHead\(sec\)\);\s*\n\s*if \(mediaGroupCollapsed\.has\(sec\.key\)\) continue;/);
  // the header is a real button (S19-B keyboard-operable house style) with
  // aria-expanded, the color chip and the count badge
  assert.match(appJs, /btn\.setAttribute\('aria-expanded', String\(!collapsed\)\)/);
  assert.match(appJs, /chip\.className = 'media-group-chip'/);
  assert.match(appJs, /count\.className = 'media-group-count'/);
  // labels: kind mode reads the catalog keys, tag mode reads "#tag", the ''
  // bucket reads Untagged/Other
  assert.match(appJs, /key === '' \? t\('media\.group\.untagged'\) : '#' \+ key/);
  assert.match(appJs, /key === '' \? t\('media\.group\.kind\.other'\) : key/);
});

test('S50: grouping state rides the house ui-prefs pattern (never the .ncproj, never store.js)', () => {
  const ld = appJs.match(/async function loadMediaGroupPrefs\(\) \{([\s\S]*?)\n\}/);
  assert.ok(ld, 'loadMediaGroupPrefs not found');
  assert.match(ld[1], /readUiPrefs\(\)/, 'the mode + collapsed keys read through the house ui-prefs pattern');
  assert.match(ld[1], /MEDIA_GROUP_MODES\.includes\(mode\) \? mode : 'none'/, 'junk modes degrade to Off');
  const pe = appJs.match(/function persistMediaGroupPrefs\(\) \{([\s\S]*?)\n\}/);
  assert.ok(pe, 'persistMediaGroupPrefs not found');
  assert.match(pe[1], /writeUiPrefs\(\{ mediaGroupMode, mediaGroupCollapsed: \[\.\.\.mediaGroupCollapsed\] \}\)/);
  // the collapse toggle persists + re-renders (the only mutation path)
  assert.match(appJs, /persistMediaGroupPrefs\(\);\s*\n\s*renderMediaBin\(\);/);
  // the mode setter validates too (?dev=1 parity path)
  const sm = appJs.match(/function setMediaGroupMode\(mode\) \{([\s\S]*?)\n\}/);
  assert.ok(sm, 'setMediaGroupMode not found');
  assert.match(sm[1], /MEDIA_GROUP_MODES\.includes\(mode\) \? mode : 'none'/);
  // NOT a store.js slice (the S18-B album precedent: UI state stays out of
  // the project file)
  assert.ok(!/mediaGroup/.test(read('renderer/js/store.js')), 'grouping state must NOT live in store.js (ui-prefs decision)');
});

test('S50: the new key family resolves in both catalogs (natural zh) + help row + dev hooks + CSS', () => {
  const keys = [
    'media.group.aria', 'media.group.label', 'media.group.mode.aria',
    'media.group.mode.none', 'media.group.mode.kind', 'media.group.mode.tag',
    'media.group.kind.video', 'media.group.kind.image', 'media.group.kind.audio',
    'media.group.kind.other', 'media.group.untagged', 'media.group.toggle.title',
    'help.row.mediagroup', 'help.row.mediagroup.keys'
  ];
  const missing = [];
  for (const k of keys) {
    for (const loc of ['en', 'zh-CN']) {
      const v = I18N.CATALOGS[loc][k];
      if (typeof v !== 'string' || v === '') missing.push(`${loc}:${k}`);
    }
  }
  assert.deepEqual(missing, [], 'S50 keys missing from the catalogs');
  assert.notEqual(I18N.CATALOGS['zh-CN']['media.group.mode.kind'], I18N.CATALOGS.en['media.group.mode.kind']);
  assert.notEqual(I18N.CATALOGS['zh-CN']['help.row.mediagroup'], I18N.CATALOGS.en['help.row.mediagroup']);
  // product Chinese, not transliteration (the house 素材 term for media)
  assert.equal(I18N.CATALOGS['zh-CN']['media.group.untagged'], '未加标签');
  assert.equal(I18N.CATALOGS['zh-CN']['media.group.mode.tag'], '按标签');
  assert.ok(I18N.CATALOGS['zh-CN']['help.row.mediagroup'].includes('素材'));
  // the help row is wired into the creator group of the help dialog
  assert.match(appJs, /t\('help\.row\.mediagroup'\), t\('help\.row\.mediagroup\.keys'\)/);
  // ?dev=1 automation parity: the mode setter + the session inspection
  assert.match(appJs, /setMediaGroupMode, getMediaGroupSession: \(\) => \(\{ mode: mediaGroupMode, collapsed: \[\.\.\.mediaGroupCollapsed\] \}\),/);
  // the CSS block is namespaced .media-group-* and shipped
  assert.match(css, /\.media-group-toggle/);
  assert.match(css, /\.media-group-chip/);
  assert.match(css, /\.media-group-count/);
});

/* -------------------------------------------------------------------- S51
   Status-chip AA pin (task-89, pays down the S46 follow-up ticket #1).
   Audit measured the hardcoded status-chip inks UNDER AA on their pastel
   grounds: ok #2E7D6B on mint-100 = 4.32, warn #9A6B00 on butter-100 = 4.27,
   fail #C0392B on #FFE3E3 = 4.49 (app.js HEALTH_CHIP_STYLE + the #9A6B00
   warning line, mirrored by the style.css .org-chip.kw / .dk-* selectors;
   the warn ink also rode 4.26 on the blush-50 health-detail rows). S51
   TOKENIZED + darkened LIGHTNESS-only, hue-locked (the S46 stance):
   --nc-status-ok #2B7665 (H 166.3), --nc-status-warn #906400 (H 41.7),
   --nc-status-fail #B9372A (H 5.6) -> 4.75 / 4.77 / 4.76 on their declared
   grounds, and every one clears 4.5 on the blush-50 detail rows + white too.
   The same pastel status-chip family measured under AA as well: the
   multicam confidence chips #1FA98A/#B7791F = 2.60/3.31 and the amber warn
   texts #B7791F = 3.64 (white .mc-drift) / 3.31 (#FDF3E3 .fm-badge.estimated)
   - darkened to #167761 (H 166.5, the status-ok family) + #946219
   (H 35.5-35.6): one hue-locked amber for the family clears every ground
   (white 5.22, #FDF3E3 4.75, butter-100 4.75, blush-50 4.74). These pins
   recompute the ratios from the shipped CSS + app.js (the S43/S46 pattern)
   so a future color edit cannot silently regress it. */
test('S51: contrast - status-chip inks hold WCAG AA on every real ground', () => {
  const lum = (r, g, b) => {
    const f = (c) => { c /= 255; return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4); };
    return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
  };
  const ratio = (fg, bg) => {
    const a = Math.max(lum(...fg), lum(...bg)), b = Math.min(lum(...fg), lum(...bg));
    return (a + 0.05) / (b + 0.05);
  };
  const hex6 = (h) => {
    const s = h.trim();
    const x = s.length === 4 ? '#' + s[1] + s[1] + s[2] + s[2] + s[3] + s[3] : s;
    return [parseInt(x.slice(1, 3), 16), parseInt(x.slice(3, 5), 16), parseInt(x.slice(5, 7), 16)];
  };
  // var() resolution through the :root token chain (S43/S46 pattern - the
  // first definition in file order wins = the default theme)
  const resolve = (v) => {
    const varM = v.match(/^var\((--[\w-]+)\)$/);
    if (!varM) return v.trim();
    const m = css.match(new RegExp('--' + varM[1].slice(2) + ':\\s*([^;]+);'));
    assert.ok(m, `token ${varM[1]} must be defined in :root`);
    return resolve(m[1]);
  };
  const ruleOf = (sel) => {
    const rule = css.match(new RegExp(sel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*\\{([^}]*)\\}'));
    assert.ok(rule, `${sel} rule missing from style.css`);
    return rule[1];
  };
  const colorOf = (sel) => {
    const m = ruleOf(sel).match(/color:\s*([^;]+);/);
    assert.ok(m, `${sel} must declare a color`);
    return hex6(resolve(m[1]));
  };
  const bgHexOf = (sel) => {
    const m = ruleOf(sel).match(/background:\s*([^;]+);/);
    assert.ok(m, `${sel} must declare a background`);
    return hex6(resolve(m[1]));
  };
  const hueOf = ([r, g, b]) => {
    r /= 255; g /= 255; b /= 255;
    const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn;
    let h = 0;
    if (d) { if (mx === r) h = 60 * (((g - b) / d) % 6); else if (mx === g) h = 60 * ((b - r) / d + 2); else h = 60 * ((r - g) / d + 4); }
    if (h < 0) h += 360;
    return h;
  };

  // ---- 1. token level: the three status inks on their declared grounds ----
  const MINT = bgHexOf('.org-chip.kw');           // var(--mint-100) resolved
  const BUTTER = bgHexOf('.dk-chip.orphan');      // var(--butter-100) resolved
  const FAILBG = bgHexOf('.dk-chip.missing');     // the literal #FFE3E3
  const BLUSH = hex6(resolve('var(--blush-50)')); // the health-detail rows
  const WHITE = hex6(resolve('var(--nc-surface)'));
  const tokenPairs = [
    ['--nc-status-ok', MINT], ['--nc-status-warn', BUTTER], ['--nc-status-fail', FAILBG]
  ];
  for (const [tok, bg] of tokenPairs) {
    const r = ratio(hex6(resolve('var(' + tok + ')')), bg);
    assert.ok(r >= 4.5, `${tok} vs its declared ground = ${r.toFixed(2)} < 4.5 (WCAG AA)`);
  }
  // every status ink also clears AA on the surfaces it RIDES beyond its chip:
  // the blush-50 health-detail rows (warn/fail detail ink) + white (.dk-c-used)
  for (const tok of ['--nc-status-ok', '--nc-status-warn', '--nc-status-fail']) {
    const fg = hex6(resolve('var(' + tok + ')'));
    assert.ok(ratio(fg, BLUSH) >= 4.5, `${tok} vs blush-50 detail rows = ${ratio(fg, BLUSH).toFixed(2)} < 4.5`);
    assert.ok(ratio(fg, WHITE) >= 4.5, `${tok} vs white = ${ratio(fg, WHITE).toFixed(2)} < 4.5`);
  }

  // ---- 2. selector pins: the chip + row selectors ride the tokens ----
  for (const sel of ['.org-chip.kw', '.dk-chip.orphan', '.dk-chip.missing']) {
    const r = ratio(colorOf(sel), bgHexOf(sel));
    assert.ok(r >= 4.5, `${sel} ink vs declared bg = ${r.toFixed(2)} < 4.5 (WCAG AA)`);
  }
  // cross-rule pairings (S46 pattern): the bold numbers live on the child
  // rule, the pill background on the container rule
  const dkOrphanBg = bgHexOf('.dk-total.orphan');
  const rOrphanB = ratio(colorOf('.dk-total.orphan b'), dkOrphanBg);
  assert.ok(rOrphanB >= 4.5, `.dk-total.orphan b vs pill bg = ${rOrphanB.toFixed(2)} < 4.5 (WCAG AA)`);
  const dkMissingBg = bgHexOf('.dk-total.missing');
  const rMissingB = ratio(colorOf('.dk-total.missing b'), dkMissingBg);
  assert.ok(rMissingB >= 4.5, `.dk-total.missing b vs pill bg = ${rMissingB.toFixed(2)} < 4.5 (WCAG AA)`);
  // .dk-c-used rides the .dk-row blush-50 default (worst variant; the white
  // hover is covered by the token-level white check above)
  const rUsed = ratio(colorOf('.dk-c-used'), bgHexOf('.dk-row'));
  assert.ok(rUsed >= 4.5, `.dk-c-used ink on .dk-row = ${rUsed.toFixed(2)} < 4.5 (WCAG AA)`);

  // ---- 3. app.js pins: the health chips ride the tokens, no stale inks ----
  // HEALTH_CHIP_STYLE: each status rides its --nc-status-* token
  assert.match(appJs, /ok: \{ color: 'var\(--nc-status-ok\)', background: 'var\(--mint-100\)' \}/);
  assert.match(appJs, /warn: \{ color: 'var\(--nc-status-warn\)', background: 'var\(--butter-100\)' \}/);
  assert.match(appJs, /fail: \{ color: 'var\(--nc-status-fail\)', background: '#FFE3E3' \}/);
  // the fail ground stays the SAME literal in app.js and the CSS selectors
  // (the pin above resolves the CSS side; this keeps the two in sync)
  assert.equal(FAILBG[0] === 0xFF && FAILBG[1] === 0xE3 && FAILBG[2] === 0xE3, true,
    'the .dk-chip.missing ground must stay the literal #FFE3E3 app.js mirrors');
  // the warnings line rides the warn token too (was the hardcoded #9A6B00)
  assert.match(appJs, /line\.style\.color = 'var\(--nc-status-warn\)';/);
  // the health-detail ink rides HEALTH_CHIP_STYLE[status].color on the
  // blush-50 HEALTH_ROW_STYLE row - tokenized inks clear it (check 1 above);
  // the stale inks must not survive as LIVE values anywhere in either file
  const staleRe = /color:\s*'#(?:2E7D6B|9A6B00|C0392B)'/i;
  assert.ok(!staleRe.test(appJs), 'app.js must not carry a live stale status-chip ink');
  assert.ok(!/color:\s*#(?:2E7D6B|9A6B00|C0392B|1FA98A|B7791F)/i.test(css),
    'style.css must not carry a live pre-S51 status-chip / amber ink');

  // ---- 4. the amber family: one hue-locked ink clears every ground ----
  const amberHex = '#946219';
  const amber = hex6(amberHex);
  assert.equal(css.includes('color: ' + amberHex), true, 'the house amber #946219 must ship');
  const amberSurfaces = [
    ['white (.mc-drift)', WHITE],
    ['#FDF3E3 (.fm-badge.estimated)', hex6('#FDF3E3')],
    ['butter-100 (.mc-conf.warn)', BUTTER],
    ['blush-50 (worst-case row)', BLUSH]
  ];
  for (const [sname, bg] of amberSurfaces) {
    const r = ratio(amber, bg);
    assert.ok(r >= 4.5, `house amber ${amberHex} vs ${sname} = ${r.toFixed(2)} < 4.5 (WCAG AA)`);
  }
  // the selector pins: mc-conf.warn + mc-drift-warn + fm-badge.estimated
  assert.deepEqual(colorOf('.mc-conf.warn'), amber, '.mc-conf.warn must ride the house amber');
  assert.deepEqual(colorOf('.fm-badge.estimated'), amber, '.fm-badge.estimated must ride the house amber');
  assert.ok(ratio(colorOf('.mc-drift-warn'), WHITE) >= 4.5, '.mc-drift-warn vs white (the .mc-drift surface) must hold AA');
  // the ok-side confidence chip (same family as --nc-status-ok, H 166.5)
  const mcOk = colorOf('.mc-conf.ok');
  assert.ok(ratio(mcOk, MINT) >= 4.5, `.mc-conf.ok vs mint-100 = ${ratio(mcOk, MINT).toFixed(2)} < 4.5 (WCAG AA)`);

  // ---- 5. hue-family locks (the S45/S46 stance: lightness moves, hues don't) ----
  const hueLocks = [
    ['--nc-status-ok', 166.3], ['--nc-status-warn', 41.7], ['--nc-status-fail', 5.6]
  ];
  for (const [tok, want] of hueLocks) {
    const got = hueOf(hex6(resolve('var(' + tok + ')')));
    assert.ok(Math.abs(got - want) <= 3, `${tok} hue drifted to ${got.toFixed(1)}deg (was ${want}) - S51 adjusted LIGHTNESS only`);
  }
  assert.ok(Math.abs(hueOf(mcOk) - 166.5) <= 3, '.mc-conf.ok must keep the status-ok family hue (166.5)');
  assert.ok(Math.abs(hueOf(amber) - 35.5) <= 3, `the house amber hue drifted to ${hueOf(amber).toFixed(1)}deg (was 35.5)`);
});

/* S51 (task-89 item 7) - queue-restart re-verification found a pre-existing
   (S35 da1a65b) persist-side gap: persistableQueueJobs wrote the LIVE queue
   only, so a clean app close (beforeunload) with an unacted Interrupted list
   overwrote the prefs file with [] - the jobs were lost on the next launch
   (the restore half re-verified clean post-phase-5: the seeded list renders,
   Requeue/Discard are the only paths back). The fix merges the unacted
   interruptedJobs into the snapshot; the dock-close dismiss (clear THEN
   persist) stays a real dismiss. These pins lock the merge + the dismiss
   ordering. The full cycle was live-verified over CDP (seed -> restore ->
   clean close -> file retains -> restart -> rows back -> requeue). */
test('S51: queue restart - the unacted interrupted list rides the snapshot; the dock-close dismiss stays real', () => {
  // the merge: interruptedJobs ride persistableQueueJobs (shape-checked like
  // the live-queue entries: non-empty path + object settings)
  const pq = appJs.match(/function persistableQueueJobs\(\) \{([\s\S]*?)\n\}/);
  assert.ok(pq, 'persistableQueueJobs not found');
  assert.match(pq[1], /for \(const j of getExportQueue\(\)\) \{/, 'the live-queue half stands');
  assert.match(pq[1], /for \(const j of interruptedJobs\) \{/, 'the S51 merge: the unacted interrupted list rides the snapshot');
  assert.match(pq[1], /if \(!j \|\| typeof j\.path !== 'string' \|\| !j\.path\) continue;/, 'interrupted entries are shape-checked');
  assert.match(pq[1], /if \(!j\.settings \|\| typeof j\.settings !== 'object'\) continue;/, 'settings required (the enqueueExports contract)');
  // the dock-close dismiss: interruptedJobs = [] BEFORE the persist (a real
  // dismiss - the cleared list is what gets written)
  const eqClose = appJs.match(/\$\('eq-close'\)\.addEventListener\('click', \(\) => \{([\s\S]*?)\n  \}\);/);
  assert.ok(eqClose, 'the eq-close handler not found');
  assert.match(eqClose[1], /interruptedJobs = \[\];\s*\n\s*void persistQueueSnapshot\(\);/, 'the dock close must clear BEFORE persisting (the S51 dismiss stance)');
  // the beforeunload persist still rides the same snapshot function
  assert.match(appJs, /window\.addEventListener\('beforeunload', \(\) => \{ autosaveTick\(\); persistQueueSnapshot\(\); \}\);/);
  // the S35 contract stands: only queued/rendering live jobs persist
  assert.match(appJs, /\(j\.status !== 'queued' && j\.status !== 'rendering'\)/);
});

/* =====================================================================
   Sprint 53B (task-96) - Render Queue v2 GUI: priority controls +
   dependency links + cycle-error + restart persistence in the queue dock.
   Same hermetic static-assert pattern as the blocks above (read the shipped
   files, assert the wiring contract; nothing launches Electron). The pure
   engine itself (queueModel.js) is pinned in tests/queueModel.test.mjs.
   ===================================================================== */
const i18nJs = read('renderer/js/i18n.js');
const readmeMd = read('README.md');

test('S53-B: the queue dock wires the S53-A engine (priority + dependency imports)', () => {
  // app.js imports the pure engine surface it wires (queueModel stays READ-ONLY)
  assert.match(appJs, /import \{[\s\S]*?QUEUE_PRIORITIES, normalizePriority, orderJobs, resolveDependencies, blockedBy[\s\S]*?\} from '\.\/queueModel\.js';/,
    'the v2 engine import must stand');
  // display order = orderJobs; execution = resolveDependencies; hints = blockedBy
  assert.match(appJs, /orderJobs\(\[/, 'orderJobs drives the display order');
  assert.match(appJs, /resolveDependencies\(view\)/, 'resolveDependencies drives execution');
  assert.match(appJs, /blockedBy\(job, settled\)/, 'blockedBy drives the waiting-on hint');
});

test('S53-B: per-job priority control on every queue row', () => {
  // the row builder exists and renders a priority select over the frozen tiers
  assert.match(appJs, /function buildQueueRowControls\(job\) \{/, 'the row-control builder exists');
  assert.match(appJs, /for \(const p of QUEUE_PRIORITIES\) \{/, 'the select rides QUEUE_PRIORITIES');
  assert.match(appJs, /prio\.className = 'eq-prio'/, 'the select carries .eq-prio');
  assert.match(appJs, /prio\.addEventListener\('change', \(\) => editQueueJobMeta\(job\.id, \{ priority: prio\.value \}\)\);/,
    'changing the select edits the job meta');
  // every row (held + live) gets the controls
  assert.match(appJs, /row\.appendChild\(buildQueueRowControls\(job\)\);/, 'controls render on EVERY row');
  // the edit entry point normalises priority through the engine
  assert.match(appJs, /function editQueueJobMeta\(id, patch\) \{/, 'the meta-edit entry point exists');
  assert.match(appJs, /pending\.priority = normalizePriority\(patch\.priority\)/, 'priority normalises via the engine');
  // css: the control + the held row state are styled
  assert.match(css, /\.eq-prio, \.eq-dep-pick \{/, 'the priority select is styled');
  assert.match(css, /\.eq-row\.held \{/, 'the held row state is styled');
});

test('S53-B: dependency control - "depends on…" picker, chips, waiting-on hint', () => {
  // the picker lists every OTHER pool/live-active job id
  assert.match(appJs, /schedPending\.filter\(p => p\.id !== job\.id\)/, 'the picker offers the other pool jobs');
  assert.match(appJs, /ph\.textContent = t\('queue\.dep\.add'\);/, 'the picker placeholder is "depends on…"');
  // chips render per dep with a remove ✕; picking adds the edge
  assert.match(appJs, /chip\.className = 'eq-dep-chip'/, 'dependency chips render');
  assert.match(appJs, /editQueueJobMeta\(job\.id, \{ dependsOn: deps\.filter\(d => d !== depId\) \}\)/, 'the chip ✕ removes the edge');
  assert.match(appJs, /editQueueJobMeta\(job\.id, \{ dependsOn: \[\.\.\.deps, pick\.value\] \}\)/, 'the picker adds the edge');
  // self-dependency is dropped at the UI (an instant 1-node cycle)
  assert.match(appJs, /\.filter\(d => typeof d === 'string' && d\.trim\(\) && d\.trim\(\) !== id\)/, 'self-deps are dropped at the UI');
  // the waiting-on hint rides blockedBy over settled ids
  assert.match(appJs, /function queueWaitingIds\(job\) \{/, 'the waiting-hint helper exists');
  assert.match(appJs, /w\.className = 'eq-waiting'/, 'the waiting hint renders');
  assert.match(appJs, /t\('queue\.waiting', \{ dep: queueJobLabel\(waiting\[0\]\) \}\)/, 'the single-dep hint names the dep');
});

test('S53-B: the runner respects priority + dependencies and refuses cycles (runs NOTHING)', () => {
  // the funnel: every app-side enqueue rides the scheduler pool
  assert.match(appJs, /function enqueueQueueJobs\(specs\) \{/, 'the v2 enqueue funnel exists');
  assert.match(appJs, /id: 'eqs-' \+ \(\+\+schedSeq\)/, 'pool ids are eqs-N');
  // the serial gate: a head is handed only while the exporter is clear
  assert.match(appJs, /function schedPump\(\) \{/, 'the app-side runner exists');
  assert.match(appJs, /if \(live\.some\(j => j\.status === 'queued' \|\| j\.status === 'rendering'\)\) return; \/\/ serial: one job in flight/,
    'the hand-off waits for the serial gate');
  // CYCLE CONTRACT: ok:false hands NOTHING over until an edge is fixed
  assert.match(appJs, /function schedPump\(\) \{[\s\S]*?if \(queueCycle\) return;/, 'a live cycle refusal blocks the pump');
  assert.match(appJs, /if \(!res\.ok\) \{ setQueueCycleError\(res\); return; \}/, 'ok:false shows the error and runs nothing');
  assert.match(appJs, /function setQueueCycleError\(res\) \{/, 'the cycle-error setter exists');
  assert.match(appJs, /banner\.textContent = t\('queue\.cycle\.error', \{ cycle: \(res\.cycle \|\| \[\]\)\.join\(' → '\) \}\) \+ ' ' \+ t\('queue\.cycle\.fix'\);/,
    'the banner names the cycle path + the fix');
  // an edited edge that fixes the cycle resumes the queue
  assert.match(appJs, /function rescheduleQueue\(\) \{[\s\S]*?clearQueueCycleError\(\);/, 'a fixed cycle clears the refusal');
  // the dock carries the banner element (role="alert" for screen readers)
  const cyc = html.match(/<div id="eq-cycle-error"([^>]*)>/);
  assert.ok(cyc, '#eq-cycle-error must exist in the dock');
  assert.match(cyc[1], /role="alert"/, 'the cycle banner announces');
  assert.match(css, /\.eq-cycle-error \{/, 'the cycle banner is styled');
});

test('S53-B: restart persistence carries priority + dependsOn (old snapshots migrate to defaults)', () => {
  // the snapshot writer rides the pool + the v2 meta
  const pq = appJs.match(/function persistableQueueJobs\(\) \{([\s\S]*?)\n\}/);
  assert.ok(pq, 'persistableQueueJobs not found');
  assert.match(pq[1], /for \(const p of schedPending\) \{/, 'the scheduler pool rides the snapshot');
  assert.match(pq[1], /priority: normalizePriority\(j\.priority\)/, 'priority rides every pending entry');
  assert.match(pq[1], /Array\.isArray\(j\.dependsOn\)/, 'dependsOn rides every pending entry');
  // the restore normaliser migrates: missing/junk fields degrade to the engine defaults
  const np = appJs.match(/function normalizePersistedQueue\(list\) \{([\s\S]*?)\n\}/);
  assert.ok(np, 'normalizePersistedQueue not found');
  assert.match(np[1], /priority: normalizePriority\(j\.priority\), \/\/ migration: missing\/junk -> 'normal'/, 'old snapshots load priority = normal');
  assert.match(np[1], /dependsOn: Array\.isArray\(j\.dependsOn\)[\s\S]*?: \[\]/, 'old snapshots load dependsOn = []');
  // the migration is documented in the code
  assert.match(appJs, /S53-B MIGRATION \(documented\)/, 'the migration note stands');
  // Requeue rides the funnel so the restored meta re-enters the scheduler
  assert.match(appJs, /priority: job\.priority, dependsOn: job\.dependsOn/, 'Requeue carries the v2 meta');
});

test('S53-B: i18n - the v2 keys resolve in BOTH catalogs + help row + README bullet', () => {
  const keys = [
    'queue.prio.title', 'queue.prio.aria', 'queue.prio.high', 'queue.prio.normal', 'queue.prio.low',
    'queue.dep.title', 'queue.dep.aria', 'queue.dep.add', 'queue.dep.remove.title', 'queue.dep.remove.aria',
    'queue.dep.restore.count', 'queue.state.held', 'queue.waiting', 'queue.waiting.multi', 'queue.waiting.title',
    'queue.cycle.error', 'queue.cycle.fix', 'queue.cancel.held.aria', 'queue.cancel.held.title',
    'queue.committed.title', 'help.row.queuev2', 'help.row.queuev2.keys'
  ];
  for (const k of keys) {
    // each key appears in both the en and the zh-CN catalog blocks
    const hits = [...i18nJs.matchAll(new RegExp(`'${k.replace(/\./g, '\\.')}':`, 'g'))];
    assert.ok(hits.length >= 2, `${k} must appear in BOTH catalogs (found ${hits.length})`);
  }
  // the zh side is natural product Chinese, not a copy of the English
  assert.match(i18nJs, /'queue\.state\.held': '等待中'/);
  assert.match(i18nJs, /'queue\.cycle\.error': '依赖成环 — 队列不会启动任何任务：\{cycle\}'/);
  assert.notEqual(i18nJs.match(/'queue\.prio\.high': '([^']+)'/g)[1], "'queue.prio.high': 'High'");
  // the help modal grows the v2 row
  assert.match(appJs, /\[t\('help\.row\.queuev2'\), t\('help\.row\.queuev2\.keys'\)\]/, 'the help row is wired');
  // the README documents the feature
  assert.match(readmeMd, /Render queue v2 — priorities & dependencies \(S53-B\)/, 'the README bullet stands');
});

test('S53-B: ?dev=1 hooks expose the scheduler session for automation parity', () => {
  // the hooks live inside the __novacut block (the devParam gate above it)
  const dev = appJs.match(/window\.__novacut = \{([\s\S]*?)\n    \};/);
  assert.ok(dev, 'the __novacut block not found');
  assert.match(dev[1], /enqueueQueueJobs, cancelHeldJob, editQueueJobMeta,/, 'the funnel + cancel + meta-edit hooks ride');
  assert.match(dev[1], /getQueueSession: \(\) => \(\{/, 'the session-state hook rides');
  assert.match(dev[1], /getQueueOrder: \(\) => schedResolve\(\)\.order\.map\(j => j\.id\)/, 'the resolver verdict hook rides');
  // the raw pre-v2 exports stay as the documented escape hatch
  assert.match(dev[1], /enqueueExports, getExportQueue, cancelExportJob, cancelAllExports, clearFinishedExports,/,
    'the raw exporter hooks stay');
});

// ---------- Sprint 54B (task-97): Macro recorder GUI ----------
// Pins for the S54-B surface on top of the S54-A engine (macro.js stays
// READ-ONLY): the Studio macro card, wrapper routing of the user editing
// actions, literal + batch replay with toast-surfaced refusals, the ui-prefs
// library, i18n + help row + README bullet and the ?dev=1 hooks.

test('S54-B: the macro card rides the Studio panel with record/stop controls', () => {
  // the fixed containers exist (the rows are runtime-built, the S40-B precedent)
  for (const id of ['macro-card', 'macro-record', 'macro-stop', 'macro-state', 'macro-list', 'macro-empty']) {
    assert.ok(htmlIds.has(id), `#${id} must exist in index.html`);
  }
  // SURFACE DECISION (documented): the card sits inside #project-view (the
  // Studio panel), between the pacing card and the promo-helpers card
  const pv = html.indexOf('id="project-view"');
  const mc = html.indexOf('id="macro-card"');
  const promo = html.indexOf('data-i18n="studio.promo"');
  assert.ok(pv > 0 && pv < mc && mc < promo, 'the macro card rides the Studio panel');
  // a11y: the list announces as a list, the recording state announces live
  assert.match(html, /id="macro-list" class="macro-list" role="list"/, 'the list announces as a list');
  assert.match(html, /id="macro-state" class="macro-state" aria-live="polite"/, 'the recording state announces');
  // the state span is t()-at-render (dynamic recording text): NO data-i18n
  const stateTag = html.match(/<span id="macro-state"([^>]*)>/);
  assert.ok(stateTag && !stateTag[1].includes('data-i18n='), '#macro-state is t()-at-render');
  // css: the recording button state, the rows, the reduced-motion guard
  assert.match(css, /#macro-record\.recording \{/, 'the recording button state is styled');
  assert.match(css, /\.macro-row \{/, 'the macro rows are styled');
  assert.match(css, /@media \(prefers-reduced-motion: reduce\) \{ #macro-record\.recording \{ animation: none; \} \}/,
    'the pulse respects reduced motion');
});

test('S54-B: app.js imports the S54-A engine + routes the user edits through its wrappers', () => {
  // the namespace import (the wrapper names collide with the store's named imports)
  assert.match(appJs, /import \* as macro from '\.\/macro\.js';/, 'the engine import must stand');
  // the routed call sites: macro.X at every user-editing path in this file
  assert.match(appJs, /macro\.addClipToTrack\(track\.id, m\.id, state\.playhead\);/, 'add-at-playhead rides the wrapper');
  assert.match(appJs, /macro\.addClipToTrack\(track\.id, m\.id, end\);/, 'add-at-end rides the wrapper');
  assert.match(appJs, /macro\.setClipProp\(clip\.id, 'keyframes', list\);/, 'Ctrl+Shift+K keyframes ride the wrapper');
  // the pacing zoom-in keeps the S39-B golden bare-commit shape and captures
  // through the engine's programmatic recordOp after the commit
  assert.match(appJs, /macro\.recordOp\('setClipProp', \{ clipId: clip\.id, key: 'keyframes', value: kept\.concat\(keys\) \}\)/,
    'the pacing zoom-in captures via recordOp (the S39-B pin owns the commit shape)');
  assert.match(appJs, /macro\.setClipFit\(c\.id, next\);/, 'the fit cycle rides the wrapper');
  assert.match(appJs, /macro\.replaceSegmentWithAudio\(p\.clipId, p\.start, p\.end, m\.id,/, 'the destructive replace rides the wrapper');
  // the delete routing: single-clip deletes ride macro.deleteClip while recording;
  // everything else keeps the store's selection-driven deleteSelection
  assert.match(appJs, /function deleteSelectionRouted\(\) \{/, 'the delete-routing helper exists');
  assert.match(appJs, /if \(sel\) return macro\.deleteClip\(sel\.id\);/, 'single-selection deletes ride macro.deleteClip');
  assert.match(appJs, /return deleteSelection\(\);/, 'everything else keeps the store delete');
  assert.ok((appJs.match(/deleteSelectionRouted\(\)/g) || []).length >= 5,
    'the router rides btn-delete + the shortcut case + Backspace + menu:delete + the helper');
  // the capture boundary is documented in the code (the engine's scope guard)
  assert.match(appJs, /NOT captured \(documented boundary/, 'the capture boundary is documented');
  // the feature/bulk paths stay OUT of the routing (they compose several
  // store calls or mutate directly) - spot-pin the untouched bulk move
  assert.match(appJs, /if \(setClipProp\(r\.clipId, 'start', r\.newTime, false\)\) moved\+\+;/,
    'the beat-snap bulk move keeps the store commit=false path (not captured)');
});

test('S54-B: record/stop + literal/batch replay controls with toast-surfaced refusals', () => {
  // record: the shared rename dialog names the session; the single selected
  // clip at start becomes the macro's anchor (batch retargets it)
  assert.match(appJs, /function openMacroNameDialog\(\) \{/, 'the record entry point exists');
  assert.match(appJs, /openRenameDialog\('macroNew', \{ id: 'macro-new', name: t\('macro\.name\.default', \{ n: macroLibrary\.length \+ 1 \}\) \}\);/,
    'the name dialog rides the shared rename dialog');
  assert.match(appJs, /macro\.startRecording\(name, anchorClip \? \{ anchorClipId: anchorClip\.id \} : \{\}\);/,
    'the single selection becomes the anchor');
  // stop: freeze -> save; an empty capture never enters the library
  assert.match(appJs, /function stopMacroRecording\(\) \{/, 'the stop entry point exists');
  assert.match(appJs, /try \{ m = macro\.stopRecording\(\); \}/, 'stop rides the engine');
  assert.match(appJs, /if \(!m\.ops\.length\) \{/, 'an empty capture is refused');
  // replay: literal + batch; the engine's refusal/rollback surfaces as a toast
  assert.match(appJs, /const res = macro\.replay\(entry\.macro\);/, 'literal replay rides the engine');
  assert.match(appJs, /macro\.replay\(entry\.macro, \{ mode: 'batch', targets \}\)/, 'batch replay rides the engine');
  assert.match(appJs, /const targets = \[\.\.\.state\.selection\];/, 'the batch targets = the timeline selection');
  assert.match(appJs, /toast\(t\('macro\.replay\.fail', \{ message: e\.message \}\), 'bad', 9000\);/,
    'the refusal/rollback message surfaces as a toast');
  // the replay guards: never mid-session; batch needs an anchor + targets
  assert.match(appJs, /if \(macro\.isRecording\(\)\) \{ toast\(t\('macro\.replay\.while\.recording'\), 'warn'\); return; \}/,
    'replay refuses while recording');
  assert.match(appJs, /if \(!entry\.macro\.anchor\) \{ toast\(t\('macro\.batch\.noanchor'\), 'warn', 5200\); return; \}/,
    'batch needs the recorded anchor');
});

test('S54-B: the macro list renders per row + the live state subscribers', () => {
  // the row builder: play + batch + rename + delete per macro, disabled mid-session
  assert.match(appJs, /function buildMacroRow\(entry, recording\) \{/, 'the row builder exists');
  assert.match(appJs, /mkBtn\(t\('macro\.play'\)/, 'every row carries ▶ Play');
  assert.match(appJs, /mkBtn\(t\('macro\.batch'\)/, 'every row carries ⧉ Batch');
  assert.match(appJs, /openRenameDialog\('macro', \{ id: entry\.id, name: entry\.name \}\)/, 'every row carries ✎ rename');
  assert.match(appJs, /deleteMacroEntry\(entry\.id\)/, 'every row carries 🗑 delete');
  assert.match(appJs, /badge\.textContent = '⚓';/, 'anchored macros carry the anchor badge');
  // the list renderer + the empty-state toggle
  assert.match(appJs, /function renderMacroList\(\) \{/, 'the list renderer exists');
  assert.match(appJs, /empty\.classList\.toggle\('hidden', macroLibrary\.length > 0\);/, 'the empty state toggles with the library');
  // the live subscribers: the op count rides 'change', the batch buttons follow the selection
  assert.match(appJs, /on\('change', \(\) => \{ if \(macro\.isRecording\(\)\) renderMacroCardState\(\); \}\);/,
    'the op count rides the change event');
  assert.match(appJs, /on\('selection', \(\) => \{ if \(\$\('macro-list'\)\) renderMacroList\(\); \}\);/,
    'the batch buttons follow the selection');
  // the card state text: recording count + anchor hint; idle library count
  assert.match(appJs, /el\.textContent = t\('macro\.recording\.count', \{ n \}\)/, 'the recording state names the op count');
  assert.match(appJs, /el\.textContent = t\('macro\.idle', \{ n: macroLibrary\.length \}\);/, 'the idle state names the library size');
});

test('S54-B: the library rides ui-prefs with serialize/parse + cap + boot restore', () => {
  // load: parseMacro validation per entry, junk drops (lenient read), cap trim
  assert.match(appJs, /function loadMacroLibrary\(\) \{/, 'the loader exists');
  assert.match(appJs, /const m = macro\.parseMacro\(entry\.json\);/, 'entries load through the engine parser');
  assert.match(appJs, /macroLibrary\.slice\(-MACROS_MAX\)/, 'the cap trims to the newest');
  // save: stop serializes through the engine + persists under ui-prefs.macros
  assert.match(appJs, /macroLibrary\.push\(\{ id: 'mx-' \+ uid\(\), name: m\.name, json: macro\.serializeMacro\(m\), macro: m \}\);/,
    'stop saves the serialized macro');
  assert.match(appJs, /writeUiPrefs\(\{ macros: macroLibrary\.map\(e => \(\{ id: e\.id, name: e\.name, json: e\.json \}\)\) \}\);/,
    'the library persists under ui-prefs.macros');
  // the cap gate: recording refuses to start on a full library
  assert.match(appJs, /if \(macroLibrary\.length >= MACROS_MAX\) \{ toast\(t\('macro\.library\.full', \{ max: MACROS_MAX \}\), 'warn', 5200\); return; \}/,
    'a full library refuses to start recording');
  // rename re-serializes under the new name; delete is the house direct pattern
  assert.match(appJs, /entry\.json = macro\.serializeMacro\(\{ \.\.\.entry\.macro, name: entry\.name \}\);/, 'rename re-serializes');
  assert.match(appJs, /function deleteMacroEntry\(id\) \{/, 'delete exists');
  // the rename dialog modes: copy map + apply branches + the engine name cap
  assert.match(appJs, /macroNew: \{ title: 'macro\.new\.title', label: 'macro\.name\.label' \}/, 'the macroNew copy rides RENAME_COPY');
  assert.match(appJs, /if \(d\.mode === 'macroNew'\) \{[\s\S]*?beginMacroRecording\(name\);/, 'macroNew confirm starts the session');
  assert.match(appJs, /if \(d\.mode === 'macro'\) \{[\s\S]*?renameMacroEntry\(d\.targetId, next\.slice\(0, MACRO_NAME_MAX_UI\)\);/, 'macro confirm renames the entry');
  assert.match(appJs, /d\.input\.maxLength = MACRO_NAME_MAX_UI;/, 'the macro inputs cap at the engine name max');
  // boot: the library restores before the first card render; the card wires
  assert.match(appJs, /try \{ await loadMacroLibrary\(\); \} catch/, 'the library restores at boot');
  assert.match(appJs, /wireMacroRecorder\(\);/, 'the card wires at boot');
  // the locale switch re-renders the t()-driven rows (house subscriber)
  assert.match(appJs, /renderMacroList\(\);\r?\n  \}\);\r?\n  applyLocaleDom\(\);/, 'the locale switch re-renders the macro list');
});

test('S54-B: i18n - the macro keys resolve in BOTH catalogs + help row + README bullet', () => {
  const keys = [
    'macro.title', 'macro.hint', 'macro.record', 'macro.record.title', 'macro.stop', 'macro.stop.title',
    'macro.idle', 'macro.recording.label', 'macro.recording.count', 'macro.recording.started',
    'macro.recording.status', 'macro.recording.empty', 'macro.already.recording',
    'macro.anchor.on', 'macro.anchor.off', 'macro.name.default', 'macro.start.fail', 'macro.stop.fail',
    'macro.saved', 'macro.saved.status', 'macro.library.full', 'macro.play', 'macro.play.title',
    'macro.batch', 'macro.batch.title', 'macro.batch.noanchor', 'macro.batch.needtarget',
    'macro.batch.done', 'macro.batch.done.status', 'macro.replay.while.recording', 'macro.replay.done',
    'macro.replay.done.status', 'macro.replay.fail', 'macro.replay.fail.status', 'macro.rename.title',
    'macro.delete.title', 'macro.rename.done', 'macro.rename.fail', 'macro.deleted', 'macro.row.actions',
    'macro.row.anchor.title', 'macro.empty', 'macro.new.title', 'macro.name.label',
    'help.row.macro', 'help.row.macro.keys'
  ];
  for (const k of keys) {
    // each key appears in both the en and the zh-CN catalog blocks
    const hits = [...i18nJs.matchAll(new RegExp(`'${k.replace(/\./g, '\\.')}':`, 'g'))];
    assert.ok(hits.length >= 2, `${k} must appear in BOTH catalogs (found ${hits.length})`);
  }
  // the zh side is natural product Chinese, not a copy of the English
  assert.match(i18nJs, /'macro\.recording\.count': '● 录制中 —— 已捕获 \{n\} 个操作'/);
  assert.match(i18nJs, /'macro\.batch\.noanchor': '该宏没有锚点片段 —— 录制时先选中一个片段才能批量应用'/);
  assert.notEqual(i18nJs.match(/'macro\.play': '([^']+)'/g)[1], "'macro.play': '▶ Play'");
  // the help modal grows the macro row
  assert.match(appJs, /\[t\('help\.row\.macro'\), t\('help\.row\.macro\.keys'\)\]/, 'the help row is wired');
  // the README documents the feature
  assert.match(readmeMd, /Macro recorder \(S54-B\)/, 'the README bullet stands');
});

test('S54-B: ?dev=1 hooks expose the engine session + the library for automation parity', () => {
  // the hooks live inside the __novacut block (the devParam gate above it)
  const dev = appJs.match(/window\.__novacut = \{([\s\S]*?)\n    \};/);
  assert.ok(dev, 'the __novacut block not found');
  // the S54-A report's hook list rides the block
  for (const h of ['isRecording', 'startRecording', 'stopRecording', 'resetRecording', 'recordingOps', 'OP_NAMES', 'parseMacro', 'serializeMacro']) {
    assert.ok(dev[1].includes(h + ':'), `the ${h} hook must ride the block`);
  }
  // the GUI entry points + the library/anchor session reads
  assert.match(dev[1], /openMacroNameDialog, beginMacroRecording, stopMacroRecording,/, 'the GUI entry points ride');
  assert.match(dev[1], /replayMacroLiteral, replayMacroBatch, renameMacroEntry, deleteMacroEntry,/, 'the replay + library entry points ride');
  assert.match(dev[1], /getMacroLibrary: \(\) => macroLibrary\.map/, 'the library read hook rides');
  assert.match(dev[1], /getMacroRecordingAnchor: \(\) =>/, 'the anchor snapshot hook rides');
});

// ---------- Sprint 55B (task-98): Batch-from-data GUI ----------
// Pins for the S55-B surface on top of the S55-A engine (batch.js stays
// READ-ONLY): the export-adjacent toolbar button + dialog, the CSV input
// (house file-read pattern + paste), the S16 template/recipe selector, the
// column-mapping UI over the detected headers, the first-N preview +
// warnings surface, the per-row queue integration through the S53-B funnel,
// the applier composition (template build / recipe executeRecipe), i18n +
// help row + README bullet and the ?dev=1 hooks.

test('S55-B: the batch dialog rides the export-adjacent placement with the full surface set', () => {
  for (const id of ['batch-modal', 'btn-batch', 'bt-close', 'bt-cancel', 'bt-queue', 'bt-browse', 'bt-csv', 'bt-csvmeta', 'bt-source-chips', 'bt-source-note', 'bt-mapping', 'bt-preview-n', 'bt-preview', 'bt-warnings', 'bt-basename', 'bt-namefield', 'bt-output']) {
    assert.ok(htmlIds.has(id), `#${id} must exist in index.html`);
  }
  // PLACEMENT DECISION (documented): the toolbar button sits right after
  // 📦 Publish pack (export-adjacent batch family); the dialog follows
  // #publishpack-modal (the S31-B/S37-B dialog precedent).
  const ppBtn = html.indexOf('id="btn-publishpack"');
  const btBtn = html.indexOf('id="btn-batch"');
  const expBtn = html.indexOf('id="btn-export"');
  assert.ok(ppBtn > 0 && ppBtn < btBtn && btBtn < expBtn, 'the batch button sits export-adjacent (after publish pack, before export)');
  const ppModal = html.indexOf('id="publishpack-modal"');
  const btModal = html.indexOf('id="batch-modal"');
  const findModal = html.indexOf('id="find-modal"');
  assert.ok(ppModal > 0 && ppModal < btModal && btModal < findModal, 'the dialog follows #publishpack-modal');
  // a11y: the dialog announces as a dialog; the live surfaces announce
  assert.match(html, /id="batch-modal" class="modal hidden" role="dialog" aria-modal="true"/);
  assert.match(html, /id="bt-csvmeta" class="sh-fit-note" aria-live="polite"/);
  assert.match(html, /id="bt-warnings" class="export-summary" aria-live="polite"/);
  assert.match(html, /id="bt-preview" class="bt-preview" role="list"/);
  // the Esc sweep closes it (the house sweep precedent)
  assert.match(appJs, /\$\('batch-modal'\)\.classList\.add\('hidden'\); \/\/ Sprint 55B/);
  // the locale switch re-renders the JS-built dialog surfaces (house subscriber)
  assert.match(appJs, /if \(btModal && !btModal\.classList\.contains\('hidden'\)\) \{\r?\n      renderBatchSourceChips\(\);/);
  // css: two-pane grid + mapping rows + preview rows are styled
  assert.match(css, /\.bt-body \{ display: grid;/);
  assert.match(css, /\.bt-map-row \{/);
  assert.match(css, /\.bt-preview-row \{/);
  assert.match(css, /@media \(max-width: 900px\) \{ \.bt-body \{ grid-template-columns: 1fr; \} \}/);
});

test('S55-B: app.js imports the S55-A engine + the S16 recipe applier and wires the dialog', () => {
  assert.match(appJs, /import \{[\s\S]*?parseCsv, buildBatchSpec, previewVariations, variationQueueSpec,[\s\S]*?BATCH_TEMPLATE_FIELDS, BATCH_RECIPE_PATCH_FIELDS[\s\S]*?\} from '\.\/batch\.js';/,
    'the engine import must stand');
  assert.match(appJs, /import \{ executeRecipe, BUILTIN_RECIPES \} from '\.\/recipes\.js';/,
    'the recipe applier + built-in recipe registry ride the import');
  assert.match(appJs, /wireBatch\(\);\s*\/\/ Sprint 55B \(task-98\)/, 'boot() wires the dialog');
});

test('S55-B: the CSV input rides the house file-read pattern + the paste box', () => {
  // 📂 Browse: the S12-B word-timings precedent - the project picker (the
  // All-Files escape hatch a CSV needs; the media dialog filters non-media
  // extensions out) + the text-read IPC
  assert.match(appJs, /async function batchBrowseCsv\(\) \{/);
  assert.match(appJs, /p = await window\.api\.openProjectDialog\(\);/);
  assert.match(appJs, /const text = await window\.api\.readProject\(p\);/);
  assert.match(appJs, /\$\('bt-csv'\)\.value = typeof text === 'string' \? text : '';/);
  // the paste textarea is the single source of truth; input recomputes live
  assert.match(appJs, /\$\('bt-csv'\)\.addEventListener\('input', bsRecompute\);/);
  assert.match(appJs, /function bsCsvText\(\)/);
});

test('S55-B: the template/recipe selector + column-mapping UI ride the engine registries', () => {
  // the selector surface: TEMPLATE_CATALOG + BUILTIN_RECIPES (S16)
  assert.match(appJs, /function bsSources\(\) \{/);
  assert.match(appJs, /for \(const t of TEMPLATE_CATALOG\) \{/);
  assert.match(appJs, /for \(const \[rid, r\] of Object\.entries\(BUILTIN_RECIPES\)\) \{/);
  // the mapping rows ride the engine's field registries - the GUI never
  // invents a field list
  assert.match(appJs, /return s\.kind === 'template' \? BATCH_TEMPLATE_FIELDS\.slice\(\) : Object\.keys\(BATCH_RECIPE_PATCH_FIELDS\);/);
  // one row per field: label + a select over the detected headers
  assert.match(appJs, /function renderBatchMapping\(\) \{/);
  assert.match(appJs, /const headers = parseCsv\(bsCsvText\(\)\)\.headers;/);
  assert.match(appJs, /ignore\.textContent = t\('batch\.map\.ignore'\);/);
  // auto-match: an unmapped field picks a case-insensitive header match; a
  // valid user pick is never overwritten
  assert.match(appJs, /function bsAutoMapHeaders\(headers\) \{/);
  assert.match(appJs, /if \(cur && headers\.includes\(cur\)\) continue;/);
  // the mapping object the engine consumes drops empty picks
  assert.match(appJs, /function bsMappingObj\(\) \{/);
  assert.match(appJs, /bsLastSpec = src\s*\n\s*\? buildBatchSpec\(src\.kind === 'template' \? src\.template : src\.recipe, parsed, bsMappingObj\(\)\)/);
});

test('S55-B: the preview + warnings surface rides previewVariations + the engine warnings', () => {
  assert.match(appJs, /function renderBatchPreview\(\) \{/);
  assert.match(appJs, /const rows = previewVariations\(bsLastSpec, n\);/);
  // the row badge + the CSV line reference (rowIndex/line per the engine)
  assert.match(appJs, /lineRef\.textContent = t\('batch\.preview\.row', \{ n: v\.rowIndex \+ 1, line: v\.line \}\);/);
  // the fields + the mapped params the appliers will receive ride as chips
  assert.match(appJs, /const fieldKeys = Object\.keys\(v\.fields \|\| \{\}\);/);
  assert.match(appJs, /const pk = Object\.keys\(v\.params \|\| \{\}\);/);
  // warnings render verbatim (the missing-column refusal + junk-row skips)
  assert.match(appJs, /function renderBatchWarnings\(warnings\) \{/);
  assert.match(appJs, /line\.textContent = t\('batch\.warnline', \{ w \}\);/);
  // the queue button gates on the spec's variation count
  assert.match(appJs, /if \(q\) q\.disabled = !bsLastSpec\.variations\.length;/);
});

test('S55-B: queue integration - one job per row through the S53-B funnel (choice documented)', () => {
  // the funnel, not the raw enqueueExports: S53-B's "every app-side enqueue
  // rides the funnel" stance + the variationQueueSpec S8 { label, path,
  // settings } shape (the engine's own additive glue helper)
  assert.match(appJs, /const qSpec = variationQueueSpec\(variation, \{/);
  assert.match(appJs, /enqueueQueueJobs\(specs\); \/\/ Sprint 53B \(task-96\): the v2 funnel/);
  // one job per row: each spec rides its per-row project snapshot
  assert.match(appJs, /qSpec\.project = snapshot; \/\/ the per-row variation rides the job snapshot/);
  // the documented choice stands in the section header
  assert.match(appJs, /QUEUE INTEGRATION CHOICE \(documented\): the S53-B funnel enqueueQueueJobs\(\)/);
  // output dir: the export-dialog pattern (the picked dir + the ask fallback)
  assert.match(appJs, /let dir = ppPickedDir\(\);/);
  assert.match(appJs, /const picked = await window\.api\.exportDialog\('batch\.mp4'\);/);
  // the queue-time settings ride the export dialog state (variationQueueSpec
  // contract: the GUI supplies geometry/fps/quality, the engine never invents
  // encode settings)
  assert.match(appJs, /const fps = fpsForExport\(\);/);
  assert.match(appJs, /const enc = selectedEncoderForExport\(\);/);
  assert.match(appJs, /quality: 'high', format: 'mp4', loudnorm, ducking,/);
  // the row-name suffix rides the name-field select (variationQueueSpec opts)
  assert.match(appJs, /baseName, nameField: nameField \|\| null, format: 'mp4', dir, settings/);
});

test('S55-B: the per-row application composes with the template/recipe appliers', () => {
  // template kind: the SAME buildTemplate call as the one-off dialog, fed
  // variation.params (the engine's build() opts shape mirror)
  assert.match(appJs, /const plan = buildTemplate\(tpl\.id, variation\.params\);/);
  // card clips ride the house card pipeline (drawCard -> saveCard ->
  // importMedia -> clip-on-track)
  assert.match(appJs, /const dataUrl = drawCard\(item\.cardOpts\);/);
  assert.match(appJs, /const p = await window\.api\.saveCard\(dataUrl, cardFileName\(item\.cardOpts\.title\)\);/);
  assert.match(appJs, /const \[media\] = await importMedia\(\[p\]\);/);
  // overlay clips: the two-phase lower-third precedent reproduced
  // snapshot-locally (the live splitClipAt pushes history + resolves the LIVE
  // project, so the batch reproduces the cut on the detached track)
  assert.match(appJs, /function batchSplitSnapshotClip\(track, clip, t\) \{/);
  assert.match(appJs, /Object\.assign\(piece\.title, overlayClips\[i\]\.titlePatch \|\| \{\}\);/);
  // recipe kind: executeRecipe with the projectApi props fan-out - the
  // engine header's contract (run('props', { scope: 'all', ...patch }))
  assert.match(appJs, /const res = await executeRecipe\(projectApi, rowRecipe\);/);
  assert.match(appJs, /if \(op === 'props'\) return batchPropsFanout\(snapshot,/);
  assert.match(appJs, /steps\[idx\] = \{ \.\.\.steps\[idx\], args: \{ \.\.\.steps\[idx\]\.args, scope: 'all', \.\.\.params \} \};/);
  // the props fan-out mirrors the CLI buildPropsPatch field map
  assert.match(appJs, /if \(args\['fade-in'\] !== undefined\) patch\.push\(\['fadeIn', num\(args\['fade-in'\]\)\]\);/);
  assert.match(appJs, /if \(args\.scale !== undefined\) patch\.push\(\['transform\.scale', num\(args\.scale\)\]\);/);
  // the snapshot base: clips cloned per row (the 24B in-flight contract)
  assert.match(appJs, /function batchBaseSnapshot\(\) \{/);
  assert.match(appJs, /clips: \(Array\.isArray\(tr\.clips\) \? tr\.clips : \[\]\)\.map\(batchCloneClip\)/);
});

test('S55-B: i18n - the batch keys resolve in BOTH catalogs + help row + README bullet', () => {
  const keys = [
    'toolbar.batch', 'toolbar.batch.title', 'batch.aria', 'batch.title',
    'batch.close.aria', 'batch.close.title', 'batch.source.head', 'batch.source.browse',
    'batch.source.browse.title', 'batch.source.ph', 'batch.source.aria',
    'batch.csv.meta', 'batch.csv.empty', 'batch.kind.head', 'batch.map.head',
    'batch.map.hint', 'batch.map.ignore', 'batch.map.field.aria',
    'batch.preview.head', 'batch.preview.n.label', 'batch.preview.n.aria',
    'batch.preview.empty', 'batch.preview.row', 'batch.preview.noparams',
    'batch.warnings.head', 'batch.warnline', 'batch.output.head',
    'batch.basename.label', 'batch.basename.ph', 'batch.basename.aria',
    'batch.namefield.label', 'batch.namefield.rownum', 'batch.namefield.aria',
    'batch.output.dir', 'batch.output.ask', 'batch.queue', 'batch.queue.none',
    'batch.queue.one', 'batch.queue.many', 'batch.queue.status', 'batch.nooutput',
    'batch.readfail', 'batch.row.noclip', 'batch.row.skipbad', 'batch.row.fail',
    'batch.rows.more', 'batch.overlay.nofound', 'batch.card.importfail',
    'batch.card.createfail', 'batch.props.bgmedia.missing', 'batch.props.lockedtrack',
    'batch.props.noclips', 'batch.recipe.stepfail', 'batch.recipe.opsskipped',
    'help.row.batch', 'help.row.batch.keys'
  ];
  for (const k of keys) {
    // each key appears in both the en and the zh-CN catalog blocks
    const hits = [...i18nJs.matchAll(new RegExp(`'${k.replace(/\./g, '\\.')}':`, 'g'))];
    assert.ok(hits.length >= 2, `${k} must appear in BOTH catalogs (found ${hits.length})`);
  }
  // the zh side is natural product Chinese, not a copy of the English
  assert.match(i18nJs, /'batch\.queue': '📊 加入队列'/);
  assert.match(i18nJs, /'batch\.preview\.row': '第 \{n\} 行 · 文件第 \{line\} 行'/);
  assert.notEqual(i18nJs.match(/'toolbar\.batch': '([^']+)'/g)[1], "'toolbar.batch': '📊 Batch from data'");
  // the help modal grows the batch row
  assert.match(appJs, /\[t\('help\.row\.batch'\), t\('help\.row\.batch\.keys'\)\]/, 'the help row is wired');
  // the README documents the feature
  assert.match(readmeMd, /Batch from data \(S55-B\)/, 'the README bullet stands');
});

test('S55-B: ?dev=1 hooks expose the batch session for automation parity', () => {
  // the hooks live inside the __novacut block (the devParam gate above it)
  const dev = appJs.match(/window\.__novacut = \{([\s\S]*?)\n    \};/);
  assert.ok(dev, 'the __novacut block not found');
  assert.match(dev[1], /openBatch, closeBatch, queueBatch,/, 'the GUI entry points ride');
  assert.match(dev[1], /getBatchSpec: \(\) => bsLastSpec,/, 'the spec snapshot hook rides');
  assert.match(dev[1], /getBatchSource: \(\) => bsSourceId,/, 'the source hook rides');
  assert.match(dev[1], /getBatchMapping: \(\) => \(\{ \.\.\.bsMapping \}\),/, 'the mapping hook rides');
});

// ---------------------------------------------------------------------------
// Sprint 56B (task-99): Project Template Library GUI on top of the S56-A
// engine (renderer/js/projectTemplate.js stays READ-ONLY): the Studio
// template card, the save-as-template dialog, the new-from-template fresh
// install, the S26-C relink hand-off, the templates.json persistence and the
// documented merge-into-existing boundary.
// ---------------------------------------------------------------------------

test('S56-B: the template card rides the Studio panel with the full surface set', () => {
  for (const id of ['template-card', 'template-save', 'template-state', 'template-list', 'template-empty']) {
    assert.ok(htmlIds.has(id), `#${id} must exist in index.html`);
  }
  const pv = html.indexOf('id="project-view"');
  const mc = html.indexOf('id="macro-card"');
  const tc = html.indexOf('id="template-card"');
  const promo = html.indexOf('data-i18n="studio.promo"');
  assert.ok(pv > 0 && pv < mc && mc < tc && tc < promo, 'the template card rides the Studio panel (macro-card precedent)');
  assert.match(html, /id="template-list" class="macro-list" role="list"/, 'the list announces as a list');
  assert.match(html, /id="template-state" class="macro-state" aria-live="polite"/, 'the library state announces');
  const stateTag = html.match(/<span id="template-state"([^>]*)>/);
  assert.ok(stateTag && !stateTag[1].includes('data-i18n='), '#template-state is t()-at-render');
  assert.match(css, /\.template-row \.macro-row-info \{/, 'the template rows reuse the macro-row chrome');
  assert.match(css, /\.template-row-desc \{/, 'the row description line is styled');
});

test('S56-B: app.js imports the S56-A engine through a namespace import', () => {
  assert.match(appJs, /import \* as projectTemplate from '\.\/projectTemplate\.js';/, 'the engine import must stand');
  // the engine call sites: extract / apply / library strict-write + lenient-read
  assert.match(appJs, /projectTemplate\.extractTemplate\(state\.project, \{ name, description \}\);/, 'save rides extractTemplate');
  assert.match(appJs, /projectTemplate\.applyTemplate\(tpl\);/, 'new-from-template rides applyTemplate');
  assert.match(appJs, /projectTemplate\.createLibrary\(\[\.\.\.templateListEntries\(\), res\.template\]\);/, 'save rides createLibrary (strict)');
  assert.match(appJs, /projectTemplate\.serializeLibrary\(templateLibrary\);/, 'persist rides serializeLibrary (strict)');
  assert.match(appJs, /projectTemplate\.parseLibrary\(text\);/, 'load rides parseLibrary (lenient)');
  assert.match(appJs, /projectTemplate\.listLibrary\(templateLibrary\)/, 'the gallery list rides listLibrary');
});

test('S56-B: save-as-template - dialog + cap + unique ids + strict library write', () => {
  // the runtime-built name/description dialog (the S31-B/S37-B precedent),
  // adopted by the S19-B focus manager (built before wireModalFocus)
  assert.match(appJs, /buildTemplateSaveDialog\(\); \/\/ BEFORE wireModalFocus\(\) in boot\(\) - S19-B adoption/, 'the dialog is focus-manager adopted');
  assert.match(appJs, /nameInput\.maxLength = TEMPLATE_NAME_MAX_UI;/, 'the name input caps at the UI max');
  assert.match(appJs, /descInput\.maxLength = TEMPLATE_DESC_MAX_UI;/, 'the description input caps at the UI max');
  assert.match(appJs, /if \(!name\) \{ toast\(t\('template\.name\.empty'\), 'warn'\); return; \}/, 'an empty name keeps the dialog open');
  // the cap (the MACROS_MAX precedent) + the refusal toast
  assert.match(appJs, /const TEMPLATES_MAX = 64;/, 'the cap mirrors MACROS_MAX');
  assert.match(appJs, /if \(templateListEntries\(\)\.length >= TEMPLATES_MAX\) \{/, 'save refuses on a full library');
  assert.match(appJs, /toast\(t\('template\.library\.full', \{ max: TEMPLATES_MAX \}\), 'warn', 5200\);/, 'the full-library toast rides');
  // persistent unique ids across saves (S56-B's documented job): the engine
  // slugifies the name; a collision gets a -2/-3 suffix
  assert.match(appJs, /while \(used\.has\(id\)\) id = `\$\{res\.template\.id\}-\$\{n\+\+\}`;/, 'id collisions are suffixed');
  // extract refusal + the warnings toast
  assert.match(appJs, /if \(!res\.template\) \{\s*\n\s*toast\(t\('template\.extract\.fail'\), 'bad', 6000\);/, 'extract refusal toasts');
  assert.match(appJs, /if \(res\.warnings\.length\) toast\(t\('template\.save\.warnings', \{ n: res\.warnings\.length \}\), 'warn', 6000\);/, 'engine warnings surface');
  // the dialog closes only on success
  assert.match(appJs, /templateLibrary = libRes\.library;\s*\n\s*await persistTemplateLibrary\(\);\s*\n\s*closeTemplateSaveDialog\(\);/, 'success persists + closes');
});

test('S56-B: new-from-template - fresh install, refusals + the merge boundary', () => {
  assert.match(appJs, /if \(state\.dirty && !confirm\(t\('proj\.unsaved'\)\)\) return; \/\/ the doNew precedent/, 'dirty projects confirm (doNew precedent)');
  assert.match(appJs, /const res = projectTemplate\.applyTemplate\(tpl\);/, 'the engine validates + instantiates');
  assert.match(appJs, /if \(!res\.ok\) \{\s*\n\s*toast\(t\('template\.apply\.fail', \{ message: res\.errors\.join\(' '\) \}\), 'bad', 9000\);/, 'a refused template toasts, nothing applies');
  // the INSTALL DECISION: newProject() carries the store reset contract, then
  // the state.project swap (deserialize would DROP the path:'' placeholders)
  assert.match(appJs, /function installTemplateProject\(project, warnings\) \{\s*\n\s*newProject\(\);/, 'install resets via newProject');
  assert.match(appJs, /state\.project = project; \/\/ already validated \+ normalized by the engine/, 'the applied project installs directly');
  assert.match(appJs, /emit\('change'\); emit\('selection'\); emit\('playhead'\); emit\('media'\); emit\('preset'\);/, 'the deserialize-shaped emit set rides');
  // the doNew session-cache resets
  assert.match(appJs, /installTemplateProject\(res\.project, res\.warnings\);\s*\n[\s\S]*?clearSceneData\(\);\s*\n\s*clearWordAudioCache\(\);\s*\n\s*clearBeatGrids\(\);\s*\n\s*clearPacing\(\);\s*\n\s*acbResetSession\(\);\s*\n\s*clearAutosavePointer\(\);/, 'the doNew session resets ride');
  // the documented boundary: no merge-into-existing (the re-id caveat)
  assert.match(appJs, /merge-into-existing is OUT of scope \(boundary\)/, 'the merge boundary is documented');
  assert.match(appJs, /Persistent unique template ids ACROSS saves are this GUI's job/, 'the id job is documented');
});

test('S56-B: the relink hand-off rides the S26-C batch-relink dialog (placeholder mode)', () => {
  // the dialog grows a mode field (disk | placeholder)
  assert.match(appJs, /lastMissing: \[\], applying: false, mode: 'disk' \};/, 'the relink dialog carries a mode');
  // placeholder rows: path:'' media ONLY, with the clip count
  assert.match(appJs, /if \(!m \|\| \(typeof m\.path === 'string' && m\.path\)\) continue; \/\/ placeholders ONLY \(path:''\)/, 'only empty-path media are placeholders');
  assert.match(appJs, /rows\.push\(\{ mediaId: m\.id, name: m\.name, clipCount \}\);/, 'rows carry the disk-report shape');
  // openRelinkBatch lists them instead of scanning the disk
  assert.match(appJs, /const phRows = templatePlaceholderRows\(\);\s*\n\s*if \(phRows\.length\) \{\s*\n\s*d\.mode = 'placeholder';/, 'placeholder mode short-circuits the disk scan');
  assert.match(appJs, /renderRelinkBatchList\(phRows\);/, 'the placeholder rows reuse the row renderer');
  // apply re-lists in placeholder mode (no disk scan: no file yet)
  assert.match(appJs, /if \(d\.mode === 'placeholder'\) \{/, 'apply branches on the mode');
  assert.match(appJs, /renderRelinkBatchList\(templatePlaceholderRows\(\)\);/, 'apply re-lists what still needs a file');
  // the auto hand-off after 📂 New
  assert.match(appJs, /const ph = templatePlaceholderRows\(\)\.length;\s*\n\s*if \(ph\) \{\s*\n\s*toast\(t\('template\.relink\.prompt', \{ n: ph \}\), 'info', 6200\);\s*\n\s*void openRelinkBatch\(\);/, 'new-from-template auto-opens the wizard');
  // the row actions: 📂 New + 🗑 delete (the house direct pattern)
  assert.match(appJs, /mkBtn\(t\('template\.new'\), t\('template\.new\.title', \{ name: item\.name \}\), \(\) => newProjectFromTemplate\(item\.id\)\)/, 'every row carries 📂 New');
  assert.match(appJs, /mkBtn\('🗑', t\('template\.delete\.title', \{ name: item\.name \}\), \(\) => deleteTemplateEntry\(item\.id\)\)/, 'every row carries 🗑 delete');
  assert.match(appJs, /const \[entry\] = templateLibrary\.templates\.splice\(idx, 1\);/, 'delete is the house direct pattern');
  assert.match(appJs, /empty\.classList\.toggle\('hidden', items\.length > 0\);/, 'the empty state toggles with the library');
});

test('S56-B: persistence - templates.json via the EXISTING userData IPC (no new IPC)', () => {
  assert.match(appJs, /templateLibPath = ud \+ '\\\\templates\.json';/, 'the library is a dedicated userData file (the uiPrefsPath caching precedent)');
  assert.match(appJs, /window\.api\.readProject\(await getTemplateLibraryPath\(\)\)/, 'read rides the existing readProject IPC');
  assert.match(appJs, /window\.api\.writeProject\(await getTemplateLibraryPath\(\), res\.json\)/, 'write rides the existing writeProject IPC');
  // the documented choice: a file, not a ui-prefs key (ui-prefs bloat note)
  assert.match(appJs, /Why a file and NOT a ui-prefs key/, 'the persistence choice is documented');
  // boot restore before the first render (the loadMacroLibrary precedent)
  assert.match(appJs, /try \{ await loadTemplateLibrary\(\); \} catch \(e\) \{ \/\* library restore must never block boot \*\/ \}/, 'boot restores the library');
  assert.match(appJs, /renderTemplateList\(\); \/\/ Sprint 56B: the template card's list \+ library state text/, 'boot paints the list');
  // locale switch re-renders the rows (the renderMacroList pin above stays intact)
  assert.match(appJs, /renderTemplateList\(\);\r?\n\s*\/\/ Sprint 54B \(task-97\)/, 'the locale switch re-renders the template list');
});

test('S56-B: i18n - the template keys resolve in BOTH catalogs + help row + README bullet', () => {
  const keys = [
    'template.title', 'template.hint', 'template.save', 'template.save.title',
    'template.idle', 'template.empty', 'template.row.summary',
    'template.save.dialog.title', 'template.save.dialog.close.aria', 'template.save.dialog.close.title',
    'template.name.label', 'template.desc.label', 'template.save.confirm', 'template.save.cancel',
    'template.name.empty', 'template.saved', 'template.saved.status', 'template.save.warnings',
    'template.save.fail', 'template.extract.fail', 'template.library.full',
    'template.new', 'template.new.title', 'template.new.done', 'template.new.status',
    'template.apply.fail', 'template.delete.title', 'template.deleted', 'template.relink.prompt',
    'relink.batch.placeholder.intro', 'help.row.projtpl', 'help.row.projtpl.keys'
  ];
  for (const k of keys) {
    // each key appears in both the en and the zh-CN catalog blocks
    const hits = [...i18nJs.matchAll(new RegExp(`'${k.replace(/\./g, '\\.')}':`, 'g'))];
    assert.ok(hits.length >= 2, `${k} must appear in BOTH catalogs (found ${hits.length})`);
  }
  // the zh side is natural product Chinese, not a copy of the English
  assert.match(i18nJs, /'template\.new': '📂 新建'/);
  assert.match(i18nJs, /'template\.row\.summary': '\{tracks\} 条轨道 · \{clips\} 个片段 · \{media\} 个占位素材'/);
  assert.notEqual(i18nJs.match(/'template\.title': '([^']+)'/g)[1], "'template.title': '📋 Template library'");
  // the help modal grows the template row
  assert.match(appJs, /\[t\('help\.row\.projtpl'\), t\('help\.row\.projtpl\.keys'\)\]/, 'the help row is wired');
  // the README documents the feature
  assert.match(readmeMd, /Project template library \(S56-B\)/, 'the README bullet stands');
});

test('S56-B: ?dev=1 hooks expose the library GUI for automation parity', () => {
  const dev = appJs.match(/window\.__novacut = \{([\s\S]*?)\n    \};/);
  assert.ok(dev, 'the __novacut block not found');
  assert.match(dev[1], /openTemplateSaveDialog, closeTemplateSaveDialog, saveTemplateFromProject,/, 'the dialog entry points ride');
  assert.match(dev[1], /newProjectFromTemplate, deleteTemplateEntry, TEMPLATES_MAX,/, 'the library actions + cap ride');
  assert.match(dev[1], /getTemplateLibrary: \(\) => templateListEntries\(\)\.map\(x => \(\{ id: x\.id, name: x\.name \}\)\)/, 'the library read hook rides');
});

// ---------------------------------------------------------------------------
// Sprint 57B (task-100): Unattended Batch Render GUI on top of the S57-A
// engine (renderer/js/batchRender.js stays READ-ONLY): the batch source
// inputs (compList queue jobs / projectList recent projects), the run-plan
// preview with cycle refusal, the execute hook into the REAL export path
// (S53-B funnel -> S8 exporter pump), failure-continue unattended execution
// (ZERO native dialogs), the summary + resume controls and the restart-
// persistence interplay documentation.
// ---------------------------------------------------------------------------

// The S57-B section slice: the app.js code between the section header and
// the next section marker (the code-only half strips line comments so the
// no-native-dialog assertion cannot be fooled by the documenting header).
const s57Start = appJs.indexOf('---------- Sprint 57B (task-100): UNATTENDED BATCH RENDER GUI ----------');
const s57End = appJs.indexOf('---------- Sprint 42 (task-81): Transcript Round 2 ----------');
const s57Code = s57Start >= 0 && s57End > s57Start
  ? appJs.slice(s57Start, s57End).replace(/\/\/.*$/gm, '')
  : '';

test('S57-B: the dialog + toolbar button ride the house placement', () => {
  for (const id of [
    'btn-batchrender', 'batchrender-modal', 'br-close', 'br-source-chips', 'br-source-note',
    'br-refresh', 'br-select-all', 'br-select-none', 'br-list', 'br-plan-meta',
    'br-cycle-error', 'br-plan', 'br-warnings', 'br-progress', 'br-summary', 'br-errors',
    'br-cancel', 'br-stop', 'br-resume', 'br-start'
  ]) {
    assert.ok(htmlIds.has(id), `#${id} must exist in index.html`);
  }
  // the button sits right after 📊 Batch from data (the batch-render family,
  // export-adjacent - the S55-B placement precedent)
  const tb = html.indexOf('id="btn-batch"');
  const tbr = html.indexOf('id="btn-batchrender"');
  const fmt = html.indexOf('id="btn-format"');
  assert.ok(tb > 0 && tbr > tb && tbr < fmt, 'the button rides right after Batch from data');
  // the dialog follows #batch-modal in index.html (the S31-B/S37-B/S55-B order)
  const bm = html.indexOf('id="batch-modal"');
  const brm = html.indexOf('id="batchrender-modal"');
  assert.ok(bm > 0 && brm > bm, 'the dialog follows #batch-modal');
  // the cycle refusal banner announces like the dock's (#eq-cycle-error precedent)
  const cyc = html.match(/<div id="br-cycle-error"([^>]*)>/);
  assert.ok(cyc, '#br-cycle-error must exist in the dialog');
  assert.match(cyc[1], /role="alert"/, 'the cycle banner announces');
  assert.match(cyc[1], /class="eq-cycle-error hidden"/, 'the banner reuses the dock chrome');
  // the list surfaces announce as lists (the S55-B precedent)
  assert.match(html, /id="br-list" class="brs-list" role="list"/);
  assert.match(html, /id="br-plan" class="brs-plan" role="list"/);
});

test('S57-B: app.js imports the S57-A engine + wires the dialog in boot', () => {
  assert.match(appJs, /import \{\s*\n\s*BATCH_STATUSES, buildBatchRun, runBatch, runSummary, resumeFromFailure\s*\n\} from '\.\/batchRender\.js';/,
    'the engine import must stand');
  assert.match(appJs, /wireBatchRender\(\); \/\/ Sprint 57B \(task-100\)/, 'boot wires the dialog');
  assert.match(appJs, /\$\('batchrender-modal'\)\.classList\.add\('hidden'\); \/\/ Sprint 57B/, 'the Esc sweep closes the dialog (hide only)');
});

test('S57-B: batch source - the engine accepts BOTH kinds (compList queue jobs + projectList recent projects)', () => {
  // compList: the S53-B v2 job shape (pool + live active), id/priority/dependsOn ride
  assert.match(s57Code, /function brQueueItems\(\) \{/, 'the compList enumerator exists');
  assert.match(s57Code, /for \(const p of schedPending\) \{/, 'the scheduler pool rides the source');
  assert.match(s57Code, /for \(const j of getExportQueue\(\)\) \{/, 'the live queue rides the source');
  assert.match(s57Code, /if \(j\.status !== 'queued' && j\.status !== 'rendering'\) continue;/, 'only active live jobs ride');
  assert.match(s57Code, /id: p\.id, label: p\.label, path: p\.path, settings: p\.settings,/, 'the v2 job shape rides');
  // projectList: the S49 recent-projects list (name-only entries - the engine
  // synthesizes deterministic ids)
  assert.match(s57Code, /async function brProjectItems\(\) \{/, 'the projectList enumerator exists');
  assert.match(s57Code, /const list = await readRecentProjects\(\);/, 'the S49 list rides the source');
  assert.match(s57Code, /return list\.map\(r => \(\{ name: r\.name \|\| r\.path, path: r\.path \}\)\);/, 'name-only entries ride');
  // the source chips + the selection feed the engine as ONE duck-typed list
  assert.match(s57Code, /brLastPlan = buildBatchRun\(brSelectedItems\(\)\);/, 'the selection rides buildBatchRun');
  assert.match(s57Code, /brSourceId === 'projects' \? await brProjectItems\(\) : brQueueItems\(\)/, 'the source switch picks the kind');
});

test('S57-B: run-plan preview - ordered plan, priority/dep info, cycle refusal surfaced', () => {
  // the plan rows: seq badge + label + priority chip + dep chips + status chip
  assert.match(s57Code, /badge\.className = 'bt-preview-order';/, 'the seq badge mirrors the S55-B preview');
  assert.match(s57Code, /if \(step\.priority && step\.priority !== 'normal'\) \{/, 'non-normal priorities ride as chips');
  assert.match(s57Code, /t\(PRIO_TEXT\[step\.priority\] \|\| PRIO_TEXT\.normal\)/, 'the priority labels ride the S53-B key map');
  assert.match(s57Code, /dc\.textContent = '→ ' \+ \(labelById\.get\(dep\) \|\| dep\);/, 'dep chips resolve through the plan');
  // CYCLE REFUSAL SURFACED (deliverable 1): the engine's ok:false verdict shows
  // verbatim + disables START - the batch "runs nothing" per the engine contract
  assert.match(s57Code, /if \(brLastPlan && !brLastPlan\.ok\) \{/, 'the refusal branch exists');
  assert.match(s57Code, /cycleEl\.textContent = t\('batchrender\.plan\.cycle', \{ error: brLastPlan\.error \|\| '' \}\);/, 'the refusal names the path');
  assert.match(s57Code, /start\.disabled = running \|\| !brLastPlan \|\| !brLastPlan\.ok \|\| !brSelectedItems\(\)\.length;/, 'a refused plan disables START');
  // the engine warnings surface verbatim (the S55-B warnline precedent)
  assert.match(s57Code, /line\.textContent = t\('batch\.warnline', \{ w \}\);/, 'plan warnings ride the house line');
  // the plan meta counts the run order
  assert.match(s57Code, /t\('batchrender\.plan\.meta', \{ n: brLastPlan\.plan\.length \}\)/, 'the meta counts the plan');
});

test('S57-B: the execute hook rides the REAL export path (funnel -> exporter pump) and returns {ok,error} per job', () => {
  assert.match(s57Code, /async function brExecuteStep\(step\) \{/, 'the execute hook exists');
  // the S53-B house rule: EVERY app-side enqueue rides the funnel
  assert.match(s57Code, /const added = enqueueQueueJobs\(\[spec\]\);/, 'the funnel carries the batch job');
  // the settle wait rides the exporter's event channel
  assert.match(s57Code, /function brWaitJobSettle\(\) \{/, 'the settle waiter exists');
  assert.match(s57Code, /const off = onExportQueueChange\(\(type, job\) => \{/, 'the settle wait rides onExportQueueChange');
  // spec-identity correlation: the funnel passes label/path/settings by REFERENCE
  assert.match(s57Code, /j\.settings === brWaitTriple\.settings/, 'the settings reference correlates the job');
  assert.match(s57Code, /brWaitTriple = \{ label: spec\.label, path: spec\.path, settings: spec\.settings \};/, 'the triple rides the in-flight job');
  // the engine contract mapping: done -> ok; failed/canceled -> { ok:false, error }
  assert.match(s57Code, /if \(job\.status === 'done'\) return \{ ok: true \};/, 'done maps to ok');
  assert.match(s57Code, /if \(job\.status === 'canceled'\) \{/, 'canceled is captured as a failure');
  assert.match(s57Code, /error: \(typeof job\.error === 'string' && job\.error\) \? job\.error : t\('batchrender\.execute\.renderfail'\)/, 'the failed job carries its error');
  // FAILURE-CAPTURE-AND-CONTINUE: a stop/cancel is data, never an abort
  assert.match(s57Code, /if \(brCancelRequested\) return \{ ok: false, error: t\('batchrender\.stopped'\) \};/, 'a stopped run settles every step as data');
  // projectList materialization: the project file is read at RUN time + rides
  // the S24-B per-job snapshot (the live timeline stays untouched)
  assert.match(s57Code, /try \{ text = await window\.api\.readProject\(path\); \} catch \(e\) \{ text = ''; \}/, 'the project file rides readProject');
  assert.match(s57Code, /try \{ p = JSON\.parse\(text\); \} catch \(e\) \{ p = null; \}/, 'the parse failure is data');
  assert.match(s57Code, /if \(!Array\.isArray\(p\.tracks\) \|\| !Array\.isArray\(p\.media\)\) \{/, 'the shape guard refuses junk files');
  assert.match(s57Code, /return \{ label: step\.label \|\| job\.name \|\| baseRaw, path: out, settings, project: p \};/, 'the snapshot rides the spec');
  // compList items ARE the spec (the job's own render definition)
  assert.match(s57Code, /if \(job\.settings && typeof job\.settings === 'object' && !Array\.isArray\(job\.settings\)\) \{/, 'the compList branch duck-types on settings');
  // NO output picker on the batch path (the unattended contract): the output
  // path is derived next to the project file, with per-run collision suffixes
  assert.match(s57Code, /while \(brRunOutPaths\.has\(out\.toLowerCase\(\)\)\) out = dir \+ baseRaw \+ '-' \+ \(n\+\+\) \+ '\.mp4';/, 'collision suffixes protect the outputs');
});

test('S57-B: summary + resume - runSummary counts, resumeFromFailure feeds runBatch, results merge', () => {
  assert.match(s57Code, /results = await runBatch\(steps, \{ execute: brExecuteStep, onEvent: brOnRunEvent \}\);/, 'the driver rides runBatch with both hooks');
  assert.match(s57Code, /const summary = runSummary\(brResults\);/, 'the summary rides runSummary');
  assert.match(s57Code, /box\.textContent = t\('batchrender\.summary', \{\s*\n\s*succeeded: summary\.succeeded, failed: summary\.failed, skipped: summary\.skipped\s*\n\s*\}\);/, 'the count line rides the engine counts');
  assert.match(s57Code, /function brMergeResults\(prev, next\) \{/, 'the resume merge exists');
  assert.match(s57Code, /return prev\.map\(r => \(r && typeof r === 'object' && byId\.has\(r\.id\)\) \? byId\.get\(r\.id\) : r\);/, 'the merge replaces by id (whole-batch summary)');
  // RESUME: the remaining steps (failed + skipped, deps ahead of dependents)
  // feed runBatch directly (its bare-step-array contract)
  assert.match(s57Code, /const remaining = resumeFromFailure\(brResults\);/, 'resume rides resumeFromFailure');
  assert.match(s57Code, /void brRun\(remaining, true\);/, 'the resume run merges into the first results');
  assert.match(s57Code, /if \(!remaining\.length\) \{ toast\(t\('batchrender\.resume\.none'\), 'info'\); return; \}/, 'nothing-to-resume is a toast, not a dialog');
  // the resume control only shows when something did NOT succeed
  assert.match(s57Code, /const remaining = brResults \? resumeFromFailure\(brResults\)\.length : 0;/, 'the resume button tracks the remaining count');
});

test('S57-B: UNATTENDED - zero native dialogs on the run path, progress as data, STOP is the only stop', () => {
  assert.ok(s57Code.length > 1000, 'the S57-B section slice must stand');
  // the code-only slice (comments stripped): NO confirm/alert/prompt, NO
  // native export dialog anywhere on the batch path (the S41/S47/S48/S49/
  // S56-B lesson - an unattended run must never sit waiting for a human)
  assert.ok(!/\b(confirm|alert|prompt)\s*\(/.test(s57Code), 'no native dialogs in the S57-B code');
  assert.ok(!/exportDialog/.test(s57Code), 'no native output picker on the batch path');
  // progress rides the engine events as data (row status chips + the count line)
  assert.match(s57Code, /function brOnRunEvent\(ev\) \{/, 'the onEvent hook exists');
  assert.match(s57Code, /brSetRowStatus\(ev\.id, 'rendering'\);/, 'job-start updates the row in place');
  assert.match(s57Code, /const status = BATCH_STATUSES\.includes\(ev\.status\) \? ev\.status : 'failed';/, 'job-settle rides the engine vocabulary');
  assert.match(s57Code, /el\.textContent = t\('batchrender\.progress', \{ done: brRunDone, total: brRunTotal \}\);/, 'the settled-count line rides the events');
  // toasts are non-blocking and fire at start + AFTER the run settles (the
  // engine contract explicitly allows the GUI to toast once the run is over)
  assert.match(s57Code, /toast\(t\('batchrender\.started\.toast'/, 'the start toast announces once');
  assert.match(s57Code, /toast\(t\('batchrender\.done\.toast'/, 'the done toast fires after the run settles');
  // closing the dialog never stops the run (the unattended contract)
  assert.match(s57Code, /function closeBatchRender\(\) \{[\s\S]*?const m = \$\('batchrender-modal'\);\s*\n\s*if \(m\) m\.classList\.add\('hidden'\);/, 'close hides ONLY');
  // ■ Stop: cancel the in-flight job / remove the pool-waiting one; the rest
  // stays resumable (the engine has no pause)
  assert.match(s57Code, /function brStopClick\(\) \{/, 'the stop control exists');
  assert.match(s57Code, /if \(live\) \{ cancelExportJob\(live\.id\); return; \}/, 'stop cancels the in-flight job');
  assert.match(s57Code, /if \(held\) cancelHeldJob\(held\.id\);/, 'stop removes a pool-waiting job');
  assert.match(s57Code, /if \(!brCancelRequested\) return;/, 'the stop safety net only fires after a stop request');
});

test('S57-B: restart-persistence interplay - batch jobs ride the S35/S53-B queue persistence (documented)', () => {
  // the section header documents the interplay + the two boundaries
  const s57Raw = appJs.slice(s57Start, s57End);
  assert.match(s57Raw, /RESTART-PERSISTENCE INTERPLAY \(deliverable 4\)/, 'the interplay is documented');
  assert.match(s57Raw, /400ms debounced ui-prefs\s*\n\/\/ 'exportQueue' snapshot covers them like any queued job/, 'the snapshot ride is documented');
  assert.match(s57Raw, /NEVER auto-resumed - the task-71 contract/, 'the never-auto-resume contract stands');
  assert.match(s57Raw, /snapshot-carrying jobs \(projectList renders, S55-B-style\s*\n\/\/ queue jobs\) are excluded from the snapshot/, 'the snapshot boundary is documented');
  // the batch jobs ride the funnel -> the queue IS the persistence carrier
  assert.match(s57Code, /const added = enqueueQueueJobs\(\[spec\]\);/, 'the batch rides the funnel (persistence comes free)');
});

test('S57-B: i18n - the batch keys resolve in BOTH catalogs + help row + README bullet', () => {
  const keys = [
    'toolbar.batchrender', 'toolbar.batchrender.title', 'batchrender.aria', 'batchrender.title',
    'batchrender.close.aria', 'batchrender.close.title', 'batchrender.source.head',
    'batchrender.source.queue', 'batchrender.source.projects', 'batchrender.source.queue.note',
    'batchrender.source.projects.note', 'batchrender.source.empty.queue', 'batchrender.source.empty.projects',
    'batchrender.refresh', 'batchrender.refresh.title', 'batchrender.select.all', 'batchrender.select.none',
    'batchrender.restart.note', 'batchrender.plan.head', 'batchrender.plan.empty', 'batchrender.plan.meta',
    'batchrender.plan.cycle', 'batchrender.warn.head', 'batchrender.state.pending',
    'batchrender.state.rendering', 'batchrender.state.succeeded', 'batchrender.state.failed',
    'batchrender.state.skipped', 'batchrender.badge.pool', 'batchrender.badge.live',
    'batchrender.start', 'batchrender.start.title', 'batchrender.stop', 'batchrender.stop.title',
    'batchrender.resume', 'batchrender.resume.title', 'batchrender.progress',
    'batchrender.running.status', 'batchrender.done.status', 'batchrender.summary',
    'batchrender.summary.errors.head', 'batchrender.error.line', 'batchrender.resume.none',
    'batchrender.started.toast', 'batchrender.done.toast', 'batchrender.runfail',
    'batchrender.stopped', 'batchrender.canceled', 'batchrender.execute.nojob',
    'batchrender.execute.nopath', 'batchrender.execute.enqueuefail', 'batchrender.execute.renderfail',
    'batchrender.project.readfail', 'batchrender.project.parsefail', 'batchrender.project.badshape',
    'help.row.batchrender', 'help.row.batchrender.keys'
  ];
  for (const k of keys) {
    // each key appears in both the en and the zh-CN catalog blocks
    const hits = [...i18nJs.matchAll(new RegExp(`'${k.replace(/\./g, '\\.')}':`, 'g'))];
    assert.ok(hits.length >= 2, `${k} must appear in BOTH catalogs (found ${hits.length})`);
  }
  // the zh side is natural product Chinese, not a copy of the English
  assert.match(i18nJs, /'batchrender\.start': '▶ 开始批量'/);
  assert.match(i18nJs, /'batchrender\.resume': '↻ 续跑剩余'/);
  assert.match(i18nJs, /'batchrender\.summary': '\{succeeded\} 成功，\{failed\} 失败，\{skipped\} 跳过'/);
  assert.notEqual(i18nJs.match(/'toolbar\.batchrender': '([^']+)'/g)[1], "'toolbar.batchrender': '🤖 Unattended batch'");
  // the help modal grows the batch-render row
  assert.match(appJs, /\[t\('help\.row\.batchrender'\), t\('help\.row\.batchrender\.keys'\)\]/, 'the help row is wired');
  // the README documents the feature
  assert.match(readmeMd, /Unattended batch \(S57-B\)/, 'the README bullet stands');
});

test('S57-B: ?dev=1 hooks expose the batch render session for automation parity', () => {
  const dev = appJs.match(/window\.__novacut = \{([\s\S]*?)\n    \};/);
  assert.ok(dev, 'the __novacut block not found');
  assert.match(dev[1], /openBatchRender, closeBatchRender, brStartClick, brStopClick, brResumeClick,/, 'the GUI entry points ride');
  assert.match(dev[1], /getBatchRenderSession: \(\) => \(\{/, 'the session-state hook rides');
  assert.match(dev[1], /getBatchRenderPlan: \(\) => brLastPlan,/, 'the plan snapshot hook rides');
  assert.match(dev[1], /getBatchRenderResults: \(\) => \(brResults \? brResults\.slice\(\) : null\),/, 'the results hook rides');
});

// ---------------------------------------------------------------------------
// Sprint 58B (task-101): Automation Chains GUI on top of the S58-A chains
// engine (renderer/js/chain.js stays READ-ONLY): the Studio chain card, the
// chain-builder dialog (ordered step list + params + composed-patch preview),
// the ONE-undo apply through the recipe execution path, the surfaced ABORT
// policy + the documented unsupported-op boundary, the chains.json library
// persistence and the ?dev=1 hooks.
// ---------------------------------------------------------------------------

// The S58-B section slice: the app.js code between the section header and the
// boot marker (the code-only half strips line comments so the history-free
// assertions cannot be fooled by the documenting header).
const s58Start = appJs.indexOf('---------- Sprint 58B (task-101): AUTOMATION CHAINS GUI ----------');
const s58End = appJs.indexOf('// ---------- boot ----------');
const s58Code = s58Start >= 0 && s58End > s58Start
  ? appJs.slice(s58Start, s58End).replace(/\/\/.*$/gm, '')
  : '';

test('S58-B: the chain card + builder dialog ride the house placement', () => {
  for (const id of [
    'chain-card', 'chain-build', 'chain-state', 'chain-list', 'chain-empty',
    'chain-modal', 'cb-close', 'cb-cancel', 'cb-add', 'cb-step-count',
    'cb-steps', 'cb-steps-empty', 'cb-name', 'cb-desc', 'cb-preview-meta',
    'cb-preview-error', 'cb-plan', 'cb-ops', 'cb-warnings', 'cb-save', 'cb-apply',
    'lbl-cb-steps'
  ]) {
    assert.ok(htmlIds.has(id), `#${id} must exist in index.html`);
  }
  // the LIBRARY card rides the Studio panel after the template card (the
  // S54-B/S56-B card precedents); the BUILDER dialog follows #batchrender-modal
  // (the S55-B/S57-B dialog order)
  const pv = html.indexOf('id="project-view"');
  const tc = html.indexOf('id="template-card"');
  const cc = html.indexOf('id="chain-card"');
  const promo = html.indexOf('data-i18n="studio.promo"');
  assert.ok(pv > 0 && tc > 0 && tc < cc && cc < promo, 'the chain card rides the Studio panel (template-card precedent)');
  const brm = html.indexOf('id="batchrender-modal"');
  const chm = html.indexOf('id="chain-modal"');
  assert.ok(brm > 0 && chm > brm, 'the dialog follows #batchrender-modal');
  // the list + state surfaces announce like the card precedents
  assert.match(html, /id="chain-list" class="macro-list" role="list"/, 'the list announces as a list');
  assert.match(html, /id="cb-steps" class="cb-steps" role="list"/, 'the step list announces as a list');
  assert.match(html, /id="cb-plan" class="cb-plan" role="list"/, 'the plan preview announces as a list');
  const stateTag = html.match(/<span id="chain-state"([^>]*)>/);
  assert.ok(stateTag && !stateTag[1].includes('data-i18n='), '#chain-state is t()-at-render');
  // the ABORT policy note rides the builder (deliverable 1: the policy is surfaced)
  assert.match(html, /data-i18n="chain\.policy\.note"/, 'the policy note is extracted markup');
  // the Esc sweep closes the dialog (the S57-B sweep line precedent)
  assert.match(appJs, /\$\('chain-modal'\)\.classList\.add\('hidden'\); \/\/ Sprint 58B/, 'the Esc sweep closes the dialog');
  // boot wiring + the engine imports
  assert.match(appJs, /import \* as chainEngine from '\.\/chain\.js';/, 'the engine import must stand');
  assert.match(appJs, /import \{ RECIPE_FORMAT, RECIPE_VERSION \} from '\.\/recipes\.js';/, 'the recipe envelope imports ride');
  assert.match(appJs, /wireChainLibrary\(\);\s+\/\/ Sprint 58B \(task-101\)/, 'boot wires the card + dialog');
  assert.match(css, /\.cb-body \{ display: grid; grid-template-columns: 1fr 1\.1fr; gap: 22px; \}/, 'the two-pane body mirrors the S57-B grid');
  assert.match(css, /@media \(max-width: 900px\) \{ \.cb-body \{ grid-template-columns: 1fr; \} \}/, 'the body collapses on narrow windows');
});

test('S58-B: the step list - add/remove/reorder + the recipe/preset selector', () => {
  assert.match(s58Code, /function cbAddStep\(\) \{/, 'the add-step action exists');
  assert.match(s58Code, /if \(cbSteps\.length >= chainEngine\.CHAIN_LIMITS\.steps\) \{/, 'the add refuses at the engine step cap');
  assert.match(s58Code, /toast\(t\('chain\.steps\.full', \{ max: chainEngine\.CHAIN_LIMITS\.steps \}\), 'warn', 5200\);/, 'the cap toast rides');
  assert.match(s58Code, /cbSteps\.push\(\{ kind: 'recipe', id: firstRecipe, rows: \[\], pw: '', ph: '', pf: '' \}\);/, 'a new step starts as a recipe step');
  assert.match(s58Code, /function cbRemoveStep\(i\) \{\r?\n\s*cbSteps\.splice\(i, 1\);/, 'remove splices the step out');
  // reorder = splice-out + splice-in at j (the order is the chain contract)
  assert.match(s58Code, /function cbMoveStep\(i, delta\) \{/, 'the move action exists');
  assert.match(s58Code, /const \[step\] = cbSteps\.splice\(i, 1\);\r?\n\s*cbSteps\.splice\(j, 0, step\);/, 'reorder re-inserts at the new index');
  // every row carries ▲/▼/🗑 (renderChainSteps builds them)
  assert.match(s58Code, /mkBtn\('▲', t\('chain\.step\.up\.title', \{ n: i \+ 1 \}\), \(\) => cbMoveStep\(i, -1\), i === 0\)/, 'every row carries ▲');
  assert.match(s58Code, /mkBtn\('▼', t\('chain\.step\.down\.title', \{ n: i \+ 1 \}\), \(\) => cbMoveStep\(i, 1\), i === cbSteps\.length - 1\)/, 'every row carries ▼');
  assert.match(s58Code, /mkBtn\('🗑', t\('chain\.step\.remove\.title', \{ n: i \+ 1 \}\), \(\) => cbRemoveStep\(i\)\)/, 'every row carries 🗑');
  // the selector is ONE select over both registries (Recipes + Presets optgroups)
  assert.match(s58Code, /sel\.value = \(step\.kind === 'preset' \? 'pre:' : 'rec:'\) \+ step\.id;/, 'the selector value encodes kind + id');
  assert.match(s58Code, /o\.value = 'rec:' \+ rid;/, 'recipe options ride BUILTIN_RECIPES');
  assert.match(s58Code, /for \(const pid of PRESET_IDS\) \{/, 'preset options ride PRESET_IDS');
  // a kind switch resets the params surface (the override rows belong to the
  // previous recipe's op set - the comment documents it, the code resets it)
  assert.match(s58Code, /step\.rows = \[\];/, 'the params surface resets on a kind switch');
  // recipe param overrides: op-keyed rows (the engine's params contract)
  assert.match(s58Code, /step\.rows\.push\(\{ op: opNames\[0\] \|\| '', key: '', value: '' \}\);/, 'an override row appends');
  // preset params: width/height/fps overrides (blank = preset default)
  assert.match(s58Code, /mk\('pw', 'chain\.params\.width\.aria'/, 'the preset width override rides');
  // the builder state -> the engine chain (buildChain is the strict constructor)
  assert.match(s58Code, /function cbBuildChain\(\) \{/, 'the chain builder exists');
  assert.match(s58Code, /return chainEngine\.buildChain\(steps, opts\);/, 'the builder rides buildChain');
});

test('S58-B: the patch preview - chainToPatch plan + ops + warnings, recomputed live', () => {
  assert.match(s58Code, /function cbRecompute\(\) \{/, 'the live recompute exists');
  // compose: build -> chainToPatch (the default registry = BUILTIN_RECIPES)
  assert.match(s58Code, /const chain = cbBuildChain\(\);/, 'the recompute builds the chain');
  assert.match(s58Code, /res = chainEngine\.chainToPatch\(chain, state\.project\);/, 'the recompute composes against the live project');
  // the per-step plan preview (the engine's plan: kind/ref/name/opNames/overrides)
  assert.match(s58Code, /for \(const p of patch\.plan\) \{/, 'the plan rows ride patch.plan');
  assert.match(s58Code, /p\.opNames\.some\(op => CHAIN_UNSUPPORTED_OPS\.includes\(op\)\)/, 'the plan flags unsupported steps');
  assert.match(s58Code, /chip\.textContent = t\('chain\.plan\.overrides', \{ n: p\.overrides \}\);/, 'override counts ride the plan chips');
  // the composed op list (patch.ops - the exact data APPLY feeds executeRecipe)
  assert.match(s58Code, /for \(const o of patch\.ops\) \{/, 'the op rows ride patch.ops');
  assert.match(s58Code, /badge\.textContent = '#' \+ \(o\.step \+ 1\);/, 'every op row carries its chain step');
  // the meta line counts steps + ops + the engine's policy
  assert.match(s58Code, /t\('chain\.preview\.meta', \{ steps: patch\.stepCount, ops: patch\.ops\.length, policy: patch\.policy \}\)/, 'the meta counts steps/ops/policy');
  // the refusal verdict rides role="alert" (the #br-cycle-error precedent)
  assert.match(html, /id="cb-preview-error" class="eq-cycle-error hidden" role="alert"/, 'the refusal banner announces');
  assert.match(s58Code, /errEl\.textContent = t\('chain\.preview\.refused', \{ errors: res\.errors\.join\(' · '\) \}\);/, 'the engine errors surface verbatim');
  // engine warnings ride the S55-B warnline precedent
  assert.match(s58Code, /cbWarnLine\(warnHost, t\('batch\.warnline', \{ w: String\(w\) \}\)\);/, 'warnings ride the house line');
  // every builder mutation recomputes (name/desc inputs + step mutations)
  assert.match(appJs, /if \(nameEl\) nameEl\.addEventListener\('input', cbRecompute\);/, 'the name input recomputes');
  assert.match(appJs, /if \(descEl\) descEl\.addEventListener\('input', cbRecompute\);/, 'the description input recomputes');
  assert.match(s58Code, /function cbMoveStep\(i, delta\) \{\r?\n(?:[^\r\n]*\r?\n)*?\s*cbRecompute\(\);\r?\n\}/, 'reorder recomputes');
});

test('S58-B: APPLY - the composed patch rides executeRecipe inside ONE undo scope', () => {
  // the section header documents the one-undo contract
  assert.match(appJs, /ONE UNDO SCOPE \(deliverable 1\)/, 'the one-undo contract is documented');
  // the refusal guards run BEFORE the history push (abort-consistent)
  assert.match(s58Code, /if \(!res \|\| !res\.ok \|\| !res\.patch\) \{/, 'a refused composition never applies');
  const unsupIdx = s58Code.indexOf('const unsupported = chainUnsupportedOps(patch);');
  const histIdx = s58Code.indexOf('pushHistory();');
  assert.ok(unsupIdx >= 0 && histIdx > unsupIdx, 'the unsupported-op refusal precedes the history push');
  // ONE pushHistory wraps the whole run (the S22/S47 bulk pattern)
  assert.match(appJs, /pushHistory\(\); \/\/ ONE undo step for the whole chain \(the S22\/S47 bulk pattern\)/, 'the run pushes ONE history entry');
  // patch.ops ride THE recipe execution path: the ops wrapped in the recipe envelope
  assert.match(s58Code, /format: RECIPE_FORMAT,/, 'the envelope carries RECIPE_FORMAT');
  assert.match(s58Code, /version: RECIPE_VERSION,/, 'the envelope carries RECIPE_VERSION');
  assert.match(s58Code, /steps: patch\.ops\.map\(o => \(\{ op: o\.op, args: o\.args \}\)\)/, 'patch.ops feed the recipe steps verbatim');
  assert.match(s58Code, /const projectApi = \{ run: async \(op, args\) => chainRunOp\(op, args\) \};/, 'the GUI project-api rides chainRunOp');
  assert.match(s58Code, /const out = await executeRecipe\(projectApi, recipe\);/, 'the run rides executeRecipe');
  // the applier surface is HISTORY-FREE by contract (the code-only slice: no
  // pushHistory call anywhere inside chainRunOp's section)
  assert.ok(s58Code.length > 1000, 'the S58-B section slice must stand');
  const runStart = s58Code.indexOf('async function chainRunOp(op, args) {');
  const applyStart = s58Code.indexOf('async function applyChain() {');
  assert.ok(runStart >= 0 && applyStart > runStart, 'chainRunOp precedes applyChain');
  const runCode = s58Code.slice(runStart, applyStart);
  assert.ok(!/pushHistory\(\)/.test(runCode), 'the applier never pushes history (ONE undo scope holds)');
  // commit=false mutators ride where they exist (props/mix/brand)
  assert.match(runCode, /setBrand\(patch, false\);/, 'brand rides setBrand commit=false');
  assert.match(runCode, /setMix\(patch, false\);/, 'mix rides setMix commit=false');
  // the timeline surgery mirrors the store contracts history-free
  assert.match(runCode, /const clip = makeClip\(media, a\.at\);/, 'add mirrors addClipToTrack with makeClip');
  assert.match(runCode, /reconcileTrack\(track\);\r?\n\s*selectClip\(right\.id\);\r?\n\s*emit\('change'\);\r?\n\s*return \{ newClipId: right\.id/, 'split mirrors splitClipAt (reconcile + select)');
  // the runnable surface covers the CLI recipe op set minus the documented boundary
  for (const op of ['preset', 'import', 'add', 'split', 'trim', 'move', 'props', 'transition', 'delete', 'subtitle-add', 'subtitle-import', 'subtitle-style', 'marker', 'brand', 'mix']) {
    assert.match(runCode, new RegExp(`case '${op}': \\{`), `the applier runs the ${op} op`);
  }
  // APPLY disables while a refusal/unsupported verdict stands (the preview gates it)
  assert.match(s58Code, /apply\.disabled = cbApplying \|\| !patch \|\| chainUnsupportedOps\(patch\)\.length > 0;/, 'the unsupported verdict disables APPLY');
  assert.match(s58Code, /save\.disabled = cbApplying \|\| !cbCanBuild;/, 'save needs a buildable chain');
});

test('S58-B: the ABORT policy - failedStep + errors toast, exact rollback, nothing partial', () => {
  assert.match(appJs, /ABORT POLICY SURFACED \(FAILING_STEP_POLICY='abort'\)/, 'the abort policy is documented');
  // the rollback snapshot rides the macro.js contract
  assert.match(s58Code, /const before = JSON\.stringify\(state\.project\);/, 'the pre-apply snapshot exists');
  // mid-apply failure: undo the ONE entry + restore the snapshot exactly
  assert.match(s58Code, /if \(out\.failedStep !== null && out\.failedStep !== undefined\) \{/, 'the failed step is detected');
  assert.match(s58Code, /undo\(\);\r?\n\s*state\.project = JSON\.parse\(before\);\r?\n\s*state\.selection = new Set\(\);/, 'the rollback undoes + restores exactly');
  // the refusal toast names the failed step + op + message
  assert.match(s58Code, /toast\(t\('chain\.apply\.fail', \{\r?\n\s*step: out\.failedStep \+ 1,\r?\n\s*op: \(fail && fail\.op\) \|\| '\?',\r?\n\s*message: \(fail && fail\.error\) \|\| '\?'\r?\n\s*\}\), 'bad', 9000\);/, 'the fail toast names step/op/message');
  assert.match(s58Code, /setStatus\(t\('chain\.apply\.fail\.status'\)\);/, 'the status bar reports the refusal');
  // the catch path (unexpected divergence) rolls back the same way
  assert.match(appJs, /\/\/ unexpected applier divergence: the same exact rollback/, 'the catch path rolls back exactly');
  // the refused-composition path toasts without ever touching history
  assert.match(s58Code, /toast\(t\('chain\.apply\.refused', \{ errors: \(res && res\.errors \? res\.errors\.join\(' · '\) : ''\) \}\), 'bad', 9000\);/, 'the refusal toast rides');
  // the unsupported-op boundary refuses the WHOLE chain before the first mutation
  assert.match(appJs, /const CHAIN_UNSUPPORTED_OPS = \[/, 'the boundary set is declared');
  assert.match(appJs, /'autocut', 'filler-clean', 'shorts-materialize',/, 'the pipeline ops are the boundary');
  assert.match(appJs, /'cover-generate', 'broll-suggest'/, 'the read-only deliverable ops are the boundary');
  assert.match(appJs, /UNSUPPORTED \(refused before ANY mutation, CHAIN_UNSUPPORTED_OPS\)/, 'the boundary is documented');
  assert.match(s58Code, /toast\(t\('chain\.apply\.unsupported', \{ ops: unsupported\.join\(', '\) \}\), 'bad', 9000\);/, 'the unsupported toast names the ops');
  // the engine's own abort contract is never contradicted: the applier refuses
  // via throws (executeRecipe captures them as the failed step)
  assert.match(s58Code, /throw new Error\(`unknown op "\$\{op\}"`\)/, 'the defensive net throws');
});

test('S58-B: the library - chains.json via the EXISTING userData IPC + strict/all-or-nothing', () => {
  // the documented choice: a dedicated userData file (the S56-B precedent)
  assert.match(appJs, /PERSISTENCE \(documented choice\): <userData>\/chains\.json/, 'the persistence choice is documented');
  assert.match(s58Code, /chainLibPath = ud \+ '\\\\chains\.json';/, 'the library is a dedicated userData file');
  assert.match(s58Code, /window\.api\.readProject\(await getChainLibraryPath\(\)\)/, 'read rides the existing readProject IPC');
  assert.match(s58Code, /window\.api\.writeProject\(await getChainLibraryPath\(\), json\)/, 'write rides the existing writeProject IPC');
  // the engine owns the shapes: strict write / all-or-nothing load
  assert.match(s58Code, /chainEngine\.serializeChainLibrary\(chainLibrary\);/, 'persist rides serializeChainLibrary (strict)');
  assert.match(s58Code, /chainEngine\.deserializeChainLibrary\(text\)/, 'load rides deserializeChainLibrary');
  assert.match(appJs, /ALL-OR-NOTHING \(the engine contract\)/, 'the all-or-nothing contract is documented');
  assert.match(appJs, /the engine never half-loads - one\r?\n\/\/ bad entry refuses the whole library/, 'the load refusal is documented');
  // boot restore before the first render + the list paint (the loadMacroLibrary precedent)
  assert.match(appJs, /try \{ await loadChainLibrary\(\); \} catch \(e\) \{ \/\* library restore must never block boot \*\/ \}/, 'boot restores the library');
  assert.match(appJs, /renderChainList\(\); \/\/ Sprint 58B: the chain card's list \+ library state text/, 'boot paints the list');
  // the locale switch re-renders the rows + the open builder (the S55-B precedent)
  assert.match(appJs, /renderChainList\(\);\r?\n\s*const cbModal = \$\('chain-modal'\);/, 'the locale switch re-renders the chain list');
  // row actions: ▶ Load (into the builder) + ✎ rename + 🗑 delete (house direct pattern)
  assert.match(s58Code, /actions\.appendChild\(mkBtn\(t\('chain\.load'\), t\('chain\.load\.title', \{ name \}\), \(\) => openChainBuilder\(chainDoc\)\)\);/, 'every row carries ▶ Load');
  assert.match(s58Code, /actions\.appendChild\(mkBtn\('✎', t\('chain\.rename\.title', \{ name \}\), \(\) => openRenameDialog\('chain', \{ id: name, name \}\)\)\);/, 'every row carries ✎ rename');
  assert.match(s58Code, /actions\.appendChild\(mkBtn\('🗑', t\('chain\.delete\.title', \{ name \}\), \(\) => deleteChainEntry\(name\)\)\);/, 'every row carries 🗑 delete');
  assert.match(s58Code, /delete chainLibrary\[name\];\r?\n\s*void persistChainLibrary\(\);\r?\n\s*renderChainList\(\);\r?\n\s*toast\(t\('chain\.deleted'/, 'delete is the house direct pattern');
  // the rename rides the rename dialog's chain mode (the key IS the name)
  assert.match(appJs, /chain: \{ title: 'chain\.rename\.dialog\.title', label: 'chain\.rename\.dialog\.label' \}/, 'the chain mode rides RENAME_COPY');
  assert.match(appJs, /if \(mode === 'chain'\) d\.input\.maxLength = CHAIN_NAME_MAX_UI;/, 'the rename input caps at the engine mirror');
  assert.match(appJs, /if \(d\.mode === 'chain'\) \{\r?\n\s*renameChainEntry\(d\.targetId, next\.slice\(0, CHAIN_NAME_MAX_UI\)\);/, 'the chain confirm renames');
  assert.match(s58Code, /if \(Object\.hasOwn\(chainLibrary, clean\)\) \{/, 'the rename guards collisions');
  // save: cap on NEW names + same-name overwrite (the cover-plans precedent)
  assert.match(s58Code, /const CHAINS_MAX = 64;/, 'the cap mirrors the card precedents');
  assert.match(s58Code, /if \(!Object\.hasOwn\(lib, name\) && keys\.length >= CHAINS_MAX\) \{/, 'a new name respects the cap');
  assert.match(appJs, /Same name =\r?\n\/\/ overwrite \(the cover-plans precedent/, 'the overwrite semantics are documented');
  assert.match(appJs, /toast\(t\('chain\.name\.empty'\), 'warn'\); return; \} \/\/ keep the dialog open/, 'an empty name keeps the dialog open');
  // the load maps the engine's canonical steps back onto the editor state
  assert.match(s58Code, /if \(chainDoc && Array\.isArray\(chainDoc\.steps\) && chainDoc\.steps\.length\) \{/, 'the builder loads a library chain');
  assert.match(s58Code, /base\.kind = 'recipe';\r?\n\s*base\.id = s\.recipeId;/, 'recipe steps map back');
  assert.match(s58Code, /base\.kind = 'preset';/, 'preset steps map back');
});

test('S58-B: i18n - the chain keys resolve in BOTH catalogs + help row + README bullet', () => {
  const keys = [
    'chain.title', 'chain.hint', 'chain.build', 'chain.build.title', 'chain.idle',
    'chain.empty', 'chain.row.summary', 'chain.load', 'chain.load.title',
    'chain.rename.title', 'chain.delete.title', 'chain.saved', 'chain.saved.status',
    'chain.deleted', 'chain.rename.done', 'chain.rename.exists',
    'chain.rename.dialog.title', 'chain.rename.dialog.label', 'chain.library.full',
    'chain.name.empty', 'chain.build.fail', 'chain.save.fail', 'chain.modal.aria',
    'chain.modal.title', 'chain.close.aria', 'chain.close.title', 'chain.name.head',
    'chain.name.label', 'chain.desc.label', 'chain.steps.head', 'chain.step.add',
    'chain.step.add.title', 'chain.step.count', 'chain.steps.empty', 'chain.steps.full',
    'chain.step.select.aria', 'chain.step.recipe.group', 'chain.step.preset.group',
    'chain.step.up.title', 'chain.step.down.title', 'chain.step.remove.title',
    'chain.params.head', 'chain.params.add', 'chain.params.add.title',
    'chain.params.op.aria', 'chain.params.key.ph', 'chain.params.value.ph',
    'chain.params.value.aria', 'chain.params.remove.title', 'chain.params.width.aria',
    'chain.params.height.aria', 'chain.params.fps.aria', 'chain.policy.note',
    'chain.preview.head', 'chain.preview.meta', 'chain.preview.refused',
    'chain.preview.unsupported', 'chain.ops.head', 'chain.ops.empty',
    'chain.plan.kind.recipe', 'chain.plan.kind.preset', 'chain.plan.overrides',
    'chain.plan.unsupported.title', 'chain.apply', 'chain.apply.title',
    'chain.save', 'chain.save.title', 'chain.apply.done', 'chain.apply.done.status',
    'chain.apply.fail', 'chain.apply.fail.status', 'chain.apply.refused',
    'chain.apply.unsupported', 'chain.unnamed', 'chain.import.dup',
    'chain.import.fail', 'chain.transition.nonext',
    'help.row.chain', 'help.row.chain.keys'
  ];
  for (const k of keys) {
    // each key appears in both the en and the zh-CN catalog blocks
    const hits = [...i18nJs.matchAll(new RegExp(`'${k.replace(/\./g, '\\.')}':`, 'g'))];
    assert.ok(hits.length >= 2, `${k} must appear in BOTH catalogs (found ${hits.length})`);
  }
  // the zh side is natural product Chinese, not a copy of the English
  assert.match(i18nJs, /'chain\.apply': '▶ 应用链'/);
  assert.match(i18nJs, /'chain\.build': '🛠 构建链…'/);
  assert.match(i18nJs, /'chain\.row\.summary': '\{steps\} 步 · \{ops\} 个操作'/);
  assert.notEqual(i18nJs.match(/'chain\.title': '([^']+)'/g)[1], "'chain.title': '🔗 Automation chains'");
  // the help modal grows the chain row
  assert.match(appJs, /\[t\('help\.row\.chain'\), t\('help\.row\.chain\.keys'\)\]/, 'the help row is wired');
  // the README documents the feature
  assert.match(readmeMd, /Automation chains \(S58-B\)/, 'the README bullet stands');
});

test('S58-B: ?dev=1 hooks expose the builder + library session for automation parity', () => {
  const dev = appJs.match(/window\.__novacut = \{([\s\S]*?)\n    \};/);
  assert.ok(dev, 'the __novacut block not found');
  assert.match(dev[1], /openChainBuilder, closeChainBuilder, cbAddStep, cbRemoveStep, cbMoveStep,/, 'the builder entry points ride');
  assert.match(dev[1], /applyChain, saveChainToLibrary, renameChainEntry, deleteChainEntry, CHAINS_MAX,/, 'the library actions ride');
  assert.match(dev[1], /getChainLibrary: \(\) => chainListEntries\(\)\.map\(\(\[name, c\]\) => \(\{ name, steps:/, 'the library read hook rides');
  assert.match(dev[1], /getChainSession: \(\) => \(\{/, 'the session-state hook rides');
  assert.match(dev[1], /getChainPatch: \(\) => cbLastPatch/, 'the composition-verdict hook rides');
});

/* =====================================================================
   Sprint 59 (task-102) - Phase-7 Polish + Audit: the pre-gate pass over
   ALL phase-7 surfaces (S53-B queue v2, S54-B macro recorder, S55-B
   batch-from-data, S56-B template library, S57-B unattended batch
   render, S58-B automation chains). Same hermetic static-assert pattern
   as the blocks above: read the shipped files, pin the contracts;
   nothing launches Electron. The S59 fixes these pins lock:
     - the Esc sweep now carries the runtime-built template-save dialog
       (its build comment promised the sweep close; the line was missing);
     - the chain param editor's key input carries its OWN accessible name
       (it borrowed the op select's - two controls, one row, one name);
     - the phase-7 chip/badge/overlay inks re-measured against their real
       grounds: the brand-pink + mint TEXT inks and both recording
       gradients fell under AA; hue-locked lightness-only tokens now
       carry them (--nc-accent-ink / --nc-status-ok / the retokenized
       --nc-danger / the darkened gradients) and the skipped plan row
       drops its opacity dim (it dragged the chip ink to 3.34);
     - the zh side: S58-B's curly-quote drift normalized to the house
       「」 style, three machine-feel strings re-worded, and the two
       English "Studio" help-row leaks re-pointed at the 工作室 house
       term (the S43/S51 recomputing + naturalness pattern).
   ===================================================================== */

test('S59: the Esc sweep + focus manager cover every phase-7 dialog (incl. the runtime-built template-save)', () => {
  // the sweep line that was MISSING - the template-save dialog's build
  // comment already documented the stance ("Esc from the dialog's buttons
  // reaches the wireKeys sweep instead (which closes this dialog too)");
  // the sweep now carries it (the S47/S48/S49 runtime-dialog precedent)
  assert.match(appJs, /if \(templateSaveDlg && !templateSaveDlg\.root\.classList\.contains\('hidden'\)\) closeTemplateSaveDialog\(\);/,
    'the sweep must close the runtime-built template-save dialog when focus sits on its buttons');
  // the dialog root is a focus-manager .modal root (class + semantics),
  // built BEFORE wireModalFocus() so the S19-B MutationObserver adopts it
  assert.match(appJs, /root\.id = 'template-save-modal';\s*\n\s*root\.className = 'modal hidden';\s*\n\s*root\.setAttribute\('role', 'dialog'\);\s*\n\s*root\.setAttribute\('aria-modal', 'true'\);/,
    'the template-save dialog must ride the .modal hidden + dialog semantics the focus manager adopts');
  const buildAt = appJs.indexOf('wireTemplateLibrary();');
  const focusAt = appJs.indexOf('wireModalFocus();');
  assert.ok(buildAt > 0 && focusAt > 0 && buildAt < focusAt,
    'the template dialog must be built before wireModalFocus() (the S19-B adoption order)');
  // the three static phase-7 modals ride the same roots (S19-B adoption)
  for (const id of ['batch-modal', 'batchrender-modal', 'chain-modal']) {
    assert.match(html, new RegExp('<div id="' + id + '" class="modal hidden" role="dialog" aria-modal="true"'),
      `#${id} must be a .modal hidden root with dialog semantics for the focus manager`);
  }
  // the macro card is a PANEL by design (a recording session must stay
  // visible while the user edits) - it owns no modal; its name/rename
  // dialogs ride the shared rename dialog, which the sweep already covers
  assert.match(appJs, /openRenameDialog\('macroNew', \{/, 'macro recording names ride the rename dialog');
  assert.match(appJs, /openRenameDialog\('macro', \{ id: entry\.id, name: entry\.name \}\)/, 'macro rename rides the rename dialog');
  assert.match(appJs, /if \(renameDlg && !renameDlg\.root\.classList\.contains\('hidden'\)\) closeRenameDialog\(\);/,
    'the sweep closes the rename dialog the macro card rides');
});

test('S59: contrast - the phase-7 chip/badge/overlay inks hold WCAG AA on their real grounds', () => {
  // The S59 audit measured every phase-7 text-adjacent color against its
  // ACTUAL background (the chip's own pastel ground / the row it rides) and
  // darkened hue-locked (the S43/S46/S51 stance - lightness moves, hues
  // don't): --nc-danger #D93B3B -> #C62828 (H 0.0; the cycle banner + the
  // failed chips measured 4.17/4.11), the brand-pink TEXT inks re-pointed
  // at --nc-accent-ink #C2255C (H 339.0; the seq badges / dep chips / row
  // refs / recording state / rendering status measured 2.40-2.91), the
  // succeeded status mint -> --nc-status-ok (H 166.4 family; mint measured
  // 1.66 on blush-50), and both recording gradients darkened for their
  // white ink (2.78/3.41 -> 5.47/5.61). This pin recomputes the ratios
  // from the shipped CSS so a future color edit cannot silently regress it.
  const lum = (r, g, b) => {
    const f = (c) => { c /= 255; return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4); };
    return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
  };
  const ratio = (fg, bg) => {
    const a = Math.max(lum(...fg), lum(...bg)), b = Math.min(lum(...fg), lum(...bg));
    return (a + 0.05) / (b + 0.05);
  };
  const hex6 = (h) => {
    const s = h.trim();
    const x = s.length === 4 ? '#' + s[1] + s[1] + s[2] + s[2] + s[3] + s[3] : s;
    return [parseInt(x.slice(1, 3), 16), parseInt(x.slice(3, 5), 16), parseInt(x.slice(5, 7), 16)];
  };
  // var() resolution through the :root token chain (first definition in
  // file order wins = the default theme; prefers-contrast: more re-points later)
  const resolve = (v) => {
    const varM = v.match(/^var\((--[\w-]+)\)$/);
    if (!varM) return v.trim();
    const m = css.match(new RegExp('--' + varM[1].slice(2) + ':\\s*([^;]+);'));
    assert.ok(m, `token ${varM[1]} must be defined`);
    return resolve(m[1]);
  };
  const ruleOf = (sel) => {
    const rule = css.match(new RegExp(sel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*\\{([^}]*)\\}'));
    assert.ok(rule, `${sel} rule missing from style.css`);
    return rule[1];
  };
  const colorOf = (sel) => {
    const m = ruleOf(sel).match(/color:\s*([^;]+);/);
    assert.ok(m, `${sel} must declare a color`);
    return hex6(resolve(m[1]));
  };
  const hueOf = ([r, g, b]) => {
    r /= 255; g /= 255; b /= 255;
    const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn;
    let h = 0;
    if (d) { if (mx === r) h = 60 * (((g - b) / d) % 6); else if (mx === g) h = 60 * ((b - r) / d + 2); else h = 60 * ((r - g) / d + 4); }
    if (h < 0) h += 360;
    return h;
  };
  const WHITE = hex6('#FFFFFF'), CREAM = hex6('#FFF7FB');
  const BLUSH50 = hex6('#FFF0F7'), BLUSH100 = hex6('#FFE1EF');
  const PINKWASH = hex6('#FFF3F3'), PINKBTN = hex6('#FFF0F0');

  // ---- 1. token level: every ground the retokenized inks actually ride ----
  const danger = hex6(resolve('var(--nc-danger)'));
  for (const [gname, bg] of [['white', WHITE], ['#FFF3F3 (cycle banner + failed rows)', PINKWASH], ['#FFF0F0 (danger buttons)', PINKBTN], ['blush-50 (failed status chips)', BLUSH50], ['blush-100 (dep-chip hover)', BLUSH100]]) {
    const r = ratio(danger, bg);
    assert.ok(r >= 4.5, `--nc-danger vs ${gname} = ${r.toFixed(2)} < 4.5 (WCAG AA)`);
  }
  const accentInk = hex6(resolve('var(--nc-accent-ink)'));
  for (const [gname, bg] of [['white (preview rows / op rows / card)', WHITE], ['cream', CREAM], ['blush-50 (seq badges / rendering chips)', BLUSH50], ['blush-100 (dep chips)', BLUSH100]]) {
    const r = ratio(accentInk, bg);
    assert.ok(r >= 4.5, `--nc-accent-ink vs ${gname} = ${r.toFixed(2)} < 4.5 (WCAG AA)`);
  }
  const statusOk = hex6(resolve('var(--nc-status-ok)'));
  assert.ok(ratio(statusOk, BLUSH50) >= 4.5, `--nc-status-ok vs blush-50 (succeeded chips) = ${ratio(statusOk, BLUSH50).toFixed(2)} < 4.5`);
  assert.ok(ratio(statusOk, WHITE) >= 4.5, `--nc-status-ok vs white (done queue rows) = ${ratio(statusOk, WHITE).toFixed(2)} < 4.5`);
  // the recording gradients: white ink >= 4.5 on BOTH hue-locked stops
  for (const stop of ['#C53030', '#C81E4B']) {
    const r = ratio(WHITE, hex6(stop));
    assert.ok(r >= 4.5, `white ink on recording gradient stop ${stop} = ${r.toFixed(2)} < 4.5`);
  }

  // ---- 2. selector pins: the phase-7 selectors ride the AA tokens ----
  const selectorPairs = [
    ['.eq-state', BLUSH50],                    // the .eq-row base ground
    ['.eq-dep-chip', BLUSH100],                // the chip's own ground
    ['.bt-preview-order', BLUSH50],            // the badge's own ground
    ['.bt-preview-line', WHITE],               // the white preview row
    ['.cb-op-step', WHITE],                    // the white op row
    ['.macro-state.rec', WHITE],               // the white Studio card
    ['.brs-plan-row.rendering .brs-status', BLUSH50],
    ['.brs-plan-row.succeeded .brs-status', BLUSH50],
    ['.brs-plan-row.failed .brs-status', BLUSH50], // the chip keeps its base ground
    ['.eq-cycle-error', PINKWASH],
    ['.cb-chip-bad', PINKWASH]
  ];
  for (const [sel, bg] of selectorPairs) {
    const r = ratio(colorOf(sel), bg);
    assert.ok(r >= 4.5, `${sel} ink vs ${bg.join(',')} = ${r.toFixed(2)} < 4.5 (WCAG AA)`);
  }
  // the dep-chip ✕ rides ink-soft on the chip's blush-100 (muted measured 4.39)
  const rmInk = colorOf('.eq-dep-rm');
  assert.ok(ratio(rmInk, BLUSH100) >= 4.5, `.eq-dep-rm ink vs blush-100 = ${ratio(rmInk, BLUSH100).toFixed(2)} < 4.5`);
  // the done queue-state chip rides status-ok on the base row ground
  assert.ok(ratio(colorOf('.eq-row.done .eq-state'), BLUSH50) >= 4.5, '.eq-row.done .eq-state vs blush-50 must hold AA');

  // ---- 3. the skipped plan row drops its opacity dim ----
  // the .8 row opacity dragged the muted status-chip ink to an effective
  // 3.34 on the blended ground; the plain chip (4.84) + the "Skipped" word
  // carry the state instead
  assert.ok(!/\.brs-plan-row\.skipped \{[^}]*opacity/.test(css), 'the skipped row must not dim via opacity (contrast)');
  assert.match(css, /\.brs-plan-row\.skipped \.brs-status \{ color: var\(--nc-text-muted\); \}/);

  // ---- 4. hue locks (the S45/S46/S51 stance: lightness moves, hues don't) ----
  assert.ok(Math.abs(hueOf(danger)) <= 3, `--nc-danger hue drifted to ${hueOf(danger).toFixed(1)}deg (was 0.0)`);
  assert.ok(Math.abs(hueOf(accentInk) - 339.0) <= 3, `--nc-accent-ink hue drifted to ${hueOf(accentInk).toFixed(1)}deg (was 339.0)`);
  for (const stop of ['#C53030', '#C81E4B']) {
    const h = hueOf(hex6(stop)), want = stop === '#C53030' ? 0.0 : 344.1;
    assert.ok(Math.abs(h - want) <= 3, `recording stop ${stop} hue drifted to ${h.toFixed(1)}deg (was ${want})`);
  }

  // ---- 5. high contrast keeps re-pointing (S19-B stance) ----
  const hc = css.match(/@media \(prefers-contrast: more\) \{([\s\S]*?)\n\}/);
  assert.ok(hc, 'no prefers-contrast: more block');
  assert.match(hc[1], /--nc-danger:\s*#B71C1C;/, 'HC danger steps one notch further (H 0.0 locked)');
  assert.match(hc[1], /--nc-accent-ink:\s*#A01B47;/, 'HC accent-ink re-points at the former HC accent-deep (H 340.2)');
  assert.ok(Math.abs(hueOf(hex6('#B71C1C'))) <= 3, 'the HC danger must keep the 0.0 hue family');
  assert.ok(Math.abs(hueOf(hex6('#A01B47')) - 340.2) <= 3, 'the HC accent-ink must keep the ~340 hue family');

  // ---- 6. stale-value guards: the pre-S59 inks must not survive ----
  assert.ok(!/linear-gradient\(135deg, #FF6B6B, #FF3D71\)/.test(css), 'the pre-S59 recording gradient must not survive');
  assert.ok(!/\.macro-state\.rec \{ color: var\(--pink\); \}/.test(css), '.macro-state.rec must ride the accent-ink token');
  assert.ok(!/\.brs-plan-row\.succeeded \.brs-status \{ color: var\(--mint\); \}/.test(css), 'the succeeded status must ride status-ok');
});

test('S59: a11y - the phase-7 interactive surfaces carry distinct, labelled, keyboard-operable controls', () => {
  // the chain param editor's key input carries its OWN accessible name now
  // (it borrowed the op select's - two controls in one row, one name)
  assert.match(appJs, /keyInput\.setAttribute\('aria-label', t\('chain\.params\.key\.aria', \{ n: ri \+ 1 \}\)\);/,
    'the key input must name itself');
  assert.ok(!/keyInput\.setAttribute\('aria-label', t\('chain\.params\.op\.aria'/.test(appJs),
    'the key input must not borrow the op select name');
  // the rest of the param editor keeps its labels (the S58-B contract stands)
  assert.match(appJs, /opSel\.setAttribute\('aria-label', t\('chain\.params\.op\.aria', \{ n: ri \+ 1 \}\)\);/);
  assert.match(appJs, /valInput\.setAttribute\('aria-label', t\('chain\.params\.value\.aria', \{ n: ri \+ 1 \}\)\);/);
  // the queue row controls keep their labels (the S53-B contract stands)
  assert.match(appJs, /prio\.setAttribute\('aria-label', t\('queue\.prio\.aria', \{ label: job\.label \}\)\);/);
  assert.match(appJs, /pick\.setAttribute\('aria-label', t\('queue.dep\.aria', \{ label: job\.label \}\)\);/);
  assert.match(appJs, /rm\.setAttribute\('aria-label', t\('queue\.dep\.remove\.aria', \{ dep: queueJobLabel\(depId\) \}\)\);/);
  // every phase-7 JS-built list carries list semantics (the rows are
  // role="listitem" in their builders - the S43 precedent)
  for (const id of ['macro-list', 'template-list', 'chain-list', 'bt-preview', 'br-list', 'br-plan', 'cb-steps', 'cb-plan']) {
    assert.match(html, new RegExp('id="' + id + '"[^>]*role="list"'), `#${id} must carry role="list"`);
  }
  // Enter/Space activation: every phase-7 row control is a native
  // <button>/<select>/<input>/<label>+checkbox, and the S19-B activation
  // guard keeps the global Space/Enter shortcuts from double-firing on them
  assert.match(appJs, /if \(\(actTag === 'button' \|\| actTag === 'a' \|\| actTag === 'summary' \|\| actRole === 'menuitem'\)/,
    'the S19-B native-activation guard stands');
  // the phase-7 state regions announce (aria-live) + the one phase-7
  // keyframe keeps its reduced-motion gate (the S54-B pin stands)
  assert.match(html, /id="macro-state" class="macro-state" aria-live="polite"/);
  assert.match(html, /id="br-progress" class="brs-progress hidden" aria-live="polite"/);
  assert.match(css, /@media \(prefers-reduced-motion: reduce\) \{ #macro-record\.recording \{ animation: none; \} \}/);
});

test('S59: i18n - the phase-7 zh strings hold the house quote style + the naturalness re-wording', () => {
  const zh = I18N.CATALOGS['zh-CN'];
  // S58-B shipped its chain toasts/titles with “” while S53-S57 rode 「」;
  // the S59 pass normalized the drift (the S43 house stance: interpolated
  // names ride 「」). No phase-7 family may carry the curly English quotes.
  const phase7 = /^(chain|queue|macro|batchrender|batch|template)\./;
  const offenders = Object.keys(zh).filter(k => phase7.test(k) && /[“”]/.test(zh[k]));
  assert.deepEqual(offenders, [], 'phase-7 zh strings must ride the house 「」 style');
  // the re-worded strings (read en+zh pair by pair; the machine-feel fixes)
  assert.equal(zh['queue.dep.title'], '此任务会等待所选任务完成');
  assert.equal(zh['macro.batch.done.status'], '批量应用完成：「{name}」应用于 {targets} 个片段');
  // the help-row house term: 工作室面板, not the English "Studio" leak
  // (the S54-B macro row already rode it; S56-B/S58-B now match)
  assert.equal(zh['help.row.projtpl.keys'], '工作室面板 → 📋 模板库');
  assert.equal(zh['help.row.chain.keys'], '工作室面板 → 🔗 自动化链');
  // the S59 key family resolves in BOTH catalogs (the a11y round-4 fix)
  for (const loc of ['en', 'zh-CN']) {
    const v = I18N.CATALOGS[loc]['chain.params.key.aria'];
    assert.equal(typeof v, 'string', `${loc} must carry chain.params.key.aria`);
    assert.ok(v.length > 0);
  }
  // the coverage bar stands with the new key (the i18n.test.mjs pin)
  assert.equal(I18N.coverageReport().pct, 100);
});

/* -------------------------------------------------------------------- S61-B
   Per-Platform Loudness GUI (task-107, research N37 phase-8 deep audio): the
   export-dialog LOUDNESS-TARGET picker on top of the S61-A engine
   (renderer/js/loudness.js - READ-ONLY) + the S65-A metering cross-check
   compose (renderer/js/metering.js - READ-ONLY). Static contract checks over
   index.html / app.js / style.css / the catalogs / README. Documented
   decisions the pins enforce:
     - SURFACE: the picker rides the export dialog's Finishing-touches column
       (the house's two candidates were this or the S40-B audio-chain card;
       the target IS an export decision, and the loudnorm checkbox it
       modifies already lives there). Fixed containers in HTML, chips
       runtime-built (the #acb-stages precedent).
     - TARGET DRIVES EXPORT: exportJobs carries loudnormTarget + the
       loudnormArgs-built loudnessFilter on EVERY job (the READ-ONLY
       exporter consumes only the boolean loudnorm - its final-mix stage is
       byte-parity-pinned with audiochain; the job keys are the app-side
       carrier). The GUI never hand-shapes a loudnorm string.
     - MASTER: masterToTarget composes (single-pass / two-pass with the
       session measurement), setMix arms loudnorm + persists the target in
       ONE undo step (the house ONE-undo stance).
     - MEASURED READOUT: measureLoudnessArgs is the contract shown; the
       verdict parses the session measurement text (the ?dev=1
       ingestLoudnessMeasure seam - a dedicated measure IPC is main.js/
       preload.js territory, out of this sprint's write scope) with
       readMeter('ebur128'/'astats') cross-checking the SAME text. */

test('S61-B: the loudness target picker exists, is labelled, and covers the engine registry', () => {
  // the fixed containers live in the export dialog (the documented surface
  // decision); only these ids are declared - the chips are runtime-built
  for (const id of ['exp-loud-target', 'exp-loud-chips', 'exp-loud-custom',
    'exp-loud-lufs', 'exp-loud-tp', 'exp-loud-target-sum',
    'exp-loud-master', 'exp-loud-measure', 'exp-loud-measure-out']) {
    assert.ok(htmlIds.has(id), `#${id} must exist in index.html`);
  }
  // the chip container carries group semantics + an accessible name; the two
  // dynamic lines announce (the S59-B a11y precedent)
  assert.match(html, /id="exp-loud-chips" class="loud-chips" role="group" data-i18n-aria="loud\.chips\.aria"/);
  assert.match(html, /id="exp-loud-target-sum" class="loud-target-sum" aria-live="polite"/);
  assert.match(html, /id="exp-loud-measure-out" class="loud-measure-out hidden" aria-live="polite"/);
  // the custom inputs carry the engine's product ranges as min/max
  // (loudness.js LUFS -40..-5, TP -9..0 - the GUI never clamps by hand;
  // targetFor repair owns the ranges)
  assert.match(html, /id="exp-loud-lufs" min="-40" max="-5"/);
  assert.match(html, /id="exp-loud-tp" min="-9" max="0"/);
  // both action buttons are labelled + titled
  assert.match(html, /id="exp-loud-master"[^>]*data-i18n="loud\.master"[^>]*data-i18n-title="loud\.master\.title"/);
  assert.match(html, /id="exp-loud-measure"[^>]*data-i18n="loud\.measure"[^>]*data-i18n-title="loud\.measure\.title"/);
  // the app imports the engine symbols (loudness.js READ-ONLY + the S65-A
  // metering cross-check compose) and resolves the picker through targetFor
  assert.match(appJs, /LOUDNESS_TARGET_IDS, targetFor, loudnormArgs,\s+measureLoudnessArgs, parseLoudnessMeasure, masterToTarget\s*\} from '\.\/loudness\.js';/);
  assert.match(appJs, /import \{ readMeter \} from '\.\/metering\.js';/);
  assert.match(appJs, /function resolveLoudTarget\(opts = \{\}\) \{/);
  assert.match(appJs, /return targetFor\(\{\s+lufs: parseFloat\(\$\('exp-loud-lufs'\)\.value\),\s+tp: parseFloat\(\$\('exp-loud-tp'\)\.value\)\s+\}, opts\);/);
  // the chip row covers EVERY registry id (runtime-built, deterministic -
  // LOUDNESS_TARGET_IDS is frozen; aria-pressed is the selected state)
  assert.match(appJs, /function loudChipIds\(\) \{ return LOUDNESS_TARGET_IDS\.slice\(\); \}/);
  assert.match(appJs, /b\.dataset\.loudPlatform = id;/);
  assert.match(appJs, /b\.setAttribute\('aria-pressed', String\(id === loudPlatformId\)\);/);
  // the picker wiring rides the export funnel (one listener per control)
  assert.match(appJs, /wireLoudTarget\(\);/);
  assert.match(appJs, /\$\('exp-loud-lufs'\)\.addEventListener\('input', updateLoudTargetUI\);/);
  assert.match(appJs, /\$\('exp-loud-master'\)\.addEventListener\('click', masterToTargetNow\);/);
  assert.match(appJs, /\$\('exp-loud-measure'\)\.addEventListener\('click', measureLoudnessNow\);/);
});

test('S61-B: the target drives the export job contract; master-to-target + the measured readout pin the engine calls', () => {
  // exportJobs rides the resolved target + the byte-parity loudnorm shape on
  // EVERY job (base covers the primary render + the batch targets)
  assert.match(appJs, /const loudTarget = resolveLoudTarget\(\);\s+base\.loudnormTarget = \{/);
  assert.match(appJs, /base\.loudnessFilter = loudnormArgs\(loudTarget\);/);
  assert.match(appJs, /platform: loudTarget\.platform, label: loudTarget\.label,/);
  assert.match(appJs, /policy: loudTarget\.policy/);
  // the export summary names the ARMED target (the pre-S61-B pinned -14
  // literal must be gone - the target names itself now)
  assert.ok(!appJs.includes("parts.push('loudness −14 LUFS');"),
    'the pre-S61-B pinned summary literal must be replaced');
  assert.match(appJs, /parts\.push\(t\('loud\.summary\.short', \{ lufs: loudDb\(lt\.lufs\), tp: loudDb\(lt\.tp\), label: loudPlatformLabel\(lt\.platform, lt\.label\) \}\)\);/);
  // master-to-target: masterToTarget composes (opts.measurement = the session
  // text when present), setMix arms loudnorm + persists the target in ONE
  // undo step, the checkbox + summary re-sync, warnings surface verbatim
  assert.match(appJs, /const res = masterToTarget\(target, loudMeasureText \? \{ measurement: loudMeasureText \} : \{\}\);/);
  assert.match(appJs, /setMix\(\{\s+loudnorm: true,\s+loudnessTarget: \{/);
  assert.match(appJs, /lra: target\.lra, policy: target\.policy, mode: res\.mode/);
  assert.match(appJs, /\$\('exp-loudnorm'\)\.checked = true;/);
  assert.match(appJs, /for \(const w of warns\) toast\(w, 'warn', 6500\);/);
  // the measured readout: the measure contract (measureLoudnessArgs) is the
  // shown command; the verdict parses the session text (parseLoudnessMeasure)
  // and the S65-A engine cross-checks the SAME text (ebur128 agreement +
  // the astats sample-peak note - astats measures no LUFS)
  assert.match(appJs, /const contract = measureLoudnessArgs\(\);/);
  assert.match(appJs, /const m = parseLoudnessMeasure\(loudMeasureText\);/);
  assert.match(appJs, /const crossE = readMeter\('ebur128', loudMeasureText\);/);
  assert.match(appJs, /const crossA = readMeter\('astats', loudMeasureText\);/);
  assert.match(appJs, /const agree = crossE\.lufs === m\.integratedLufs && crossE\.peak === m\.truePeak;/);
  // the newest finished export is the measure-source candidate (tracked in
  // handleExportQueueEvent, named by the contract line)
  assert.match(appJs, /loudLastExportPath = job\.path;/);
  // ?dev=1 hooks: session inspection + the platform setter (registry-
  // validated) + the two action entry points + the measure ingest seam
  assert.match(appJs, /getLoudSession: \(\) => \(\{/);
  assert.match(appJs, /setLoudPlatform: \(id\) => \{/);
  assert.match(appJs, /LOUDNESS_TARGET_IDS\.includes\(id\)/);
  assert.match(appJs, /masterToTargetClick: masterToTargetNow,/);
  assert.match(appJs, /measureLoudnessClick: measureLoudnessNow,/);
  assert.match(appJs, /ingestLoudnessMeasure\s*\n\s+\};/);
  // the picker CSS rides the S46/S59 tokens (no new keyframes - the S43
  // reduced-motion gate stands). S67 (task-115) contrast fix: the active
  // chip's ground moved off the flat brand pink (white ink measured 2.91:1)
  // onto --nc-accent-ink #C2255C (hue 339.0 locked, white ink 5.66:1) - the
  // S59 recording-gradient stance (darken the ground for its white ink).
  // The S67 contrast pin below recomputes the ratio.
  assert.match(css, /\.loud-chip\.active \{[\s\S]*?background: var\(--nc-accent-ink\);/);
  assert.match(css, /color: var\(--nc-on-accent\);/);
});

test('S61-B: i18n (BOTH catalogs, natural zh-CN) + the help row + the README bullet', () => {
  const loudKeys = [
    'loud.title', 'loud.chips.aria', 'loud.platform.youtube', 'loud.platform.appleMusic',
    'loud.platform.podcast', 'loud.platform.spotify', 'loud.platform.tiktok',
    'loud.platform.broadcast', 'loud.platform.custom', 'loud.custom.lufs', 'loud.custom.tp',
    'loud.custom.lufs.aria', 'loud.custom.tp.aria', 'loud.summary', 'loud.summary.short',
    'loud.policy.attenuate-only', 'loud.policy.normalize', 'loud.master', 'loud.master.title',
    'loud.master.done', 'loud.master.status', 'loud.master.composed',
    'loud.master.mode.single-pass', 'loud.master.mode.two-pass', 'loud.measure',
    'loud.measure.title', 'loud.measure.status.done', 'loud.measure.status.nosrc',
    'loud.measure.src.timeline', 'loud.measure.contract', 'loud.measure.nosrc',
    'loud.measure.reading', 'loud.measure.delta.on', 'loud.measure.delta.over',
    'loud.measure.delta.under', 'loud.measure.verdict', 'loud.measure.tp.ok',
    'loud.measure.tp.over', 'loud.measure.nodata', 'loud.measure.cross',
    'loud.measure.cross.agree', 'loud.measure.cross.diff', 'loud.measure.samplepeak',
    'loud.measure.source', 'help.row.loud', 'help.row.loud.keys'
  ];
  for (const loc of ['en', 'zh-CN']) {
    for (const k of loudKeys) {
      const v = I18N.CATALOGS[loc][k];
      assert.equal(typeof v, 'string', `${loc} must carry ${k}`);
      assert.ok(v.length > 0, `${loc}.${k} must not be empty`);
    }
  }
  // natural zh-CN: the house product terms (not transliterations, not the
  // engine's English labels) + the S43 house quote style (no ASCII quotes)
  const zh = I18N.CATALOGS['zh-CN'];
  assert.equal(zh['loud.platform.podcast'], '播客');
  assert.equal(zh['loud.platform.broadcast'], '广播（EBU R128）');
  assert.equal(zh['loud.platform.custom'], '自定义');
  assert.equal(zh['loud.master'], '💿 一键对齐目标');
  assert.equal(zh['loud.measure'], '📏 测量响度');
  assert.ok(zh['loud.policy.attenuate-only'].includes('压低'));
  assert.ok(zh['loud.policy.normalize'].includes('双向'));
  const SQ = String.fromCharCode(34);
  for (const k of loudKeys) assert.ok(!zh[k].includes(SQ), `zh.${k} must not carry ASCII quotes`);
  // the help row rides the creator group (openHelp) + the keys column
  assert.match(appJs, /\[t\('help\.row\.loud'\), t\('help\.row\.loud\.keys'\)\],/);
  // the README grows the per-platform loudness bullet (the feature list is
  // the product surface record)
  const readme = fs.readFileSync(nodePath.join(ROOT, 'README.md'), 'utf8');
  assert.match(readme, /Per-platform loudness targets \(S61-B\)/);
  assert.match(readme, /loudnormTarget/);
  // the coverage bar stands with the new family (the i18n.test.mjs pin)
  assert.equal(I18N.coverageReport().pct, 100);
});

/* -------------------------------------------------------------------- S62-B
   Ducking Editor & Sidechain Routing GUI (task-110, research N38 phase-8
   deep audio): the Studio-panel ducking editor on top of the S62-A engine
   (renderer/js/ducking.js - READ-ONLY). Static contract checks over
   index.html / app.js / style.css / the catalogs / README, plus the engine
   byte-stability pins (the pure ESM engine is imported directly). Documented
   decisions the pins enforce:
     - SURFACE: a dedicated 🎚 Ducking card in the Studio panel's audio
       surface, directly under the 🎚 Sound card (the house's two candidates
       were this or a section inside the S40-B audio-chain card; ducking is
       a PROJECT-level final-mix decision while the audio-chain card is
       per-track, and the controls + picker + preview need the room).
     - CONTROLS: threshold/ratio/attack/release bind the DUCKING_SCHEMA
       ranges (min/max + defaults); the sidechain picker resolves through
       resolveSidechainSource over the project tracks; the enable toggle is
       the engine's master switch; the LIVE preview is duckingFilterArgs of
       the current editor state (the GUI never hand-shapes a filter string).
     - INTEGRATION SEAM: exportJobs carries duckingParams + duckingFilter on
       EVERY job's settings (the S61-B loudness-carrier precedent). The
       READ-ONLY exporter keeps its shipped hardcoded sidechaincompress byte
       string and consumes only the boolean ducking - exporter.js is NOT
       modified this sprint (the carrier keys are the app-side contract).
     - BYTE-STABILITY DEFAULT: normalizeDucking(null) is exactly
       DUCKING_DEFAULTS and duckingFilterArgs over the defaults is a fixed
       deterministic string - an untouched editor changes nothing. */

const DUCK = await import('../renderer/js/ducking.js');
const exporterJsS62 = read('renderer/js/exporter.js'); // the S40-B const is block-scoped; re-read for the seam pins

test('S62-B: the ducking editor exists, is labelled, and binds the DUCKING_SCHEMA ranges', () => {
  // the fixed containers live in the Studio panel's audio surface (the
  // documented placement); only these ids are declared
  for (const id of ['dk-card', 'dk-enabled', 'dk-threshold', 'dk-threshold-num',
    'dk-ratio', 'dk-ratio-num', 'dk-attack', 'dk-attack-num', 'dk-release',
    'dk-release-num', 'dk-source', 'dk-trigger-sum', 'dk-preview', 'dk-copy',
    'dk-dirty', 'dk-apply', 'dk-reset']) {
    assert.ok(htmlIds.has(id), `#${id} must exist in index.html`);
  }
  // house placement: between the Sound card's ducking gate and the
  // audio-chain card (the audio surface groups together)
  const iSound = html.indexOf('id="mix-ducking"');
  const iDk = html.indexOf('id="dk-card"');
  const iAcb = html.indexOf('id="acb-card"');
  assert.ok(iSound > -1 && iDk > iSound && iAcb > iDk,
    'the ducking card rides between the Sound card and the audio-chain card');
  // every param control carries the schema range as min/max and starts at the
  // schema default (the schema is the single source of truth)
  for (const key of ['threshold', 'ratio', 'attack', 'release']) {
    const spec = DUCK.DUCKING_SCHEMA[key];
    assert.ok(html.includes(`id="dk-${key}" min="${spec.min}" max="${spec.max}"`),
      `#dk-${key} must bind the DUCKING_SCHEMA range`);
    assert.ok(html.includes(`id="dk-${key}-num" min="${spec.min}" max="${spec.max}"`),
      `#dk-${key}-num must bind the DUCKING_SCHEMA range`);
    assert.ok(html.includes(`value="${spec.default}"`),
      `the ${key} control must start at the schema default ${spec.default}`);
  }
  // a11y: the trigger line announces; the source picker is labelled + titled;
  // the param inputs carry accessible names (the S59-B precedent)
  assert.match(html, /id="dk-trigger-sum" class="dk-trigger-sum" aria-live="polite"/);
  assert.match(html, /id="dk-preview" class="acb-preview"/);
  assert.match(html, /id="dk-source"[^>]*data-i18n-title="dk\.source\.title"/);
  for (const key of ['threshold', 'ratio', 'attack', 'release']) {
    assert.ok(new RegExp(`id="dk-${key}"[^>]*data-i18n-aria="dk\\.${key}\\.aria"`).test(html),
      `#dk-${key} must carry an accessible name`);
  }
  // the app imports the engine symbols (ducking.js READ-ONLY)
  assert.match(appJs, /import \{\s+DUCKING_SCHEMA, DUCKING_DEFAULTS, normalizeDucking, duckingFilterArgs,\s+resolveSidechainSource\s+\} from '\.\/ducking\.js';/);
  // the wiring rides boot + one listener per control family
  assert.match(appJs, /wireDuckingEditor\(\);/);
  assert.match(appJs, /\$\('dk-enabled'\)\.addEventListener\('change'/);
  assert.match(appJs, /\$\('dk-source'\)\.addEventListener\('change'/);
  assert.match(appJs, /\$\('dk-apply'\)\.addEventListener\('click', dkApplyNow\);/);
  assert.match(appJs, /\$\('dk-reset'\)\.addEventListener\('click', dkResetNow\);/);
  assert.match(appJs, /\$\('dk-copy'\)\.addEventListener\('click'/);
  // the param controls come FROM the schema (number-type keys, schema order)
  assert.match(appJs, /const DK_PARAM_KEYS = Object\.keys\(DUCKING_SCHEMA\)\.filter\(k => DUCKING_SCHEMA\[k\]\.type === 'number'\);/);
  // the sidechain picker resolves through the engine over the project tracks
  // and offers the voice-role default + every track (runtime-built options)
  assert.match(appJs, /resolveSidechainSource\(dkTracks\(\), dkState\.sidechainSource, null\)/);
  assert.match(appJs, /voice\.value = 'voice';/);
  assert.match(appJs, /o\.value = tr\.id;/);
  // apply = ONE undo step: the model persists + the gate arms together
  assert.match(appJs, /setMix\(\{ ducking: model\.enabled, duckingParams: model \}\);/);
  // project lifecycle resets ride next to the chain-builder resets
  // (definition + openProjectPath + doNew + template install)
  assert.ok((appJs.match(/dkResetSession\(\)/g) || []).length >= 4,
    'dkResetSession must be defined + called on every project lifecycle reset');
  // the CSS rides the house tokens; no new keyframes (the reduced-motion
  // roster stands - the S43 gate)
  assert.match(css, /\.dk-param \{/);
  assert.match(css, /\.dk-trigger-sum \{/);
  assert.match(css, /\.dk-preview-off \{/);
  const dkCssSlice = css.slice(css.indexOf('/* ===== Sprint 62B')).replace(/\/\*[\s\S]*?\*\//g, '');
  assert.ok(dkCssSlice.length > 0 && !dkCssSlice.includes('@keyframes'),
    'the ducking card CSS adds no keyframes');
});

test('S62-B: the editor drives the job contract; the exporter ducking stage stays byte-parity (untouched)', () => {
  // exportJobs rides the normalized model + the composed filter on EVERY job
  // (base covers the primary render + the batch targets)
  assert.match(appJs, /const duckModel = normalizeDucking\(dkState\);\s+base\.duckingParams = \{ \.\.\.duckModel \};\s+base\.duckingFilter = duckingFilterArgs\(duckModel\);/);
  // the live preview is duckingFilterArgs of the current editor state
  assert.match(appJs, /const filter = duckingFilterArgs\(dkState\);/);
  // the READ-ONLY exporter: the shipped hardcoded ducking stands
  // byte-identical and the exporter never imports the ducking engine
  // (exporter.js is NOT modified this sprint - the carrier keys are the
  // documented app-side seam)
  assert.match(exporterJsS62, /sidechaincompress=threshold=0\.05:ratio=6:attack=18:release=420:level_sc=1:makeup=1/);
  assert.ok(!exporterJsS62.includes('./ducking.js'),
    'exporter.js must not import ducking.js this sprint');
  // the export summary: the shipped literal at the default state (byte
  // stability), the edited model names its own numbers
  assert.match(appJs, /parts\.push\(dmDefault \? 'auto-ducking' : t\('export\.ducking\.edited'/);
  // ?dev=1 hooks: session inspection + the schema-validated setter + the
  // two action entry points (automation parity)
  assert.match(appJs, /getDuckingSession: \(\) => \(\{/);
  assert.match(appJs, /setDuckingParam: \(key, value\) => \{/);
  assert.match(appJs, /Object\.hasOwn\(DUCKING_SCHEMA, key\)/);
  assert.match(appJs, /applyDuckingClick: dkApplyNow,/);
  assert.match(appJs, /resetDuckingClick: dkResetNow,/);
  // the S61-B dev-hook pin still stands (ingestLoudnessMeasure stays last)
  assert.match(appJs, /ingestLoudnessMeasure\s*\n\s+\};/);
});

test('S62-B: default byte-stability - no editor state IS the shipped ducking', () => {
  // normalizeDucking with NO editor state is exactly the defaults, silently
  assert.deepEqual(DUCK.normalizeDucking(undefined), DUCK.DUCKING_DEFAULTS);
  assert.deepEqual(DUCK.normalizeDucking(null), DUCK.DUCKING_DEFAULTS);
  // idempotent (the engine contract the editor rides)
  const once = DUCK.normalizeDucking({ threshold: '-30', ratio: 999 });
  assert.deepEqual(DUCK.normalizeDucking(once), once);
  // the defaults compose the fixed deterministic filter string - the shipped
  // graph position (the -26 dB default is the clean product rounding of the
  // shipped 0.05-linear threshold; the ducking.js header documents the
  // functional identity)
  assert.equal(DUCK.duckingFilterArgs(DUCK.DUCKING_DEFAULTS),
    'sidechaincompress=threshold=-26dB:ratio=6:attack=18:release=420:level_sc=1:makeup=1');
  // disabled emits nothing (the enable toggle's contract)
  assert.equal(DUCK.duckingFilterArgs({ ...DUCK.DUCKING_DEFAULTS, enabled: false }), null);
  // the app's editor session starts there: dkState initializes at the silent
  // defaults and dkResetSession reloads the project mix through
  // normalizeDucking (absent duckingParams -> the defaults, no warnings)
  assert.match(appJs, /let dkState = normalizeDucking\(null\);/);
  assert.match(appJs, /dkState = normalizeDucking\(mix\.duckingParams\);/);
  // routing: the voice-role default + the junk fallbacks the picker relies on
  const tracks = [
    { id: 't1', kind: 'audio', role: 'voice', name: 'VO' },
    { id: 't2', kind: 'audio', role: 'music', name: 'Bed' }
  ];
  assert.equal(DUCK.resolveSidechainSource(tracks, 'voice').id, 't1');
  assert.equal(DUCK.resolveSidechainSource(tracks, 't2').id, 't2');
  assert.equal(DUCK.resolveSidechainSource(tracks, 'nope').id, 't1'); // fallback: first voice track
  assert.equal(DUCK.resolveSidechainSource([{ id: 't2', role: 'music' }], 'voice'), null); // no voice track
});

test('S62-B: i18n (BOTH catalogs, natural zh-CN) + the help row + the README bullet', () => {
  const dkKeys = [
    'dk.title', 'dk.hint', 'dk.enabled', 'dk.enabled.title',
    'dk.threshold', 'dk.threshold.title', 'dk.threshold.aria',
    'dk.ratio', 'dk.ratio.title', 'dk.ratio.aria',
    'dk.attack', 'dk.attack.title', 'dk.attack.aria',
    'dk.release', 'dk.release.title', 'dk.release.aria',
    'dk.source', 'dk.source.title', 'dk.source.voice',
    'dk.trigger.resolved', 'dk.trigger.none',
    'dk.preview', 'dk.preview.disabled',
    'dk.copy', 'dk.copy.aria', 'dk.copy.title',
    'dk.dirty', 'dk.apply', 'dk.apply.title', 'dk.applied',
    'dk.reset', 'dk.reset.title', 'dk.reset.done',
    'export.ducking.edited', 'help.row.dk', 'help.row.dk.keys'
  ];
  for (const loc of ['en', 'zh-CN']) {
    for (const k of dkKeys) {
      const v = I18N.CATALOGS[loc][k];
      assert.equal(typeof v, 'string', `${loc} must carry ${k}`);
      assert.ok(v.length > 0, `${loc}.${k} must not be empty`);
    }
  }
  // natural zh-CN: the house product term (闪避, not a transliteration) + the
  // S43/S59 house quote style (「」 interpolated names, no ASCII quotes)
  const zh = I18N.CATALOGS['zh-CN'];
  assert.equal(zh['dk.title'], '🎚 自动闪避');
  assert.ok(zh['dk.hint'].includes('侧链'));
  assert.ok(zh['dk.release'].includes('恢复'));
  assert.equal(zh['help.row.dk.keys'], '工作室面板 → 🎚 自动闪避');
  const SQ = String.fromCharCode(34);
  for (const k of dkKeys) assert.ok(!zh[k].includes(SQ), `zh.${k} must not carry ASCII quotes`);
  // the help row rides the creator group (openHelp) + the keys column
  assert.match(appJs, /\[t\('help\.row\.dk'\), t\('help\.row\.dk\.keys'\)\],/);
  // the README grows the ducking-editor bullet (the feature list is the
  // product surface record)
  const readme = fs.readFileSync(nodePath.join(ROOT, 'README.md'), 'utf8');
  assert.match(readme, /Ducking editor & sidechain routing \(S62-B\)/);
  assert.match(readme, /duckingParams/);
  // the coverage bar stands with the new family (the i18n.test.mjs pin)
  assert.equal(I18N.coverageReport().pct, 100);
});

/* -------------------------------------------------------------------- S63-B
   Audio-Repair Presets GUI (task-111, research N39 phase-8 deep audio): the
   Studio-panel per-track repair editor on top of the S63-A engine
   (renderer/js/audiorepair.js - READ-ONLY). Static contract checks over
   index.html / app.js / style.css / the catalogs / README, plus the engine
   behavior pins (the pure ESM engine is imported directly). Documented
   decisions the pins enforce:
     - SURFACE: a dedicated ?? Audio repair card in the Studio panel's audio
       surface, directly under the ?? Audio chain card it composes WITH
       (composeWithAudioChain slots the repairs IN FRONT of the chain stages -
       the two per-track audio-processing cards form one cluster; the ducking
       card above stays PROJECT-level).
     - PICKER: the four REPAIR_PRESET_IDS toggles, each with runtime-built
       schema-bound param controls (the acbBuildParamControl precedent - the
       schema is the single source of truth); the PREVIEW composes in
       REPAIR_CANONICAL_ORDER regardless of the UI order.
     - APPLY: ONE undo step - composeWithAudioChain verifies the composite +
       setTrackProp persists the canonical model on track.audioRepair.
     - INTEGRATION SEAM: exportJobs carries audioRepairs + audioRepairFilters
       on EVERY job's settings (the S61-B/S62-B carrier precedent, conditional
       on an applied repair). The READ-ONLY exporter keeps its chainToFilters
       splice byte-identical and never imports the repair engine - exporter.js
       is NOT modified this sprint (the carrier keys are the app-side
       contract).
     - BYTE-STABILITY DEFAULT: no enabled repair composes the empty string -
       an untouched card changes nothing. */

const ARP = await import('../renderer/js/audiorepair.js');
const ACCHAIN = await import('../renderer/js/audiochain.js');
const exporterJsS63 = read('renderer/js/exporter.js'); // re-read for the seam pins (block-scoped const)

test('S63-B: the repair card exists, is labelled, and binds the REPAIR_PRESETS schemas', () => {
  // the fixed containers live in the Studio panel's audio surface (the
  // documented placement); only these ids are declared (the param controls
  // are runtime-built with data attributes - the acb stage-row contract)
  for (const id of ['arp-card', 'arp-track', 'arp-preview', 'arp-composed',
    'arp-copy', 'arp-dirty', 'arp-apply', 'arp-reset']) {
    assert.ok(htmlIds.has(id), `#${id} must exist in index.html`);
  }
  for (const presetId of ARP.REPAIR_PRESET_IDS) {
    for (const id of [`arp-row-${presetId}`, `arp-pick-${presetId}`, `arp-params-${presetId}`]) {
      assert.ok(htmlIds.has(id), `#${id} must exist in index.html`);
    }
  }
  // house placement: between the audio-chain card and the beat-sync card
  // (the per-track audio-processing cluster; the ducking card stays above)
  const iAcb = html.indexOf('id="acb-card"');
  const iArp = html.indexOf('id="arp-card"');
  const iBeats = html.indexOf('data-i18n="studio.beats"');
  assert.ok(iAcb > -1 && iArp > iAcb && iBeats > iArp,
    'the repair card rides between the audio-chain card and the beat-sync card');
  // a11y: the composed line announces; the preview is the house monospace
  // block; the track picker is labelled + titled (the S59-B precedent)
  assert.match(html, /id="arp-composed" class="arp-composed hidden" aria-live="polite"/);
  assert.match(html, /id="arp-preview" class="acb-preview"/);
  assert.match(html, /id="arp-track"[^>]*data-i18n-title="arp\.track\.title"/);
  // the app imports the engine symbols (audiorepair.js READ-ONLY)
  assert.match(appJs, /import \{\s+REPAIR_PRESETS, REPAIR_PRESET_IDS, REPAIR_CANONICAL_ORDER,\s+normalizeRepairOptions, repairPresetParams,\s+composeRepairChains, composeWithAudioChain\s+\} from '\.\/audiorepair\.js';/);
  // the wiring rides boot + one listener per control family
  assert.match(appJs, /wireAudioRepair\(\);/);
  assert.match(appJs, /\$\('arp-track'\)\.addEventListener\('change'/);
  assert.match(appJs, /\$\('arp-apply'\)\.addEventListener\('click', arpApplyNow\);/);
  assert.match(appJs, /\$\('arp-reset'\)\.addEventListener\('click', arpResetNow\);/);
  assert.match(appJs, /\$\('arp-copy'\)\.addEventListener\('click'/);
  // the param controls come FROM the schemas (the acbBuildParamControl
  // precedent): the rows iterate REPAIR_PRESET_IDS and build every schema
  // param with the acbParamStep slider + the data-attribute delegation
  assert.match(appJs, /for \(const id of REPAIR_PRESET_IDS\) \{\s+const row = document\.getElementById\('arp-row-' \+ id\);/);
  assert.match(appJs, /const schema = REPAIR_PRESETS\[id\]\.params;\s+for \(const \[pkey, spec\] of Object\.entries\(schema\)\)/);
  assert.match(appJs, /range\.dataset\.preset = presetId;\s+range\.dataset\.pkey = pkey;/);
  assert.match(appJs, /host\.addEventListener\('input', arpOnParamEvent\);\s+host\.addEventListener\('change', arpOnParamEvent\);/);
  assert.match(appJs, /if \(!presetId \|\| !pkey \|\| !Object\.hasOwn\(REPAIR_PRESETS, presetId\) \|\| !arpState\[presetId\]\) return;/);
  // the picker previews in the CANONICAL order (the engine's fixed signal
  // order), never the UI order
  assert.match(appJs, /const ids = REPAIR_CANONICAL_ORDER\.filter\(id => model\[id\] && model\[id\]\.on === true\);/);
  // apply = ONE undo step: the composite is verified + the canonical model
  // persists on the track in a single store write
  assert.match(appJs, /const composed = composeWithAudioChain\(getTrackAudioChain\(arpTrackId\), ids, opts\);/);
  assert.match(appJs, /setTrackProp\(arpTrackId, 'audioRepair', model\); \/\/ ONE undo step/);
  // the dirty comparison rides the engine's repair policy on BOTH sides
  assert.match(appJs, /JSON\.stringify\(arpModelFromState\(\)\) !== JSON\.stringify\(arpTrackModel\(arpTrackId\)\)/);
  // project lifecycle resets ride next to the chain-builder/ducking resets
  // (definition + openProjectPath + doNew + template install + wire guard)
  assert.ok((appJs.match(/arpResetSession\(\)/g) || []).length >= 4,
    'arpResetSession must be defined + called on every project lifecycle reset');
  // the CSS rides the house tokens; no new keyframes (the reduced-motion
  // roster stands - the S43 gate)
  assert.match(css, /\.arp-row \{/);
  assert.match(css, /\.arp-param \{/);
  assert.match(css, /\.arp-composed \{/);
  const arpCssSlice = css.slice(css.indexOf('/* ===== Sprint 63B')).replace(/\/\*[\s\S]*?\*\//g, '');
  assert.ok(arpCssSlice.length > 0 && !arpCssSlice.includes('@keyframes'),
    'the repair card CSS adds no keyframes');
});

test('S63-B: the editor drives the job contract; the exporter chain splice stays untouched', () => {
  // exportJobs rides the applied repair state on EVERY job - conditional on
  // at least one track carrying an enabled repair (the legacy
  // byte-stability contract: an untouched project carries neither key)
  assert.match(appJs, /const repCarriers = repairExportCarriers\(\);\s+if \(repCarriers\) \{\s+base\.audioRepairs = repCarriers\.repairs;\s+base\.audioRepairFilters = repCarriers\.filters;\s+\}/);
  // the carrier halves: the canonical model + the composeRepairChains repair
  // string (the half that slots IN FRONT of the chain splice)
  assert.match(appJs, /repairs\[tr\.id\] = model;\s+filters\[tr\.id\] = composeRepairChains\(ids, opts\)\.filter;/);
  // the live preview is composeRepairChains of the selected presets; the
  // composed line is composeWithAudioChain while the track carries a chain
  assert.match(appJs, /const \{ filter \} = composeRepairChains\(ids, opts\);/);
  assert.match(appJs, /const full = composeWithAudioChain\(chain, ids, opts\);/);
  // the export summary names the applied repair state
  assert.match(appJs, /parts\.push\(t\('export\.repairs', \{ tracks: repTracks \}\)\);/);
  // the READ-ONLY exporter: the per-track chainToFilters splice stands
  // byte-identical and the exporter never imports the repair engine
  // (exporter.js is NOT modified this sprint - the carrier keys are the
  // documented app-side seam)
  assert.match(exporterJsS63, /return chainToFilters\(ac\[track\.id\]\);/);
  assert.ok(!exporterJsS63.includes('./audiorepair.js'),
    'exporter.js must not import audiorepair.js this sprint');
  // ?dev=1 hooks: session inspection + the toggle/param setters
  // (schema-validated) + the apply/reset entry points (automation parity)
  assert.match(appJs, /getRepairSession: \(\) => \{/);
  assert.match(appJs, /setRepairPreset: \(id, on\) => \{/);
  assert.match(appJs, /setRepairParam: \(id, key, value\) => \{/);
  assert.match(appJs, /Object\.hasOwn\(REPAIR_PRESETS, id\)/);
  assert.match(appJs, /applyRepairClick: arpApplyNow,/);
  assert.match(appJs, /resetRepairClick: arpResetNow,/);
  // the S61-B dev-hook pin still stands (ingestLoudnessMeasure stays last)
  assert.match(appJs, /ingestLoudnessMeasure\s*\n\s+\};/);
});

test('S63-B: engine behavior - canonical order, product params, byte stability', () => {
  // no selection composes the EMPTY string (the untouched card changes
  // nothing - the byte-stability stance the carrier keys honor)
  assert.equal(ARP.composeRepairChains([], {}).filter, '');
  assert.equal(ARP.composeRepairChains([], undefined).filter, '');
  // junk drops with warnings; duplicates drop FIRST-WINS
  const junk = ARP.composeRepairChains(['nope', 42], {});
  assert.equal(junk.filter, '');
  assert.ok(junk.warnings.length >= 2);
  assert.equal(ARP.composeRepairChains(['deHum', 'deHum']).filter, ARP.repairFilterArgs('deHum'));
  // the emission order is ALWAYS canonical, regardless of the caller's list
  // order (impulses -> hum notch -> denoise -> de-ess)
  assert.deepEqual([...ARP.REPAIR_CANONICAL_ORDER], ['deClick', 'deHum', 'denoise', 'deEss']);
  assert.equal(ARP.composeRepairChains(['deEss', 'deClick']).filter,
    `${ARP.repairFilterArgs('deClick')},${ARP.repairFilterArgs('deEss')}`);
  // the product param shapes the editor's controls bind (the engine's
  // empirical mappings - the GUI never re-derives them)
  assert.ok(ARP.repairFilterArgs('deEss', { maxReductionDb: 24 }).includes('m=0.5'),
    'maxReductionDb 24 -> deesser m = 1 - 24/48 (the INVERSE cap)');
  assert.ok(ARP.repairFilterArgs('deClick', { intensity: 0.8 }).includes('t=2'),
    'intensity 0.8 -> adeclick threshold 2 (the filter default)');
  assert.ok(ARP.repairFilterArgs('deClick', { intensity: 0 }).includes('t=10'),
    'intensity 0 -> threshold 10 (the empirical no-detection boundary)');
  const hum3 = ARP.repairFilterArgs('deHum', { freq: 60, harmonics: true });
  assert.ok(hum3.includes('f=60') && hum3.includes('f=120') && hum3.includes('f=180'),
    'harmonics notch the fundamental + 2f + 3f');
  assert.equal(ARP.repairFilterArgs('deHum', { freq: 60, harmonics: false }).split('equalizer').length - 1, 1);
  // normalizeRepairOptions: numeric-string enums canonicalize, out-of-range
  // clamps with a warning (the write-path split the editor rides)
  assert.equal(ARP.normalizeRepairOptions('deHum', { freq: '60' }).params.freq, 60);
  const clamped = ARP.normalizeRepairOptions('deEss', { maxReductionDb: 999 });
  assert.equal(clamped.params.maxReductionDb, 48);
  assert.ok(clamped.warnings.length > 0);
  // repairPresetParams hands over FRESH mutable copies (the registry never
  // leaks into editor state)
  const fresh = ARP.repairPresetParams('deEss');
  fresh.intensity = 0;
  assert.equal(ARP.repairPresetParams('deEss').intensity, 0.7);
  // composeWithAudioChain: the chain half is byte-identical to chainToFilters
  // and the repairs ride IN FRONT of it
  const stages = ACCHAIN.presetChain('podcastVoice');
  const chainFilter = ACCHAIN.chainToFilters(stages);
  assert.equal(ARP.composeWithAudioChain(stages, [], {}).filter, chainFilter);
  assert.equal(ARP.composeWithAudioChain(stages, ['deEss'], {}).filter,
    `${ARP.repairFilterArgs('deEss')},${chainFilter}`);
  assert.equal(ARP.composeWithAudioChain(null, [], {}).filter, '');
});

test('S63-B: i18n (BOTH catalogs, natural zh-CN) + the help row + the README bullet', () => {
  const arpKeys = [
    'arp.title', 'arp.hint', 'arp.order',
    'arp.track', 'arp.track.title', 'arp.track.none', 'arp.track.hasrepair',
    'arp.preset.deEss', 'arp.preset.deEss.title',
    'arp.preset.deClick', 'arp.preset.deClick.title',
    'arp.preset.deHum', 'arp.preset.deHum.title',
    'arp.preset.denoise', 'arp.preset.denoise.title',
    'arp.freq.50', 'arp.freq.60',
    'arp.enum.white', 'arp.enum.vinyl', 'arp.enum.shellac',
    'arp.preview', 'arp.preview.empty', 'arp.composed.line',
    'arp.copy', 'arp.copy.aria', 'arp.copy.title',
    'arp.dirty', 'arp.apply', 'arp.apply.title',
    'arp.applied', 'arp.applied.off',
    'arp.reset', 'arp.reset.title', 'arp.reset.done',
    'export.repairs', 'help.row.arp', 'help.row.arp.keys'
  ];
  // every schema param of every preset carries a label key in BOTH catalogs
  // (the runtime-built controls resolve through the literal-key map)
  for (const presetId of ARP.REPAIR_PRESET_IDS) {
    for (const pkey of Object.keys(ARP.REPAIR_PRESETS[presetId].params)) {
      arpKeys.push(`arp.param.${presetId}.${pkey}`);
    }
  }
  for (const loc of ['en', 'zh-CN']) {
    for (const k of arpKeys) {
      const v = I18N.CATALOGS[loc][k];
      assert.equal(typeof v, 'string', `${loc} must carry ${k}`);
      assert.ok(v.length > 0, `${loc}.${k} must not be empty`);
    }
  }
  // natural zh-CN: the house product terms + the S43/S59 house quote style
  // (「」 interpolated names, no ASCII quotes) + no sprint tokens (the S43
  // whole-catalog gate)
  const zh = I18N.CATALOGS['zh-CN'];
  assert.equal(zh['arp.title'], '🩹 音频修复');
  assert.ok(zh['arp.hint'].includes('研究 N39'));
  assert.ok(zh['arp.order'].includes('规范顺序'));
  assert.ok(zh['arp.param.denoise.noiseFloorDb'].includes('底噪'));
  assert.equal(zh['help.row.arp.keys'], '工作室面板 → 🩹 音频修复');
  const SQ = String.fromCharCode(34);
  for (const k of arpKeys) assert.ok(!zh[k].includes(SQ), `zh.${k} must not carry ASCII quotes`);
  const tokenRe = /\bS\d{1,2}[A-C]?\b/;
  for (const k of arpKeys) {
    assert.ok(!tokenRe.test(I18N.CATALOGS.en[k]) && !tokenRe.test(zh[k]),
      `no sprint tokens may leak into ${k}`);
  }
  // the help row rides the creator group (openHelp) + the keys column
  assert.match(appJs, /\[t\('help\.row\.arp'\), t\('help\.row\.arp\.keys'\)\],/);
  // the README grows the audio-repair bullet (the feature list is the
  // product surface record)
  const readme = fs.readFileSync(nodePath.join(ROOT, 'README.md'), 'utf8');
  assert.match(readme, /Audio-repair presets \(S63-B\)/);
  assert.match(readme, /composeWithAudioChain/);
  assert.match(readme, /audioRepairs/);
  assert.match(readme, /audioRepairFilters/);
  // the coverage bar stands with the new family (the i18n.test.mjs pin)
  assert.equal(I18N.coverageReport().pct, 100);
});

/* -------------------------------------------------------------------- S64-B
   Mastering Chain GUI (task-112, research N40 phase-8 deep audio): the
   Studio-panel per-track mastering editor on top of the S64-A engine
   (renderer/js/mastering.js - READ-ONLY). Static contract checks over
   index.html / app.js / style.css / the catalogs / README, plus the engine
   behavior pins (the pure ESM engine is imported directly). Documented
   decisions the pins enforce:
     - SURFACE: a dedicated ?? Mastering chain card in the Studio panel's
       audio surface, directly under the ?? Audio repair card - the per-track
       audio-processing cards (chain / repair / mastering) form one cluster
       (the ducking card above stays PROJECT-level).
     - PICKER: the four MASTERING_PRESET_IDS options in registry order
       (runtime-built - the registry is the single source of truth) + the
       target-mode select (the preset's own target vs the S61 export
       picker's target) + the resolved-target LUFS readout.
     - PREVIEW: the composed masteringChainToFilters string (the N40 order
       EQ -> compressor -> limiter -> loudnorm; audiochain segments
       byte-parity, the loudnorm segment byte-identical to loudness.js).
     - APPLY: ONE undo step - applyMasteringTarget composes + setTrackProp
       persists the canonical model on track.mastering.
     - INTEGRATION SEAM: exportJobs carries audioMastering +
       audioMasteringFilters on EVERY job's settings (the S61-B/S62-B/S63-B
       carrier precedent, conditional on an applied master). The mastered
       graph's alimiter stage is OUTSIDE the S40-B stage vocabulary
       (audiochain.normalizeChain would DROP it), so the chain cannot ride
       project.audioChains - the READ-ONLY exporter keeps its chainToFilters
       splice byte-identical and never imports the mastering engine -
       exporter.js is NOT modified this sprint (the carrier keys are the
       app-side contract).
     - BYTE-STABILITY DEFAULT: an untouched project carries neither carrier
       key and the export summary adds nothing. */

const MST = await import('../renderer/js/mastering.js');
const LOUDJS = await import('../renderer/js/loudness.js');
const exporterJsS64 = read('renderer/js/exporter.js'); // re-read for the seam pins (block-scoped const)

test('S64-B: the mastering card exists, is labelled, and binds the MASTERING_PRESETS registry', () => {
  // the fixed containers live in the Studio panel's audio surface (the
  // documented placement); the preset/target options are runtime-built from
  // the engine registry (the acb single-source-of-truth precedent)
  for (const id of ['mst-card', 'mst-track', 'mst-preset', 'mst-target',
    'mst-target-sum', 'mst-order', 'mst-preview', 'mst-copy', 'mst-dirty',
    'mst-apply', 'mst-clear']) {
    assert.ok(htmlIds.has(id), `#${id} must exist in index.html`);
  }
  // house placement: between the audio-repair card and the beat-sync card
  // (the per-track audio-processing cluster; the ducking card stays above)
  const iArp = html.indexOf('id="arp-card"');
  const iMst = html.indexOf('id="mst-card"');
  const iBeats = html.indexOf('data-i18n="studio.beats"');
  assert.ok(iArp > -1 && iMst > iArp && iBeats > iMst,
    'the mastering card rides between the audio-repair card and the beat-sync card');
  // a11y: the target readout announces; the preview is the house monospace
  // block; the track picker is labelled + titled (the S59-B precedent)
  assert.match(html, /id="mst-target-sum" class="mst-target-sum" aria-live="polite"/);
  assert.match(html, /id="mst-preview" class="acb-preview"/);
  assert.match(html, /id="mst-track"[^>]*data-i18n-title="mst\.track\.title"/);
  // the app imports the engine symbols (mastering.js READ-ONLY)
  assert.match(appJs, /import \{\s+MASTERING_PRESETS, MASTERING_PRESET_IDS, applyMasteringTarget,\s+masteringChainToFilters\s+\} from '\.\/mastering\.js';/);
  // the wiring rides boot + one listener per control family
  assert.match(appJs, /wireMasteringChain\(\);/);
  assert.match(appJs, /\$\('mst-track'\)\.addEventListener\('change'/);
  assert.match(appJs, /\$\('mst-preset'\)\.addEventListener\('change'/);
  assert.match(appJs, /\$\('mst-target'\)\.addEventListener\('change'/);
  assert.match(appJs, /\$\('mst-apply'\)\.addEventListener\('click', mstApplyNow\);/);
  assert.match(appJs, /\$\('mst-clear'\)\.addEventListener\('click', mstClearNow\);/);
  assert.match(appJs, /\$\('mst-copy'\)\.addEventListener\('click'/);
  // the preset options come FROM the registry (MASTERING_PRESET_IDS in
  // registry order) and the target-mode select offers the two compose modes
  assert.match(appJs, /for \(const id of MASTERING_PRESET_IDS\) \{\s+const o = document\.createElement\('option'\);\s+o\.value = id;/);
  assert.match(appJs, /for \(const mode of \['preset', 'export'\]\)/);
  // the preview is the composed engine string (the GUI never hand-shapes a
  // filter string) and the target readout resolves through the engine
  assert.match(appJs, /const filter = masteringChainToFilters\(model\.presetId, \{ target: targetInput \}\);/);
  assert.match(appJs, /const res = applyMasteringTarget\(model\.presetId, targetInput\);/);
  // the S61 compose seam: the export loudness picker feeds the model
  assert.match(appJs, /function mstExportTargetInput\(\) \{\s+if \(loudPlatformId !== 'custom'\) return loudPlatformId;\s+const rt = resolveLoudTarget\(\);/);
  // apply = ONE undo step: the canonical model persists on the track in a
  // single store write; clear removes it (also ONE undo step)
  assert.match(appJs, /setTrackProp\(mstTrackId, 'mastering', model\); \/\/ ONE undo step/);
  assert.match(appJs, /setTrackProp\(mstTrackId, 'mastering', null\); \/\/ ONE undo step/);
  // the dirty comparison rides the canonical model on BOTH sides
  assert.match(appJs, /JSON\.stringify\(mstSessionModel\(\)\) !== JSON\.stringify\(mstTrackModel\(mstTrackId\)\)/);
  // project lifecycle resets ride next to the chain-builder/repair resets
  // (definition + openProjectPath + doNew + template install + wire guard)
  assert.ok((appJs.match(/mstResetSession\(\)/g) || []).length >= 4,
    'mstResetSession must be defined + called on every project lifecycle reset');
  // the CSS rides the house tokens; no new keyframes (the reduced-motion
  // roster stands - the S43 gate)
  assert.match(css, /\.mst-order \{/);
  assert.match(css, /\.mst-target-sum \{/);
  const mstCssSlice = css.slice(css.indexOf('/* ===== Sprint 64B')).replace(/\/\*[\s\S]*?\*\//g, '');
  assert.ok(mstCssSlice.length > 0 && !mstCssSlice.includes('@keyframes'),
    'the mastering card CSS adds no keyframes');
});

test('S64-B: apply drives the job contract; the exporter chain splice stays untouched', () => {
  // exportJobs rides the applied mastering state on EVERY job - conditional
  // on at least one track carrying an applied master (the legacy
  // byte-stability contract: an untouched project carries neither key)
  assert.match(appJs, /const mstCarriers = mstExportCarriers\(\);\s+if \(mstCarriers\) \{\s+base\.audioMastering = mstCarriers\.models;\s+base\.audioMasteringFilters = mstCarriers\.filters;\s+\}/);
  // the carrier halves: the canonical model + the composed filter string
  // (applyMasteringTarget of the model - the S61 target composed in)
  assert.match(appJs, /filters\[tr\.id\] = applyMasteringTarget\(model\.presetId, model\.targetMode === 'export' \? model\.target : undefined\)\.filter;/);
  // the export summary names the applied mastering state
  assert.match(appJs, /parts\.push\(t\('export\.mastering', \{ tracks: mstApplied \}\)\);/);
  // the READ-ONLY exporter: the per-track chainToFilters splice stands
  // byte-identical and the exporter never imports the mastering engine
  // (exporter.js is NOT modified this sprint - the carrier keys are the
  // documented app-side seam; the alimiter stage is outside the S40-B stage
  // vocabulary, so the mastered chain cannot ride project.audioChains)
  assert.match(exporterJsS64, /return chainToFilters\(ac\[track\.id\]\);/);
  assert.ok(!exporterJsS64.includes('./mastering.js'),
    'exporter.js must not import mastering.js this sprint');
  // ?dev=1 hooks: session inspection + the registry-validated preset setter +
  // the target-mode setter + the apply/clear entry points (automation parity)
  assert.match(appJs, /getMasteringSession: \(\) => \{/);
  assert.match(appJs, /setMasteringPreset: \(id\) => \{/);
  assert.match(appJs, /setMasteringTargetMode: \(mode\) => \{/);
  assert.match(appJs, /MASTERING_PRESET_IDS\.includes\(id\.trim\(\)\)/);
  assert.match(appJs, /applyMasteringClick: mstApplyNow,/);
  assert.match(appJs, /clearMasteringClick: mstClearNow,/);
  // the S61-B/S63-B dev-hook pins still stand (ingestLoudnessMeasure stays last)
  assert.match(appJs, /ingestLoudnessMeasure\s*\n\s+\};/);
});

test('S64-B: engine behavior - the N40 order, the target compose, byte stability', () => {
  // the picker's source of truth: the four registry ids in order
  assert.deepEqual([...MST.MASTERING_PRESET_IDS], ['podcastMaster', 'musicMaster', 'voiceMaster', 'broadcastMaster']);
  // the composed preview: the N40 order (EQ -> compressor -> limiter ->
  // loudnorm), the empirically verified limiter shape, and the loudnorm
  // segment byte-identical to loudness.loudnormArgs (triple parity)
  const pod = MST.applyMasteringTarget('podcastMaster');
  assert.equal(pod.filter,
    'bass=g=-2:f=110:width_type=q:w=0.5,treble=g=2.5:f=4000:width_type=q:w=0.5,' +
    'acompressor=threshold=-18dB:ratio=3:attack=12:release=180:makeup=4,' +
    'alimiter=limit=-1.5dB:attack=2:release=100:level=false:latency=true,' +
    LOUDJS.loudnormArgs(LOUDJS.targetFor('podcast')));
  assert.equal(pod.target.lufs, -16); // the preset's OWN target (podcast -16)
  // the S61 target compose: the picker's platform REWRITES the final loudnorm
  const spo = MST.applyMasteringTarget('podcastMaster', 'spotify');
  assert.ok(spo.filter.endsWith(',' + LOUDJS.loudnormArgs(LOUDJS.targetFor('spotify'))));
  assert.equal(spo.target.lufs, -14);
  // every registry preset carries a target the compose resolves (the target
  // LUFS the card shows is never a guess) + the limiter stage rides
  for (const id of MST.MASTERING_PRESET_IDS) {
    const r = MST.applyMasteringTarget(id);
    assert.ok(Number.isFinite(r.target.lufs), `${id} resolves a finite LUFS target`);
    assert.ok(r.filter.includes('alimiter=limit='), `${id} carries the limiter stage`);
    assert.deepEqual(r.warnings, []);
  }
  // junk never throws: an unknown preset composes the minimal master (the
  // default-target loudnorm - the engine's documented junk resolution)
  assert.equal(MST.masteringChainToFilters('nope'), LOUDJS.loudnormArgs(LOUDJS.targetFor(null)));
  // the preview composer and the apply compose emit the SAME string (the
  // card renders one, Apply persists the other - they must never disagree)
  assert.equal(MST.masteringChainToFilters('musicMaster'), MST.applyMasteringTarget('musicMaster').filter);
  assert.equal(MST.masteringChainToFilters('voiceMaster', { target: 'broadcast' }),
    MST.applyMasteringTarget('voiceMaster', 'broadcast').filter);
});

test('S64-B: i18n (BOTH catalogs, natural zh-CN) + the help row + the README bullet', () => {
  const mstKeys = [
    'mst.title', 'mst.hint', 'mst.order',
    'mst.track', 'mst.track.title', 'mst.track.none', 'mst.track.hasmaster',
    'mst.preset', 'mst.preset.title',
    'mst.preset.podcastMaster', 'mst.preset.musicMaster',
    'mst.preset.voiceMaster', 'mst.preset.broadcastMaster',
    'mst.target', 'mst.target.title', 'mst.target.preset', 'mst.target.export',
    'mst.target.sum', 'mst.preview', 'mst.preview.empty',
    'mst.copy', 'mst.copy.aria', 'mst.copy.title',
    'mst.dirty', 'mst.apply', 'mst.apply.title',
    'mst.applied', 'mst.cleared', 'mst.clear', 'mst.clear.title',
    'export.mastering', 'help.row.mst', 'help.row.mst.keys'
  ];
  for (const loc of ['en', 'zh-CN']) {
    for (const k of mstKeys) {
      const v = I18N.CATALOGS[loc][k];
      assert.equal(typeof v, 'string', `${loc} must carry ${k}`);
      assert.ok(v.length > 0, `${loc}.${k} must not be empty`);
    }
  }
  // natural zh-CN: the house product terms + the S43/S59 house quote style
  // (「」 interpolated names, no ASCII quotes) + no sprint tokens (the S43
  // whole-catalog gate)
  const zh = I18N.CATALOGS['zh-CN'];
  assert.equal(zh['mst.title'], '🎚 母带链路');
  assert.ok(zh['mst.hint'].includes('研究 N40'));
  assert.ok(zh['mst.order'].includes('信号顺序'));
  assert.equal(zh['help.row.mst.keys'], '工作室面板 → 🎚 母带链路');
  const SQ = String.fromCharCode(34);
  for (const k of mstKeys) assert.ok(!zh[k].includes(SQ), `zh.${k} must not carry ASCII quotes`);
  const tokenRe = /\bS\d{1,2}[A-C]?\b/;
  for (const k of mstKeys) {
    assert.ok(!tokenRe.test(I18N.CATALOGS.en[k]) && !tokenRe.test(zh[k]),
      `no sprint tokens may leak into ${k}`);
  }
  // the help row rides the creator group (openHelp) + the keys column
  assert.match(appJs, /\[t\('help\.row\.mst'\), t\('help\.row\.mst\.keys'\)\],/);
  // the README grows the mastering bullet (the feature list is the product
  // surface record)
  const readme = fs.readFileSync(nodePath.join(ROOT, 'README.md'), 'utf8');
  assert.match(readme, /Mastering chain presets \(S64-B\)/);
  assert.match(readme, /masteringChainToFilters/);
  assert.match(readme, /audioMastering/);
  assert.match(readme, /audioMasteringFilters/);
  // the coverage bar stands with the new family (the i18n.test.mjs pin)
  assert.equal(I18N.coverageReport().pct, 100);
});

/* -------------------------------------------------------------------- S65-B
   Audio Metering GUI (task-113, research phase-8 deep audio): the Studio-panel
   LUFS + peak meter on top of the S65-A engine (renderer/js/metering.js -
   READ-ONLY). Static contract checks over index.html / app.js / style.css /
   the catalogs / README, plus the engine behavior pins (the pure ESM engine
   is imported directly). Documented decisions the pins enforce:
     - SURFACE: a dedicated 📊 Audio meter card in the Studio panel's audio
       surface, directly under the 🎚 Mastering chain card - the audio surface
       reads Sound -> Ducking -> chain -> repair -> mastering -> METER (the
       measurement capstone: every card above shapes the mix, this one
       measures it; the house's other candidate was the transport bar).
     - CONTRACT: the bars + readouts render readMeter(kind, text) over the
       session measure text - { kind, lufs, peak, rms }, every value
       number|null. NULL NEVER MEANS ZERO: a null field renders as a muted
       dash + an empty bar (the LUFS row is ebur128-only by contract -
       astats/volumedetect measure raw dBFS, never a fake LUFS; the RMS row
       carries the per-kind note). Display scales (the GUI's own): LUFS bar
       -40..-5 (the loudness.js product range), peak bar -60..0 dBFS.
     - KIND: the picker offers METER_KINDS in registry order (runtime-built -
       the registry is the single source of truth, the acb precedent).
     - FEED SEAM: main.js has NO generic ffmpeg-analysis IPC (the
       media:silences / media:scenes / media:colorstats handlers are
       filter-specific with pre-parsed results - the S61-B measure seam found
       the same; main.js/preload.js are out of this sprint's write scope), so
       the meter ships with its OWN ?dev=1 ingest hook (ingestMeterReading -
       the ingestLoudnessMeasure precedent) + the copyable meterArgs measure
       contract. A dedicated meter IPC would run meterArgs via runProcess
       (the media:silences pattern), return the raw stderr and feed the same
       hook.
     - STATE: session-local (metKind + metText + metSource), NOT project
       state - no lifecycle reset, no store subscription, nothing persisted
       (the loudMeasureText precedent). */

const MET = await import('../renderer/js/metering.js');

test('S65-B: the meter card exists, is labelled, and binds the METER_KINDS registry', () => {
  // the fixed containers live in the Studio panel's audio surface (the
  // documented placement); only these ids are declared (the kind options
  // are runtime-built from the registry)
  for (const id of ['met-card', 'met-kind', 'met-readout',
    'met-lufs-row', 'met-lufs-val', 'met-lufs-fill', 'met-lufs-note',
    'met-peak-row', 'met-peak-val', 'met-peak-fill',
    'met-rms-row', 'met-rms-val', 'met-rms-note',
    'met-source', 'met-contract', 'met-copy', 'met-clear']) {
    assert.ok(htmlIds.has(id), `#${id} must exist in index.html`);
  }
  // house placement: between the mastering card and the beat-sync card (the
  // audio surface now reads Sound -> Ducking -> chain -> repair -> mastering
  // -> meter; the S63-B/S64-B placement pins keep standing)
  const iMst = html.indexOf('id="mst-card"');
  const iMet = html.indexOf('id="met-card"');
  const iBeats = html.indexOf('data-i18n="studio.beats"');
  assert.ok(iMst > -1 && iMet > iMst && iBeats > iMet,
    'the meter card rides between the mastering card and the beat-sync card');
  // a11y: the readout region announces (the S59-B precedent); the kind
  // picker is labelled + titled
  assert.match(html, /id="met-readout" class="met-readout" aria-live="polite"/);
  assert.match(html, /id="met-kind"[^>]*data-i18n-title="met\.kind\.title"/);
  // the bars + scales are decorative (the numeric readouts carry the value)
  assert.equal((html.match(/class="met-bar" aria-hidden="true"/g) || []).length, 2);
  // the app imports the engine symbols (metering.js READ-ONLY): the
  // registry + the argv shaper on a SECOND import statement (the S61-B pin
  // owns the readMeter line byte-identically - the recipes.js precedent)
  assert.match(appJs, /import \{ METER_KINDS, meterArgs \} from '\.\/metering\.js';/);
  assert.match(appJs, /import \{ readMeter \} from '\.\/metering\.js';/);
  // the wiring rides boot + one listener per control family
  assert.match(appJs, /wireAudioMeter\(\);/);
  assert.match(appJs, /\$\('met-kind'\)\.addEventListener\('change', e => \{ setMeterKind\(e\.target\.value\); \}\);/);
  assert.match(appJs, /\$\('met-clear'\)\.addEventListener\('click', metClearNow\);/);
  assert.match(appJs, /\$\('met-copy'\)\.addEventListener\('click', \(\) => \{ void metCopyContract\(\); \}\);/);
  // the kind options come FROM the registry (METER_KINDS in registry order,
  // built once per app session - the renderLoudChips precedent)
  assert.match(appJs, /for \(const kind of METER_KINDS\) \{\s+const o = document\.createElement\('option'\);\s+o\.value = kind;/);
  // the session starts at the first registry kind + the display scales are
  // the documented constants (LUFS -40..-5 the loudness.js product range,
  // peak -60..0 the conventional meter scale)
  assert.match(appJs, /let metKind = METER_KINDS\[0\];/);
  assert.match(appJs, /const MET_LUFS_SCALE = Object\.freeze\(\{ min: -40, max: -5 \}\);/);
  assert.match(appJs, /const MET_PEAK_SCALE = Object\.freeze\(\{ min: -60, max: 0 \}\);/);
  // the CSS rides the house tokens; no new keyframes + NO width transition
  // on the bar fill (the reading updates discretely on ingest - the S43
  // motion stance)
  assert.match(css, /\.met-row \{/);
  assert.match(css, /\.met-bar \{/);
  assert.match(css, /\.met-bar-fill \{/);
  const metCssSlice = css.slice(css.indexOf('/* ===== Sprint 65B')).replace(/\/\*[\s\S]*?\*\//g, '');
  assert.ok(metCssSlice.length > 0 && !metCssSlice.includes('@keyframes'),
    'the meter card CSS adds no keyframes');
  assert.ok(!metCssSlice.includes('transition'),
    'the meter card CSS adds no transitions (discrete repaint on ingest)');
});

test('S65-B: the readout renders the readMeter contract - null never means zero', () => {
  // the render reads the engine contract over the session text
  assert.match(appJs, /const reading = metText !== null \? readMeter\(metKind, metText\) : null;/);
  // the row renderer: null -> dash + empty bar + the muted class (the
  // null-handling contract - a missing reading is never a zero)
  assert.match(appJs, /val\.textContent = has \? `\$\{metDbText\(value\)\} \$\{unit\}` : metDash;/);
  assert.match(appJs, /fill\.style\.width = \(has \? metBarPct\(value, scale\) : 0\) \+ '%';/);
  assert.match(appJs, /row\.classList\.toggle\('met-off', !has\);/);
  // the bar % clamps into the scale (out-of-range readings keep their exact
  // numeric readout while the bar pins to the end)
  assert.match(appJs, /const clamped = Math\.min\(scale\.max, Math\.max\(scale\.min, value\)\);/);
  // the LUFS note rides the engine's unit split: shown only when a reading
  // exists, the field is null and the kind is a raw-dBFS one (never a fake
  // LUFS - astats/volumedetect carry no K-weighting)
  assert.match(appJs, /lufsNote\.classList\.toggle\('hidden',\s+!\(reading && reading\.lufs === null && metKind !== 'ebur128'\)\);/);
  // the RMS note is per-kind: ebur128 has no RMS at all, volumedetect's
  // mean_volume is the documented time-averaged surrogate, astats is plain
  assert.match(appJs, /reading && metKind === 'ebur128' \? t\('met\.note\.rms\.ebur128'\)/);
  assert.match(appJs, /reading && metKind === 'volumedetect' \? t\('met\.note\.rms\.volumedetect'\)/);
  // the typographic-minus readout (the loudDb house style)
  assert.match(appJs, /return \(n < 0 \? '−' \+ Math\.abs\(n\) : String\(n\)\);/);
  // the contract line is meterArgs over the session source (the GUI never
  // hand-shapes a command and never runs a process)
  assert.match(appJs, /contract\.textContent = `ffmpeg \$\{meterArgs\(metKind, metSource \|\| '<source>'\)\.join\(' '\)\}`;/);
});

test('S65-B: the feed seam + the dev hooks (ingestLoudnessMeasure stays last)', () => {
  // the ingest seam: junk/empty text degrades to null (the meter's
  // no-reading state), a source label is optional, and the hook reports
  // whether the session now carries a reading
  assert.match(appJs, /metText = \(typeof text === 'string' && text\.trim\(\) !== ''\) \? text : null;/);
  assert.match(appJs, /metSource = \(typeof source === 'string' && source\.trim\(\) !== ''\) \? source\.trim\(\) : null;/);
  assert.match(appJs, /function ingestMeterReading\(text, source\) \{/);
  assert.match(appJs, /return metText !== null;\s*\}\s*\n\s*\/\/ The kind setter/);
  // the kind setter is registry-validated (junk leaves the state untouched)
  assert.match(appJs, /function setMeterKind\(kind\) \{\s+if \(typeof kind !== 'string' \|\| !METER_KINDS\.includes\(kind\)\) return false;/);
  // the clear action: the noop stance when already empty, the toast after
  assert.match(appJs, /if \(metText === null && metSource === null\) \{ toast\(t\('acb\.noop'\), 'info'\); return; \}/);
  assert.match(appJs, /toast\(t\('met\.cleared'\), 'info', 2600\);/);
  // ?dev=1 hooks: session inspection + the kind setter + the clear entry
  // point + the meter ingest seam (automation parity)
  assert.match(appJs, /getMeterSession: \(\) => \(\{/);
  assert.match(appJs, /reading: metText !== null \? readMeter\(metKind, metText\) : null,/);
  assert.match(appJs, /contract: meterArgs\(metKind, metSource \|\| '<source>'\)/);
  assert.match(appJs, /setMeterKind,/);
  assert.match(appJs, /clearMeterClick: metClearNow,/);
  assert.match(appJs, /ingestMeterReading,/);
  // the S61-B dev-hook pin still stands (ingestLoudnessMeasure stays last -
  // the S62-B/S63-B/S64-B pins ride it too)
  assert.match(appJs, /ingestLoudnessMeasure\s*\n\s+\};/);
  // the session is feed-driven, NOT project state: no store subscription +
  // no lifecycle reset rides the meter (the loudMeasureText precedent)
  assert.ok(!/metResetSession/.test(appJs), 'the meter session is not project state');
  assert.match(appJs, /onLocaleChange\(\(\) => \{ renderMeterUI\(\); \}\);/);
  // ENGINE behavior pins - the contract the UI renders (samples ride the
  // metering.js header's documented capture format; the full parser suite
  // lives in tests/metering.test.mjs)
  assert.deepEqual([...MET.METER_KINDS], ['ebur128', 'astats', 'volumedetect']);
  assert.deepEqual(Object.keys(MET.readMeter('ebur128', '')), ['kind', 'lufs', 'peak', 'rms']);
  const ebSample = 't: 0.4  TARGET:-23 LUFS  M: -21.8 S: -21.7  I: -21.8 LUFS  FTPK: -18.1 dBFS TPK: -18.0 dBFS\n'
    + 'Summary:\n  Integrated loudness:\n    I:          -21.8 LUFS\n  True peak:\n    Peak:      -18.0 dBFS\n';
  assert.deepEqual(MET.readMeter('ebur128', ebSample),
    { kind: 'ebur128', lufs: -21.8, peak: -18.0, rms: null }); // ebur128: no RMS, ever
  const asSample = '[Parsed_astats_0 @ 000001c0e4bfa000] Channel: 1\n'
    + '[Parsed_astats_0 @ 000001c0e4bfa000] Peak level dB: -3.2\n'
    + '[Parsed_astats_0 @ 000001c0e4bfa000] RMS level dB: -12.5\n';
  assert.deepEqual(MET.readMeter('astats', asSample),
    { kind: 'astats', lufs: null, peak: -3.2, rms: -12.5 }); // never a fake LUFS
  const vdSample = '[Parsed_volumedetect_0 @ 000001a2b5cfd000] n_samples: 44100\n'
    + '[Parsed_volumedetect_0 @ 000001a2b5cfd000] max_volume: -3.2 dB\n'
    + '[Parsed_volumedetect_0 @ 000001a2b5cfd000] mean_volume: -12.5 dB\n';
  assert.deepEqual(MET.readMeter('volumedetect', vdSample),
    { kind: 'volumedetect', lufs: null, peak: -3.2, rms: -12.5 }); // mean = the RMS surrogate
  // junk never throws: every field null (the muted-dash path)
  assert.deepEqual(MET.readMeter('ebur128', 'garbage'),
    { kind: 'ebur128', lufs: null, peak: null, rms: null });
  assert.equal(MET.readMeter('astats', 'garbage').lufs, null);
  assert.equal(MET.readMeter('volumedetect', 'garbage').lufs, null);
  // the argv shaper: the house analysis shape, frozen; with src it embeds
  // the input pair (the media:silences order); unknown kind throws
  assert.ok(Object.isFrozen(MET.meterArgs('ebur128')));
  assert.deepEqual([...MET.meterArgs('ebur128')],
    ['-hide_banner', '-af', 'ebur128=peak=true', '-f', 'null', '-']);
  assert.deepEqual([...MET.meterArgs('volumedetect', 'x.mp4')],
    ['-hide_banner', '-i', 'x.mp4', '-af', 'volumedetect', '-f', 'null', '-']);
  assert.throws(() => MET.readMeter('nope', ''), /unknown meter kind/);
});

test('S65-B: i18n (BOTH catalogs, natural zh-CN) + the help row + the README bullet', () => {
  const metKeys = [
    'met.title', 'met.hint', 'met.kind', 'met.kind.title',
    'met.kind.ebur128', 'met.kind.astats', 'met.kind.volumedetect',
    'met.lufs', 'met.peak', 'met.rms',
    'met.note.nolufs', 'met.note.rms.ebur128', 'met.note.rms.volumedetect',
    'met.source.line', 'met.contract',
    'met.copy', 'met.copy.aria', 'met.copy.title',
    'met.clear', 'met.clear.title', 'met.cleared',
    'help.row.met', 'help.row.met.keys'
  ];
  for (const loc of ['en', 'zh-CN']) {
    for (const k of metKeys) {
      const v = I18N.CATALOGS[loc][k];
      assert.equal(typeof v, 'string', `${loc} must carry ${k}`);
      assert.ok(v.length > 0, `${loc}.${k} must not be empty`);
    }
  }
  // natural zh-CN: the house product terms (响度/峰值/电平表 - not
  // transliterations; the FFmpeg filter names stay verbatim - locale-neutral
  // like codec tokens) + the S43/S59 house quote style (no ASCII quotes) +
  // no sprint tokens (the S43 whole-catalog gate)
  const zh = I18N.CATALOGS['zh-CN'];
  assert.equal(zh['met.title'], '📊 音频电平表');
  assert.ok(zh['met.kind.ebur128'].includes('响度'));
  assert.ok(zh['met.peak'].includes('峰值'));
  assert.ok(zh['met.rms'].includes('RMS'));
  assert.ok(zh['met.note.nolufs'].includes('K 加权'));
  assert.equal(zh['help.row.met.keys'], '工作室面板 → 📊 音频电平表');
  const SQ = String.fromCharCode(34);
  for (const k of metKeys) assert.ok(!zh[k].includes(SQ), `zh.${k} must not carry ASCII quotes`);
  const tokenRe = /\bS\d{1,2}[A-C]?\b/;
  for (const k of metKeys) {
    assert.ok(!tokenRe.test(I18N.CATALOGS.en[k]) && !tokenRe.test(zh[k]),
      `no sprint tokens may leak into ${k}`);
  }
  // the source line interpolates the feed label (single-pass {source})
  assert.ok(I18N.CATALOGS.en['met.source.line'].includes('{source}'));
  assert.ok(zh['met.source.line'].includes('{source}'));
  // the help row rides the creator group (openHelp) + the keys column
  assert.match(appJs, /\[t\('help\.row\.met'\), t\('help\.row\.met\.keys'\)\],/);
  // the README grows the metering bullet (the feature list is the product
  // surface record) + names the engine contract + the documented feed seam
  const readme = fs.readFileSync(nodePath.join(ROOT, 'README.md'), 'utf8');
  assert.match(readme, /Audio metering GUI \(S65-B\)/);
  assert.match(readme, /readMeter\(kind, text\)/);
  assert.match(readme, /ingestMeterReading/);
  assert.match(readme, /meterArgs/);
  // the coverage bar stands with the new family (the i18n.test.mjs pin)
  assert.equal(I18N.coverageReport().pct, 100);
});

/* -------------------------------------------------------------------- S66-B
   Guided Audio-Cleanup GUI (task-114, research phase-8 deep audio capstone):
   the Studio-panel 🧹 Clean audio measure -> suggest -> apply flow on top of
   the S66-A engine (renderer/js/audiocleanup.js - READ-ONLY). Static contract
   checks over index.html / app.js / style.css / the catalogs / README, plus
   the engine behavior pins the GUI renders (the pure ESM engine is imported
   directly; the full rule/threshold suite lives in tests/audiocleanup.test.mjs
   - these pins are the GUI-facing contract only). Documented decisions the
   pins enforce:
     - SURFACE: a dedicated 🧹 Clean audio card in the Studio panel's audio
       surface, directly under the 📊 Audio meter card - the audio surface
       reads Sound -> Ducking -> chain -> repair -> mastering -> METER ->
       CLEAN (the meter measures the mix, the flow is what you DO with a
       measurement; the house candidates were a button inside the meter card
       and a dialog, and the card wins - the flow needs the track selector +
       the measure inputs + the suggestion checklist + the plan preview + the
       apply gate).
     - MEASURE (three feeds, ONE engine measurement object - the
       { noiseFloorDb? / astats? / hum? / sibilanceDb? / clickCount? } schema):
       (1) the 📊 meter-session pull - the astats kind ONLY (the documented
       derivation boundary: ebur128/volumedetect carry NO noise floor - the
       engine's own header), (2) the paste path (the raw text rides the
       engine's astats STRING path - its own "Noise floor dB" key,
       last-wins; a parseAstats result rides the OBJECT path - rmsTrough,
       the documented floor surrogate), (3) the ?dev=1 ingestCleanupMeasure
       hook (the ingestMeterReading precedent - main.js/preload.js are out of
       this sprint's write scope).
     - SUGGEST: suggestRepairs over ALL rules; the checklist renders each
       suggestion with the preset name (the arp.preset.* keys - the product
       names are shared) + the engine's VERBATIM reason (the reason quotes
       the measured value; the engine stays i18n-free by contract).
     - OVERRIDE: the checklist checkboxes ARE the opts.rules subset -
       unticking recomposes the plan through buildCleanupPlan (pure +
       deterministic).
     - APPLY (ONE undo step): the plan's presets feed the SAME S63-B apply -
       the canonical repair model (enabled = the plan's presets at the engine
       params; the rest off at the schema defaults) persists on
       track.audioRepair through ONE setTrackProp; composeWithAudioChain
       verifies the composite + toasts the warnings verbatim (the
       arpApplyNow stance). An empty plan never touches the store.
     - INTEGRATION SEAM: NO new carrier keys - buildCleanupPlan's presets ARE
       the S63 repair model, so an applied cleanup rides exportJobs EXACTLY
       like hand-applied repairs (audioRepairs + audioRepairFilters through
       the existing repairExportCarriers read). exporter.js is NOT modified.
     - STATE: session-local (clnTrackId + clnMeasurements + clnSuggestions +
       clnChecked) - the target track follows the store (the arpOnStoreChange
       precedent), the measurement session is capture-derived (store churn
       never clears it) and the project lifecycle DOES reset it
       (clnResetSession next to arpResetSession: openProjectPath / doNew /
       template install).
     - BYTE STABILITY: no measurements -> no suggestions -> an empty plan ->
       the Apply gate stays disabled (the arp all-off stance). */

const CLN = await import('../renderer/js/audiocleanup.js');

test('S66-B: the clean card exists, is labelled, and binds the CLEANUP registry', () => {
  // the fixed containers live in the Studio panel's audio surface (the
  // documented placement); only these ids are declared (the suggestion rows
  // are runtime-built with data attributes - the acb stage-row contract)
  for (const id of ['cln-card', 'cln-track', 'cln-paste', 'cln-pull', 'cln-suggest',
    'cln-reset', 'cln-apply', 'cln-copy', 'cln-suggestions', 'cln-checklist-head',
    'cln-empty', 'cln-warnings', 'cln-preview', 'cln-plan-sum']) {
    assert.ok(htmlIds.has(id), `#${id} must exist in index.html`);
  }
  // house placement: between the meter card and the beat-sync card (the audio
  // surface now reads Sound -> Ducking -> chain -> repair -> mastering ->
  // meter -> CLEAN; the S63-B/S64-B/S65-B placement pins keep standing)
  const iMet2 = html.indexOf('id="met-card"');
  const iCln = html.indexOf('id="cln-card"');
  const iBeats2 = html.indexOf('data-i18n="studio.beats"');
  assert.ok(iMet2 > -1 && iCln > iMet2 && iBeats2 > iCln,
    'the clean card rides between the meter card and the beat-sync card');
  // a11y: the checklist + warnings + plan summary announce (the S59-B
  // precedent); the suggestion container carries role="list" (the S43
  // runtime-row precedent)
  assert.match(html, /id="cln-suggestions" class="cln-suggestions" role="list" aria-live="polite"/);
  assert.match(html, /id="cln-warnings" class="cln-warnings" aria-live="polite"/);
  assert.match(html, /id="cln-plan-sum" class="cln-plan-sum hidden" aria-live="polite"/);
  assert.match(html, /id="cln-track"[^>]*data-i18n-title="cln\.track\.title"/);
  // the app imports the engine symbols (audiocleanup.js READ-ONLY) + the
  // metering parser the paste path rides (a THIRD metering import statement -
  // the S61-B/S65-B pins own the two lines above byte-identically)
  assert.match(appJs, /import \{\s+CLEANUP_RULE_IDS, suggestRepairs, buildCleanupPlan\s+\} from '\.\/audiocleanup\.js';/);
  assert.match(appJs, /import \{ parseAstats \} from '\.\/metering\.js';/);
  // the wiring rides boot + one listener per control family
  assert.match(appJs, /wireAudioCleanup\(\);/);
  assert.match(appJs, /\$\('cln-track'\)\.addEventListener\('change'/);
  assert.match(appJs, /\$\('cln-pull'\)\.addEventListener\('click', clnPullFromMeter\);/);
  assert.match(appJs, /\$\('cln-suggest'\)\.addEventListener\('click', clnSuggestFromPaste\);/);
  assert.match(appJs, /\$\('cln-reset'\)\.addEventListener\('click', clnResetNow\);/);
  assert.match(appJs, /\$\('cln-apply'\)\.addEventListener\('click', clnApplyNow\);/);
  assert.match(appJs, /\$\('cln-copy'\)\.addEventListener\('click'/);
  assert.match(appJs, /\$\('cln-suggestions'\)\.addEventListener\('change', clnOnCheckEvent\);/);
  // the session state (the documented four)
  assert.match(appJs, /let clnTrackId = null;/);
  assert.match(appJs, /let clnMeasurements = null;/);
  assert.match(appJs, /let clnSuggestions = null;/);
  assert.match(appJs, /let clnChecked = new Set\(\);/);
  // project lifecycle resets ride next to the repair/mastering resets
  // (definition + openProjectPath + doNew + template install + wire guard)
  assert.ok((appJs.match(/clnResetSession\(\)/g) || []).length >= 4,
    'clnResetSession must be defined + called on every project lifecycle reset');
  // the CSS rides the house tokens; no new keyframes + NO transitions (the
  // checklist + plan repaint discretely on every measure/suggest/override -
  // the S43 motion stance)
  assert.match(css, /\.cln-sugg \{/);
  assert.match(css, /\.cln-sugg-reason \{/);
  assert.match(css, /\.cln-checklist-head \{/);
  assert.match(css, /\.cln-plan-sum \{/);
  const clnCssSlice = css.slice(css.indexOf('/* ===== Sprint 66B')).replace(/\/\*[\s\S]*?\*\//g, '');
  assert.ok(clnCssSlice.length > 0 && !clnCssSlice.includes('@keyframes'),
    'the clean card CSS adds no keyframes');
  assert.ok(!clnCssSlice.includes('transition'),
    'the clean card CSS adds no transitions (discrete repaint on measure/suggest/override)');
});

test('S66-B: measure -> suggest -> apply, the reasons ride verbatim, ONE undo step', () => {
  // MEASURE feed 1 - the meter-session pull: the astats kind ONLY (the
  // documented derivation boundary - the sentinels drive the honest toasts);
  // the raw text rides the engine's astats STRING path
  assert.match(appJs, /function clnMeasureFromMeter\(\) \{/);
  assert.match(appJs, /if \(metText === null\) return 'no-reading';/);
  assert.match(appJs, /if \(metKind !== 'astats'\) return 'no-floor-kind';/);
  assert.match(appJs, /return \{ astats: metText \}; \/\/ the raw text: the engine reads its own floor key, last-wins/);
  // MEASURE feed 2 - the paste path: the raw text when it carries the
  // filter's own floor line; the parseAstats rmsTrough surrogate otherwise
  assert.match(appJs, /if \(\/Noise floor dB:\/\.test\(s\)\) return \{ astats: s \};/);
  assert.match(appJs, /const parsed = parseAstats\(s\);\s+if \(Number\.isFinite\(parsed\.rmsTrough\)\) return \{ astats: parsed \};/);
  // MEASURE feed 3 - the ?dev=1 structured ingest (object-validated; junk
  // degrades per rule inside the engine, never throws)
  assert.match(appJs, /function ingestCleanupMeasure\(measurements\) \{/);
  assert.match(appJs, /if \(measurements === null \|\| typeof measurements !== 'object' \|\| Array\.isArray\(measurements\)\) return false;/);
  // SUGGEST: every feed lands on ONE entry point - suggestRepairs over ALL
  // rules + the checklist starts fully ticked (the suggestions ARE the
  // default selection; the override is the user's)
  assert.match(appJs, /function clnRunMeasurements\(measurements, toastKey\) \{/);
  assert.match(appJs, /const res = suggestRepairs\(measurements\);/);
  assert.match(appJs, /clnChecked = new Set\(CLEANUP_RULE_IDS\.filter\(id => res\.suggestions\.some\(s => s\.ruleId === id\)\)\);/);
  // the checklist rows: the preset-name toggle (data-rule delegation) + the
  // engine's VERBATIM reason (the reason quotes the measured value; the
  // engine stays i18n-free by contract)
  assert.match(appJs, /inp\.dataset\.rule = s\.ruleId;/);
  assert.match(appJs, /name\.textContent = CLN_PRESET_LABEL_KEYS\[s\.presetId\] \? t\(CLN_PRESET_LABEL_KEYS\[s\.presetId\]\) : s\.presetId;/);
  assert.match(appJs, /reason\.textContent = s\.reason;/);
  // the preset NAME labels ride the 🩹 card's keys (the product names shared)
  assert.match(appJs, /const CLN_PRESET_LABEL_KEYS = Object\.freeze\(\{\s+deEss: 'arp\.preset\.deEss', deClick: 'arp\.preset\.deClick',\s+deHum: 'arp\.preset\.deHum', denoise: 'arp\.preset\.denoise'\s+\}\);/);
  // APPLY (ONE undo step): the plan's presets feed the SAME S63-B apply -
  // the canonical repair model persists on track.audioRepair through ONE
  // setTrackProp; composeWithAudioChain verifies + toasts verbatim; the empty
  // plan never touches the store (the byte-stability stance)
  assert.match(appJs, /if \(!plan\.presets\.length\) \{ toast\(t\('cln\.noop'\), 'info'\); return; \}/);
  assert.match(appJs, /for \(const id of REPAIR_PRESET_IDS\) model\[id\] = \{ on: false, \.\.\.repairPresetParams\(id\) \};/);
  assert.match(appJs, /model\[p\.presetId\] = \{ on: true, \.\.\.p\.params \};/);
  assert.match(appJs, /const composed = composeWithAudioChain\(getTrackAudioChain\(clnTrackId\), ids, opts\);/);
  assert.match(appJs, /setTrackProp\(clnTrackId, 'audioRepair', model\); \/\/ ONE undo step/);
  assert.match(appJs, /for \(const w of composed\.warnings\) toast\(w, 'warn', 6500\);/);
  // the Apply gate: disabled while the plan is empty or no track is selected
  assert.match(appJs, /if \(apply\) apply\.disabled = !plan\.presets\.length \|\| !clnTrackId;/);
  // the measurement session is capture-derived: store churn never clears it
  // (only the target track follows the store - the arpOnStoreChange precedent)
  assert.match(appJs, /function clnOnStoreChange\(\) \{\s+if \(clnTrackId && !getTrack\(clnTrackId\)\) clnTrackId = null;/);
});

test('S66-B: the override checklist + the export seam + the dev hooks', () => {
  // OVERRIDE: the checklist checkboxes ARE the opts.rules subset (the engine
  // restricts the suggestion set to the ticked rules; empty = deliberate
  // opt-out -> empty plan, no warning)
  assert.match(appJs, /return buildCleanupPlan\(clnMeasurements, \{ rules: \[\.\.\.clnChecked\] \}\);/);
  assert.match(appJs, /if \(el\.checked === true\) clnChecked\.add\(ruleId\);\s+else clnChecked\.delete\(ruleId\);/);
  // INTEGRATION SEAM: NO new carrier keys - the applied cleanup rides the
  // S63-B audioRepairs/audioRepairFilters carrier (the documented comment
  // rides the exportJobs carrier block; the S63-B carrier pins keep standing)
  assert.match(appJs, /Sprint 66B \(task-114\): the guided cleanup flow rides THIS carrier with NO\s+\/\/ new keys/);
  assert.match(appJs, /const repCarriers = repairExportCarriers\(\);/);
  assert.match(appJs, /base\.audioRepairs = repCarriers\.repairs;/);
  assert.match(appJs, /base\.audioRepairFilters = repCarriers\.filters;/);
  // ?dev=1 hooks: session inspection + the registry-validated rule toggle +
  // the measure/suggest/apply entry points + the structured ingest seam
  assert.match(appJs, /getCleanSession: \(\) => \{/);
  assert.match(appJs, /checked: CLEANUP_RULE_IDS\.filter\(id => clnChecked\.has\(id\)\),/);
  assert.match(appJs, /setCleanRule: \(id, on\) => \{/);
  assert.match(appJs, /if \(typeof id !== 'string' \|\| !CLEANUP_RULE_IDS\.includes\(id\)\) return false;/);
  assert.match(appJs, /pullMeterClick: clnPullFromMeter,/);
  assert.match(appJs, /suggestPasteClick: clnSuggestFromPaste,/);
  assert.match(appJs, /applyCleanupClick: clnApplyNow,/);
  assert.match(appJs, /resetCleanupClick: clnResetNow,/);
  assert.match(appJs, /ingestCleanupMeasure,/);
  // the S61-B dev-hook pin still stands (ingestLoudnessMeasure stays last -
  // the S62-B/S63-B/S64-B/S65-B pins ride it too)
  assert.match(appJs, /ingestLoudnessMeasure\s*\n\s+\};/);
  // ENGINE behavior pins - the GUI-facing contract (the full rule/threshold
  // suite lives in tests/audiocleanup.test.mjs): the registry order, the
  // reason quoting the measured value, the plan's atomicity (ONE filter
  // string == composeRepairChains over the plan data), the override subset,
  // the junk -> empty-plan contract and the frozen pure-data outputs
  assert.deepEqual([...CLN.CLEANUP_RULE_IDS], ['noiseFloor', 'hum', 'sibilance', 'impulses']);
  const dirtyAstats = '[Parsed_astats_0 @ 000001c0e4bfa000] Channel: 1\n'
    + '[Parsed_astats_0 @ 000001c0e4bfa000] Peak level dB: -3.2\n'
    + '[Parsed_astats_0 @ 000001c0e4bfa000] RMS level dB: -12.5\n'
    + '[Parsed_astats_0 @ 000001c0e4bfa000] Noise floor dB: -42.0\n';
  const res = CLN.suggestRepairs({ astats: dirtyAstats });
  assert.equal(res.suggestions.length, 1);
  assert.equal(res.suggestions[0].ruleId, 'noiseFloor');
  assert.equal(res.suggestions[0].presetId, 'denoise');
  // the REASON quotes the measured value (the checklist renders it verbatim)
  assert.ok(res.suggestions[0].reason.includes('-42 dBFS'), 'the reason must quote the measured floor');
  assert.deepEqual(res.suggestions[0].measured, { noiseFloorDb: -42 });
  const plan = CLN.buildCleanupPlan({ astats: dirtyAstats });
  assert.deepEqual(plan.presets.map(p => p.presetId), ['denoise']);
  assert.ok(plan.filter.length > 0);
  // atomicity: the plan filter IS composeRepairChains over the plan data
  assert.equal(plan.filter, ARP.composeRepairChains(['denoise'], { denoise: plan.presets[0].params }).filter);
  // pure data: deep-frozen + JSON round-trip (the ONE-UNDO-STEP contract)
  assert.ok(Object.isFrozen(plan) && Object.isFrozen(plan.presets));
  assert.deepEqual(JSON.parse(JSON.stringify(plan)), { presets: plan.presets.map(p => ({ presetId: p.presetId, params: p.params, reason: p.reason })), filter: plan.filter, warnings: plan.warnings });
  // the override subset restricts the suggestion set (canonical order kept)
  const all = CLN.suggestRepairs({ astats: dirtyAstats, hum: { freq: 50 }, sibilanceDb: -25, clickCount: 3 });
  assert.deepEqual(all.suggestions.map(s => s.presetId), ['deClick', 'deHum', 'denoise', 'deEss']);
  const onlyHum = CLN.suggestRepairs({ astats: dirtyAstats, hum: { freq: 50 }, sibilanceDb: -25, clickCount: 3 }, { rules: ['hum'] });
  assert.deepEqual(onlyHum.suggestions.map(s => s.presetId), ['deHum']);
  // junk never throws: missing/junk measurements degrade to an EMPTY plan
  // (the GUI's empty-state + disabled-gate path)
  for (const junk of [null, undefined, 'junk', 42, []]) {
    const jp = CLN.buildCleanupPlan(junk);
    assert.deepEqual(jp.presets, []);
    assert.equal(jp.filter, '');
  }
  assert.deepEqual(CLN.buildCleanupPlan({}).warnings, []); // valid empty: no warnings
  assert.ok(CLN.suggestRepairs({ noiseFloorDb: 'junk' }).warnings.length >= 1);
});

test('S66-B: i18n (BOTH catalogs, natural zh-CN) + the help row + the README bullet', () => {
  const clnKeys = [
    'cln.title', 'cln.hint', 'cln.track.title',
    'cln.paste', 'cln.paste.ph', 'cln.paste.title',
    'cln.pull', 'cln.pull.title', 'cln.suggest', 'cln.suggest.title',
    'cln.checklist', 'cln.empty.measure', 'cln.empty.clean',
    'cln.no.meter', 'cln.no.floor.kind', 'cln.no.paste',
    'cln.pulled', 'cln.pasted', 'cln.preview.empty',
    'cln.plan.sum', 'cln.applied', 'cln.noop',
    'cln.reset', 'cln.reset.title', 'cln.apply', 'cln.apply.title', 'cln.reset.done',
    'help.row.clean', 'help.row.clean.keys'
  ];
  for (const loc of ['en', 'zh-CN']) {
    for (const k of clnKeys) {
      const v = I18N.CATALOGS[loc][k];
      assert.equal(typeof v, 'string', `${loc} must carry ${k}`);
      assert.ok(v.length > 0, `${loc}.${k} must not be empty`);
    }
  }
  // natural zh-CN: the house product terms (清理/建议/修复 - not
  // transliterations; the FFmpeg filter names stay verbatim - locale-neutral
  // like codec tokens) + the S43/S59 house quote style (no ASCII quotes) +
  // no sprint tokens (the S43 whole-catalog gate)
  const zh2 = I18N.CATALOGS['zh-CN'];
  assert.equal(zh2['cln.title'], '🧹 音频清理');
  assert.ok(zh2['cln.hint'].includes('测量'));
  assert.ok(zh2['cln.hint'].includes('建议'));
  assert.ok(zh2['cln.apply'].includes('应用'));
  assert.equal(zh2['help.row.clean.keys'], '工作室面板 → 🧹 音频清理');
  const SQ2 = String.fromCharCode(34);
  for (const k of clnKeys) assert.ok(!zh2[k].includes(SQ2), `zh.${k} must not carry ASCII quotes`);
  const tokenRe2 = /\bS\d{1,2}[A-C]?\b/;
  for (const k of clnKeys) {
    assert.ok(!tokenRe2.test(I18N.CATALOGS.en[k]) && !tokenRe2.test(zh2[k]),
      `no sprint tokens may leak into ${k}`);
  }
  // the plan summary + the apply toast interpolate (single-pass)
  assert.ok(I18N.CATALOGS.en['cln.plan.sum'].includes('{n}'));
  assert.ok(zh2['cln.plan.sum'].includes('{n}'));
  assert.ok(I18N.CATALOGS.en['cln.applied'].includes('{track}'));
  assert.ok(I18N.CATALOGS.en['cln.applied'].includes('{n}'));
  assert.ok(zh2['cln.applied'].includes('{track}'));
  assert.ok(zh2['cln.applied'].includes('{n}'));
  // the help row rides the creator group (openHelp) + the keys column
  assert.match(appJs, /\[t\('help\.row\.clean'\), t\('help\.row\.clean\.keys'\)\],/);
  // the README grows the cleanup bullet (the feature list is the product
  // surface record) + names the engine contract + the ONE-undo-step seam
  const readme2 = fs.readFileSync(nodePath.join(ROOT, 'README.md'), 'utf8');
  assert.match(readme2, /Guided audio cleanup \(S66-B\)/);
  assert.match(readme2, /suggestRepairs/);
  assert.match(readme2, /buildCleanupPlan/);
  assert.match(readme2, /ingestCleanupMeasure/);
  assert.match(readme2, /audioRepairs/);
  assert.match(readme2, /audioRepairFilters/);
  assert.match(readme2, /ONE undo step/);
  // the coverage bar stands with the new family (the i18n.test.mjs pin)
  assert.equal(I18N.coverageReport().pct, 100);
});

// =====================================================================
// Sprint 67 (task-115) - Phase-8 Polish + Audit: the pre-gate round-5 pass
// over EVERY phase-8 surface (S61-B loudness picker, S62-B ducking editor,
// S63-B repair presets, S64-B mastering chain, S65-B metering, S66-B cleanup
// flow). Same hermetic static-assert pattern as the S43/S46/S51/S59 blocks:
// the contrast pin RECOMPUTES the ratios from the shipped CSS (a future
// color edit cannot silently regress them), the a11y pin locks the
// keyboard/label/aria-live/Esc contracts, the naturalness pin locks the
// zh-CN fixes. Nothing launches Electron.
// =====================================================================

test('S67: contrast - the phase-8 chip/row/bar inks hold WCAG AA on their real grounds', () => {
  // The S67 audit measured every phase-8 text-adjacent color against its
  // ACTUAL background (the S43/S46/S51/S59 recomputing-test pattern). The
  // gaps it found + fixed:
  //   - .loud-chip.active carried WHITE ink on the flat brand pink ground
  //     (#FF5C93 measured 2.91:1, AA needs 4.5) - the ground moved onto
  //     --nc-accent-ink #C2255C (hue 339.0 locked, the same family; white
  //     ink 5.66:1), the S59 recording-gradient stance (darken the ground
  //     for its white ink). The filled-pill design intent stands.
  //   - .arp-row.off .arp-params dimmed the WHOLE param subtree via
  //     opacity .45 while the controls stayed operable - the soft labels
  //     landed at an effective 2.00:1. The S59 §3 stance (the skipped plan
  //     row dropped its opacity dim for the same reason): the dim is gone,
  //     the off state rides the unchecked toggle + the preview lines
  //     excluding the repair, and the param labels drop to the muted tier
  //     (5.34:1 on white, AA).
  //   - .met-bar-fill rode the flat brand pink (2.91:1) - WCAG 1.4.11
  //     non-text contrast wants 3:1 for the graphical indicator; the fill
  //     moved one lightness step deeper onto --nc-accent-deep (3.67:1 on
  //     the white bar track, same pink hue family).
  const lum = (r, g, b) => {
    const f = (c) => { c /= 255; return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4); };
    return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
  };
  const ratio = (fg, bg) => {
    const a = Math.max(lum(...fg), lum(...bg)), b = Math.min(lum(...fg), lum(...bg));
    return (a + 0.05) / (b + 0.05);
  };
  const hex6 = (h) => {
    const s = h.trim();
    const x = s.length === 4 ? '#' + s[1] + s[1] + s[2] + s[2] + s[3] + s[3] : s;
    return [parseInt(x.slice(1, 3), 16), parseInt(x.slice(3, 5), 16), parseInt(x.slice(5, 7), 16)];
  };
  const blend = (fg, alpha, bg) => fg.map((c, i) => Math.round(c * alpha + bg[i] * (1 - alpha)));
  // var() resolution through the :root token chain (S43 pattern - the first
  // definition in file order wins, which is the default theme)
  const resolve = (v) => {
    const varM = v.match(/^var\((--[\w-]+)\)$/);
    if (!varM) return v.trim();
    const m = css.match(new RegExp('--' + varM[1].slice(2) + ':\\s*([^;]+);'));
    assert.ok(m, `token ${varM[1]} must be defined in :root`);
    return resolve(m[1]);
  };
  const ruleOf = (sel) => {
    const rule = css.match(new RegExp(sel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*\\{([^}]*)\\}'));
    assert.ok(rule, `${sel} rule missing from style.css`);
    return rule[1];
  };
  const colorOf = (sel) => {
    const m = ruleOf(sel).match(/color:\s*([^;]+);/);
    assert.ok(m, `${sel} must declare a color`);
    return hex6(resolve(m[1]));
  };
  const bgOf = (sel) => {
    const m = ruleOf(sel).match(/background:\s*([^;]+);/);
    assert.ok(m, `${sel} must declare a background`);
    return m[1].trim();
  };
  const rgbaOf = (v) => {
    const m = v.match(/rgba\((\d+),\s*(\d+),\s*(\d+),\s*([\d.]+)\)/);
    assert.ok(m, `expected an rgba() value, got: ${v}`);
    const aStr = m[4];
    return { rgb: [+m[1], +m[2], +m[3]], alpha: aStr.startsWith('.') ? parseFloat('0' + aStr) : parseFloat(aStr) };
  };

  // ---- the real grounds the phase-8 inks ride ----
  const WHITE = hex6(resolve('var(--nc-surface)'));               // the Studio cards + the export dialog
  const panel = rgbaOf(resolve('var(--nc-panel)'));               // rgba(255,255,255,.96) over the white card
  const PANEL = blend(panel.rgb, panel.alpha, WHITE);
  const ACCENT_INK = hex6(resolve('var(--nc-accent-ink)'));
  const ON_ACCENT = hex6(resolve('var(--nc-on-accent)'));
  const ACCENT_DEEP = hex6(resolve('var(--nc-accent-deep)'));
  const SOFT = hex6(resolve('var(--nc-text-soft)'));
  const MUTED = hex6(resolve('var(--nc-text-muted)'));

  // ---- 1. the loudness platform chips (export dialog) ----
  // the ACTIVE chip: white ink on the accent-ink ground (the S67 fix)
  const activeRule = ruleOf('.loud-chip.active');
  assert.ok(/background: var\(--nc-accent-ink\);/.test(activeRule),
    '.loud-chip.active must ride the accent-ink ground (the S67 contrast fix)');
  assert.ok(!/background: var\(--nc-accent\);/.test(activeRule),
    '.loud-chip.active must NOT ride the flat brand pink (white ink measured 2.91:1)');
  assert.ok(ratio(ON_ACCENT, ACCENT_INK) >= 4.5,
    `white on accent-ink (loud-chip.active) = ${ratio(ON_ACCENT, ACCENT_INK).toFixed(2)} < 4.5 (WCAG AA)`);
  // the INACTIVE chip: soft ink on the panel wash over the white card
  assert.ok(ratio(SOFT, PANEL) >= 4.5,
    `soft on panel-over-white (loud-chip) = ${ratio(SOFT, PANEL).toFixed(2)} < 4.5 (WCAG AA)`);
  assert.ok(ratio(MUTED, WHITE) >= 4.5,
    `muted on white = ${ratio(MUTED, WHITE).toFixed(2)} < 4.5 (WCAG AA)`);

  // ---- 2. the repair param rows (the off-state dim is GONE) ----
  // the S59 §3 stance: no opacity dim on an operable subtree
  assert.ok(!/\.arp-row\.off \.arp-params \{[^}]*opacity/.test(css),
    'the arp off-row must not dim its operable params via opacity (contrast)');
  // the off-state label rides the muted tier on the white card (5.34:1)
  assert.ok(ratio(colorOf('.arp-row.off .arp-param-label'), WHITE) >= 4.5,
    '.arp-row.off .arp-param-label ink vs white = below 4.5 (WCAG AA)');
  // the on-state label + the number inputs keep full contrast
  assert.ok(ratio(colorOf('.arp-param-label'), WHITE) >= 4.5,
    '.arp-param-label ink vs white = below 4.5 (WCAG AA)');

  // ---- 3. the meter bars (non-text contrast, WCAG 1.4.11) ----
  // the fill rides accent-deep on the white track: >= 3:1 (the aria-hidden
  // bar reinforces the numeric readout - the text value stays authoritative)
  assert.ok(/background: var\(--nc-accent-deep\);/.test(ruleOf('.met-bar-fill')),
    '.met-bar-fill must ride the accent-deep fill (the S67 non-text contrast fix)');
  assert.ok(ratio(ACCENT_DEEP, WHITE) >= 3.0,
    `accent-deep on white (met-bar-fill) = ${ratio(ACCENT_DEEP, WHITE).toFixed(2)} < 3.0 (WCAG 1.4.11)`);

  // ---- 4. the cleanup suggestion rows + the info lines ----
  // the reason line rides soft ink on the suggestion's own surface ground
  assert.ok(ratio(colorOf('.cln-sugg-reason'), WHITE) >= 4.5,
    '.cln-sugg-reason ink vs surface = below 4.5 (WCAG AA)');
  // every phase-8 muted/soft info line holds AA on the white card (the S46
  // token audit owns the tiers; these selectors pin that phase 8 RIDES them)
  for (const sel of ['.dk-trigger-sum', '.arp-order', '.arp-composed', '.mst-order', '.met-scale',
                     '.met-row-note', '.met-source', '.cln-warnings', '.cln-plan-sum',
                     '.loud-target-sum', '.loud-contract', '.loud-muted', '.dk-preview-off']) {
    assert.ok(ratio(colorOf(sel), WHITE) >= 4.5, `${sel} ink vs white = below 4.5 (WCAG AA)`);
  }
  for (const sel of ['.mst-target-sum', '.cln-checklist-head']) {
    assert.ok(ratio(colorOf(sel), WHITE) >= 4.5, `${sel} soft ink vs white = below 4.5 (WCAG AA)`);
  }

  // ---- 5. the token guard: phase-8 CSS rides the semantic tokens ONLY ----
  // (prefers-contrast: more re-points every token - a hardcoded hex in a
  // phase-8 rule would silently skip the high-contrast theme, the S19-B
  // stance). The phase-8 region = the S61-B block to EOF (the appended
  // phase-8 blocks, the S47 collision-guard convention).
  const phase8Start = css.indexOf('/* ---- Sprint 61B');
  assert.ok(phase8Start > 0, 'the S61-B phase-8 CSS block must be present');
  const phase8 = css.slice(phase8Start).replace(/\/\*[\s\S]*?\*\//g, ''); // comments out
  const hardcoded = [];
  for (const m of phase8.matchAll(/(?:color|background|border-color):\s*([^;]+);/g)) {
    if (m[1].includes('#')) hardcoded.push(m[1].trim());
  }
  assert.deepEqual(hardcoded, [], 'phase-8 color declarations must ride tokens (the prefers-contrast re-pointing)');
});

test('S67: a11y round 5 - the phase-8 surfaces are keyboard-operable, labelled, announced and Esc-covered', () => {
  // ---- 1. the loudness chips: real buttons + the group contract ----
  // renderLoudChips builds <button>s (Enter/Space activate natively) with
  // aria-pressed as the selected state; the container carries role=group +
  // the translated group label (the S59-B keyboard/AT contract)
  assert.match(appJs, /function renderLoudChips\(\) \{[\s\S]*?const b = document\.createElement\('button'\);[\s\S]*?b\.setAttribute\('aria-pressed', String\(id === loudPlatformId\)\);/);
  assert.match(html, /id="exp-loud-chips" class="loud-chips" role="group" data-i18n-aria="loud\.chips\.aria"/);
  // the custom LUFS/TP inputs are label-wired + aria-named (index.html)
  assert.match(html, /id="exp-loud-lufs"[\s\S]*?data-i18n-aria="loud\.custom\.lufs\.aria"/);
  assert.match(html, /id="exp-loud-tp"[\s\S]*?data-i18n-aria="loud\.custom\.tp\.aria"/);

  // ---- 2. the repair params: the runtime-built controls name themselves ----
  // (the S43 a11y lesson: the visible label is a bare span, so the control
  // carries the accessible name - range + number + enum select alike)
  assert.match(appJs, /range\.setAttribute\('aria-label', paramName\);/);
  assert.match(appJs, /numInp\.setAttribute\('aria-label', paramName\);/);
  assert.match(appJs, /sel\.setAttribute\('aria-label', paramName\);/);
  // the boolean params ride a label-wrapped checkbox (implicit name)
  assert.match(appJs, /lab\.append\(inp, txt\);/);

  // ---- 3. the cleanup checklist: list semantics + the announce contract ----
  assert.match(html, /id="cln-suggestions" class="cln-suggestions" role="list" aria-live="polite"/);
  assert.match(appJs, /row\.setAttribute\('role', 'listitem'\);/);

  // ---- 4. the aria-live inventory: every phase-8 dynamic region announces ----
  // (the S59-B precedent; the S67 addition is #cln-empty - the empty-state
  // transition. The suggestion list empties in the same repaint, so the two
  // live regions never double-announce.)
  for (const id of ['exp-loud-target-sum', 'exp-loud-measure-out', 'dk-trigger-sum',
                    'arp-composed', 'mst-target-sum', 'met-readout', 'cln-suggestions',
                    'cln-warnings', 'cln-plan-sum', 'cln-empty']) {
    assert.match(html, new RegExp(`id="${id}"[^>]*aria-live="polite"`),
      `#${id} must carry aria-live="polite" (the phase-8 announce contract)`);
  }
  // the meter bars stay aria-hidden - the numeric readout is authoritative
  assert.equal((html.match(/class="met-bar" aria-hidden="true"/g) || []).length, 2);

  // ---- 5. Esc coverage + the focus manager ----
  // the phase-8 surfaces ship NO new modals - the five cards are plain
  // Studio cards (not .modal/.overlay roots), and the only dialog the phase
  // rides is the export dialog: the S19-B Esc sweep closes it and the
  // MutationObserver focus manager watches its .modal root
  for (const id of ['dk-card', 'arp-card', 'mst-card', 'met-card', 'cln-card']) {
    assert.match(html, new RegExp(`class="card" id="${id}"`), `#${id} must ship as a plain card (no modal)`);
  }
  assert.match(appJs, /\$\('export-modal'\)\.classList\.add\('hidden'\);/); // the wireKeys sweep
  assert.match(html, /id="export-modal" class="modal hidden"/);             // the .modal root the manager watches
  assert.match(appJs, /const MODAL_ROOT_SELECTOR = '\.modal, \.overlay, #tour';/);

  // ---- 6. reduced motion: the phase-8 CSS adds no animation of any kind ----
  // (no new keyframes, no transitions - the readings repaint discretely on
  // ingest, the S43 motion stance; the S43 roster pin owns the global gate)
  const phase8Css = css.slice(css.indexOf('/* ---- Sprint 61B')).replace(/\/\*[\s\S]*?\*\//g, '');
  assert.ok(!/transition\s*:/.test(phase8Css), 'phase-8 CSS must not introduce transitions');
  assert.ok(!/animation\s*:/.test(phase8Css), 'phase-8 CSS must not introduce animations');
  assert.ok(!/@keyframes/.test(phase8Css), 'phase-8 CSS must not introduce keyframes');
});

test('S67: zh-CN naturalness - the phase-8 strings ride product Chinese (the S43/S51/S59 pattern)', () => {
  const zh = I18N.CATALOGS['zh-CN'];
  const en = I18N.CATALOGS.en;
  // ---- the S67 fixes, pinned (the S43 naturalness-test pattern) ----
  // the cleanup suggest button: the bare 「从粘贴内容建议」 read as a broken
  // verb phrase - the fix names the output (suggestions generated FROM paste)
  assert.equal(zh['cln.suggest'], '🔍 从粘贴内容生成建议');
  // the canonical-order line: 「除咔嗒/除哼声/除齿音」 were transliterations -
  // the product vocabulary is 去X (the preset names ride 去除)
  assert.ok(zh['arp.order'].startsWith('规范顺序：去咔嗒 → 去哼声 → 降噪 → 去齿音'));
  // the ducking hint: 「手艺」 was the literal "craft" - 诀窍 is product Chinese
  assert.ok(zh['dk.hint'].includes('诀窍') && !zh['dk.hint'].includes('手艺'));
  // 「契约」 (a legal contract) was the machine-translation feel of "contract"
  // in the meter family - the measure line is a COMMAND (the loudness family
  // already rode 约定/测量命令); the engine-contract tooltips ride 约定
  assert.equal(zh['met.contract'], 'FFmpeg 测量命令');
  assert.equal(zh['met.copy.aria'], '复制测量命令');
  assert.ok(zh['met.hint'].includes('约定') && !zh['met.hint'].includes('契约'));
  assert.ok(zh['help.row.met'].includes('约定') && !zh['help.row.met'].includes('契约'));
  assert.ok(zh['dk.reset.title'].includes('约定') && !zh['dk.reset.title'].includes('契约'));
  // 「已母带」 verb-ified the noun to match English - 母带已应用 is natural
  assert.equal(zh['mst.track.hasmaster'], '母带已应用');
  // the engine-notes pointer left the cross-check string (both catalogs):
  // the unit quirk stands alone; the engine notes stay internal docs
  assert.ok(!zh['loud.measure.cross.diff'].includes('引擎注释'));
  assert.ok(!en['loud.measure.cross.diff'].includes('engine notes'));
  // the broadcast master label aligns en <-> zh (the EBU R128 stance rides
  // both, like loud.platform.broadcast)
  assert.equal(en['mst.preset.broadcastMaster'], 'Broadcast Master (EBU R128)');
  assert.equal(zh['mst.preset.broadcastMaster'], '广播母带（EBU R128）');
  // ---- the whole-catalog gates stand over the phase-8 families ----
  const phase8Re = /^(dk|arp|mst|met|cln|loud)\.|^export\.(ducking\.edited|repairs|mastering)$|^help\.row\.(dk|arp|mst|met|clean|loud)(\.keys)?$/;
  const SQ = String.fromCharCode(34);
  const tokenRe = /\bS\d{1,2}[A-C]?\b/;
  for (const [k, v] of Object.entries(zh)) {
    if (!phase8Re.test(k)) continue;
    assert.ok(!v.includes(SQ), `zh.${k} must not carry ASCII straight quotes`);
    assert.ok(!tokenRe.test(v), `zh.${k} must not carry internal sprint tokens`);
    assert.ok(!v.includes('契约'), `zh.${k} must not carry the machine-translation 契约 (ride 约定/命令)`);
  }
  for (const [k, v] of Object.entries(en)) {
    if (!phase8Re.test(k)) continue;
    assert.ok(!tokenRe.test(v), `en.${k} must not carry internal sprint tokens`);
  }
  // the coverage bar stands (no key added or dropped by the naturalness pass)
  assert.equal(I18N.coverageReport().pct, 100);
});

// =====================================================================
// Sprint 69B (task-119) - Color Scopes GUI: the 📊 Studio card, the bounded
// frame-sampling feed over the S69-A engine (the GUI owns decode/sample -
// the engine never reads video), the three renderings with the
// always-shaped-empty fallback, i18n (BOTH catalogs) + the ?dev=1 hooks.
// Same hermetic static-assert pattern as the phase-8 blocks above.
// =====================================================================

test('S69-B: the scopes panel ships as a Studio card with the three scope canvases', () => {
  // SURFACE DECISION pin: a plain Studio card (the phase-8 dk/arp/mst/met/cln
  // convention), NOT a modal/overlay root
  assert.match(html, /class="card" id="csc-card"/);
  // the three renderings + the status line exist
  for (const id of ['csc-hist', 'csc-wave', 'csc-vec', 'csc-status']) {
    assert.ok(htmlIds.has(id), `#${id} must exist in index.html`);
  }
  // every canvas is an image with an accessible name (the S59-B a11y
  // contract); the status line deliberately carries NO aria-live (it
  // repaints per sample and would spam AT - the canvas labels announce)
  assert.equal((html.match(/<canvas id="csc-(?:hist|wave|vec)"[^>]*role="img"/g) || []).length, 3);
  assert.ok(!/id="csc-status"[^>]*aria-live/.test(html));
  for (const k of ['csc.hist.aria', 'csc.wave.aria', 'csc.vec.aria']) {
    assert.match(html, new RegExp(`data-i18n-aria="${k.replace(/\./g, '\\.')}"`));
  }
  // the card head + hint + the three scope labels ride the catalog keys
  for (const k of ['csc.title', 'csc.hint', 'csc.histogram', 'csc.waveform', 'csc.vectorscope']) {
    assert.match(html, new RegExp(`data-i18n="${k.replace(/\./g, '\\.')}"`));
  }
});

test('S69-B: the sampling feed is the canvas-preview path, bounded like the S41 precedent', () => {
  // the GUI imports the PURE engine (the engine never reads video - the
  // FRAME-SAMPLING CONTRACT lives in the GUI's feed)
  assert.match(appJs, /import \{[\s\S]*?histogramFromFrame[\s\S]*?waveformFromFrames[\s\S]*?vectorscopeFromFrame[\s\S]*?\} from '\.\/scopes\.js';/);
  // the cost bounds are frozen constants (downscale / ring / throttle / stride)
  assert.match(appJs, /const SCOPES_SAMPLE_MAX_W = 192;/);
  assert.match(appJs, /const SCOPES_FRAME_HISTORY = 6;/);
  assert.match(appJs, /const SCOPES_SAMPLE_MS = 120;/);
  assert.match(appJs, /const SCOPES_VEC_STRIDE = 2;/);
  // the grab downscales the preview canvas + reads RGB-interlaced pixels
  // (the engine's {width,height,data} contract - alpha dropped)
  assert.match(appJs, /sctx\.drawImage\(src, 0, 0, w, h\);/);
  assert.match(appJs, /sctx\.getImageData\(0, 0, w, h\)/);
  assert.match(appJs, /new Uint8Array\(w \* h \* 3\)/);
  // the ring re-keys on the clip under the playhead (no mixed-clip waveform);
  // the feed's lookup is visibility-aware (the preview paints visible tracks
  // only - hidden footage reads as "no frame")
  assert.match(appJs, /function scopesClipOnStage\(\) \{/);
  assert.match(appJs, /const clip = scopesClipOnStage\(\);/);
  assert.match(appJs, /scopesClearRing\(\); \/\/ the ring belongs to ONE clip/);
  // the throttle gates the ~60x/s playhead ticks (leading + ONE trailing)
  assert.match(appJs, /on\('playhead', \(\) => scopesRequestSample\(\)\);/);
  assert.match(appJs, /on\('change', \(\) => scopesRequestSample\(\)\);/);
  assert.match(appJs, /scTrailingTimer = setTimeout/);
  // whole frames go to the engine; the vectorscope rides its stride subsample
  assert.match(appJs, /histogramFromFrame\(latest\)/);
  assert.match(appJs, /waveformFromFrames\(scFrames\)/);
  assert.match(appJs, /vectorscopeFromFrame\(latest, \{ stride: SCOPES_VEC_STRIDE \}\)/);
});

test('S69-B: the three renderings draw the engine shapes and the empty fallback draws empty axes', () => {
  assert.match(appJs, /function scopesDrawHistogram\(hist\) \{/);
  assert.match(appJs, /function scopesDrawWaveform\(wave\) \{/);
  assert.match(appJs, /function scopesDrawVectorscope\(vec\) \{/);
  // shaped-empty guards: the axes/graticule draw FIRST, then the guard bails
  // before the data pass (the engine's fallback never null - these guards
  // keep the zero-width/zero-count shapes from drawing junk)
  assert.match(appJs, /if \(!hist \|\| !hist\.total \|\| !hist\.binCount\) return; \/\/ shaped-empty: axes only/);
  assert.match(appJs, /if \(!wave \|\| !wave\.width \|\| !wave\.min\.length\) return; \/\/ shaped-empty: grid only/);
  assert.match(appJs, /if \(!vec \|\| !vec\.count \|\| !vec\.points\.length\) return; \/\/ shaped-empty: face only/);
  // the vectorscope maps the engine's [0,1] Cb/Cr scatter (gray centred)
  assert.match(appJs, /const x = p\.x \* size;/);
  assert.match(appJs, /const y = \(1 - p\.y\) \* size;/);
  // the status line distinguishes the empty fallback from a real sample
  assert.match(appJs, /t\('csc\.empty'\)/);
  assert.match(appJs, /t\('csc\.sample', \{ w: s\.w, h: s\.h, n: s\.n \}\)/);
  // the locale switch re-renders the cached scopes (the status re-translates)
  assert.match(appJs, /onLocaleChange\(\(\) => scopesRenderLast\(\)\);/);
});

test('S69-B: the scopes CSS block is token-riding, motion-free and collision-free', () => {
  const css = read('renderer/css/style.css');
  const start = css.indexOf('/* ===== Sprint 69B (task-119): Color Scopes GUI =====');
  assert.ok(start > 0, 'the S69-B CSS block must be appended');
  const stripped = css.slice(start).replace(/\/\*[\s\S]*?\*\//g, ''); // comments out
  // the .sc-* namespace belongs to the scene-cut rows + the shortcut editor
  // (the S47 collision guard): the scopes ride .csc-* only
  assert.ok(!/\.sc-/.test(stripped), 'the S69-B block must not use the .sc-* namespace');
  // token guard (the phase-8 stance extends to EOF): no hardcoded hex
  const hardcoded = [];
  for (const m of stripped.matchAll(/(?:color|background|border-color):\s*([^;]+);/g)) {
    if (m[1].includes('#')) hardcoded.push(m[1].trim());
  }
  assert.deepEqual(hardcoded, [], 'S69-B color declarations must ride tokens');
  // motion stance: no transitions/animations/keyframes (the S43/S67 stance)
  assert.ok(!/transition\s*:/.test(stripped), 'S69-B CSS must not introduce transitions');
  assert.ok(!/animation\s*:/.test(stripped), 'S69-B CSS must not introduce animations');
  assert.ok(!/@keyframes/.test(stripped), 'S69-B CSS must not introduce keyframes');
});

test('S69-B: the i18n family resolves in both catalogs with natural zh-CN', () => {
  const keys = [
    'csc.title', 'csc.hint', 'csc.histogram', 'csc.waveform', 'csc.vectorscope',
    'csc.empty', 'csc.sample', 'csc.hist.aria', 'csc.wave.aria', 'csc.vec.aria',
    'help.row.scopes', 'help.row.scopes.keys'
  ];
  const zh = I18N.CATALOGS['zh-CN'];
  const en = I18N.CATALOGS.en;
  for (const k of keys) {
    assert.equal(typeof en[k], 'string', `en.${k} must exist`);
    assert.equal(typeof zh[k], 'string', `zh-CN.${k} must exist`);
  }
  // the interpolation params ride BOTH catalogs (the {w}/{h}/{n} contract)
  for (const cat of [en, zh]) {
    for (const p of ['{w}', '{h}', '{n}']) {
      assert.ok(cat['csc.sample'].includes(p), `csc.sample must carry ${p}`);
    }
  }
  // the house zh stance: no ASCII straight quotes, no internal sprint tokens
  const SQ = String.fromCharCode(34);
  const tokenRe = /\bS\d{1,2}[A-C]?\b/;
  for (const k of keys) {
    assert.ok(!zh[k].includes(SQ), `zh.${k} must not carry ASCII straight quotes`);
    assert.ok(!tokenRe.test(zh[k]), `zh.${k} must not carry internal sprint tokens`);
  }
  // the product vocabulary: 示波器 family (never a transliteration)
  assert.equal(zh['csc.title'], '📊 色彩示波器');
  assert.equal(zh['csc.histogram'], '直方图');
  assert.equal(zh['csc.waveform'], '波形监视器');
  assert.equal(zh['csc.vectorscope'], '矢量示波器');
  // the help row points at the Studio card (the house keys convention)
  assert.equal(zh['help.row.scopes.keys'], '工作室面板 → 📊 色彩示波器');
  // the coverage bar stands (12 keys added to BOTH catalogs, none dropped)
  assert.equal(I18N.coverageReport().pct, 100);
});

test('S69-B: the help row + the ?dev=1 hooks ship (ingestLoudnessMeasure stays last)', () => {
  // the help row rides the creator group (the openHelp pattern)
  assert.match(appJs, /\[t\('help\.row\.scopes'\), t\('help\.row\.scopes\.keys'\)\],/);
  // the boot wires the card
  assert.match(appJs, /wireColorScopes\(\); \/\/ Sprint 69B/);
  // the dev hooks expose the session + the manual sample entry point
  assert.match(appJs, /getScopesSession: \(\) => \(\{/);
  assert.match(appJs, /scopesSampleNow: \(\) => scopesSample\(\),/);
  // the S61-B dev-hook pin still stands (ingestLoudnessMeasure stays last)
  assert.match(appJs, /ingestLoudnessMeasure\s*\n\s+\};/);
});

// ================= Sprint 70B (task-123): LUT Management GUI =================
// The 🎨 LUT browser card rides the Studio panel (the phase-8 dk/arp/mst/met/
// cln card precedent) on the S70-A engine (lutmanager.js - READ-ONLY) +
// color.js's LUT_PACK. The pins below keep the contract: the browser ids +
// wiring, the apply seam (composeClipColor -> clip.color.lut, ONE undo step,
// ON forced true), the intensity carrier (app-side keys, exporter untouched,
// the [lutmixout] label documented), the .cube validation refusal, the
// luts.json library persistence, the i18n family (BOTH catalogs, natural
// zh-CN) and the ?dev=1 hooks (ingestLoudnessMeasure stays last).

test('S70-B: the LUT browser card ships with the documented ids + boot wiring', () => {
  const ids = [
    'lut-card', 'lut-kindfilter', 'lut-import', 'lut-file-input', 'lut-list',
    'lut-empty', 'lut-state', 'lut-intensity', 'lut-intensity-val',
    'lut-entry-name', 'lut-entry-kind', 'lut-save', 'lut-apply'
  ];
  for (const id of ids) assert.ok(htmlIds.has(id), `index.html must carry #${id}`);
  // the list is a role="list" (the runtime rows are role="listitem")
  assert.match(html, /id="lut-list"[^>]*role="list"/);
  // the card sits directly under the 📊 Color scopes card (the house placement)
  const csc = html.indexOf('id="csc-card"');
  const lut = html.indexOf('id="lut-card"');
  const dk = html.indexOf('id="dk-card"');
  assert.ok(csc > 0 && lut > csc && dk > lut, 'the LUT card rides between the scopes + ducking cards');
  // boot wiring: wire + library restore + first render (the chains precedent)
  assert.match(appJs, /wireLutBrowser\(\); {2}\/\/ Sprint 70B/);
  assert.match(appJs, /await loadLutLibrary\(\)/);
  assert.match(appJs, /renderLutBrowser\(\); \/\/ Sprint 70B/);
  // the kind filter validates against the engine registry
  assert.match(appJs, /LUT_KINDS\.includes\(e\.target\.value\)/);
});

test('S70-B: apply rides clip.color.lut via composeClipColor in ONE undo step', () => {
  // the compose call: the clip's color state + the resolved lut reference +
  // the library (the engine forces on:true and re-checks through color.js's
  // normalizeLut - the store/validate layers stay the load-time authority)
  assert.match(appJs, /const next = composeClipColor\(c\.color, lutRefOf\(lutSelected\), \{\s+library: lutLibrary \|\| \[\],/);
  // ONE undo step: the composed object commits through setClipProp('color')
  assert.match(appJs, /setClipProp\(c\.id, 'color', next\);/);
  // the reference mapping: pack id | library entry | {custom: path}
  assert.match(appJs, /if \(r\.kind === 'pack'\) return r\.item\.id;/);
  assert.match(appJs, /if \(r\.kind === 'library'\) return r\.item;/);
  assert.match(appJs, /return \{ custom: r\.item\.path \};/);
  // the warn callback surfaces the engine/color.js repair notes
  assert.match(appJs, /warn: \(m\) => warns\.push\(m\)/);
  // the browse list shows the color.js LUT_PACK ('none' first by contract)
  assert.match(appJs, /for \(const lut of listLuts\(\)\) items\.push\(\{ kind: 'pack', item: lut \}\);/);
});

test('S70-B: the intensity slider feeds the app-side carrier keys (exporter untouched)', () => {
  // the app-side per-clip intensity state (NOT project data - clip.color has
  // no intensity field and normalizeClipColor would drop one)
  assert.match(appJs, /let lutIntensityByClip = new Map\(\);/);
  // full strength removes the entry (the untouched S10 path is the default)
  assert.match(appJs, /if \(i < 1\) lutIntensityByClip\.set\(c\.id, i\);\s+else lutIntensityByClip\.delete\(c\.id\);/);
  // the carrier rides EVERY job's settings, conditional on a partial blend
  assert.match(appJs, /const lutCarriers = lutBlendCarriers\(\);\s+if \(lutCarriers\) \{\s+base\.clipLutBlend = lutCarriers\.blend;\s+base\.clipLutBlendFilters = lutCarriers\.filters;\s+\}/);
  // the composed segment half goes through the engine's lutIntensityArgs
  assert.match(appJs, /const res = lutIntensityArgs\(\{ custom: lut\.custom \}, n\);/);
  // the [lutmixout] label seam is documented (a filter_complex piece the
  // comma-joined color stage cannot carry - the consumer remaps labels)
  assert.match(appJs, /\[lutmixout\] label is a filter_complex piece/);
  // exporter.js is NOT modified this sprint (the carrier keys are the
  // documented app-side seam - the S61-B/S62-B/S63-B precedent)
  const exporterJs = read('renderer/js/exporter.js');
  assert.ok(!/clipLutBlend/.test(exporterJs), 'exporter.js must stay untouched by S70-B');
  assert.ok(!/S70-B/.test(exporterJs), 'exporter.js must not carry an S70-B marker');
  // byte stability: an untouched project carries NEITHER carrier key
  assert.match(appJs, /return any \? \{ blend, filters \} : null;/);
});

test('S70-B: a malformed .cube is refused with the engine reason (validation)', () => {
  // the import reads through the existing IPC (the engine never touches the
  // file system - the GUI injects the read, the house split)
  assert.match(appJs, /text = await window\.api\.readProject\(p\);/);
  assert.match(appJs, /const res = validateLutFile\(\{ path: p, text \}\);/);
  // refusal: the engine's errors ride VERBATIM (the never-half-applies rule)
  assert.match(appJs, /const reason = res\.errors\.length \? res\.errors\.join\(' · '\) : t\('lut\.import\.badunknown'\);/);
  assert.match(appJs, /toast\(t\('lut\.import\.bad', \{ name, reason \}\), 'bad', 9000\);/);
  // tolerated warnings ride the success toast (ffmpeg clamps etc.)
  assert.match(appJs, /if \(res\.warnings\.length\) msg \+= t\('lut\.import\.warn', \{ n: res\.warnings\.length \}\);/);
  // the ?dev=1 validation feed exposes the engine result (the ingest seam)
  assert.match(appJs, /ingestLutFile: \(path, text\) => \{/);
  assert.match(appJs, /lutValidate: \(text\) => \{\s+const r = validateCubeLut\(text\);/);
});

test('S70-B: the library persists to <userData>/luts.json (all-or-nothing)', () => {
  // the dedicated file rides the EXISTING userData IPC (the chains.json /
  // templates.json precedent - NO new main.js/preload IPC)
  assert.match(appJs, /lutLibPath = ud \+ '\\\\luts\.json';/);
  // STRICT write: serializeLutLibrary refuses a junk entry or a duplicate id
  assert.match(appJs, /json = serializeLutLibrary\(entries\);/);
  // the session state commits only after the write succeeded
  assert.match(appJs, /await window\.api\.writeProject\(await getLutLibraryPath\(\), json\);\s+lutLibrary = entries;/);
  // LENIENT read: an unreadable/missing/corrupt file degrades to empty (the
  // engine's ALL-OR-NOTHING deserialize never half-loads)
  assert.match(appJs, /lutLibrary = deserializeLutLibrary\(text\);\s+\} catch \(e\) \{\s+lutLibrary = \[\];/);
  // the save flow shapes through normalizeLutEntry + caps at LUT_MAX
  assert.match(appJs, /const entry = normalizeLutEntry\(raw\);/);
  assert.match(appJs, /if \(\(lutLibrary \|\| \[\]\)\.length >= LUT_MAX\) \{/);
  // pack selections ALWAYS save as kind 'pack' (pathless, generated in-engine)
  assert.match(appJs, /kind: isPack \? 'pack' : selKind,/);
  // the library feeds the apply (composeClipColor's opts.library)
  assert.match(appJs, /library: lutLibrary \|\| \[\],/);
});

test('S70-B: the i18n family resolves in both catalogs with natural zh-CN', () => {
  const keys = [
    'lut.title', 'lut.hint', 'lut.kindfilter', 'lut.kindfilter.title',
    'lut.kinds.all', 'lut.kinds.pack', 'lut.kinds.custom', 'lut.kinds.conversion',
    'lut.kinds.creative', 'lut.entrykind', 'lut.import', 'lut.import.title',
    'lut.import.ok', 'lut.import.warn', 'lut.import.bad', 'lut.import.badunknown',
    'lut.import.nopath', 'lut.import.readfail', 'lut.import.dup',
    'lut.fileinput.aria', 'lut.list.aria', 'lut.empty', 'lut.state',
    'lut.row.apply.title', 'lut.row.remove.title', 'lut.row.intensity',
    'lut.apply', 'lut.apply.title', 'lut.apply.noclip', 'lut.apply.noselect',
    'lut.apply.done', 'lut.apply.warn', 'lut.intensity', 'lut.intensity.title',
    'lut.intensity.aria', 'lut.entryname', 'lut.entryname.ph', 'lut.save',
    'lut.save.title', 'lut.save.noselect', 'lut.save.already', 'lut.save.nonepack',
    'lut.save.noname', 'lut.save.cap', 'lut.save.badentry', 'lut.save.done',
    'lut.save.fail', 'lut.delete.done', 'help.row.lut', 'help.row.lut.keys'
  ];
  const zh = I18N.CATALOGS['zh-CN'];
  const en = I18N.CATALOGS.en;
  for (const k of keys) {
    assert.equal(typeof en[k], 'string', `en.${k} must exist`);
    assert.equal(typeof zh[k], 'string', `zh-CN.${k} must exist`);
  }
  // the interpolation params ride BOTH catalogs (the {name}/{size}/{n}/{p}/
  // {message}/{reason}/{c} contract)
  const paramKeys = {
    'lut.state': ['{n}', '{c}'],
    'lut.import.ok': ['{name}', '{size}'],
    'lut.import.warn': ['{n}'],
    'lut.import.bad': ['{name}', '{reason}'],
    'lut.import.readfail': ['{name}'],
    'lut.import.dup': ['{name}'],
    'lut.row.apply.title': ['{name}'],
    'lut.row.remove.title': ['{name}'],
    'lut.row.intensity': ['{p}'],
    'lut.apply.done': ['{name}'],
    'lut.apply.warn': ['{message}'],
    'lut.save.cap': ['{n}'],
    'lut.save.done': ['{name}'],
    'lut.save.fail': ['{message}'],
    'lut.delete.done': ['{name}']
  };
  for (const [k, params] of Object.entries(paramKeys)) {
    for (const cat of [en, zh]) {
      for (const p of params) {
        assert.ok(cat[k].includes(p), `${k} must carry ${p} in every catalog`);
      }
    }
  }
  // the house zh stance: no ASCII straight quotes, no internal sprint tokens
  const SQ = String.fromCharCode(34);
  const tokenRe = /\bS\d{1,2}[A-C]?\b/;
  for (const k of keys) {
    assert.ok(!zh[k].includes(SQ), `zh.${k} must not carry ASCII straight quotes`);
    assert.ok(!tokenRe.test(zh[k]), `zh.${k} must not carry internal sprint tokens`);
  }
  // the product vocabulary: LUT 浏览器 family (never a transliteration)
  assert.equal(zh['lut.title'], '🎨 LUT 浏览器');
  assert.equal(zh['lut.apply'], '💧 应用到片段');
  assert.equal(zh['lut.save'], '💾 存入收藏库');
  // the help row points at the Studio card (the house keys convention)
  assert.equal(zh['help.row.lut.keys'], '工作室面板 → 🎨 LUT 浏览器');
  // the coverage bar stands (50 keys added to BOTH catalogs, none dropped)
  assert.equal(I18N.coverageReport().pct, 100);
});

test('S70-B: the help row + the ?dev=1 hooks ship (ingestLoudnessMeasure stays last)', () => {
  // the help row rides the creator group (the openHelp pattern)
  assert.match(appJs, /\[t\('help\.row\.lut'\), t\('help\.row\.lut\.keys'\)\],/);
  // the dev hooks expose the session + the apply/save/delete/validation feeds
  assert.match(appJs, /getLutSession: \(\) => \(\{/);
  assert.match(appJs, /lutApplySelected: \(\) => lutApplyNow\(\),/);
  assert.match(appJs, /lutSaveSelected: \(\) => lutSaveEntryNow\(\),/);
  assert.match(appJs, /lutDeleteEntry: \(id\) => \{/);
  assert.match(appJs, /lutLibraryEntries: \(\) => \(lutLibrary \|\| \[\]\)\.slice\(\),/);
  // the S61-B dev-hook pin still stands (ingestLoudnessMeasure stays last -
  // the S70B hooks ride ABOVE it, the S62-B/S63-B/S64-B/S65-B/S66-B/S69-B way)
  assert.match(appJs, /ingestLoudnessMeasure\s*\n\s+\};/);
});

test('S70-B: the LUT CSS block is token-riding, motion-free and collision-free', () => {
  const css = read('renderer/css/style.css');
  const start = css.indexOf('/* ===== Sprint 70B (task-123): LUT Management GUI =====');
  assert.ok(start > 0, 'the S70-B CSS block must be appended');
  const stripped = css.slice(start).replace(/\/\*[\s\S]*?\*\//g, ''); // comments out
  // the .sc-/.csc-* namespaces belong to the scene-cut rows + the scopes card
  // (the S47 collision guard): the LUT browser rides .lut-* only
  assert.ok(!/\.sc-/.test(stripped), 'the S70-B block must not use the .sc-* namespace');
  assert.ok(!/\.csc-/.test(stripped), 'the S70-B block must not use the .csc-* namespace');
  // token guard (the phase-8 stance extends to EOF): no hardcoded hex
  const hardcoded = [];
  for (const m of stripped.matchAll(/(?:color|background|border-color):\s*([^;]+);/g)) {
    if (m[1].includes('#')) hardcoded.push(m[1].trim());
  }
  assert.deepEqual(hardcoded, [], 'S70-B color declarations must ride tokens');
  // motion stance: no transitions/animations/keyframes (the S43/S67 stance)
  assert.ok(!/transition\s*:/.test(stripped), 'S70-B CSS must not introduce transitions');
  assert.ok(!/animation\s*:/.test(stripped), 'S70-B CSS must not introduce animations');
  assert.ok(!/@keyframes/.test(stripped), 'S70-B CSS must not introduce keyframes');
});

// =====================================================================
// Sprint 71B (task-124) - Shot/Color Matching GUI: the 🎯 Studio card, the
// MATCH-TO-REFERENCE flow over the S71-A engine (colormatch.js - READ-ONLY:
// frameStats / matchCorrection / matchClipColor) with the S69-B bounded
// canvas-preview sampling feed (the clip guard + the bounded settle wait),
// the correction preview (editable knobs + before/after readout), the
// apply-one-undo-step seam (matchClipColor -> clip.color, LUT kept, on forced
// true), the B-Roll match (per-clip compose, the whole pass ONE undo step),
// i18n (BOTH catalogs, natural zh-CN) + the ?dev=1 hooks. Same hermetic
// static-assert pattern as the S69-B/S70-B blocks above.
// =====================================================================

test('S71-B: the shot match card ships as a Studio card with the documented ids + boot wiring', () => {
  // SURFACE DECISION pin: a plain Studio card (the phase-8 + S69-B/S70-B
  // convention), NOT a modal/overlay root
  assert.match(html, /class="card" id="cm-card"/);
  // the card sits directly under the 🎨 LUT browser card (the house placement:
  // the scopes -> LUT -> match color cluster)
  const csc = html.indexOf('id="csc-card"');
  const lut = html.indexOf('id="lut-card"');
  const cm = html.indexOf('id="cm-card"');
  const dk = html.indexOf('id="dk-card"');
  assert.ok(csc > 0 && lut > csc && cm > lut && dk > cm,
    'the match card rides between the LUT + ducking cards');
  // the reference/target pickers + the go/sample buttons + the readouts +
  // the status line + the preview block + the knob controls + the apply +
  // the B-roll row exist
  for (const id of [
    'cm-ref-clip', 'cm-tgt-clip', 'cm-ref-go', 'cm-tgt-go',
    'cm-ref-sample', 'cm-tgt-sample', 'cm-ref-readout', 'cm-tgt-readout',
    'cm-status', 'cm-preview', 'cm-kn-exposure', 'cm-kn-exposure-val',
    'cm-kn-contrast', 'cm-kn-contrast-val', 'cm-kn-saturation', 'cm-kn-saturation-val',
    'cm-kn-temperature', 'cm-kn-temperature-val', 'cm-readout-before',
    'cm-readout-after', 'cm-readout-correction', 'cm-reset-knobs',
    'cm-apply', 'cm-broll-apply'
  ]) {
    assert.ok(htmlIds.has(id), `index.html must carry #${id}`);
  }
  // boot wires the card
  assert.match(appJs, /wireMatchCard\(\);\s*\/\/ Sprint 71B/);
  // the pickers re-derive on clip edits + media changes, and re-translate on
  // the locale switch (the renderLutBrowser / renderDuckSourceOptions precedent)
  assert.match(appJs, /on\('change', \(\) => renderMatchPickers\(\)\);/);
  assert.match(appJs, /on\('media', \(\) => renderMatchPickers\(\)\);/);
  assert.match(appJs, /onLocaleChange\(\(\) => \{\s*\n\s*renderMatchPickers\(\);/);
  // the picker options are runtime-built (placeholder + one per choice, the
  // previous pick kept while the clip exists)
  assert.match(appJs, /none\.textContent = t\('cm\.pick\.none'\);/);
  assert.match(appJs, /sel\.value = choices\.some\(\(c\) => c\.clip\.id === prev\) \? prev : '';/);
  // a11y (the S59-B/S67 contract): the selects carry the accessible name,
  // the knob rows ride <label for=...>, the status line announces (it
  // repaints on explicit actions only); the knob value spans repaint per drag
  // tick and deliberately carry NO aria-live (the range controls announce
  // their own values natively)
  assert.match(html, /id="cm-ref-clip"[^>]*data-i18n-aria="cm\.ref\.clip\.aria"/);
  assert.match(html, /id="cm-tgt-clip"[^>]*data-i18n-aria="cm\.tgt\.clip\.aria"/);
  assert.match(html, /<label for="cm-kn-exposure"/);
  assert.match(html, /id="cm-status" class="cm-status" aria-live="polite"/);
  assert.ok(!/id="cm-kn-exposure-val"[^>]*aria-live/.test(html));
  // the card head + hint + the side labels ride the catalog keys
  for (const k of ['cm.title', 'cm.hint', 'cm.ref.label', 'cm.tgt.label',
                   'cm.preview.head', 'cm.broll.head']) {
    assert.match(html, new RegExp(`data-i18n="${k.replace(/\./g, '\\.')}"`));
  }
});

test('S71-B: the match flow rides the S69-B bounded sampling feed (clip guard + settle wait)', () => {
  // the GUI imports the PURE engine (the engine never reads video - the GUI
  // owns the sampling feed, the S69-B FRAME-SAMPLING stance)
  assert.match(appJs, /import \{\s*\n\s*frameStats, matchCorrection, matchClipColor\s*\n\} from '\.\/colormatch\.js';/);
  // the cost bounds are frozen constants (pass cap + the settle budgets)
  assert.match(appJs, /const CM_BROLL_MAX = 24;/);
  assert.match(appJs, /const CM_BROLL_SETTLE_MS = 1400;/);
  assert.match(appJs, /const CM_SAMPLE_SETTLE_MS = 900;/);
  assert.match(appJs, /const CM_SETTLE_MIN_MS = 200;/);
  assert.match(appJs, /const CM_SETTLE_POLL_MS = 100;/);
  // the grab RIDES the S69-B bounded canvas grab (the cost bound lives in ONE
  // place - the documented reuse, not a second downscale implementation)
  assert.match(appJs, /RIDES the S69-B grab/);
  assert.match(appJs, /const f = scopesGrabFrame\(\);/);
  // the CLIP GUARD: the sample measures the clip under the playhead (the
  // visibility-aware scopes rule); a mismatch toasts the fix instead of
  // measuring the wrong frame
  assert.match(appJs, /const onStage = scopesClipOnStage\(\);\s*\n\s*if \(!onStage \|\| onStage\.id !== clip\.id\) \{/);
  assert.match(appJs, /toast\(t\('cm\.sample\.wrongclip', \{ name: cmClipName\(clip\) \}\), 'warn', 6000\);/);
  // the ⏎ Go jump lands the playhead on the clip's middle (the user SEES the
  // frame before measuring it - the WYSIWYG contract)
  assert.match(appJs, /setPlayhead\(clip\.start \+ clip\.duration \/ 2\);/);
  // the bounded SETTLE wait: minimum wait + poll until two consecutive grabs
  // are identical (settled) or the budget expires (best effort)
  assert.match(appJs, /async function cmSettleGrab\(budgetMs\) \{/);
  assert.match(appJs, /await cmSleep\(CM_SETTLE_MIN_MS\);/);
  assert.match(appJs, /if \(last && cmSameFrame\(f, last\)\) return f; \/\/ settled: two identical grabs/);
  assert.match(appJs, /await cmSleep\(CM_SETTLE_POLL_MS\);/);
  // the frames go to the PURE engine (whole {width,height,data} frames - the
  // engine's contract); the engine's warnings ride the toast surface
  assert.match(appJs, /const stats = frameStats\(frame, \(m\) => warns\.push\(m\)\);/);
  assert.match(appJs, /toast\(t\('cm\.sample\.warn', \{ message: warns\[0\] \}\), 'warn', 6000\);/);
  // the correction computes when BOTH sides land, with the engine's argument
  // order: the TARGET is the source being corrected, the REFERENCE the
  // alignment target
  assert.match(appJs, /cmCorrection = \(cmRef && cmTgt\)\s*\n\s*\? matchCorrection\(cmTgt\.stats, cmRef\.stats\)\s*\n\s*: null;/);
});

test('S71-B: the correction preview shows the editable knobs + the before/after readout', () => {
  // the knob controls bind the live-edit gesture (the Color Studio slider
  // precedent: preview-only - NO store write until Apply)
  assert.match(appJs, /\$\('cm-kn-' \+ key\)\.addEventListener\('input', \(\) => cmKnobInput\(key\)\);/);
  assert.match(appJs, /function cmKnobInput\(key\) \{/);
  assert.match(appJs, /cmKnobs\[key\] = Number\.isFinite\(n\) \? clamp\(n, -1, 1\) : 0;/);
  // the knob seed clamps through the color.js range like every other consumer
  assert.match(appJs, /function cmSeedKnobs\(\) \{/);
  // ↺ Reset re-seeds the knobs from the computed correction
  assert.match(appJs, /\$\('cm-reset-knobs'\)\.addEventListener\('click', \(\) => \{ cmSeedKnobs\(\); renderMatchPreview\(\); \}\);/);
  // the preview block is hidden until a correction exists (no empty knobs)
  assert.match(appJs, /block\.classList\.toggle\('hidden', !cmCorrection\);/);
  // the before/after readout is the MEASURED pair: the target frame's stats
  // (before) vs the reference frame's (the alignment target) - no
  // predicted-stats fabrication; the correction line rides the LIVE knobs
  assert.match(appJs, /before\.textContent = t\('cm\.readout\.before', \{/);
  assert.match(appJs, /after\.textContent = t\('cm\.readout\.after', \{/);
  assert.match(appJs, /corr\.textContent = t\('cm\.readout\.correction', \{/);
  assert.match(appJs, /e: cmSigned\(cmKnobs\.exposure\), c: cmSigned\(cmKnobs\.contrast\),/);
  // the per-side readout lines show the sampled clip + dims + stats
  assert.match(appJs, /refEl\.textContent = cmRef \? cmSideReadout\(cmRef\) : t\('cm\.side\.none'\);/);
  assert.match(appJs, /tgtEl\.textContent = cmTgt \? cmSideReadout\(cmTgt\) : t\('cm\.side\.none'\);/);
  // the workflow status line: waiting -> ready (aria-live polite, explicit
  // actions only - never per drag tick)
  assert.match(appJs, /el\.textContent = cmCorrection \? t\('cm\.status\.ready'\) : t\('cm\.status\.waiting'\);/);
});

test('S71-B: apply rides clip.color via matchClipColor in ONE undo step (LUT kept, on forced)', () => {
  // the guards: a sampled target, the clip still there, a correction computed
  assert.match(appJs, /if \(!cmTgt\) \{ toast\(t\('cm\.apply\.nosample'\), 'warn'\); return; \}/);
  assert.match(appJs, /toast\(t\('cm\.apply\.gone'\), 'warn'\);\s*\n\s*renderMatchPickers\(\);/);
  assert.match(appJs, /if \(!cmCorrection\) \{ toast\(t\('cm\.apply\.nocorrection'\), 'warn'\); return; \}/);
  // the compose: matchClipColor(currentColor, knobs) - the engine overlays
  // the (live-edited) knobs on normalizeClipColor, forces on:true and KEEPS
  // the existing lut (the S71-A compose contract; color.js stays the model)
  assert.match(appJs, /const next = matchClipColor\(clip\.color, cmKnobs\);/);
  // ONE undo step: the composed object commits through setClipProp('color')
  // (the S70-B apply precedent - the store deep-merges + re-clamps, the
  // export rides buildColorFilters(clip.color) unchanged)
  assert.match(appJs, /setClipProp\(clip\.id, 'color', next\);/);
  // the apply is the ONLY setClipProp('color') call in the match section's
  // CODE (the knob drags never write - preview-only until Apply; the section
  // header's prose mentions the API, so the count strips comment lines)
  const sectionCode = appJs
    .slice(appJs.indexOf('// ---------- Sprint 71B (task-124): Shot/Color Matching GUI ----------'))
    .split('\n')
    .filter((l) => !l.trimStart().startsWith('//'))
    .join('\n');
  const colorWrites = sectionCode.match(/setClipProp\(/g) || [];
  assert.equal(colorWrites.length, 2, 'the match section carries exactly two setClipProp call sites (apply + the B-roll pass)');
  assert.match(sectionCode, /const next = matchClipColor\(clip\.color, cmKnobs\);\s*\n\s*setClipProp\(clip\.id, 'color', next\);/);
});

test('S71-B: the B-roll match composes per clip and applies the whole pass as ONE undo step', () => {
  // the re-entry guard (a double-click never double-runs the pass)
  assert.match(appJs, /if \(cmBrollBusy\) return; \/\/ the re-entry guard/);
  // the guards: a sampled reference, a non-empty selection, matchable targets
  assert.match(appJs, /if \(!cmRef\) \{ toast\(t\('cm\.broll\.noref'\), 'warn'\); return; \}/);
  assert.match(appJs, /if \(!state\.selection \|\| state\.selection\.size === 0\) \{/);
  assert.match(appJs, /if \(!targets\.length\) \{ toast\(t\('cm\.broll\.none'\), 'warn'\); return; \}/);
  // the targets = the timeline selection, preview-paintable clips only, the
  // reference clip excluded, deterministic track/start order
  assert.match(appJs, /for \(const \{ clip \} of cmClipChoices\(\)\) \{/);
  assert.match(appJs, /if \(!state\.selection\.has\(clip\.id\)\) continue;/);
  assert.match(appJs, /if \(cmRef && clip\.id === cmRef\.clipId\) continue; \/\/ the reference is never a bridge/);
  // the cap refusal explains itself (the LUT-library cap stance)
  assert.match(appJs, /if \(targets\.length > CM_BROLL_MAX\) \{\s*\n\s*toast\(t\('cm\.broll\.cap', \{ n: CM_BROLL_MAX \}\), 'warn', 6000\);/);
  // the busy state: the button disables + the status line announces
  assert.match(appJs, /if \(btn\) btn\.disabled = true;/);
  assert.match(appJs, /cmRenderStatus\(\);\s*\n\s*const updates = \[\];/);
  // per clip: jump to the clip's middle + the bounded settle sample + the
  // engine's correction + the per-clip compose (the documented autoMatchBRoll
  // fallback - S74-B is queued behind this sprint, so the compose rides
  // colormatch.matchClipColor directly)
  assert.match(appJs, /const frame = await cmSettleGrab\(CM_BROLL_SETTLE_MS\);/);
  assert.match(appJs, /const stats = frame \? frameStats\(frame\) : null;/);
  assert.match(appJs, /const correction = matchCorrection\(stats, cmRef\.stats\);/);
  assert.match(appJs, /const color = matchClipColor\(clip\.color, correction\);/);
  // ONE undo step for the whole pass (the house bulk pattern - the
  // applySnapPreview / relinkMediaBatch precedent): pushHistory() ONCE +
  // setClipProp(..., false) per clip + ONE emit('change')
  assert.match(appJs, /pushHistory\(\);\s*\n\s*for \(const u of updates\) setClipProp\(u\.clipId, 'color', u\.color, false\);\s*\n\s*emit\('change'\);/);
  // the user never loses their place: the playhead restores in the finally
  assert.match(appJs, /if \(cmLastPlayhead !== null\) setPlayhead\(cmLastPlayhead\);/);
  assert.match(appJs, /cmLastPlayhead = state\.playhead;/);
  // the pass never half-applies: a fully-skipped pass writes NOTHING
  assert.match(appJs, /if \(!updates\.length\) \{\s*\n\s*toast\(t\('cm\.broll\.allskipped'/);
});

test('S71-B: the i18n family resolves in both catalogs with natural zh-CN', () => {
  const keys = [
    'cm.title', 'cm.hint', 'cm.pick.none', 'cm.ref.label', 'cm.tgt.label',
    'cm.ref.clip.aria', 'cm.tgt.clip.aria', 'cm.go', 'cm.go.title', 'cm.go.status',
    'cm.sample', 'cm.sample.title', 'cm.sample.noref', 'cm.sample.notgt',
    'cm.sample.wrongclip', 'cm.sample.noframe', 'cm.sample.nostats', 'cm.sample.warn',
    'cm.side.none', 'cm.side.sampled', 'cm.clip.gone', 'cm.status.waiting',
    'cm.status.ready', 'cm.preview.head', 'cm.knob.exposure', 'cm.knob.contrast',
    'cm.knob.saturation', 'cm.knob.temperature', 'cm.readout.before',
    'cm.readout.after', 'cm.readout.correction', 'cm.reset.knobs',
    'cm.reset.knobs.title', 'cm.apply', 'cm.apply.title', 'cm.apply.nosample',
    'cm.apply.gone', 'cm.apply.nocorrection', 'cm.apply.done', 'cm.broll.head',
    'cm.broll.hint', 'cm.broll.apply', 'cm.broll.apply.title', 'cm.broll.noref',
    'cm.broll.noselection', 'cm.broll.none', 'cm.broll.cap', 'cm.broll.busy.status',
    'cm.broll.done', 'cm.broll.skipped', 'cm.broll.allskipped',
    'help.row.match', 'help.row.match.keys'
  ];
  const zh = I18N.CATALOGS['zh-CN'];
  const en = I18N.CATALOGS.en;
  for (const k of keys) {
    assert.equal(typeof en[k], 'string', `en.${k} must exist`);
    assert.equal(typeof zh[k], 'string', `zh-CN.${k} must exist`);
  }
  // the interpolation params ride BOTH catalogs (the {name}/{message}/{y}/{c}/
  // {w}/{h}/{e}/{s}/{t}/{n}/{m}/{names} contract)
  const paramKeys = {
    'cm.go.status': ['{name}'],
    'cm.sample.wrongclip': ['{name}'],
    'cm.sample.warn': ['{message}'],
    'cm.side.sampled': ['{name}', '{w}', '{h}', '{y}', '{c}'],
    'cm.readout.before': ['{y}', '{c}', '{w}', '{h}'],
    'cm.readout.after': ['{y}', '{c}', '{w}', '{h}'],
    'cm.readout.correction': ['{e}', '{c}', '{s}', '{t}'],
    'cm.apply.done': ['{name}'],
    'cm.broll.cap': ['{n}'],
    'cm.broll.done': ['{n}'],
    'cm.broll.skipped': ['{m}'],
    'cm.broll.allskipped': ['{names}']
  };
  for (const [k, params] of Object.entries(paramKeys)) {
    for (const cat of [en, zh]) {
      for (const p of params) {
        assert.ok(cat[k].includes(p), `${k} must carry ${p} in every catalog`);
      }
    }
  }
  // the house zh stance: no ASCII straight quotes, no internal sprint tokens
  const SQ = String.fromCharCode(34);
  const tokenRe = /\bS\d{1,2}[A-C]?\b/;
  for (const k of keys) {
    assert.ok(!zh[k].includes(SQ), `zh.${k} must not carry ASCII straight quotes`);
    assert.ok(!tokenRe.test(zh[k]), `zh.${k} must not carry internal sprint tokens`);
  }
  // the product vocabulary: 镜头匹配 family (never a transliteration); the
  // B-roll term stays 产品中文 B-roll (the house keeps the industry term)
  assert.equal(zh['cm.title'], '🎯 镜头匹配');
  assert.equal(zh['cm.knob.exposure'], '曝光');
  assert.equal(zh['cm.knob.temperature'], '色温');
  assert.equal(zh['cm.apply'], '💧 应用到目标');
  assert.equal(zh['cm.broll.apply'], '🎞 匹配所选 B-roll');
  // the help row points at the Studio card (the house keys convention)
  assert.equal(zh['help.row.match.keys'], '工作室面板 → 🎯 镜头匹配');
  // the coverage bar stands (53 keys added to BOTH catalogs, none dropped)
  assert.equal(I18N.coverageReport().pct, 100);
});

test('S71-B: the help row + the ?dev=1 hooks ship (ingestLoudnessMeasure stays last)', () => {
  // the help row rides the creator group (the openHelp pattern)
  assert.match(appJs, /\[t\('help\.row\.match'\), t\('help\.row\.match\.keys'\)\],/);
  // the dev hooks expose the session + the sample/compute/reset/apply/B-roll
  // entry points for automation parity
  assert.match(appJs, /getMatchSession: \(\) => \(\{/);
  assert.match(appJs, /cmSampleSideNow: \(side\) => cmSampleSide\(side\),/);
  assert.match(appJs, /cmComputeMatchNow: \(\) => \{/);
  assert.match(appJs, /cmResetKnobsNow: \(\) => \{/);
  assert.match(appJs, /cmApplyMatchNow: \(\) => cmApplyNow\(\),/);
  assert.match(appJs, /cmMatchBRollNow: \(\) => cmMatchBRollNow\(\),/);
  // the session snapshot carries both samples + the correction + the knobs +
  // the B-roll corrections mirror + the sampling bound (the cost contract)
  assert.match(appJs, /brollCorrections: cmLastCorrections\.map\(\(c\) => \(\{ clipId: c\.clipId, correction: c\.correction \}\)\),/);
  assert.match(appJs, /sampleMaxW: SCOPES_SAMPLE_MAX_W/);
  // the S61-B dev-hook pin still stands (ingestLoudnessMeasure stays last -
  // the S71B hooks ride ABOVE it, the S62-B/S69-B/S70-B way)
  assert.match(appJs, /ingestLoudnessMeasure\s*\n\s+\};/);
});

test('S71-B: the match CSS block is token-riding, motion-free and collision-free', () => {
  const css = read('renderer/css/style.css');
  const start = css.indexOf('/* ===== Sprint 71B (task-124): Shot/Color Matching GUI =====');
  assert.ok(start > 0, 'the S71-B CSS block must be appended');
  const stripped = css.slice(start).replace(/\/\*[\s\S]*?\*\//g, ''); // comments out
  // the .sc-/.csc-/.lut-* namespaces belong to the scene-cut rows + the
  // scopes card + the LUT browser (the S47/S69-B/S70-B collision guards):
  // the match card rides .cm-* only
  assert.ok(!/\.sc-/.test(stripped), 'the S71-B block must not use the .sc-* namespace');
  assert.ok(!/\.csc-/.test(stripped), 'the S71-B block must not use the .csc-* namespace');
  assert.ok(!/\.lut-/.test(stripped), 'the S71-B block must not use the .lut-* namespace');
  // token guard (the phase-8 stance extends to EOF): no hardcoded hex
  const hardcoded = [];
  for (const m of stripped.matchAll(/(?:color|background|border-color):\s*([^;]+);/g)) {
    if (m[1].includes('#')) hardcoded.push(m[1].trim());
  }
  assert.deepEqual(hardcoded, [], 'S71-B color declarations must ride tokens');
  // motion stance: no transitions/animations/keyframes (the S43/S67 stance)
  assert.ok(!/transition\s*:/.test(stripped), 'S71-B CSS must not introduce transitions');
  assert.ok(!/animation\s*:/.test(stripped), 'S71-B CSS must not introduce animations');
  assert.ok(!/@keyframes/.test(stripped), 'S71-B CSS must not introduce keyframes');
});

// =====================================================================
// Sprint 72B (task-125) - Advanced Grading Controls GUI: the 🎛 Studio card,
// the CURVES point editor + the 9 color-balance knobs + the 9 channel-mixer
// gains composing the S72-A engine (color.js - READ-ONLY: the
// curves/colorBalance/channelMixer keys + normalizeCurves +
// buildAdvancedColorFilters + the CURVES_*/COLOR_BALANCE_*/CHANNEL_MIXER_*
// constants), the EXPORT-ONLY preview contract (previewFilterString UNCHANGED,
// the LUT precedent) with the composed-fragment export line, the
// apply-one-undo-step seam (setClipProp('color') - the absent-stays-absent
// undefined removal), i18n (BOTH catalogs, natural zh-CN) + the ?dev=1 hooks.
// Same hermetic static-assert pattern as the S69-B/S70-B/S71-B blocks above.
// =====================================================================

test('S72-B: the advanced grading card ships as a Studio card with the documented ids + boot wiring', () => {
  // SURFACE DECISION pin: a plain Studio card (the phase-8 + S69-B/S70-B/
  // S71-B convention), NOT a modal/overlay root
  assert.match(html, /class="card" id="ag-card"/);
  // the card sits directly under the 🎯 Shot match card (the house placement:
  // the scopes -> LUT -> match -> advanced-grading color cluster)
  const csc = html.indexOf('id="csc-card"');
  const lut = html.indexOf('id="lut-card"');
  const cm = html.indexOf('id="cm-card"');
  const ag = html.indexOf('id="ag-card"');
  const dk = html.indexOf('id="dk-card"');
  assert.ok(csc > 0 && lut > csc && cm > lut && ag > cm && dk > ag,
    'the advanced grading card rides between the match + ducking cards');
  // the target row + the four curves components + their point lists/add
  // buttons + the balance/mixer toggles + the 9+9 knobs with value spans +
  // the filter line + the status line + the actions exist
  for (const id of [
    'ag-clip-name',
    'ag-curve-master', 'ag-curve-red', 'ag-curve-green', 'ag-curve-blue',
    'ag-curves-master-list', 'ag-curves-red-list', 'ag-curves-green-list', 'ag-curves-blue-list',
    'ag-curve-master-add', 'ag-curve-red-add', 'ag-curve-green-add', 'ag-curve-blue-add',
    'ag-balance-on', 'ag-mixer-on',
    'ag-filter-preview', 'ag-status', 'ag-reset', 'ag-apply'
  ]) {
    assert.ok(htmlIds.has(id), `index.html must carry #${id}`);
  }
  for (const key of ['rs', 'gs', 'bs', 'rm', 'gm', 'bm', 'rh', 'gh', 'bh']) {
    assert.ok(htmlIds.has(`ag-cb-${key}`), `index.html must carry #ag-cb-${key}`);
    assert.ok(htmlIds.has(`ag-cb-${key}-val`), `index.html must carry #ag-cb-${key}-val`);
  }
  for (const key of ['rr', 'rg', 'rb', 'gr', 'gg', 'gb', 'br', 'bg', 'bb']) {
    assert.ok(htmlIds.has(`ag-cm-${key}`), `index.html must carry #ag-cm-${key}`);
    assert.ok(htmlIds.has(`ag-cm-${key}-val`), `index.html must carry #ag-cm-${key}-val`);
  }
  // boot wires the card
  assert.match(appJs, /wireAdvancedCard\(\);\s*\/\/ Sprint 72B/);
  // the card grades the SELECTED clip: the seed re-derives when the
  // single-clip selection changes, and re-translates on the locale switch
  assert.match(appJs, /on\('selection', \(\) => agSeedFromClip\(false\)\);/);
  assert.match(appJs, /onLocaleChange\(\(\) => renderAgAll\(\)\);/);
  // a11y (the S59-B/S67 contract): the knob rows ride <label for=...>, the
  // status line announces (it repaints on explicit actions only); the knob
  // value spans + the filter line repaint per drag tick and deliberately
  // carry NO aria-live (the range controls announce their own values
  // natively); the curves point inputs get their accessible names at build
  // time (the runtime-row pattern)
  for (const key of ['rs', 'gs', 'bs', 'rm', 'gm', 'bm', 'rh', 'gh', 'bh']) {
    assert.match(html, new RegExp(`<label for="ag-cb-${key}"`));
  }
  for (const key of ['rr', 'rg', 'rb', 'gr', 'gg', 'gb', 'br', 'bg', 'bb']) {
    assert.match(html, new RegExp(`<label for="ag-cm-${key}"`));
  }
  assert.match(html, /id="ag-status" class="ag-status" aria-live="polite"/);
  assert.ok(!/id="ag-cb-rs-val"[^>]*aria-live/.test(html));
  assert.ok(!/id="ag-filter-preview"[^>]*aria-live/.test(html));
  assert.match(appJs, /inp\.setAttribute\('aria-label', t\(axis === 'x' \? 'ag\.curves\.x\.aria' : 'ag\.curves\.y\.aria'\)\);/);
  assert.match(appJs, /del\.setAttribute\('aria-label', t\('ag\.curves\.del\.aria'\)\);/);
  // the card head + hint + the block heads ride the catalog keys
  for (const k of ['ag.title', 'ag.hint', 'ag.target.label', 'ag.curves.head',
                   'ag.balance.head', 'ag.mixer.head', 'ag.filter.head']) {
    assert.match(html, new RegExp(`data-i18n="${k.replace(/\./g, '\\.')}"`));
  }
});

test('S72-B: the curves editor rides the engine point rules (list UI + normalizeCurves cleaning)', () => {
  // the GUI imports the PURE engine surface (color.js stays the READ-ONLY
  // authority - no re-implemented point rules in app.js)
  assert.match(appJs, /import \{\s*\n\s*listLuts, normalizeClipColor, normalizeCurves, buildAdvancedColorFilters,\s*\n\s*CURVES_COMPONENTS, CURVES_MAX_POINTS, CURVES_MIN_X_GAP,\s*\n\s*COLOR_BALANCE_KEYS, COLOR_BALANCE_LIMIT,\s*\n\s*CHANNEL_MIXER_KEYS, CHANNEL_MIXER_LIMIT, CHANNEL_MIXER_DEFAULTS\s*\n\} from '\.\/color\.js';/);
  // the identity curve every freshly-enabled component starts from
  // (engine-safe: 2 points, gap 1 >= CURVES_MIN_X_GAP)
  assert.match(appJs, /const AG_CURVE_DEFAULT_POINTS = \[\[0, 0\], \[1, 1\]\];/);
  // the per-component enable checkbox drives the live state
  assert.match(appJs, /agCurves\[comp\]\.on = e\.target\.checked;/);
  // the point rows are runtime-built with direct element refs (the props.js
  // pattern - no dynamic ids, the list container rebuilds on add/delete/seed)
  assert.match(appJs, /function agBuildPointRow\(comp, index\) \{/);
  assert.match(appJs, /row\.className = 'ag-point-row';/);
  assert.match(appJs, /list\.innerHTML = '';/);
  // a number-input edit clamps to 0..1 and NEVER rebuilds the list (caret
  // stability) - it only refreshes the export-filter line
  assert.match(appJs, /function agPointInput\(comp, index, axis, inp\) \{/);
  assert.match(appJs, /const v = Number\.isFinite\(n\) \? clamp\(n, 0, 1\) : 0;/);
  // ＋ Add point: the cap refusal is the engine's CURVES_MAX_POINTS (the
  // LUT-library cap stance - the refusal explains itself) and the new point
  // lands at the widest x gap (edges included) at y = 0.5
  assert.match(appJs, /if \(pts\.length >= CURVES_MAX_POINTS\) \{/);
  assert.match(appJs, /toast\(t\('ag\.curves\.cap', \{ comp: agCompName\(comp\), n: CURVES_MAX_POINTS \}\), 'warn', 6000\);/);
  assert.match(appJs, /bestAt = \(prevX \+ p\[0\]\) \/ 2;/);
  assert.match(appJs, /pts\.push\(\[clamp\(bestAt, 0, 1\), 0\.5\]\);/);
  // the live composition rides the engine's cleaner: every enabled
  // component's points pass through normalizeCurves (clamp + sort + min-x-gap
  // + cap + the >= 2 usable points rule), so a GUI-shaped point can never
  // reach the filter string; a component that loses every point warns and is
  // skipped (never a flat color)
  assert.match(appJs, /const cleaned = normalizeCurves\(\{ \[comp\]: c\.points \}, \(m\) => warns\.push\(m\)\);/);
  assert.match(appJs, /else warns\.push\(t\('ag\.curves\.few', \{ comp: agCompName\(comp\) \}\)\);/);
  // the apply toasts the engine's first message (the cm.sample.warn precedent)
  assert.match(appJs, /if \(warns\.length\) toast\(t\('ag\.curves\.warn', \{ message: warns\[0\] \}\), 'warn', 6000\);/);
});

test('S72-B: the colorbalance + channel-mixer sliders ride the engine limits', () => {
  // the 9 balance sliders: -1..1 step 0.05, disabled until the section is on
  for (const key of ['rs', 'gs', 'bs', 'rm', 'gm', 'bm', 'rh', 'gh', 'bh']) {
    assert.match(html, new RegExp(`id="ag-cb-${key}" min="-1" max="1" step="0\\.05" value="0" disabled`));
  }
  // the 9 mixer gains: -2..2 step 0.05; the diagonals default to 1, the
  // off-diagonals to 0 (the filter's own defaults - the engine emits only
  // non-default knobs)
  for (const key of ['rr', 'rg', 'rb', 'gr', 'gg', 'gb', 'br', 'bg', 'bb']) {
    const diag = key[0] === key[1] ? '1' : '0';
    assert.match(html, new RegExp(`id="ag-cm-${key}" min="-2" max="2" step="0\\.05" value="${diag}" disabled`));
  }
  // the alpha gains are deliberately absent (the opacity stage owns
  // colorchannelmixer=aa - the engine's contract; the UI has no alpha
  // control to begin with)
  assert.ok(!/id="ag-cm-(ra|ga|ba|ar|ag|ab|aa)"/.test(html), 'the mixer UI must not carry alpha gains');
  assert.match(appJs, /The alpha gains are deliberately/); // the section header documents the engine's contract
  // the section toggles enable/disable the slider groups
  assert.match(appJs, /agBalanceOn = e\.target\.checked;/);
  assert.match(appJs, /agMixerOn = e\.target\.checked;/);
  assert.match(appJs, /el\.disabled = !agBalanceOn;/);
  assert.match(appJs, /el\.disabled = !agMixerOn;/);
  // the drag clamp rides the engine's limits (not re-hardcoded ranges)
  assert.match(appJs, /const limit = section === 'cb' \? COLOR_BALANCE_LIMIT : CHANNEL_MIXER_LIMIT;/);
  // the seed clamps through the engine limits too (junk degrades to the
  // knob's neutral: 0 for balance, the filter default for the mixer)
  assert.match(appJs, /agBalance\[key\] = Number\.isFinite\(n\) \? clamp\(n, -COLOR_BALANCE_LIMIT, COLOR_BALANCE_LIMIT\) : 0;/);
  assert.match(appJs, /agMixer\[key\] = Number\.isFinite\(n\) \? clamp\(n, -CHANNEL_MIXER_LIMIT, CHANNEL_MIXER_LIMIT\) : CHANNEL_MIXER_DEFAULTS\[key\];/);
  // the S71-A midtone-mask quirk is DOCUMENTED in the card hint, not
  // compensated (the engine's stance)
  assert.match(I18N.CATALOGS.en['ag.balance.hint'], /HIGHLIGHT band/);
  assert.match(I18N.CATALOGS['zh-CN']['ag.balance.hint'], /高光波段/);
});

test('S72-B: apply composes the full clip.color in ONE undo step (absent-stays-absent removal)', () => {
  // the guard: the card grades the single selection
  assert.match(appJs, /if \(!clip\) \{ toast\(t\('ag\.apply\.noclip'\), 'warn'\); return; \}/);
  // the base: normalizeClipColor repair (the engine stays the authority) +
  // on FORCED true + the basic knobs/LUT kept byte-identical
  assert.match(appJs, /const base = normalizeClipColor\(clip\.color, \(m\) => baseWarns\.push\(m\)\);/);
  assert.match(appJs, /const next = \{ \.\.\.base, on: true \};/);
  // a switched-off section writes undefined: the store's merge assigns the
  // undefined value and EVERY consumer (normalizeClipColor's !== undefined
  // guards, buildColorFilters, JSON serialization) reads it as ABSENT - the
  // absent-stays-absent byte-stability contract survives the round-trip
  assert.match(appJs, /next\.curves = curves \|\| undefined;/);
  assert.match(appJs, /next\.colorBalance = agBalanceOn \? \{ \.\.\.agBalance \} : undefined;/);
  assert.match(appJs, /next\.channelMixer = agMixerOn \? \{ \.\.\.agMixer \} : undefined;/);
  // ONE undo step: the composed object commits through setClipProp('color')
  // (the S70-B/S71-B apply precedent - the store deep-merges + re-sanitises,
  // the export rides buildColorFilters(clip.color) unchanged)
  assert.match(appJs, /setClipProp\(clip\.id, 'color', next\); \/\/ ONE undo step/);
  // the apply is the ONLY setClipProp call in the advanced section's CODE
  // (the slider/point drags never write - live-edit state until Apply; the
  // section header's prose mentions the API, so the count strips comments;
  // the slice is bounded at the S71-B marker - the section rides ABOVE it,
  // the documented placement that keeps the S71-B "exactly two" pin intact)
  const agStart = appJs.indexOf('// ---------- Sprint 72B (task-125): Advanced Grading Controls GUI ----------');
  const agEnd = appJs.indexOf('// ---------- Sprint 71B (task-124): Shot/Color Matching GUI ----------', agStart);
  const sectionCode = appJs
    .slice(agStart, agEnd)
    .split('\n')
    .filter((l) => !l.trimStart().startsWith('//'))
    .join('\n');
  const colorWrites = sectionCode.match(/setClipProp\(/g) || [];
  assert.equal(colorWrites.length, 1, 'the advanced section carries exactly one setClipProp call site (apply)');
  // the seed re-derives from the clip on a clip switch (the card is per-clip)
  // and ↺ Reset re-seeds explicitly
  assert.match(appJs, /function agResetNow\(\) \{\s*\n\s*agSeedFromClip\(true\);\s*\n\}/);
  assert.match(appJs, /if \(!force && clip\.id === agClipId\) return; \/\/ keep the live edits/);
});

test('S72-B: the advanced stages are export-only (previewFilterString UNCHANGED) with the composed-fragment line', () => {
  // the section header documents the S10 export-only contract (the LUT
  // precedent): previewFilterString is UNCHANGED - the advanced stages never
  // ride the CSS preview, the export is the reference
  const sectionStart = appJs.indexOf('// ---------- Sprint 72B (task-125): Advanced Grading Controls GUI ----------');
  assert.ok(sectionStart > 0, 'the S72B section must exist');
  const sectionHead = appJs.slice(sectionStart, sectionStart + 6000);
  assert.match(sectionHead, /previewFilterString\(\) is UNCHANGED/);
  assert.match(sectionHead, /EXPORT-ONLY/);
  // the GUI never extends the CSS preview path for the advanced stages (the
  // approximation would contradict the documented contract): the section's
  // CODE (comments stripped) never mentions previewFilterString
  const sectionBody = appJs
    .slice(sectionStart, appJs.indexOf('// ---------- Sprint 71B (task-124): Shot/Color Matching GUI ----------', sectionStart))
    .split('\n')
    .filter((l) => !l.trimStart().startsWith('//'))
    .join('\n');
  assert.ok(!/previewFilterString/.test(sectionBody), 'the S72B section must not touch previewFilterString');
  // the export-filter line prints the composed fragments through the engine's
  // own builder (buildAdvancedColorFilters re-validates everything) - exactly
  // what rides the render, never a CSS approximation
  assert.match(appJs, /const res = buildAdvancedColorFilters\(agComposeProbe\(\)\);/);
  assert.match(appJs, /el\.textContent = res\.filters\.length \? res\.filters\.join\(' · '\) : t\('ag\.filter\.none'\);/);
  // the probe forces grading on (the stages emit nothing while off - the
  // engine's contract) and rides the clip's repaired basic color as the base
  assert.match(appJs, /const probe = \{ \.\.\.base, on: true \};/);
  // the hint text documents the boundary in BOTH catalogs
  assert.match(I18N.CATALOGS.en['ag.hint'], /EXPORT-ONLY/);
  assert.match(I18N.CATALOGS['zh-CN']['ag.hint'], /仅导出/);
});

test('S72-B: the i18n family resolves in both catalogs with natural zh-CN', () => {
  const keys = [
    'ag.title', 'ag.hint', 'ag.target.label', 'ag.curves.head', 'ag.curves.hint',
    'ag.curves.master', 'ag.curves.master.title', 'ag.curves.red', 'ag.curves.red.title',
    'ag.curves.green', 'ag.curves.green.title', 'ag.curves.blue', 'ag.curves.blue.title',
    'ag.curves.add', 'ag.curves.add.title', 'ag.curves.del.aria', 'ag.curves.x.aria',
    'ag.curves.y.aria', 'ag.curves.cap', 'ag.curves.few', 'ag.curves.warn',
    'ag.balance.head', 'ag.balance.hint', 'ag.balance.on', 'ag.balance.shadows',
    'ag.balance.mids', 'ag.balance.highlights', 'ag.channel.r', 'ag.channel.g', 'ag.channel.b',
    'ag.cb.title', 'ag.mixer.head', 'ag.mixer.hint', 'ag.mixer.on', 'ag.mixer.out.r',
    'ag.mixer.out.g', 'ag.mixer.out.b', 'ag.mixer.in.r', 'ag.mixer.in.g', 'ag.mixer.in.b',
    'ag.mixer.gain.title', 'ag.filter.head', 'ag.filter.none', 'ag.status.noclip',
    'ag.status.ready', 'ag.apply', 'ag.apply.title', 'ag.apply.noclip', 'ag.apply.done',
    'ag.reset', 'ag.reset.title', 'ag.repair.warn',
    'help.row.advgraded', 'help.row.advgraded.keys'
  ];
  const zh = I18N.CATALOGS['zh-CN'];
  const en = I18N.CATALOGS.en;
  for (const k of keys) {
    assert.equal(typeof en[k], 'string', `en.${k} must exist`);
    assert.equal(typeof zh[k], 'string', `zh-CN.${k} must exist`);
  }
  // the interpolation params ride BOTH catalogs (the {name}/{message}/{comp}/
  // {n} contract)
  const paramKeys = {
    'ag.curves.cap': ['{comp}', '{n}'],
    'ag.curves.few': ['{comp}'],
    'ag.curves.warn': ['{message}'],
    'ag.apply.done': ['{name}'],
    'ag.repair.warn': ['{message}']
  };
  for (const [k, params] of Object.entries(paramKeys)) {
    for (const cat of [en, zh]) {
      for (const p of params) {
        assert.ok(cat[k].includes(p), `${k} must carry ${p} in every catalog`);
      }
    }
  }
  // the house zh stance: no ASCII straight quotes, no internal sprint tokens
  const SQ = String.fromCharCode(34);
  const tokenRe = /\bS\d{1,2}[A-C]?\b/;
  for (const k of keys) {
    assert.ok(!zh[k].includes(SQ), `zh.${k} must not carry ASCII straight quotes`);
    assert.ok(!tokenRe.test(zh[k]), `zh.${k} must not carry internal sprint tokens`);
  }
  // the product vocabulary: 高级调色 / 曲线 / 色彩平衡 / 通道混合器 (never a
  // transliteration); the ffmpeg filter names stay verbatim (the house keeps
  // industry terms, the cm.broll.hint B-roll precedent)
  assert.equal(zh['ag.title'], '🎛 高级调色');
  assert.equal(zh['ag.curves.head'], '曲线');
  assert.equal(zh['ag.balance.head'], '色彩平衡');
  assert.equal(zh['ag.mixer.head'], '通道混合器');
  assert.equal(zh['ag.apply'], '💧 应用到片段');
  // the help row points at the Studio card (the house keys convention)
  assert.equal(zh['help.row.advgraded.keys'], '工作室面板 → 🎛 高级调色');
  // the coverage bar stands (the keys were added to BOTH catalogs, none dropped)
  assert.equal(I18N.coverageReport().pct, 100);
});

test('S72-B: the help row + the ?dev=1 hooks ship (ingestLoudnessMeasure stays last)', () => {
  // the help row rides the creator group (the openHelp pattern)
  assert.match(appJs, /\[t\('help\.row\.advgraded'\), t\('help\.row\.advgraded\.keys'\)\],/);
  // the dev hooks expose the session + the seed/reset/apply entry points for
  // automation parity (the S72-A engine stays a pure import; the card state
  // is the GUI's)
  assert.match(appJs, /getAdvancedSession: \(\) => \(\{/);
  assert.match(appJs, /agSeedNow: \(\) => \{ agSeedFromClip\(true\); return \{ clipId: agClipId \}; \},/);
  assert.match(appJs, /agResetNow: \(\) => \{ agResetNow\(\); return \{ clipId: agClipId \}; \},/);
  assert.match(appJs, /agApplyNow: \(\) => agApplyNow\(\),/);
  // the session snapshot carries the curves state + both sections + the
  // engine limits + the composed filter fragments (the cost/rule contract)
  assert.match(appJs, /curvesMaxPoints: CURVES_MAX_POINTS,/);
  assert.match(appJs, /curvesMinXGap: CURVES_MIN_X_GAP,/);
  assert.match(appJs, /balanceLimit: COLOR_BALANCE_LIMIT,/);
  assert.match(appJs, /mixerLimit: CHANNEL_MIXER_LIMIT/);
  assert.match(appJs, /filter: buildAdvancedColorFilters\(agComposeProbe\(\)\)\.filters/);
  // the S61-B dev-hook pin still stands (ingestLoudnessMeasure stays last -
  // the S72B hooks ride ABOVE it, the S62-B/S71-B way)
  assert.match(appJs, /ingestLoudnessMeasure\s*\n\s+\};/);
});

test('S72-B: the advanced grading CSS block is token-riding, motion-free and collision-free', () => {
  const css = read('renderer/css/style.css');
  const start = css.indexOf('/* ===== Sprint 72B (task-125): Advanced Grading Controls GUI =====');
  assert.ok(start > 0, 'the S72-B CSS block must be appended');
  const stripped = css.slice(start).replace(/\/\*[\s\S]*?\*\//g, ''); // comments out
  // the .sc-/.csc-/.lut-/.cm-* namespaces belong to the scene-cut rows + the
  // scopes card + the LUT browser + the match card (the S47/S69-B/S70-B/
  // S71-B collision guards): the advanced card rides .ag-* only
  assert.ok(!/\.sc-/.test(stripped), 'the S72-B block must not use the .sc-* namespace');
  assert.ok(!/\.csc-/.test(stripped), 'the S72-B block must not use the .csc-* namespace');
  assert.ok(!/\.lut-/.test(stripped), 'the S72-B block must not use the .lut-* namespace');
  assert.ok(!/\.cm-/.test(stripped), 'the S72-B block must not use the .cm-* namespace');
  // token guard (the phase-8 stance extends to EOF): no hardcoded hex
  const hardcoded = [];
  for (const m of stripped.matchAll(/(?:color|background|border-color):\s*([^;]+);/g)) {
    if (m[1].includes('#')) hardcoded.push(m[1].trim());
  }
  assert.deepEqual(hardcoded, [], 'S72-B color declarations must ride tokens');
  // motion stance: no transitions/animations/keyframes (the S43/S67 stance)
  assert.ok(!/transition\s*:/.test(stripped), 'S72-B CSS must not introduce transitions');
  assert.ok(!/animation\s*:/.test(stripped), 'S72-B CSS must not introduce animations');
  assert.ok(!/@keyframes/.test(stripped), 'S72-B CSS must not introduce keyframes');
});

// =====================================================================
// Sprint 73B (task-126) - Grading Looks Browser GUI: the 🎭 Studio card
// (the color cluster's capstone: scopes -> LUT -> match -> advanced ->
// looks), the category-grouped browse (the 9 built-in LOOKS by cinematic /
// conversion / creative + the custom library), the patch preview (the knobs
// + the resolved LUT the look applies), the apply-one-undo-step seam
// (lookToColorModel -> normalizeClipColor base -> patch merge -> on forced
// true -> setClipProp('color')), the <userData>/looks.json library
// persistence (the luts.json precedent) and the ?dev=1 hooks, on the S73-A
// engine (looks.js - READ-ONLY). Same hermetic static-assert pattern as the
// S69-B/S70-B/S71-B/S72-B blocks above.
// =====================================================================

test('S73-B: the looks browser ships as a Studio card with the documented ids + boot wiring', () => {
  // the card rides the Studio panel AFTER the advanced grading card (the
  // documented cluster order: scopes -> LUT -> match -> advanced -> looks)
  assert.match(html, /<div class="card" id="lk-card">/);
  const agIdx = html.indexOf('id="ag-card"');
  const lkIdx = html.indexOf('id="lk-card"');
  assert.ok(agIdx > 0 && lkIdx > agIdx, 'the 🎭 looks card must ride under the 🎛 advanced grading card');
  // the fixed containers live in the markup (the rows are runtime-built in
  // app.js - the renderLutBrowser / renderAgCurves precedent)
  for (const id of ['lk-list', 'lk-empty', 'lk-state', 'lk-catfilter', 'lk-clip-name',
    'lk-preview-body', 'lk-entry-name', 'lk-entry-cat', 'lk-status', 'lk-save', 'lk-apply']) {
    assert.ok(htmlIds.has(id), `#${id} must exist in index.html`);
  }
  // the list is a role="list" (the S70-B lut-list precedent)
  assert.match(html, /<div id="lk-list" class="lk-list" role="list"/);
  // the status line carries aria-live="polite" (the S59-B/S67 announce
  // contract); the preview body deliberately carries NO aria-live
  assert.match(html, /<div id="lk-status" class="lk-status" aria-live="polite"><\/div>/);
  assert.ok(!/id="lk-preview-body"[^>]*aria-live/.test(html), 'the preview lines repaint per selection - no aria-live');
  // the S73-A engine is imported (named imports - the looks.js surface)
  assert.match(appJs, /import \{\s*\n\s*LOOKS, LOOK_CATEGORIES, LOOK_LIMITS, lookById, lookToColorModel,\s*\n\s*normalizeLook, serializeLookLibrary, deserializeLookLibrary\s*\n\} from '\.\/looks\.js';/);
  // boot wiring: wireLooksCard() rides AFTER wireAdvancedCard() (the card
  // order follows), the library restores from looks.json BEFORE the first
  // paint and the list paints at boot (the loadLutLibrary / renderLutBrowser
  // precedent)
  assert.match(appJs, /function wireLooksCard\(\) \{/);
  const advWire = appJs.indexOf('wireAdvancedCard(); // Sprint 72B');
  const lkWire = appJs.indexOf('wireLooksCard();    // Sprint 73B');
  assert.ok(advWire > 0 && lkWire > advWire, 'boot wires wireLooksCard() after wireAdvancedCard()');
  assert.match(appJs, /try \{ await loadLooksLibrary\(\); \} catch \(e\) \{ \/\* library restore must never block boot \*\/ \}/);
  assert.match(appJs, /renderLooksBrowser\(\); \/\/ Sprint 73B: the looks card's list \+ library state text/);
});

test('S73-B: the browse list groups the 9 built-in looks by category + the custom library', () => {
  // the built-in rows are built FROM the frozen engine registry, grouped by
  // the LOOK_CATEGORIES order (cinematic / conversion / creative)
  assert.match(appJs, /for \(const cat of LOOK_CATEGORIES\) \{/);
  assert.match(appJs, /for \(const look of LOOKS\) \{/);
  // the category labels ride an EXPLICIT literal-key map (the i18n extraction
  // scans literal t() keys - the S70-B LUT_KIND_KEYS precedent)
  assert.match(appJs, /const LK_CAT_KEYS = \{\s*\n\s*cinematic: 'lk\.cat\.cinematic',\s*\n\s*conversion: 'lk\.cat\.conversion',\s*\n\s*creative: 'lk\.cat\.creative'\s*\n\};/);
  // the custom library rides BELOW the built-in groups as its own group
  // (cat null -> the 'Your looks' head)
  assert.match(appJs, /if \(custom\.length\) groups\.push\(\{ cat: null, rows: custom \}\);/);
  assert.match(appJs, /head\.textContent = g\.cat \? lkCatName\(g\.cat\) : t\('lk\.group\.custom'\);/);
  // the category filter narrows BOTH groups ('all' passes everything)
  assert.match(appJs, /lkCatFilter === 'all' \|\| lkCatFilter === cat/);
  assert.match(appJs, /lkCatFilter === 'all' \|\| lkCatFilter === entry\.category/);
  // the rows ride the S54-B macro-row chrome (the S70-B LUT browser precedent)
  assert.match(appJs, /row\.className = 'macro-row lk-row';/);
  // the built-in registry WINS over a same-id library entry: the custom
  // library feeds lookToColorModel's opts.looks (the engine's documented
  // lookup stance - a built-in id always wins)
  assert.match(appJs, /looks: lkLibrary \|\| \[\],/);
  // ▶ applies the row directly; 🗑 removes a CUSTOM entry only (the registry
  // is frozen engine data)
  assert.match(appJs, /if \(r\.kind === 'custom'\) \{\s*\n\s*actions\.appendChild\(mkBtn\('🗑'/);
  assert.match(appJs, /function lkDeleteRow\(r\) \{\s*\n\s*if \(r\.kind !== 'custom'\) return; \/\/ built-ins are frozen engine data/);
});

test('S73-B: apply rides clip.color via lookToColorModel in ONE undo step (patch merge, on forced, LUT kept/overlaid)', () => {
  // the guards: a selected clip, a selected look
  assert.match(appJs, /if \(!clip\) \{ toast\(t\('lk\.apply\.noclip'\), 'warn'\); return; \}/);
  assert.match(appJs, /if \(!lkSelected\) \{ toast\(t\('lk\.apply\.noselect'\), 'warn'\); return; \}/);
  // the patch: lookToColorModel with the custom library + the LUT library fed
  // in (the engine's resolution contract); an unknown look is null (the
  // engine's lookup-miss stance) and NOTHING is applied (never half-applies)
  assert.match(appJs, /const patch = lookToColorModel\(lkSelected\.item\.id, \{/);
  assert.match(appJs, /if \(!patch\) \{/);
  // the base: normalizeClipColor repair (the engine stays the authority) +
  // the PATCH MERGE over it (present keys override, absent keys keep - the
  // applyLooksToGroup merge shape for the single selected clip) + on FORCED
  // true. The clip's LUT is KEPT when the patch carries no lut key and
  // OVERLAID when it does (the merge writes patch.lut only when present).
  assert.match(appJs, /const base = normalizeClipColor\(clip\.color, \(m\) => warns\.push\(m\)\);/);
  assert.match(appJs, /for \(const key of \['exposure', 'contrast', 'saturation', 'temperature', 'lut'\]\) \{\s*\n\s*if \(patch\[key\] !== undefined\) next\[key\] = patch\[key\];\s*\n\s*\}/);
  assert.match(appJs, /next\.on = true; \/\/ applying a look means grading is on/);
  // ONE undo step: the composed object commits through setClipProp('color')
  // (the S70-B/S71-B/S72-B apply precedent - the store deep-merges +
  // re-sanitises, the export rides buildColorFilters(clip.color) unchanged)
  assert.match(appJs, /setClipProp\(clip\.id, 'color', next\); \/\/ ONE undo step/);
  // the apply is the ONLY setClipProp call in the looks section's CODE (the
  // row ▶ rides the same apply; the section header's prose mentions the API,
  // so the count strips comments; the slice is bounded at the S72B marker -
  // the section rides ABOVE it, the documented placement that keeps the
  // S71-B "exactly two" AND the S72-B "exactly one" pins intact)
  const lkStart = appJs.indexOf('// ---------- Sprint 73B (task-126): Grading Looks Browser GUI ----------');
  const lkEnd = appJs.indexOf('// ---------- Sprint 72B (task-125): Advanced Grading Controls GUI ----------', lkStart);
  assert.ok(lkStart > 0 && lkEnd > lkStart, 'the S73B section must exist and ride ABOVE the S72B section');
  const sectionCode = appJs
    .slice(lkStart, lkEnd)
    .split('\n')
    .filter((l) => !l.trimStart().startsWith('//'))
    .join('\n');
  const colorWrites = sectionCode.match(/setClipProp\(/g) || [];
  assert.equal(colorWrites.length, 1, 'the looks section carries exactly one setClipProp call site (apply)');
  // the section header documents the placement stance (the S72-B precedent)
  assert.match(appJs.slice(lkStart, lkEnd), /PLACEMENT: this section rides ABOVE the S72B section on purpose/);
  // the patch preview resolves through the SAME engine call (the knobs + the
  // resolved LUT the look applies) and rides the literal knob-key map
  assert.match(appJs, /function lkSelectedPatch\(\) \{/);
  assert.match(appJs, /return lookToColorModel\(lkSelected\.item\.id, \{\s*\n\s*looks: lkLibrary \|\| \[\],\s*\n\s*library: lutLibrary \|\| \[\],\s*\n\s*warn: null\s*\n\s*\}\);/);
  assert.match(appJs, /const LK_KNOB_KEYS = \{/);
});

test('S73-B: the custom library persists to <userData>/looks.json all-or-nothing (strict write, lenient read)', () => {
  // the documented persistence choice: a dedicated userData file through the
  // EXISTING userData IPC (the luts.json / chains.json / templates.json
  // precedent - the engine's serialize/deserialize operate on the whole file
  // text, while ui-prefs is read-modify-WHOLE-file on every prefs write)
  assert.match(appJs, /lkLibPath = ud \+ '\\\\looks\.json';/);
  assert.match(appJs, /const text = await window\.api\.readProject\(await getLooksLibraryPath\(\)\);/);
  assert.match(appJs, /lkLibrary = deserializeLookLibrary\(text\);/);
  // STRICT write: serializeLookLibrary refuses a junk entry or a duplicate id
  // - nothing is written; the state commits only after the write succeeded
  assert.match(appJs, /json = serializeLookLibrary\(entries\);/);
  assert.match(appJs, /await window\.api\.writeProject\(await getLooksLibraryPath\(\), json\);/);
  assert.match(appJs, /lkLibrary = entries; \/\/ committed only after the write succeeded/);
  // LENIENT read: an unreadable/missing/corrupt file degrades to EMPTY (the
  // engine never half-loads - one bad entry refuses the whole library)
  assert.match(appJs, /lkLibrary = \[\]; \/\/ unreadable\/missing\/corrupt file: the library degrades to empty/);
  // the cap mirrors the library caps (CHAINS_MAX / TEMPLATES_MAX / LUT_MAX)
  assert.match(appJs, /const LOOK_MAX = 64;/);
  // 💾 Save from clip: the four knobs ride the repaired state; the LUT is
  // captured ONLY when the clip carries one ('none' is never captured - a
  // saved look must not force another clip's LUT off)
  assert.match(appJs, /if \(base\.lut && base\.lut !== 'none'\) patch\.lut = base\.lut;/);
  assert.match(appJs, /const raw = \{ id: uid\(\), name, category, patch \};/);
  assert.match(appJs, /const entry = normalizeLook\(raw\);/);
  // 🗑 delete persists the filtered library (the house direct pattern)
  assert.match(appJs, /void persistLkLibrary\(next\)\.then\(\(ok\) => \{/);
  // the boot restore never blocks boot (the loadLutLibrary precedent)
  assert.match(appJs, /try \{ await loadLooksLibrary\(\); \} catch/);
});

test('S73-B: the i18n family resolves in both catalogs with natural zh-CN', () => {
  const keys = [
    'lk.title', 'lk.hint', 'lk.target.label', 'lk.catfilter', 'lk.catfilter.title',
    'lk.cats.all', 'lk.cat.cinematic', 'lk.cat.conversion', 'lk.cat.creative',
    'lk.group.custom', 'lk.list.aria', 'lk.empty', 'lk.state',
    'lk.row.apply.title', 'lk.row.remove.title',
    'lk.preview.head', 'lk.preview.knob', 'lk.preview.lut', 'lk.preview.none',
    'lk.preview.empty', 'lk.preview.note',
    'lk.knob.exposure', 'lk.knob.contrast', 'lk.knob.saturation', 'lk.knob.temperature',
    'lk.lut.none', 'lk.lut.custom',
    'lk.entryname', 'lk.entryname.ph', 'lk.entrycat',
    'lk.save', 'lk.save.title', 'lk.save.noclip', 'lk.save.noname', 'lk.save.cap',
    'lk.save.done', 'lk.save.badentry', 'lk.save.fail', 'lk.repair.warn', 'lk.delete.done',
    'lk.apply', 'lk.apply.title', 'lk.apply.noclip', 'lk.apply.noselect',
    'lk.apply.unknown', 'lk.apply.done', 'lk.apply.warn',
    'lk.status.noselect', 'lk.status.ready',
    'help.row.looks', 'help.row.looks.keys'
  ];
  const zh = I18N.CATALOGS['zh-CN'];
  const en = I18N.CATALOGS.en;
  for (const k of keys) {
    assert.equal(typeof en[k], 'string', `en.${k} must exist`);
    assert.equal(typeof zh[k], 'string', `zh-CN.${k} must exist`);
  }
  // the interpolation params ride BOTH catalogs (the {name}/{n}/{message}/
  // {knob}/{value}/{path} contract)
  const paramKeys = {
    'lk.state': ['{n}'],
    'lk.row.apply.title': ['{name}'],
    'lk.row.remove.title': ['{name}'],
    'lk.preview.knob': ['{knob}', '{value}'],
    'lk.preview.lut': ['{value}'],
    'lk.lut.custom': ['{path}'],
    'lk.save.cap': ['{n}'],
    'lk.save.done': ['{name}'],
    'lk.save.fail': ['{message}'],
    'lk.repair.warn': ['{message}'],
    'lk.delete.done': ['{name}'],
    'lk.apply.unknown': ['{name}'],
    'lk.apply.done': ['{name}'],
    'lk.apply.warn': ['{message}'],
    'lk.status.ready': ['{name}']
  };
  for (const [k, params] of Object.entries(paramKeys)) {
    for (const cat of [en, zh]) {
      for (const p of params) {
        assert.ok(cat[k].includes(p), `${k} must carry ${p} in every catalog`);
      }
    }
  }
  // the house zh stance: no ASCII straight quotes, no internal sprint tokens
  const SQ = String.fromCharCode(34);
  const tokenRe = /\bS\d{1,2}[A-C]?\b/;
  for (const k of keys) {
    assert.ok(!zh[k].includes(SQ), `zh.${k} must not carry ASCII straight quotes`);
    assert.ok(!tokenRe.test(zh[k]), `zh.${k} must not carry internal sprint tokens`);
  }
  // the product vocabulary: 调色风格 / 电影感 / 转换 / 创意 (never a
  // transliteration); the engine's knob/LUT vocabulary stays as-is (the house
  // keeps industry terms, the ag.* precedent)
  assert.equal(zh['lk.title'], '🎭 调色风格');
  assert.equal(zh['lk.cat.cinematic'], '电影感');
  assert.equal(zh['lk.cat.conversion'], '转换');
  assert.equal(zh['lk.cat.creative'], '创意');
  assert.equal(zh['lk.apply'], '💧 应用到片段');
  // the help row points at the Studio card (the house keys convention)
  assert.equal(zh['help.row.looks.keys'], '工作室面板 → 🎭 调色风格');
  // the coverage bar stands (the keys were added to BOTH catalogs, none dropped)
  assert.equal(I18N.coverageReport().pct, 100);
});

test('S73-B: the help row + the ?dev=1 hooks ship (ingestLoudnessMeasure stays last)', () => {
  // the help row rides the creator group (the openHelp pattern)
  assert.match(appJs, /\[t\('help\.row\.looks'\), t\('help\.row\.looks\.keys'\)\],/);
  // the dev hooks expose the session + the select/save/delete/apply entry
  // points for automation parity (the S73-A engine stays a pure import; the
  // library + card state are the GUI's)
  assert.match(appJs, /getLooksSession: \(\) => \(\{/);
  assert.match(appJs, /selected: lkSelected \? \{ kind: lkSelected\.kind, key: lkRowKey\(lkSelected\) \} : null,/);
  assert.match(appJs, /patch: lkSelectedPatch\(\),/);
  assert.match(appJs, /limits: \{ id: LOOK_LIMITS\.id, name: LOOK_LIMITS\.name \},/);
  assert.match(appJs, /categories: LOOK_CATEGORIES\.slice\(\),/);
  assert.match(appJs, /builtinCount: LOOKS\.length/);
  assert.match(appJs, /lkSelectNow: \(kind, id\) => \{/);
  assert.match(appJs, /lkSaveNow: \(name, category\) => lkSaveFromClipNow\(name, category\),/);
  assert.match(appJs, /lkDeleteNow: \(id\) => \{/);
  assert.match(appJs, /lkApplyNow: \(\) => lkApplyNow\(\),/);
  // the S61-B dev-hook pin still stands (ingestLoudnessMeasure stays last -
  // the S73B hooks ride ABOVE it, the S62-B/S71-B way)
  assert.match(appJs, /ingestLoudnessMeasure\s*\n\s+\};/);
});

test('S73-B: the looks browser CSS block is token-riding, motion-free and collision-free', () => {
  const css = read('renderer/css/style.css');
  const start = css.indexOf('/* ===== Sprint 73B (task-126): Grading Looks Browser GUI =====');
  assert.ok(start > 0, 'the S73-B CSS block must be appended');
  const stripped = css.slice(start).replace(/\/\*[\s\S]*?\*\//g, ''); // comments out
  // the .sc-/.csc-/.lut-/.cm-/.ag-* namespaces belong to the scene-cut rows +
  // the scopes card + the LUT browser + the match card + the advanced card
  // (the S47/S69-B/S70-B/S71-B/S72-B collision guards): the looks card rides
  // .lk-* only
  assert.ok(!/\.sc-/.test(stripped), 'the S73-B block must not use the .sc-* namespace');
  assert.ok(!/\.csc-/.test(stripped), 'the S73-B block must not use the .csc-* namespace');
  assert.ok(!/\.lut-/.test(stripped), 'the S73-B block must not use the .lut-* namespace');
  assert.ok(!/\.cm-/.test(stripped), 'the S73-B block must not use the .cm-* namespace');
  assert.ok(!/\.ag-/.test(stripped), 'the S73-B block must not use the .ag-* namespace');
  // token guard: no hardcoded hex
  const hardcoded = [];
  for (const m of stripped.matchAll(/(?:color|background|border-color):\s*([^;]+);/g)) {
    if (m[1].includes('#')) hardcoded.push(m[1].trim());
  }
  assert.deepEqual(hardcoded, [], 'S73-B color declarations must ride tokens');
  // motion stance: no transitions/animations/keyframes (the S43/S67 stance)
  assert.ok(!/transition\s*:/.test(stripped), 'S73-B CSS must not introduce transitions');
  assert.ok(!/animation\s*:/.test(stripped), 'S73-B CSS must not introduce animations');
  assert.ok(!/@keyframes/.test(stripped), 'S73-B CSS must not introduce keyframes');
});

// =====================================================================
// Sprint 74B (task-127) - Color Workflow / Group Grading GUI: the 🧩 Studio
// card (the color cluster's workflow capstone: scopes -> LUT -> match ->
// advanced -> looks -> group grading), the GROUP selector (the current
// selection / a track's clips / the whole sequence via the engine's
// resolveGroup), the grade choice (a color patch from the four basic knobs -
// overlay semantics - or a LOOK from the looks library), the dry-run preview,
// the apply-ONE-undo-step seam (ONE groupGrade call shapes ONE group as ONE
// updates array -> pushHistory() once + setClipProp('color', …, false) per
// clip + ONE emit('change')), the ADOPTED autoMatchBRoll B-roll pass, the
// saved-grade recipe (serializeGrade/parseGradeRecipe + the
// <userData>/grade-recipes.json library) and the ?dev=1 hooks, on the S74-A
// engine (colorworkflow.js - READ-ONLY). Same hermetic static-assert pattern
// as the S69-B/S70-B/S71-B/S72-B/S73-B blocks above.
// =====================================================================

test('S74-B: the group-grading card ships as a Studio card with the documented ids + boot wiring', () => {
  // the card rides the Studio panel AFTER the looks card (the documented
  // cluster order: scopes -> LUT -> match -> advanced -> looks -> group
  // grading)
  assert.match(html, /<div class="card" id="gg-card">/);
  const lkIdx = html.indexOf('id="lk-card"');
  const ggIdx = html.indexOf('id="gg-card"');
  assert.ok(lkIdx > 0 && ggIdx > lkIdx, 'the 🧩 group-grading card must ride under the 🎭 looks card');
  // the fixed containers live in the markup (the recipe rows are runtime-built
  // in app.js - the renderLutBrowser / renderLooksBrowser precedent)
  for (const id of ['gg-group', 'gg-track', 'gg-group-count', 'gg-grade-kind',
    'gg-patch-block', 'gg-look-block', 'gg-look', 'gg-preview-body',
    'gg-recipe-list', 'gg-recipe-empty', 'gg-recipe-state', 'gg-recipe-name',
    'gg-recipe-save', 'gg-ref-clip', 'gg-ref-go', 'gg-ref-sample',
    'gg-ref-readout', 'gg-broll-apply', 'gg-status', 'gg-apply']) {
    assert.ok(htmlIds.has(id), `#${id} must exist in index.html`);
  }
  for (const key of ['exposure', 'contrast', 'saturation', 'temperature']) {
    assert.ok(htmlIds.has(`gg-kn-${key}`), `#gg-kn-${key} must exist in index.html`);
    assert.ok(htmlIds.has(`gg-kn-${key}-val`), `#gg-kn-${key}-val must exist in index.html`);
  }
  // the recipe list is a role="list" (the S70-B lut-list / S73-B lk-list precedent)
  assert.match(html, /<div id="gg-recipe-list" class="gg-recipe-list" role="list"/);
  // the status line carries aria-live="polite" (the S59-B/S67 announce
  // contract); the preview body deliberately carries NO aria-live (it
  // repaints per knob tick - the S73-B stance)
  assert.match(html, /<div id="gg-status" class="gg-status" aria-live="polite"><\/div>/);
  assert.ok(!/id="gg-preview-body"[^>]*aria-live/.test(html), 'the preview lines repaint per knob tick - no aria-live');
  // the S74-A engine is imported (named imports - the colorworkflow.js surface)
  assert.match(appJs, /import \{\s*\n\s*groupGrade, resolveGroup, autoMatchBRoll, serializeGrade, parseGradeRecipe\s*\n\} from '\.\/colorworkflow\.js';/);
  // boot wiring: wireGroupGradingCard() rides AFTER wireLooksCard() (the card
  // order follows), the recipe library restores from grade-recipes.json
  // BEFORE the first paint and the card paints at boot (the loadLooksLibrary /
  // renderLooksBrowser precedent)
  assert.match(appJs, /function wireGroupGradingCard\(\) \{/);
  const lkWire = appJs.indexOf('wireLooksCard();    // Sprint 73B');
  const ggWire = appJs.indexOf('wireGroupGradingCard(); // Sprint 74B');
  assert.ok(lkWire > 0 && ggWire > lkWire, 'boot wires wireGroupGradingCard() after wireLooksCard()');
  assert.match(appJs, /try \{ await loadGradeRecipes\(\); \} catch \(e\) \{ \/\* recipe restore must never block boot \*\/ \}/);
  assert.match(appJs, /renderGgAll\(\); \/\/ Sprint 74B: the group-grading card's pickers \+ group info \+ preview \+ recipes \+ status/);
});

test('S74-B: the group selector resolves selection/track/sequence through the engine bridge', () => {
  // the three modes (the labels are static data-i18n markup options - no JS
  // key map needed; the knob/look-category labels DO ride literal-key maps,
  // the S70-B LUT_KIND_KEYS / S73-B LK_CAT_KEYS stance)
  assert.match(appJs, /const GG_GROUP_MODES = \['selection', 'track', 'sequence'\];/);
  assert.match(appJs, /const GG_KNOB_KEYS = \{\s*\n\s*exposure: 'lk\.knob\.exposure',/);
  // the engine's resolveGroup bridges the raw ids to validated ones (deduped,
  // first-occurrence order, missing ids split out with a warning)
  assert.match(appJs, /return resolveGroup\(ggGroupRawIds\(\), state\.project\);/);
  // the three raw-id sources: the selection Set, the picked track's clips
  // (clipsSorted's deterministic order) and the whole sequence (allClips)
  assert.match(appJs, /return \[\.\.\.state\.selection\];/);
  assert.match(appJs, /return clipsSorted\(track\)\.map\(\(c\) => c\.id\);/);
  assert.match(appJs, /return allClips\(\)\.map\(\(c\) => c\.id\);/);
  // the track picker is live only in 'track' mode (the group picker drives it)
  assert.match(appJs, /sel\.disabled = ggGroupMode !== 'track';/);
  // the group count line + the missing-id suffix
  assert.match(appJs, /t\('gg\.group\.count', \{ n: group\.ids\.length \}\)/);
  assert.match(appJs, /t\('gg\.group\.missing', \{ m: group\.missing\.length \}\)/);
  // the LOOK picker reuses the SAME libraries the 🎭 card feeds (the built-in
  // registry grouped by LOOK_CATEGORIES + the custom library below)
  assert.match(appJs, /mkGroup\(t\(GG_LOOK_CAT_KEYS\[cat\]\), LOOKS\.filter\(\(l\) => l\.category === cat\)\);/);
  assert.match(appJs, /if \(\(lkLibrary \|\| \[\]\)\.length\) mkGroup\(t\('lk\.group\.custom'\), lkLibrary\);/);
  // the B-roll reference picker rides the match card's paintable-clip choices
  assert.match(appJs, /const choices = cmClipChoices\(\);/);
  // the grade's patch vocabulary: a knob left at 0 carries NO intent (absent
  // from the patch - the engine's overlay semantics), a moved knob overrides
  assert.match(appJs, /if \(ggKnobs\[key\] !== 0\) patch\[key\] = ggKnobs\[key\];/);
  // the knob drags are preview-only (NO store write - the S71-B/S72-B gesture)
  assert.match(appJs, /function ggKnobInput\(key\) \{/);
  assert.match(appJs, /renderGgPreview\(\);\r?\n\}/);
});

test('S74-B: apply rides the one-undo-step contract (ONE groupGrade -> ONE pushHistory + per-clip setClipProp + ONE emit)', () => {
  // the guards: a resolved group, a resolvable grade
  assert.match(appJs, /if \(!group\.ids\.length\) \{ toast\(t\('gg\.apply\.nogroup'\), 'warn'\); return; \}/);
  assert.match(appJs, /if \(grade === null\) \{ toast\(t\('gg\.apply\.noselect'\), 'warn'\); return; \}/);
  // ONE engine call shapes the WHOLE group as ONE updates array (the engine
  // stays the authority on every clip's composed color state); the refusal
  // path (no updates) toasts and NEVER half-applies
  assert.match(appJs, /const result = groupGrade\(group\.ids, grade, state\.project, ggEngineOpts\(\)\);/);
  assert.match(appJs, /if \(!result\.updates\.length\) \{/);
  // the engine's resolution feeds - the SAME libraries the 🎭 card feeds
  assert.match(appJs, /return \{ looks: lkLibrary \|\| \[\], library: lutLibrary \|\| \[\] \};/);
  // the house bulk pattern (the applySnapPreview / relinkMediaBatch /
  // cmMatchBRollNow precedent): pushHistory() ONCE + setClipProp(..., false)
  // per update + ONE emit('change') - and it rides BOTH apply actions (the
  // group apply + the B-roll pass), each exactly ONE undo step
  assert.match(appJs, /pushHistory\(\);\r?\n  for \(const u of result\.updates\) setClipProp\(u\.clipId, 'color', u\.color, false\);\r?\n  emit\('change'\);/);
  // the section slice (marker -> the next marker down, the S73B marker): the
  // section carries EXACTLY two setClipProp call sites (the group apply + the
  // B-roll pass), EXACTLY two pushHistory() and EXACTLY two emit('change') -
  // the documented placement ABOVE the S73B marker keeps the S71-B "exactly
  // two", the S72-B "exactly one" AND the S73-B "exactly one" pins intact
  const ggStart = appJs.indexOf('// ---------- Sprint 74B (task-127): Color Workflow / Group Grading GUI ----------');
  const ggEnd = appJs.indexOf('// ---------- Sprint 73B (task-126): Grading Looks Browser GUI ----------', ggStart);
  assert.ok(ggStart > 0 && ggEnd > ggStart, 'the S74B section must exist and ride ABOVE the S73B section');
  const sectionCode = appJs
    .slice(ggStart, ggEnd)
    .split('\n')
    .filter((l) => !l.trimStart().startsWith('//'))
    .join('\n');
  assert.equal((sectionCode.match(/setClipProp\(/g) || []).length, 2,
    'the group-grading section carries exactly two setClipProp call sites (the group apply + the B-roll pass)');
  assert.equal((sectionCode.match(/pushHistory\(\)/g) || []).length, 2,
    'each apply action commits history exactly once (two call sites: the group apply + the B-roll pass)');
  assert.equal((sectionCode.match(/emit\('change'\)/g) || []).length, 2,
    'each apply action repaints exactly once (two call sites: the group apply + the B-roll pass)');
  // the section header documents the placement stance (the S72-B/S73-B precedent)
  assert.match(appJs.slice(ggStart, ggEnd), /PLACEMENT: this section rides ABOVE the S73B section on purpose/);
});

test('S74-B: the B-roll pass ADOPTS the engine autoMatchBRoll (frames feed, cap, playhead restore)', () => {
  // the documented adoption choice (the S71-B header anticipated it: the
  // pass's corrections[] mirror is the shape the engine returns)
  const ggStart = appJs.indexOf('// ---------- Sprint 74B (task-127): Color Workflow / Group Grading GUI ----------');
  const ggEnd = appJs.indexOf('// ---------- Sprint 73B (task-126): Grading Looks Browser GUI ----------', ggStart);
  assert.match(appJs.slice(ggStart, ggEnd), /B-ROLL MATCHING \(ADOPTED - documented choice\)/);
  // the engine call: the sampled frames ride opts.frames ({clipId: frame} -
  // the engine's frameStats measures them there), the reference frame rides
  // the pass, and the engine returns {updates, corrections, warnings}
  assert.match(appJs, /const frames = \{ \[ggBrollRef\.clipId\]: ggBrollRef\.frame \};/);
  assert.match(appJs, /const result = autoMatchBRoll\(bridges, ggBrollRef\.clipId, state\.project, \{ frames \}\);/);
  assert.match(appJs, /ggLastResult = result; \/\/ the dev-hook mirror \(updates\/corrections\/warnings\)/);
  // the sampling feed rides the S71-B bounded settle grab (the S69-B
  // scopesGrabFrame cost bound lives in ONE place) - the reference sample
  // carries the deterministic clip guard, the pass samples per clip
  assert.match(appJs, /const frame = await cmSettleGrab\(CM_SAMPLE_SETTLE_MS\);/);
  assert.match(appJs, /const frame = await cmSettleGrab\(GG_BROLL_SETTLE_MS\);/);
  // the reference is excluded from the bridges up front (no grab wasted on it)
  assert.match(appJs, /if \(clip\.id === ggBrollRef\.clipId\) continue; \/\/ the reference is never a bridge/);
  // the cap + the re-entry guard + the playhead restore (the S47 stance)
  assert.match(appJs, /const GG_BROLL_MAX = 24;/);
  assert.match(appJs, /toast\(t\('gg\.broll\.cap', \{ n: GG_BROLL_MAX \}\), 'warn', 6000\);/);
  assert.match(appJs, /if \(ggBrollBusy\) return; \/\/ the re-entry guard/);
  assert.match(appJs, /ggLastPlayhead = state\.playhead; \/\/ restored below - the user never loses their place/);
  assert.match(appJs, /if \(ggLastPlayhead !== null\) setPlayhead\(ggLastPlayhead\);/);
  // the no-updates path refuses with a warning and applies nothing
  assert.match(appJs, /if \(!result\.updates\.length\) \{\s*\n\s*toast\(t\('gg\.broll\.allskipped'\), 'warn', 8000\);/);
});

test('S74-B: the saved-grade recipe round-trips serializeGrade/parseGradeRecipe + persists leniently', () => {
  // the documented persistence choice: a dedicated userData file through the
  // EXISTING userData IPC (the looks.json / luts.json / chains.json precedent)
  assert.match(appJs, /ggRecipePath = ud \+ '\\\\grade-recipes\.json';/);
  // the engine serializes the INTENT (plain JSON, round-trip stable); the GUI
  // owns the library envelope ({format, version, recipes} - the
  // LOOK_LIBRARY_FORMAT shape precedent)
  assert.match(appJs, /const GG_RECIPE_FORMAT = 'novacut-grade-recipes';/);
  assert.match(appJs, /const ser = serializeGrade\(ggCurrentGrade\(\)\);/);
  assert.match(appJs, /if \(!ser\.ok\) \{/);
  assert.match(appJs, /format: GG_RECIPE_FORMAT,/);
  // parseGradeRecipe validates at LOAD (one bad recipe drops alone - the file
  // never half-loads) and AGAIN at row load (the engine's documented
  // apply-time-validation stance)
  assert.match(appJs, /const parsed = parseGradeRecipe\(entry\.recipe\); \/\/ the engine validates the stored intent/);
  assert.match(appJs, /if \(!parsed\.ok\) continue; \/\/ one bad recipe drops alone; the rest stay/);
  assert.match(appJs, /const parsed = parseGradeRecipe\(r\.recipe\);/);
  // LENIENT read: an unreadable/missing/corrupt file degrades to EMPTY (the
  // looks.json precedent); STRICT-ish write: the state commits only after the
  // write succeeded
  assert.match(appJs, /ggRecipes = \[\]; \/\/ unreadable\/missing\/corrupt file: the library degrades to empty/);
  assert.match(appJs, /ggRecipes = entries; \/\/ committed only after the write succeeded/);
  // the cap mirrors the library-cap family
  assert.match(appJs, /const GG_RECIPE_MAX = 32;/);
  // 💾 save appends with a fresh uid; 🗑 delete persists the filtered list
  assert.match(appJs, /persistGgRecipes\(\[\.\.\.ggRecipes, \{ id: uid\(\), name, recipe: ser\.recipe \}\]\)/);
  assert.match(appJs, /const next = ggRecipes\.filter\(\(e\) => e\.id !== r\.id\);/);
  // ▶ load decodes the recipe into the grade controls (a look recipe seeds the
  // look picker; a patch recipe seeds the sliders)
  assert.match(appJs, /if \(typeof grade === 'string'\) \{\s*\n\s*ggGradeKind = 'look';\s*\n\s*ggLookId = grade;/);
});

test('S74-B: the i18n family resolves in both catalogs with natural zh-CN', () => {
  const keys = [
    'gg.title', 'gg.hint',
    'gg.group.label', 'gg.group.mode.title', 'gg.group.modes.selection',
    'gg.group.modes.track', 'gg.group.modes.sequence',
    'gg.track.label', 'gg.track.title', 'gg.track.none',
    'gg.group.count', 'gg.group.missing',
    'gg.grade.label', 'gg.grade.kind.title', 'gg.grade.kinds.patch', 'gg.grade.kinds.look',
    'gg.look.label', 'gg.look.aria', 'gg.look.title', 'gg.look.pick',
    'gg.preview.head', 'gg.preview.group', 'gg.preview.nolook', 'gg.preview.look',
    'gg.preview.noknobs', 'gg.preview.updates', 'gg.preview.warn', 'gg.preview.note',
    'gg.apply', 'gg.apply.title', 'gg.apply.nogroup', 'gg.apply.noselect',
    'gg.apply.noupdates', 'gg.apply.warn', 'gg.apply.done',
    'gg.status.nogroup', 'gg.status.ready', 'gg.status.busy',
    'gg.recipe.head', 'gg.recipe.list.aria', 'gg.recipe.empty', 'gg.recipe.state',
    'gg.recipe.name', 'gg.recipe.name.ph', 'gg.recipe.save', 'gg.recipe.save.title',
    'gg.recipe.noname', 'gg.recipe.cap', 'gg.recipe.refused', 'gg.recipe.done',
    'gg.recipe.fail', 'gg.recipe.kind.patch', 'gg.recipe.kind.look',
    'gg.recipe.row.load.title', 'gg.recipe.row.remove.title',
    'gg.recipe.load.bad', 'gg.recipe.load.done', 'gg.recipe.delete.done',
    'gg.broll.head', 'gg.broll.hint', 'gg.broll.ref.aria', 'gg.broll.apply',
    'gg.broll.apply.title', 'gg.broll.ref.none', 'gg.broll.ref.sampled',
    'gg.broll.sampled', 'gg.broll.noref', 'gg.broll.noselection', 'gg.broll.none',
    'gg.broll.cap', 'gg.broll.done', 'gg.broll.warn', 'gg.broll.allskipped',
    'help.row.gg', 'help.row.gg.keys'
  ];
  const zh = I18N.CATALOGS['zh-CN'];
  const en = I18N.CATALOGS.en;
  for (const k of keys) {
    assert.equal(typeof en[k], 'string', `en.${k} must exist`);
    assert.equal(typeof zh[k], 'string', `zh-CN.${k} must exist`);
  }
  // the interpolation params ride BOTH catalogs (the {n}/{m}/{name}/{w}/{h}/
  // {message} contract)
  const paramKeys = {
    'gg.group.count': ['{n}'],
    'gg.group.missing': ['{m}'],
    'gg.preview.group': ['{n}'],
    'gg.preview.look': ['{name}'],
    'gg.preview.updates': ['{n}'],
    'gg.preview.warn': ['{message}'],
    'gg.apply.done': ['{n}'],
    'gg.apply.warn': ['{message}'],
    'gg.status.ready': ['{n}'],
    'gg.recipe.state': ['{n}'],
    'gg.recipe.cap': ['{n}'],
    'gg.recipe.refused': ['{message}'],
    'gg.recipe.done': ['{name}'],
    'gg.recipe.fail': ['{message}'],
    'gg.recipe.row.load.title': ['{name}'],
    'gg.recipe.row.remove.title': ['{name}'],
    'gg.recipe.load.bad': ['{name}'],
    'gg.recipe.load.done': ['{name}'],
    'gg.recipe.delete.done': ['{name}'],
    'gg.broll.ref.sampled': ['{name}', '{w}', '{h}'],
    'gg.broll.sampled': ['{name}'],
    'gg.broll.cap': ['{n}'],
    'gg.broll.done': ['{n}'],
    'gg.broll.warn': ['{message}']
  };
  for (const [k, params] of Object.entries(paramKeys)) {
    for (const cat of [en, zh]) {
      for (const p of params) {
        assert.ok(cat[k].includes(p), `${k} must carry ${p} in every catalog`);
      }
    }
  }
  // the house zh stance: no ASCII straight quotes, no internal sprint tokens
  const SQ = String.fromCharCode(34);
  const tokenRe = /\bS\d{1,2}[A-C]?\b/;
  for (const k of keys) {
    assert.ok(!zh[k].includes(SQ), `zh.${k} must not carry ASCII straight quotes`);
    assert.ok(!tokenRe.test(zh[k]), `zh.${k} must not carry internal sprint tokens`);
  }
  // the product vocabulary: 分组调色 / 当前选择 / 整个序列 (never a
  // transliteration); the engine's knob/LUT vocabulary stays as-is (the house
  // keeps industry terms, the lk.* precedent)
  assert.equal(zh['gg.title'], '🧩 分组调色');
  assert.equal(zh['gg.group.modes.selection'], '当前选择');
  assert.equal(zh['gg.group.modes.sequence'], '整个序列');
  assert.equal(zh['gg.apply'], '💧 应用到分组');
  assert.notEqual(zh['gg.hint'], en['gg.hint']); // natural Chinese, not a copy
  // the help row points at the Studio card (the house keys convention)
  assert.equal(zh['help.row.gg.keys'], '工作室面板 → 🧩 分组调色');
  // the coverage bar stands (the keys were added to BOTH catalogs, none dropped)
  assert.equal(I18N.coverageReport().pct, 100);
});

test('S74-B: the help row + the ?dev=1 hooks ship (ingestLoudnessMeasure stays last)', () => {
  // the help row rides the creator group (the openHelp pattern)
  assert.match(appJs, /\[t\('help\.row\.gg'\), t\('help\.row\.gg\.keys'\)\],/);
  // the dev hooks expose the session + the group/grade/apply/recipe/B-roll
  // entry points for automation parity (the S74-A engine stays a pure import;
  // the card state + the recipe library are the GUI's)
  assert.match(appJs, /getGradeSession: \(\) => \(\{/);
  assert.match(appJs, /groupMode: ggGroupMode,/);
  assert.match(appJs, /group: ggResolvedGroup\(\),/);
  assert.match(appJs, /lastResult: ggLastResult \? \{/);
  assert.match(appJs, /recipeMax: GG_RECIPE_MAX/);
  assert.match(appJs, /ggSetGroupMode: \(mode\) => \{/);
  assert.match(appJs, /ggSetGrade: \(kind, lookId, knobs\) => \{/);
  assert.match(appJs, /ggApplyNow: \(\) => ggApplyNow\(\),/);
  assert.match(appJs, /ggSaveRecipeNow: \(name\) => ggSaveRecipeNow\(name\),/);
  assert.match(appJs, /ggLoadRecipeNow: \(id\) => \{/);
  assert.match(appJs, /ggDeleteRecipeNow: \(id\) => \{/);
  assert.match(appJs, /ggSampleRefNow: \(\) => ggSampleRef\(\),/);
  assert.match(appJs, /ggMatchBRollNow: \(\) => ggMatchBRollNow\(\),/);
  assert.match(appJs, /ggPreviewGrade: \(\) => \{/);
  // the S61-B dev-hook pin still stands (ingestLoudnessMeasure stays last -
  // the S74B hooks ride ABOVE it, the S62-B/S71-B way)
  assert.match(appJs, /ingestLoudnessMeasure\s*\n\s+\};/);
});

test('S74-B: the group-grading CSS block is token-riding, motion-free and collision-free', () => {
  const css = read('renderer/css/style.css');
  const start = css.indexOf('/* ===== Sprint 74B (task-127): Color Workflow / Group Grading GUI =====');
  assert.ok(start > 0, 'the S74-B CSS block must be appended');
  const stripped = css.slice(start).replace(/\/\*[\s\S]*?\*\//g, ''); // comments out
  // the .sc-/.csc-/.lut-/.cm-/.ag-/.lk-* namespaces belong to the scene-cut
  // rows + the scopes card + the LUT browser + the match card + the advanced
  // card + the looks card (the S47/S69-B/S70-B/S71-B/S72-B/S73-B collision
  // guards): the group-grading card rides .gg-* only
  assert.ok(!/\.sc-/.test(stripped), 'the S74-B block must not use the .sc-* namespace');
  assert.ok(!/\.csc-/.test(stripped), 'the S74-B block must not use the .csc-* namespace');
  assert.ok(!/\.lut-/.test(stripped), 'the S74-B block must not use the .lut-* namespace');
  assert.ok(!/\.cm-/.test(stripped), 'the S74-B block must not use the .cm-* namespace');
  assert.ok(!/\.ag-/.test(stripped), 'the S74-B block must not use the .ag-* namespace');
  assert.ok(!/\.lk-/.test(stripped), 'the S74-B block must not use the .lk-* namespace');
  // token guard: no hardcoded hex
  const hardcoded = [];
  for (const m of stripped.matchAll(/(?:color|background|border-color):\s*([^;]+);/g)) {
    if (m[1].includes('#')) hardcoded.push(m[1].trim());
  }
  assert.deepEqual(hardcoded, [], 'S74-B color declarations must ride tokens');
  // motion stance: no transitions/animations/keyframes (the S43/S67 stance)
  assert.ok(!/transition\s*:/.test(stripped), 'S74-B CSS must not introduce transitions');
  assert.ok(!/animation\s*:/.test(stripped), 'S74-B CSS must not introduce animations');
  assert.ok(!/@keyframes/.test(stripped), 'S74-B CSS must not introduce keyframes');
});

// =====================================================================
// Sprint 75 (task-128) - Phase-9 Polish + Audit: the pre-gate round-6 pass
// over ALL phase-9 surfaces (S69-B scopes, S70-B LUT browser, S71-B match,
// S72-B advanced grading, S73-B looks browser, S74-B group grading). The
// blocks below pin the round-6 audit's fixes in the house recomputing-test
// pattern (the S43/S46/S51/S59/S67 precedent): keyboard-operable browser
// rows, the announce/Esc contract re-verified, every phase-9 ink recomputed
// against its REAL ground, the whole phase-9 CSS region token-riding +
// motion-free, and the zh naturalness re-wording locked.
// =====================================================================

test('S75: a11y round 6 - the phase-9 browser rows are keyboard-operable and keep focus', () => {
  // The S70-B lut rows + the S73-B lk rows are click-to-SELECT divs - the
  // S19-B media-bin / find-moment row precedent makes them Tab-discoverable
  // + Enter/Space-operable, and the re-render hands focus back by dataset.
  // ---- the lut row ----
  assert.match(appJs, /function buildLutRow\(r\) \{[\s\S]*?row\.tabIndex = 0;[\s\S]*?row\.dataset\.lut = lutRowKey\(r\);/);
  assert.match(appJs, /row\.addEventListener\('keydown', \(e\) => \{\s*\n\s*if \(e\.target !== row\) return;\s*\n\s*if \(e\.key === 'Enter' \|\| e\.key === ' '\) \{\s*\n\s*e\.preventDefault\(\); e\.stopPropagation\(\);\s*\n\s*lutSelectRow\(r\);/);
  // the select re-renders the list - focus survives via the dataset scan
  // (the media-bin precedent: dataset scan, NOT a selector)
  assert.match(appJs, /function lutSelectRow\(r\) \{[\s\S]*?renderLutBrowser\(\);[\s\S]*?const again = \[\.\.\.host\.children\]\.find\(\(el\) => el\.dataset && el\.dataset\.lut === key\);\s*\n\s*if \(again\) again\.focus\(\);/);
  // ---- the lk row (the same contract) ----
  assert.match(appJs, /function buildLkRow\(r\) \{[\s\S]*?row\.tabIndex = 0;[\s\S]*?row\.dataset\.lk = lkRowKey\(r\);/);
  assert.match(appJs, /row\.addEventListener\('keydown', \(e\) => \{\s*\n\s*if \(e\.target !== row\) return;\s*\n\s*if \(e\.key === 'Enter' \|\| e\.key === ' '\) \{\s*\n\s*e\.preventDefault\(\); e\.stopPropagation\(\);\s*\n\s*lkSelectRow\(r\);/);
  assert.match(appJs, /function lkSelectRow\(r\) \{[\s\S]*?const again = \[\.\.\.host\.children\]\.find\(\(el\) => el\.dataset && el\.dataset\.lk === key\);\s*\n\s*if \(again\) again\.focus\(\);/);
  // ---- the .cube file input: the native OS dialog, never a tab stop ----
  // (the import button is the operable control; the input rides tabindex=-1)
  assert.match(html, /<input type="file" id="lut-file-input" class="hidden" accept="\.cube" data-i18n-aria="lut\.fileinput\.aria"[^>]*tabindex="-1">/);
  // ---- the S75 legibility fix: the vectorscope bitmap rides its 1:1 display
  // size (148 -> 176; the .csc-canvas-vec max-width is 176px at the 290px
  // panel - the 148px bitmap upscaled 1.19x) ----
  assert.match(html, /<canvas id="csc-vec" class="csc-canvas csc-canvas-vec" width="176" height="176" role="img"/);
});

test('S75: a11y round 6 - the announce contract + Esc coverage hold over the phase-9 surfaces', () => {
  // ---- 1. the aria-live inventory: the four workflow status lines announce;
  // the high-frequency scopes feed deliberately does NOT (the S69-B stance
  // stands - it repaints ~8/s and the canvas role=img labels announce) ----
  for (const id of ['cm-status', 'ag-status', 'lk-status', 'gg-status']) {
    assert.match(html, new RegExp(`id="${id}" class="[a-z-]+" aria-live="polite"`),
      `#${id} must carry aria-live="polite" (the phase-9 announce contract)`);
  }
  assert.ok(!/id="csc-status"[^>]*aria-live/.test(html), 'the scopes feed must NOT announce per sample (the S69-B stance)');
  // the scopes canvases keep their role=img + translated accessible names
  assert.equal((html.match(/<canvas id="csc-(?:hist|wave|vec)"[^>]*role="img"/g) || []).length, 3);
  // ---- 2. Esc coverage: the phase-9 surfaces ship NO new modals - the six
  // cards are plain Studio cards, the only file surface is the native OS
  // .cube dialog, and the S19-B sweep + the MutationObserver focus manager
  // keep covering every dialog the phase rides ----
  for (const id of ['csc-card', 'lut-card', 'cm-card', 'ag-card', 'lk-card', 'gg-card']) {
    assert.match(html, new RegExp(`class="card" id="${id}"`), `#${id} must ship as a plain card (no modal)`);
  }
  assert.match(appJs, /\$\('export-modal'\)\.classList\.add\('hidden'\);/); // the wireKeys sweep stands
  assert.match(appJs, /const MODAL_ROOT_SELECTOR = '\.modal, \.overlay, #tour';/); // the focus manager stands
  // ---- 3. the focus rules: the phase-9 keyboard highlights ride
  // :focus-visible (the S19-B media-item pattern) - the plain :focus rules
  // with outline:none that killed the generic S8 ring are GONE ----
  assert.match(css, /\.cm-pick-row select:focus-visible \{ border-color: var\(--nc-accent\); \}/);
  assert.match(css, /\.ag-point-num:focus-visible \{ border-color: var\(--nc-accent\); \}/);
  assert.ok(!/\.cm-pick-row select:focus \{ outline: none/.test(css), 'the cm picker must not kill the keyboard ring on plain :focus');
  assert.ok(!/\.ag-point-num:focus \{ outline: none/.test(css), 'the curves point inputs must not kill the keyboard ring on plain :focus');
  // the generic S8 ring covers the new tabindex rows ([tabindex] in the selector)
  assert.match(css, /:where\(button, select, input, textarea, \[tabindex\]\):focus-visible \{/);
});

test('S75: contrast - the phase-9 inks hold WCAG AA on their real grounds (recomputed)', () => {
  // The S75 audit measured every phase-9 color against its ACTUAL background
  // (the S43/S46/S51/S59/S67 recomputing-test pattern). The gaps it found +
  // fixed:
  //   - the scopes canvas draws (WCAG 1.4.11, 3:1 for the measurement frame
  //     + the data marks on the white canvas surface): the histogram channel
  //     FILLS measured 1.62-1.76:1 - and at .40 alpha even a PURE BLACK fill
  //     caps at 2.85:1, so the fill alone can never pass: the channel curves
  //     gained a same-hue .90 STROKE (R 3.81 / G 3.25 / B 3.70) and the soft
  //     fills stay as the documented decorative wash; the histogram baseline
  //     (.35 = 1.90:1) + the vectorscope graticule (.30 = 1.72:1) stepped to
  //     .65 (3.79:1); the vectorscope scatter (.35 = 1.66:1) rides a
  //     hue-locked (h 260.4) lightness-darkened purple at .55 (3.19:1 - the
  //     S46/S51/S59 darkening stance). The .18 waveform quarter gridlines
  //     stay as the documented decorative scale furniture (the band 3.53:1 +
  //     the mean line 4.50:1 carry the measurement).
  //   - the lut/lk selection borders: the flat brand pink measured 2.91:1 on
  //     the white row - the STATE border stepped one lightness deeper onto
  //     --nc-accent-deep (3.67:1, the S67 met-bar-fill precedent).
  const lum = (r, g, b) => {
    const f = (c) => { c /= 255; return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4); };
    return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
  };
  const ratio = (fg, bg) => {
    const a = Math.max(lum(...fg), lum(...bg)), b = Math.min(lum(...fg), lum(...bg));
    return (a + 0.05) / (b + 0.05);
  };
  const hex6 = (h) => {
    const s = h.trim();
    const x = s.length === 4 ? '#' + s[1] + s[1] + s[2] + s[2] + s[3] + s[3] : s;
    return [parseInt(x.slice(1, 3), 16), parseInt(x.slice(3, 5), 16), parseInt(x.slice(5, 7), 16)];
  };
  const blend = (fg, alpha, bg) => fg.map((c, i) => Math.round(c * alpha + bg[i] * (1 - alpha)));
  const rgbaDraw = (v) => {
    const m = v.match(/rgba\((\d+),\s*(\d+),\s*(\d+),\s*([\d.]+)\)/);
    assert.ok(m, `expected an rgba() value, got: ${v}`);
    return { rgb: [+m[1], +m[2], +m[3]], alpha: parseFloat(m[4]) };
  };
  // var() resolution through the :root token chain (the S43 pattern - the
  // first definition in file order wins, which is the default theme)
  const resolve = (v) => {
    const varM = v.match(/^var\((--[\w-]+)\)$/);
    if (!varM) return v.trim();
    const m = css.match(new RegExp('--' + varM[1].slice(2) + ':\\s*([^;]+);'));
    assert.ok(m, `token ${varM[1]} must be defined in :root`);
    return resolve(m[1]);
  };
  const ruleOf = (sel) => {
    const rule = css.match(new RegExp(sel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*\\{([^}]*)\\}'));
    assert.ok(rule, `${sel} rule missing from style.css`);
    return rule[1];
  };

  // ---- the real ground every phase-9 card ink rides ----
  const WHITE = hex6(resolve('var(--nc-surface)'));   // .card + .csc-canvas = surface
  const TEXT = hex6(resolve('var(--nc-text)'));
  const SOFT = hex6(resolve('var(--nc-text-soft)'));
  const MUTED = hex6(resolve('var(--nc-text-muted)'));
  const ACCENT_DEEP = hex6(resolve('var(--nc-accent-deep)'));

  // ---- 1. the text tiers: every phase-9 label/note/status line rides the
  // S46-audited tiers on the white card (AA 4.5) ----
  assert.ok(ratio(TEXT, WHITE) >= 4.5, `text on white = ${ratio(TEXT, WHITE).toFixed(2)} < 4.5`);
  assert.ok(ratio(SOFT, WHITE) >= 4.5, `soft on white = ${ratio(SOFT, WHITE).toFixed(2)} < 4.5`);
  assert.ok(ratio(MUTED, WHITE) >= 4.5, `muted on white = ${ratio(MUTED, WHITE).toFixed(2)} < 4.5`);
  // the phase-9 selectors ride those tiers (the S46 token audit owns them)
  for (const [sel, tier] of [
    ['.csc-label', SOFT], ['.csc-status', MUTED], ['.lut-intensity-label', SOFT], ['.lut-intensity-val', TEXT],
    ['.cm-side-label', SOFT], ['.cm-side-readout', MUTED], ['.cm-status', MUTED], ['.cm-knob-row label', TEXT],
    ['.cm-knob-val', TEXT], ['.cm-readout-line', SOFT], ['.cm-note', MUTED], ['.cm-preview-head', SOFT],
    ['.ag-target-label', SOFT], ['.ag-clip-name', TEXT], ['.ag-block-head', SOFT], ['.ag-note', MUTED],
    ['.ag-comp-row', TEXT], ['.ag-group-label', SOFT], ['.ag-knob-val', TEXT], ['.ag-filter', SOFT], ['.ag-status', MUTED],
    ['.lk-group-head', SOFT], ['.lk-empty', MUTED], ['.lk-preview-body', SOFT], ['.lk-note', MUTED], ['.lk-status', MUTED],
    ['.gg-group-count', MUTED], ['.gg-block-head', SOFT], ['.gg-preview-body', SOFT], ['.gg-note', MUTED],
    ['.gg-ref-readout', MUTED], ['.gg-status', MUTED]
  ]) {
    const m = ruleOf(sel).match(/(?:^|[;{]\s*)color:\s*([^;]+);/);
    assert.ok(m, `${sel} must declare a color`);
    const ink = resolve(m[1]);
    const expected = ink.startsWith('#') ? hex6(ink) : null;
    if (expected) {
      assert.deepEqual(expected, tier, `${sel} ink ${ink} must ride the shipped tier`);
      assert.ok(ratio(expected, WHITE) >= 4.5, `${sel} ink vs white = below 4.5 (WCAG AA)`);
    } else {
      // var(--nc-text*) reference - assert it names the expected tier token
      assert.match(ink, /^var\(--nc-text(-soft|-muted)?\)$/, `${sel} must ride a text token, got ${ink}`);
    }
  }

  // ---- 2. the selection borders: accent-deep on the white row (1.4.11) ----
  for (const sel of ['.lut-row.selected', '.lk-row.selected']) {
    assert.ok(/border-color: var\(--nc-accent-deep\);/.test(ruleOf(sel)),
      `${sel} border must ride --nc-accent-deep (the S75 contrast fix)`);
    assert.ok(!/border-color: var\(--nc-accent\);/.test(ruleOf(sel)),
      `${sel} border must NOT ride the flat brand pink (2.91:1 measured)`);
  }
  assert.ok(ratio(ACCENT_DEEP, WHITE) >= 3.0,
    `accent-deep on white (selection borders) = ${ratio(ACCENT_DEEP, WHITE).toFixed(2)} < 3.0 (WCAG 1.4.11)`);

  // ---- 3. the scopes canvas draws: recompute the SHIPPED rgba inks (the
  // literals in app.js's scopesDraw* routines) against the white canvas ----
  const count = (lit) => (appJs.match(new RegExp(lit.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g')) || []).length;
  // the frame inks (baseline + graticule share the 74,59,82 ink at .65)
  assert.equal(count('rgba(74, 59, 82, 0.65)'), 2, 'the baseline + the graticule must both ride the .65 frame ink');
  for (const v of ['rgba(74, 59, 82, 0.65)']) {
    const d = rgbaDraw(v);
    assert.ok(ratio(blend(d.rgb, d.alpha, WHITE), WHITE) >= 3.0,
      `frame ink ${v} = ${ratio(blend(d.rgb, d.alpha, WHITE), WHITE).toFixed(2)} < 3.0 (WCAG 1.4.11)`);
  }
  // the histogram channel strokes (the data lines) + the soft fills (the
  // documented decorative wash - the strokes carry the 1.4.11 legibility)
  for (const v of ['rgba(214, 69, 69, 0.90)', 'rgba(58, 148, 84, 0.90)', 'rgba(64, 118, 214, 0.90)']) {
    assert.equal(count(v), 1, `the histogram must ship the ${v} channel stroke exactly once`);
    const d = rgbaDraw(v);
    assert.ok(ratio(blend(d.rgb, d.alpha, WHITE), WHITE) >= 3.0,
      `histogram stroke ${v} = ${ratio(blend(d.rgb, d.alpha, WHITE), WHITE).toFixed(2)} < 3.0 (WCAG 1.4.11)`);
  }
  for (const v of ['rgba(214, 69, 69, 0.40)', 'rgba(58, 148, 84, 0.40)', 'rgba(64, 118, 214, 0.40)']) {
    assert.equal(count(v), 1, `the histogram must keep the ${v} soft fill exactly once`);
  }
  // the waveform: body + mean line hold; the quarter gridlines are the
  // documented decorative exception (the stance comment ships with them)
  const waveBody = rgbaDraw('rgba(42, 36, 51, 0.55)');
  assert.ok(ratio(blend(waveBody.rgb, waveBody.alpha, WHITE), WHITE) >= 3.0, 'the waveform body must hold 3:1');
  const waveMean = rgbaDraw('rgba(194, 37, 92, 0.85)');
  assert.ok(ratio(blend(waveMean.rgb, waveMean.alpha, WHITE), WHITE) >= 3.0, 'the waveform mean line must hold 3:1');
  assert.equal(count('rgba(74, 59, 82, 0.18)'), 1, 'the waveform quarter gridlines stay at the .18 decorative alpha');
  assert.match(appJs, /quarter gridlines stay as shipped/, 'the gridline exception must stay documented');
  // the vectorscope: the hue-locked darkened scatter + the centre dot
  const scatter = rgbaDraw('rgba(65, 42, 111, 0.55)');
  assert.equal(count('rgba(65, 42, 111, 0.55)'), 1, 'the vectorscope must ship the darkened scatter exactly once');
  assert.ok(ratio(blend(scatter.rgb, scatter.alpha, WHITE), WHITE) >= 3.0,
    `vec scatter = ${ratio(blend(scatter.rgb, scatter.alpha, WHITE), WHITE).toFixed(2)} < 3.0 (WCAG 1.4.11)`);
  const centre = rgbaDraw('rgba(74, 59, 82, 0.8)');
  assert.ok(ratio(blend(centre.rgb, centre.alpha, WHITE), WHITE) >= 3.0, 'the vectorscope centre dot must hold 3:1');
  // the flat scatter purple is gone (the S75 fix)
  assert.equal(count('rgba(120, 84, 190, 0.35)'), 0, 'the .35 scatter must not ride the shipped canvas anymore');
  // ---- 4. the disabled-slider dim stays on the DISABLED control only (the
  // S59 §3 stance: no opacity dim on an operable subtree - the labels beside
  // a disabled slider keep full contrast) ----
  assert.match(css, /\.ag-knob-row input\[type=range\]:disabled \{ opacity: \.45; \}/);
  assert.ok(!/\.ag-knob-row:disabled|\.ag-group\.off[^{]*\{[^}]*opacity/.test(css),
    'the disabled dim must ride the disabled input only, never an operable label subtree');
});

test('S75: reduced motion + token audit over the WHOLE phase-9 CSS region', () => {
  // The per-sprint CSS tests pin each own block; this pins the whole phase-9
  // region (the S69-B marker to EOF - the S47 collision-guard convention)
  // against the S43/S67 motion stance + the token stance AFTER the S75 edits.
  const start = css.indexOf('/* ===== Sprint 69B (task-119): Color Scopes GUI =====');
  assert.ok(start > 0, 'the phase-9 CSS region must be present');
  const stripped = css.slice(start).replace(/\/\*[\s\S]*?\*\//g, ''); // comments out
  assert.ok(!/transition\s*:/.test(stripped), 'the phase-9 CSS must not introduce transitions');
  assert.ok(!/animation\s*:/.test(stripped), 'the phase-9 CSS must not introduce animations');
  assert.ok(!/@keyframes/.test(stripped), 'the phase-9 CSS must not introduce keyframes');
  const hardcoded = [];
  for (const m of stripped.matchAll(/(?:color|background|border-color):\s*([^;]+);/g)) {
    if (m[1].includes('#')) hardcoded.push(m[1].trim());
  }
  assert.deepEqual(hardcoded, [], 'phase-9 color declarations must ride tokens (the prefers-contrast re-pointing)');
  // the HC theme re-points the three text tiers the phase-9 inks ride
  for (const tok of ['--nc-text:', '--nc-text-soft:', '--nc-text-muted:']) {
    const hits = (css.match(new RegExp(tok.replace(/[:]/g, '\\:') + '[^;]+;', 'g')) || []).length;
    assert.ok(hits >= 2, `${tok} must be defined in both the default + the HC theme`);
  }
});

test('S75: i18n - the phase-9 zh naturalness re-wording + the coverage bar', () => {
  const zh = I18N.CATALOGS['zh-CN'];
  const en = I18N.CATALOGS.en;
  // ---- the S75 fixes, pinned (the S43/S51/S59/S67 naturalness-test pattern) ----
  // 「度量货币」 was the literal "measurement currency" - 度量基准 is the
  // product Chinese (the scopes are the grading MEASUREMENT BASIS)
  assert.ok(zh['csc.hint'].includes('度量基准') && !zh['csc.hint'].includes('度量货币'));
  assert.ok(zh['help.row.scopes'].includes('度量基准') && !zh['help.row.scopes'].includes('度量货币'));
  // 「是一个完整门类」 was the transliteration of "is a category" - 自成一类
  assert.ok(zh['lut.hint'].includes('自成一类') && !zh['lut.hint'].includes('完整门类'));
  // 「有界缩小采样」 - the signal-processing term is 降采样 (downsampling)
  assert.ok(zh['cm.sample.title'].includes('有界降采样') && !zh['cm.sample.title'].includes('缩小采样'));
  // 「不携带意图」 was the literal "carries no intent" - 表达意图 is natural
  assert.ok(zh['gg.preview.noknobs'].includes('不表达任何调色意图') && !zh['gg.preview.noknobs'].includes('携带'));
  assert.ok(zh['gg.preview.note'].includes('不表达意图') && !zh['gg.preview.note'].includes('携带'));
  // 「更新将对 {n} 个片段调色」 - the stilted subject-verb order; 本次更新将调色
  assert.ok(zh['gg.preview.updates'].startsWith('本次更新将调色'));
  // 「应用整个流程」 applied the PROCESS - the batch is what applies
  assert.ok(zh['gg.broll.hint'].includes('整批以单条撤销步骤应用'));
  // the bare 「将所选匹配到参考」 button names the object (片段)
  assert.equal(zh['gg.broll.apply'], '🎞 将所选片段匹配到参考');
  // the cm.hint workflow fragment rides a verb (再以...应用)
  assert.ok(zh['cm.hint'].includes('再以单条撤销步骤应用'));
  // the en readout parenthetical aligns with the zh 对齐目标 ("match target"
  // read as the card's Target clip)
  assert.ok(en['cm.readout.after'].includes('(alignment target)'));
  // ---- the help-row terminal punctuation: the house fragment style (the
  // 60+ pre-phase-9 rows end without terminal punctuation) - the S72/S73/S74
  // drift is normalized ----
  for (const k of ['help.row.advgraded', 'help.row.looks', 'help.row.gg']) {
    assert.ok(!en[k].endsWith('.'), `en.${k} must ride the house fragment style (no trailing period)`);
  }
  for (const k of ['help.row.looks', 'help.row.gg']) {
    assert.ok(!zh[k].endsWith('。'), `zh.${k} must ride the house fragment style (no trailing 。)`);
  }
  // the S69/S70/S71 help rows were already consistent - the pin stands
  for (const k of ['help.row.scopes', 'help.row.lut', 'help.row.match']) {
    assert.ok(!en[k].endsWith('.'), `en.${k} must ride the house fragment style`);
  }
  // ---- the whole-catalog gates over the phase-9 families (the S67 pattern) ----
  const phase9Re = /^(csc|lut|cm|ag|lk|gg)\.|^help\.row\.(scopes|lut|match|advgraded|looks|gg)(\.keys)?$/;
  const SQ = String.fromCharCode(34);
  const tokenRe = /\bS\d{1,2}[A-C]?\b/;
  for (const [k, v] of Object.entries(zh)) {
    if (!phase9Re.test(k)) continue;
    assert.ok(!v.includes(SQ), `zh.${k} must not carry ASCII straight quotes`);
    assert.ok(!/[“”]/.test(v), `zh.${k} must ride the house 「」 style, not the curly English quotes`);
    assert.ok(!tokenRe.test(v), `zh.${k} must not carry internal sprint tokens`);
  }
  for (const [k, v] of Object.entries(en)) {
    if (!phase9Re.test(k)) continue;
    assert.ok(!tokenRe.test(v), `en.${k} must not carry internal sprint tokens`);
  }
  // the coverage bar stands (the naturalness pass re-worded values, never
  // dropped a key - the S19-A baseline pin)
  const rep = I18N.coverageReport();
  assert.equal(rep.pct, 100);
  assert.ok(rep.total >= 2878, `the phase-9 catalog stands at ${rep.total} keys`);
});

// =====================================================================
// Sprint 77B (task-132) - Kinetic Typography GUI: the ✨ Studio card (the
// 20-id kinetic picker grouped seven ways + the live canvas preview + the
// ONE-undo-step apply on the additive title.kinetic carrier key), the
// ADDITIVE exporter/preview wiring (kinetic ids render; the legacy ids
// none/fade/pop/slideup stay byte-identical; unknown ids keep falling back
// to fade), the i18n family and the ?dev=1 hooks, on the S77-A engine
// (kinetictext.js - READ-ONLY). Same hermetic static-assert pattern as the
// S69-B/S70-B/.../S74-B blocks above, PLUS functional graph pins through
// the real exporter (the legacy byte-stability contract) - the fixtures
// ride the shared helpers (a second import statement; ESM hoists it).
// =====================================================================
import { core as core77, media as media77, clip as clip77, track as track77, project as project77, settings as settings77 } from './helpers.mjs';

const EXPK = await core77('exporter');
const KTK = await import('../renderer/js/kinetictext.js');

// the graph builder the functional pins ride (the exporter.test.mjs shape:
// settings 640x360, one 2s clip, a title at 320/180 size 64)
function kineticGraph(titleExtra, anim) {
  const p = project77([track77('vt', 'video', [clip77('c', 'm1', 0, 2, { title: { on: true, text: 'hi there', x: 320, y: 180, size: 64, color: '#ffffff', animation: anim || 'fade', ...titleExtra } })])], [media77('m1', 'clip1.mp4', 'video', 10)]);
  const r = EXPK.buildExportArgs(p, settings77(), 'out.mp4', { warnings: [] });
  return r.filterScript || r.args[r.args.indexOf('-filter_complex') + 1];
}

test('S77-B: the kinetic card ships as a Studio card with the documented ids + boot wiring', () => {
  // the card rides the Studio panel AFTER the 🧩 group-grading card (the
  // documented placement: the kinetic text surface follows the color
  // cluster's capstone)
  assert.match(html, /<div class="card" id="kt-card">/);
  const ggIdx = html.indexOf('id="gg-card"');
  const ktIdx = html.indexOf('id="kt-card"');
  assert.ok(ggIdx > 0 && ktIdx > ggIdx, 'the ✨ text-animation card must ride under the 🧩 group-grading card');
  // the fixed containers live in the markup (the picker options are
  // runtime-built in app.js - the renderDuckSourceOptions precedent)
  for (const id of ['kt-target', 'kt-anim', 'kt-preview', 'kt-status', 'kt-apply']) {
    assert.ok(htmlIds.has(id), `#${id} must exist in index.html`);
  }
  // the preview canvas carries role=img (the S69-B scope-canvas stance: it
  // repaints per frame, so it carries NO aria-live); the status line carries
  // aria-live="polite" (the S59-B announce contract)
  assert.match(html, /<canvas id="kt-preview"[^>]*role="img"/);
  assert.ok(!/id="kt-preview"[^>]*aria-live/.test(html), 'the preview canvas repaints per frame - no aria-live');
  assert.match(html, /<div id="kt-status" class="kt-status" aria-live="polite"><\/div>/);
  // the S77-A engine is imported (named imports - the kinetictext.js surface)
  assert.match(appJs, /import \{\s*\n\s*KINETIC_ANIMATIONS, KINETIC_LEGACY_IDS,\s*\n\s*kineticStateAt, animationSpecToCanvas\s*\n\} from '\.\/kinetictext\.js';/);
  // boot wiring: wireKineticTextCard() rides AFTER wireGroupGradingCard()
  // (the card order follows) and the card paints at boot
  assert.match(appJs, /function wireKineticTextCard\(\) \{/);
  const ggWire = appJs.indexOf('wireGroupGradingCard(); // Sprint 74B');
  const ktWire = appJs.indexOf('wireKineticTextCard(); // Sprint 77B');
  assert.ok(ggWire > 0 && ktWire > ggWire, 'boot wires wireKineticTextCard() after wireGroupGradingCard()');
  assert.match(appJs, /renderKtAll\(\); \/\/ Sprint 77B: the text-animation card's options \+ target \+ status \+ preview loop/);
});

test('S77-B: the picker offers the FULL kinetic set grouped seven ways', () => {
  // the seven groups in the documented order (legacy / slides / wipes /
  // scale / pulse / exit / typewriter-stagger - the engine's family
  // vocabulary legacy/move/hard/scale/osc/exit/steps)
  assert.match(appJs, /const KT_GROUPS = Object\.freeze\(\[\s*\n\s*\{ family: 'legacy', key: 'kt\.group\.legacy' \},\s*\n\s*\{ family: 'move', key: 'kt\.group\.slides' \},\s*\n\s*\{ family: 'hard', key: 'kt\.group\.wipes' \},\s*\n\s*\{ family: 'scale', key: 'kt\.group\.scale' \},\s*\n\s*\{ family: 'osc', key: 'kt\.group\.pulse' \},\s*\n\s*\{ family: 'exit', key: 'kt\.group\.exit' \},\s*\n\s*\{ family: 'steps', key: 'kt\.group\.steps' \}\s*\n\]\);/);
  // every group label + every registry id label resolves in BOTH catalogs
  // (the options are runtime-built from the ENGINE registry - a new engine
  // id without a label key is a catalog gap, never a silent option)
  const zh = I18N.CATALOGS['zh-CN'];
  const en = I18N.CATALOGS.en;
  for (const g of ['legacy', 'slides', 'wipes', 'scale', 'pulse', 'exit', 'steps']) {
    assert.equal(typeof en[`kt.group.${g}`], 'string', `en.kt.group.${g} must exist`);
    assert.equal(typeof zh[`kt.group.${g}`], 'string', `zh-CN.kt.group.${g} must exist`);
  }
  for (const a of KTK.KINETIC_ANIMATIONS) {
    assert.equal(typeof en[`kt.anim.${a.id}`], 'string', `en.kt.anim.${a.id} must exist`);
    assert.equal(typeof zh[`kt.anim.${a.id}`], 'string', `zh-CN.kt.anim.${a.id} must exist`);
  }
  // the groups partition the registry (every engine id rides exactly one
  // group - the picker never drops an id)
  const grouped = KTK.KINETIC_ANIMATIONS.filter((a) => ['legacy', 'move', 'hard', 'scale', 'osc', 'exit', 'steps'].includes(a.family));
  assert.equal(grouped.length, KTK.KINETIC_ANIMATIONS.length, 'the seven groups must cover the full registry');
  // runtime-built grouped options (the renderLutBrowser / renderDuckSourceOptions precedent)
  assert.match(appJs, /function ktRenderOptions\(\) \{/);
  assert.match(appJs, /const og = document\.createElement\('optgroup'\);/);
  assert.match(appJs, /op\.textContent = t\(`kt\.anim\.\$\{a\.id\}`\);/);
  // the locale switcher re-labels the picker live (the renderLutBrowser
  // subscription precedent)
  assert.match(appJs, /onLocaleChange\(\(\) => \{ ktRenderOptions\(\); ktRenderTarget\(\); ktRenderStatus\(\); \}\);/);
  // the picker gate: the SAME known-non-legacy id set the exporter + the
  // preview mirror route on
  assert.match(appJs, /const KINETIC_NEW_IDS = new Set\(\s*\n\s*KINETIC_ANIMATIONS\.filter\(\(a\) => !KINETIC_LEGACY_IDS\.includes\(a\.id\)\)\.map\(\(a\) => a\.id\)\s*\n\);/);
});

test('S77-B: apply rides ONE undo step - kinetic pick writes title.kinetic, legacy pick clears it', () => {
  // the guards (the house apply-guard shape)
  assert.match(appJs, /if \(!c\) \{ toast\(t\('kt\.apply\.noclip'\), 'warn'\); return; \}/);
  assert.match(appJs, /if \(typeof id !== 'string' \|\| !KINETIC_NEW_IDS\.has\(id\)\) \{ toast\(t\('kt\.apply\.bad'\), 'warn'\); return; \}/);
  // the two branches: a KINETIC pick writes the additive carrier key (title
  // .animation keeps its legacy value - validate.js whitelists that field
  // only); a LEGACY pick clears the carrier (null = absent - the S72-B
  // absent-stays-absent precedent) and rides title.animation
  assert.match(appJs, /setClipProp\(c\.id, 'title', \{ kinetic: id \}\);/);
  assert.match(appJs, /setClipProp\(c\.id, 'title', \{ animation: id, kinetic: null \}\);/);
  // the section slice (marker -> the S69B marker down): the apply's TWO
  // branches (the kinetic write + the legacy clear - both ride the ONE
  // undo-step apply, exactly two call sites like the S74-B group apply +
  // B-roll pass). The section carries the placement ABOVE the S69B marker
  // on purpose - the S71-B pin counts setClipProp from ITS marker to EOF
  // (its "exactly two" contract), so a setClipProp-carrying section may not
  // ride below the S71B marker.
  const ktStart = appJs.indexOf('// ---------- Sprint 77B (task-132): Kinetic Typography GUI ----------');
  const ktEnd = appJs.indexOf('// ---------- Sprint 69B (task-119): Color Scopes GUI ----------', ktStart);
  assert.ok(ktStart > 0 && ktEnd > ktStart, 'the S77B section must exist and ride ABOVE the S69B section');
  const sectionCode = appJs
    .slice(ktStart, ktEnd)
    .split('\n')
    .filter((l) => !l.trimStart().startsWith('//'))
    .join('\n');
  assert.equal((sectionCode.match(/setClipProp\(/g) || []).length, 2,
    'the kinetic apply carries exactly two setClipProp call sites (the kinetic write + the legacy clear - both branches of the ONE undo-step apply)');
  assert.match(sectionCode, /function ktApplyNow\(\) \{/);
  // the section header documents the placement stance (the S72-B/S73-B/S74-B precedent)
  assert.match(appJs.slice(ktStart, ktEnd), /PLACEMENT: this section rides ABOVE the S69B section on purpose/);
});

test('S77-B: the live canvas preview rides kineticStateAt + the motion descriptor', () => {
  // the loop is the engine's mirror: kineticStateAt per frame, the motion
  // descriptor (animationSpecToCanvas) sets the period + the type gate
  assert.match(appJs, /const motion = animationSpecToCanvas\(spec, \{ width: PW, height: PH \}\);/);
  assert.match(appJs, /const period = Math\.min\(Math\.max\(0\.6, motion\.duration\), KT_PREVIEW_MAX_LOOP\);/);
  assert.match(appJs, /const st = kineticStateAt\(spec, t, stateOpts\);/);
  // the typewriter reveal mirrors the exporter's collapsed literal emit
  // (a 1:1 character map, so the char counts stay exact)
  assert.match(appJs, /const flat = src\.text\.replace\(\/\\r\/g, ''\)\.replace\(\/\\n\/g, ' '\);/);
  assert.match(appJs, /charCount: Array\.from\(flat\)\.length/);
  // the stagger kinds derive their units like the exporter (wrapped text)
  assert.match(appJs, /function ktStaggerUnits\(motion, wrapped\) \{/);
  // the motion offsets ride a canvas/project scale (a full-frame slide reads
  // in the mini canvas)
  assert.match(appJs, /const scale = cw \/ PW; \/\/ motion offsets ride a canvas\/project scale/);
  // the preview source follows the selection (the clip's own title when one
  // is selected, the localized sample string otherwise)
  assert.match(appJs, /return \{ text: t\('kt\.preview\.sample'\), size: 64, color: '#ffffff' \};/);
});

test('S77-B: the exporter ships the additive kinetic title cases (legacy path untouched)', () => {
  const expJs = read('renderer/js/exporter.js');
  // the engine import (named - the kinetictext.js surface)
  assert.match(expJs, /import \{\s*\n\s*KINETIC_ANIMATIONS, KINETIC_LEGACY_IDS, KINETIC_DEFAULTS,\s*\n\s*animationSpecToDrawtext, typewriterSteps, staggerSteps\s*\n\} from '\.\/kinetictext\.js';/);
  // the gate + the additive branch in titleFilter (the engine header's
  // documented wiring: legacy ids + unknown ids keep the pre-S77-B path)
  assert.match(expJs, /function kineticTitleId\(v\) \{\s*\n\s*return typeof v === 'string' && KINETIC_NEW_IDS\.has\(v\) \? v : null;\s*\n\}/);
  assert.match(expJs, /const kin = kineticTitleId\(title\.kinetic\);\s*\n\s*if \(kin\) \{\s*\n\s*const kinFilter = kineticTitleFilter\(clip, title, kin, W, H, textFiles, warnings, opts\);\s*\n\s*if \(kinFilter\) return kinFilter;\s*\n\s*\}/);
  // animationExprs() stays legacy-only (the golden envelope generator - the
  // S77-A engine test mirrors it locally, so it must not move)
  const exprStart = expJs.indexOf('function animationExprs(anim, entrance, dur) {');
  const exprEnd = expJs.indexOf('// ---------- S77-B (task-132): additive kinetic-typography title path ----------', exprStart);
  assert.ok(exprStart > 0 && exprEnd > exprStart, 'animationExprs must ride above the additive kinetic block');
  assert.ok(!/kinetic/i.test(expJs.slice(exprStart, exprEnd)), 'animationExprs must stay legacy-only');
  // the steps wiring: the engine's step builders run at build time, one
  // chained drawtext per step (the engine header's documented shape)
  assert.match(expJs, /const tw = typewriterSteps\(text, spec\);/);
  assert.match(expJs, /const sg = staggerSteps\(units, spec, \{ fontSize: size \}\);/);
  assert.match(expJs, /return tw\.steps\.map\(\(st\) => mkFilter\(/);
  // the literal step text rides the textOption fallback's normalization
  // (the textfile channel is keyed per-clip - outside this sprint's scope)
  assert.match(expJs, /function kineticLiteralText\(s\) \{\s*\n\s*return String\(s == null \? '' : s\)\s*\n\s*\.replace\(\/\\r\/g, ''\)\s*\n\s*\.replace\(\/\\n\/g, ' '\)\s*\n\s*\.replace\(\/'\/g, '\\u2019'\);\s*\n\}/);
});

test('S77-B: the exporter graph renders kinetic ids AND keeps legacy byte-identical', () => {
  // ---- the legacy byte-stability contract (the pin family that matters) ----
  // the legacy fade title draws the exact pre-S77-B string: entrance =
  // min(0.8, max(0.22, 2*0.28)) = 0.56, fadeOut = 0.56, the CENTER_Y anchor
  const legacy = kineticGraph({});
  assert.ok(
    legacy.includes(`x=320-text_w/2:y=180-text_h/2:alpha='min(1,min(max(0,t/0.56),max(0,(2-t)/0.56)))'`),
    'the legacy fade drawtext must stay byte-identical'
  );
  // an UNKNOWN kinetic id falls back to the legacy path byte-identically
  // (the engine header's additive-only contract - TITLE_ANIM_IDS' fade fallback)
  assert.equal(kineticGraph({ kinetic: 'bogus-anim' }), legacy, 'an unknown kinetic id must fall back to the legacy path');
  // a LEGACY id on the kinetic field keeps the untouched legacy path (title
  // .animation decides - the gate excludes legacy ids from the kinetic path)
  assert.equal(kineticGraph({ kinetic: 'fade' }), legacy, 'kinetic fade must equal the legacy fade graph');
  assert.equal(kineticGraph({ kinetic: 'pop' }), legacy, 'kinetic pop must fall back to the legacy path (fade default)');
  assert.equal(kineticGraph({ kinetic: 'pop' }, 'pop'), kineticGraph({}, 'pop'), 'a legacy kinetic id must equal the same legacy animation');
  // ---- the kinetic single-filter cases (the additive wiring renders) ----
  // zoomin: the fontsize expression REPLACES the static size option (probed
  // per-frame evaluated) + the alpha ramp rides the legacy envelope
  const zoom = kineticGraph({ kinetic: 'zoomin' });
  assert.ok(zoom.includes(`fontsize='max(2,64*(1-pow(max(0,1-min(1,t/0.56)),3)))'`), 'zoomin must carry the generated fontsize expression');
  assert.ok(zoom.includes(`alpha='min(1,min(max(0,t/0.56),max(0,(2-t)/0.56)))'`), 'zoomin must carry the engine alpha ramp');
  assert.equal((zoom.match(/drawtext=/g) || []).length, 1, 'a single kinetic id draws ONE drawtext');
  // slideleft: the CENTER_X substitution extends to the x base (x-text_w/2)
  const slide = kineticGraph({ kinetic: 'slideleft' });
  assert.ok(slide.includes(`x='320-text_w/2+640*max(0,1-min(1,t/0.56))'`), 'slideleft must substitute CENTER_X with the x anchor');
  assert.ok(!slide.includes('y=' + '320'), 'the y anchor stays the static CENTER_Y base');
  // scalebounce: the easeOutBack fontsize expression
  const sb = kineticGraph({ kinetic: 'scalebounce' });
  assert.ok(sb.includes(`fontsize='max(2,64*(1-2.70158*pow(max(0,1-min(1,t/0.56)),3)+1.70158*pow(max(0,1-min(1,t/0.56)),2)))'`), 'scalebounce must carry the generated fontsize expression');
  // the sticker box rides the kinetic path too (the legacy option shape)
  const boxed = kineticGraph({ kinetic: 'zoomin', bg: true });
  assert.ok(boxed.includes('box=1') && boxed.includes('boxborderw='), 'the kinetic path must keep the sticker box options');
  // ---- the steps kinds (chained drawtext at build time) ----
  // typewriter: 'hi there' = 8 chars -> 8 chained drawtext with enable
  // windows (typeDuration = min(0.56*1.5, 1) = 0.84 -> 0.105s per step)
  const tw = kineticGraph({ kinetic: 'typewriter' });
  assert.equal((tw.match(/drawtext=/g) || []).length, 8, 'the typewriter title chains one drawtext per step');
  assert.ok(tw.includes(`enable='between(t,0,0.105)'`), 'the first step must open at t=0');
  assert.ok(tw.includes(`enable='gte(t,0.735)'`), 'the last step must hold open');
  assert.ok(tw.includes(`text='hi there'`), 'the step text rides the literal fallback shape');
  // wordstagger: 2 words -> 2 chained drawtext, delayed alpha ramps, the
  // centred row anchor (the engine's 0.55*size/char + 0.3*size gap heuristic)
  const ws = kineticGraph({ kinetic: 'wordstagger' });
  assert.equal((ws.match(/drawtext=/g) || []).length, 2, 'the word stagger chains one drawtext per word');
  assert.ok(ws.includes(`x=320-132.8`), 'the first word rides the centred row anchor');
  assert.ok(ws.includes(`x=320-132.8+89.6`), 'the second word rides the accumulated offset');
  assert.ok(ws.includes(`alpha='min(1,min(max(0,(t-0)/0.56),max(0,(2-t)/0.56)))'`), 'the first word ramps at t=0');
  assert.ok(ws.includes(`alpha='min(1,min(max(0,(t-0.12)/0.56),max(0,(2-t)/0.56)))'`), 'the second word rides the stagger delay');
  // linestagger: 3 wrapped lines -> 3 chained drawtext stacked on the house
  // 1.22 line height (size 24 -> lh 29.28)
  const p = project77([track77('vt', 'video', [clip77('c', 'm1', 0, 2, { title: { on: true, text: 'line one\nline two\nline three', x: 320, y: 180, size: 24, color: '#ffffff', kinetic: 'linestagger' } })])], [media77('m1', 'clip1.mp4', 'video', 10)]);
  const r = EXPK.buildExportArgs(p, settings77(), 'out.mp4', { warnings: [] });
  const ls = r.filterScript || r.args[r.args.indexOf('-filter_complex') + 1];
  assert.equal((ls.match(/drawtext=/g) || []).length, 3, 'the line stagger chains one drawtext per line');
  assert.ok(ls.includes(`y='180-text_h/2-29.28'`) && ls.includes(`y='180-text_h/2+29.28'`), 'the lines stack on the 1.22 line height');
});

test('S77-B: the preview mirror routes kinetic ids through kineticStateAt (legacy path untouched)', () => {
  // the engine import (named - the kinetictext.js mirror surface)
  assert.match(previewJs, /import \{ KINETIC_ANIMATIONS, KINETIC_LEGACY_IDS, kineticStateAt \} from '\.\/kinetictext\.js';/);
  // the gate: the SAME known-non-legacy id set the exporter routes on
  assert.match(previewJs, /const KINETIC_MIRROR_IDS = new Set\(\s*\n\s*KINETIC_ANIMATIONS\.filter\(a => !KINETIC_LEGACY_IDS\.includes\(a\.id\)\)\.map\(a => a\.id\)\s*\n\);/);
  // the drawClipTitle branch (additive: the legacy path below stays as shipped)
  assert.match(previewJs, /const kin = typeof title\.kinetic === 'string' && KINETIC_MIRROR_IDS\.has\(title\.kinetic\)\s*\n\s*\? title\.kinetic : null;\s*\n\s*if \(kin\) \{\s*\n\s*drawKineticTitle\(clip, title, kin, t, alpha, wipe\);\s*\n\s*return;\s*\n\s*\}/);
  // the mirror function exists and rides the engine state
  assert.match(previewJs, /function drawKineticTitle\(clip, title, kinId, t, alpha, wipe\) \{/);
  assert.match(previewJs, /kineticStateAt\(spec, local, stateOpts\)/);
  // entranceProgress() stays untouched (the legacy envelope - the S77-A
  // engine test cross-evaluates it, so it must not move)
  const epStart = previewJs.indexOf('function entranceProgress(anim, t, start, duration) {');
  const epEnd = previewJs.indexOf('function drawTextBlock(opts) {', epStart);
  assert.ok(epStart > 0 && epEnd > epStart, 'entranceProgress must ride above drawTextBlock');
  assert.ok(!/kinetic/i.test(previewJs.slice(epStart, epEnd)), 'entranceProgress must stay legacy-only');
  // the typewriter mirror collapses newlines like the exporter's literal emit
  assert.match(previewJs, /const flat = wrapped\.replace\(\/\\r\/g, ''\)\.replace\(\/\\n\/g, ' '\);/);
});

test('S77-B: the i18n family resolves in both catalogs with natural zh-CN', () => {
  const keys = [
    'kt.title', 'kt.hint',
    'kt.target.none', 'kt.target.clip',
    'kt.anim', 'kt.anim.aria', 'kt.anim.title',
    'kt.group.legacy', 'kt.group.slides', 'kt.group.wipes', 'kt.group.scale',
    'kt.group.pulse', 'kt.group.exit', 'kt.group.steps',
    'kt.preview.head', 'kt.preview.aria', 'kt.preview.note', 'kt.preview.sample',
    'kt.apply', 'kt.apply.title', 'kt.apply.noclip', 'kt.apply.bad', 'kt.apply.done',
    'kt.status.noclip', 'kt.status.ready',
    'help.row.kinetic', 'help.row.kinetic.keys'
  ];
  const zh = I18N.CATALOGS['zh-CN'];
  const en = I18N.CATALOGS.en;
  for (const k of keys) {
    assert.equal(typeof en[k], 'string', `en.${k} must exist`);
    assert.equal(typeof zh[k], 'string', `zh-CN.${k} must exist`);
  }
  // every registry id carries a label key in BOTH catalogs (the runtime-built
  // options read kt.anim.<id> - a gap would surface as the raw key)
  for (const a of KTK.KINETIC_ANIMATIONS) {
    assert.equal(typeof en[`kt.anim.${a.id}`], 'string', `en.kt.anim.${a.id} must exist`);
    assert.equal(typeof zh[`kt.anim.${a.id}`], 'string', `zh-CN.kt.anim.${a.id} must exist`);
  }
  // the interpolation params ride BOTH catalogs ({name}/{anim})
  for (const [k, params] of Object.entries({
    'kt.target.clip': ['{name}'],
    'kt.apply.done': ['{anim}', '{name}'],
    'kt.status.ready': ['{name}', '{anim}']
  })) {
    for (const cat of [en, zh]) {
      for (const p of params) assert.ok(cat[k].includes(p), `${k} must carry ${p} in every catalog`);
    }
  }
  // the house zh stance: no ASCII straight quotes, no curly English quotes
  // (the 「」 house style), no internal sprint tokens
  const SQ = String.fromCharCode(34);
  const tokenRe = /\bS\d{1,2}[A-C]?\b/;
  const familyKeys = [...keys.filter((k) => k.startsWith('kt.')), ...KTK.KINETIC_ANIMATIONS.map((a) => `kt.anim.${a.id}`)];
  for (const k of familyKeys) {
    assert.ok(!zh[k].includes(SQ), `zh.${k} must not carry ASCII straight quotes`);
    assert.ok(!/[“”]/.test(zh[k]), `zh.${k} must ride the house 「」 style, not the curly English quotes`);
    assert.ok(!tokenRe.test(zh[k]), `zh.${k} must not carry internal sprint tokens`);
  }
  for (const k of [...keys, ...KTK.KINETIC_ANIMATIONS.map((a) => `kt.anim.${a.id}`)]) {
    assert.ok(!tokenRe.test(en[k]), `en.${k} must not carry internal sprint tokens`);
  }
  // the product vocabulary: 文字动画 / 打字机 / 逐词交错 / 逐行交错 (never a
  // transliteration); the help row points at the Studio card (house convention)
  assert.equal(zh['kt.title'], '✨ 文字动画');
  assert.equal(zh['kt.anim.typewriter'], '打字机');
  assert.equal(zh['kt.anim.wordstagger'], '逐词交错');
  assert.equal(zh['kt.anim.linestagger'], '逐行交错');
  assert.equal(zh['kt.apply'], '💧 应用到片段');
  assert.equal(zh['help.row.kinetic.keys'], '工作室面板 → ✨ 文字动画');
  assert.notEqual(zh['kt.hint'], en['kt.hint']); // natural Chinese, not a copy
  // the help rows ride the house fragment style (no terminal punctuation)
  assert.ok(!en['help.row.kinetic'].endsWith('.'), 'en.help.row.kinetic must ride the house fragment style');
  assert.ok(!zh['help.row.kinetic'].endsWith('。'), 'zh.help.row.kinetic must ride the house fragment style');
  // the coverage bar stands (the keys were added to BOTH catalogs, none dropped)
  assert.equal(I18N.coverageReport().pct, 100);
});

test('S77-B: the help row + the ?dev=1 hooks ship (ingestLoudnessMeasure stays last)', () => {
  // the help row rides the creator group (the openHelp pattern)
  assert.match(appJs, /\[t\('help\.row\.kinetic'\), t\('help\.row\.kinetic\.keys'\)\],/);
  // the dev hooks expose the session + the picker setter + the apply entry
  // point for automation parity (the S77-A engine stays a pure import; the
  // card state is the GUI's)
  assert.match(appJs, /getKineticSession: \(\) => \(\{/);
  assert.match(appJs, /selected: ktSelected,/);
  assert.match(appJs, /groups: KT_GROUPS\.map\(\(g\) => g\.family\),/);
  assert.match(appJs, /ktSetAnimation: \(id\) => \{/);
  assert.match(appJs, /ktApplyNow: \(\) => ktApplyNow\(\),/);
  // the S61-B dev-hook pin still stands (ingestLoudnessMeasure stays last -
  // the S77B hooks ride ABOVE it, the S62-B/S71-B way)
  assert.match(appJs, /ingestLoudnessMeasure\s*\n\s+\};/);
});

test('S77-B: the kinetic CSS block is token-riding, motion-free and collision-free', () => {
  const css = read('renderer/css/style.css');
  const start = css.indexOf('/* ===== Sprint 77B (task-132): Kinetic Typography GUI =====');
  assert.ok(start > 0, 'the S77-B CSS block must be appended');
  const stripped = css.slice(start).replace(/\/\*[\s\S]*?\*\//g, ''); // comments out
  // the .sc-/.csc-/.lut-/.cm-/.ag-/.lk-/.gg-* namespaces belong to the
  // scene-cut rows + the color-cluster cards (the S47/S69-B/.../S74-B
  // collision guards): the kinetic card rides .kt-* only
  for (const ns of ['.sc-', '.csc-', '.lut-', '.cm-', '.ag-', '.lk-', '.gg-']) {
    assert.ok(!stripped.includes(ns), `the S77-B block must not use the ${ns}* namespace`);
  }
  // token guard: no hardcoded hex
  const hardcoded = [];
  for (const m of stripped.matchAll(/(?:color|background|border-color):\s*([^;]+);/g)) {
    if (m[1].includes('#')) hardcoded.push(m[1].trim());
  }
  assert.deepEqual(hardcoded, [], 'S77-B color declarations must ride tokens');
  // motion stance: no transitions/animations/keyframes (the S43/S67 stance -
  // the card's motion lives on its CANVAS preview, never in CSS)
  assert.ok(!/transition\s*:/.test(stripped), 'S77-B CSS must not introduce transitions');
  assert.ok(!/animation\s*:/.test(stripped), 'S77-B CSS must not introduce animations');
  assert.ok(!/@keyframes/.test(stripped), 'S77-B CSS must not introduce keyframes');
});

// =====================================================================
// Sprint 78B (task-136) - Text Templates / Lower Thirds Browser GUI: the 🔤
// Studio card in the text cluster (directly under ✨ Text animation), the
// category-grouped browse (the 11 built-in TEXT_TEMPLATES by lowerThird /
// titleCard / quote / socialOverlay + the custom library), the frame-scaled
// patch preview, the apply-one-undo-step seam (templateToTitlePatch ->
// normalizeTitleState base -> patch merge -> on forced true -> the kinetic
// caveat -> setClipProp('title')), the <userData>/text-templates.json library
// persistence (the looks.json precedent) and the ?dev=1 hooks, on the S78-A
// engine (texttemplates.js - READ-ONLY). Same hermetic static-assert pattern
// as the S69-B/S70-B/S71-B/S72-B/S73-B/S74-B/S77-B blocks above.
// =====================================================================

test('S78-B: the text-templates browser ships as a Studio card with the documented ids + boot wiring', () => {
  // the card rides the Studio panel AFTER the ✨ text-animation card (the
  // documented text cluster: ✨ animation -> 🔤 templates; the S69-B/S70-B/
  // S74-B card precedent)
  assert.match(html, /<div class="card" id="tt-card">/);
  const ktIdx = html.indexOf('id="kt-card"');
  const ttIdx = html.indexOf('id="tt-card"');
  assert.ok(ktIdx > 0 && ttIdx > ktIdx, 'the 🔤 text-templates card must ride under the ✨ text-animation card');
  // the fixed containers live in the markup (the rows are runtime-built in
  // app.js - the renderLooksBrowser / renderLutBrowser precedent)
  for (const id of ['tt-list', 'tt-empty', 'tt-state', 'tt-catfilter', 'tt-clip-name',
    'tt-preview-body', 'tt-entry-name', 'tt-entry-cat', 'tt-status', 'tt-save', 'tt-apply']) {
    assert.ok(htmlIds.has(id), `#${id} must exist in index.html`);
  }
  // the list is a role="list" (the S70-B lut-list / S73-B lk-list precedent)
  assert.match(html, /<div id="tt-list" class="tt-list" role="list"/);
  // the status line carries aria-live="polite" (the S59-B/S67 announce
  // contract); the preview body deliberately carries NO aria-live
  assert.match(html, /<div id="tt-status" class="tt-status" aria-live="polite"><\/div>/);
  assert.ok(!/id="tt-preview-body"[^>]*aria-live/.test(html), 'the preview lines repaint per selection - no aria-live');
  // the S78-A engine is imported (named imports - the texttemplates.js surface)
  assert.match(appJs, /import \{\s*\n\s*TEXT_TEMPLATES, TEXT_TEMPLATE_CATEGORIES, TEXT_TEMPLATE_LIMITS,\s*\n\s*textTemplateById, templateToTitlePatch, normalizeTextTemplate,\s*\n\s*normalizeTitleState, serializeTextTemplateLibrary, deserializeTextTemplateLibrary\s*\n\} from '\.\/texttemplates\.js';/);
  // boot wiring: wireTextTemplatesCard() rides AFTER wireKineticTextCard()
  // (the card order follows), the library restores from text-templates.json
  // BEFORE the first paint and the list paints at boot (the loadLooksLibrary
  // / renderLooksBrowser precedent)
  assert.match(appJs, /function wireTextTemplatesCard\(\) \{/);
  const ktWire = appJs.indexOf('wireKineticTextCard(); // Sprint 77B');
  const ttWire = appJs.indexOf('wireTextTemplatesCard(); // Sprint 78B');
  assert.ok(ktWire > 0 && ttWire > ktWire, 'boot wires wireTextTemplatesCard() after wireKineticTextCard()');
  assert.match(appJs, /try \{ await loadTextTemplateLibrary\(\); \} catch \(e\) \{ \/\* library restore must never block boot \*\/ \}/);
  assert.match(appJs, /renderTextTemplateBrowser\(\); \/\/ Sprint 78B: the text-templates card's list \+ library state text/);
});

test('S78-B: the browse list groups the 11 built-in templates by category + the custom library', () => {
  // the built-in rows are built FROM the frozen engine registry, grouped by
  // the TEXT_TEMPLATE_CATEGORIES order (lowerThird / titleCard / quote /
  // socialOverlay)
  assert.match(appJs, /for \(const cat of TEXT_TEMPLATE_CATEGORIES\) \{/);
  assert.match(appJs, /for \(const tpl of TEXT_TEMPLATES\) \{/);
  // the category labels ride an EXPLICIT literal-key map (the i18n extraction
  // scans literal t() keys - the S70-B LUT_KIND_KEYS / S73-B LK_CAT_KEYS precedent)
  assert.match(appJs, /const TT_CAT_KEYS = \{\s*\n\s*lowerThird: 'tt\.cat\.lowerThird',\s*\n\s*titleCard: 'tt\.cat\.titleCard',\s*\n\s*quote: 'tt\.cat\.quote',\s*\n\s*socialOverlay: 'tt\.cat\.socialOverlay'\s*\n\};/);
  // the custom library rides BELOW the built-in groups as its own group
  // (cat null -> the 'Your templates' head)
  assert.match(appJs, /if \(custom\.length\) groups\.push\(\{ cat: null, rows: custom \}\);/);
  assert.match(appJs, /head\.textContent = g\.cat \? ttCatName\(g\.cat\) : t\('tt\.group\.custom'\);/);
  // the category filter narrows BOTH groups ('all' passes everything)
  assert.match(appJs, /ttCatFilter === 'all' \|\| ttCatFilter === cat/);
  assert.match(appJs, /ttCatFilter === 'all' \|\| ttCatFilter === entry\.category/);
  // the rows ride the S54-B macro-row chrome (the S70-B LUT browser / S73-B
  // looks-browser precedent)
  assert.match(appJs, /row\.className = 'macro-row tt-row';/);
  // the built-in registry WINS over a same-id library entry: the custom
  // library feeds templateToTitlePatch's opts.templates (the engine's
  // documented lookup stance - a built-in id always wins)
  assert.match(appJs, /templates: ttLibrary \|\| \[\],/);
  // ▶ applies the row directly; 🗑 removes a CUSTOM entry only (the registry
  // is frozen engine data)
  assert.match(appJs, /if \(r\.kind === 'custom'\) \{\s*\n\s*actions\.appendChild\(mkBtn\('🗑'/);
  assert.match(appJs, /function ttDeleteRow\(r\) \{\s*\n\s*if \(r\.kind !== 'custom'\) return; \/\/ built-ins are frozen engine data/);
});

test('S78-B: apply rides clip.title via templateToTitlePatch in ONE undo step (patch merge, on forced, kinetic caveat)', () => {
  // the guards: a selected clip, a selected template (the house apply-guard shape)
  assert.match(appJs, /if \(!clip\) \{ toast\(t\('tt\.apply\.noclip'\), 'warn'\); return; \}/);
  assert.match(appJs, /if \(!ttSelected\) \{ toast\(t\('tt\.apply\.noselect'\), 'warn'\); return; \}/);
  // the patch: templateToTitlePatch with the custom library + the PROJECT
  // frame fed in (the engine's resolution contract); an unknown template is
  // null (the engine's lookup-miss stance) and NOTHING is applied (never
  // half-applies)
  assert.match(appJs, /const patch = templateToTitlePatch\(ttSelected\.item\.id, \{/);
  assert.match(appJs, /if \(!patch\) \{/);
  // the base: normalizeTitleState repair (the engine stays the authority) +
  // the PATCH MERGE over it (present keys override, absent keys keep - the
  // applyTextTemplatesToGroup merge shape for the single selected clip) + on
  // FORCED true (the engine's contract: applying a template means the title
  // is on; templates never carry text - that is the creator's content).
  assert.match(appJs, /const base = normalizeTitleState\(clip\.title, \(m\) => warns\.push\(m\)\);/);
  assert.match(appJs, /for \(const key of TT_PATCH_KEYS\) \{\s*\n\s*if \(patch\[key\] !== undefined\) next\[key\] = patch\[key\];\s*\n\s*\}/);
  assert.match(appJs, /next\.on = true; \/\/ applying a template means the title is on/);
  // the kinetic caveat (the S77-B carrier precedent): a patch MENTIONING
  // animation makes the legacy decision and CLEARS the carrier (null =
  // absent - the S77-B legacy-pick contract, so the template's own animation
  // renders instead of being masked by a surviving kinetic carrier); a patch
  // that does NOT mention animation keeps the clip's carrier (absent-
  // stays-absent - the S72-B stance)
  assert.match(appJs, /next\.kinetic = patch\.animation !== undefined \? null : kin;/);
  // ONE undo step: the composed object commits through setClipProp('title')
  // (the S70-B/S71-B/S72-B/S73-B apply precedent - the store deep-merges +
  // re-sanitises, the export rides the untouched title burn path)
  assert.match(appJs, /setClipProp\(clip\.id, 'title', next\); \/\/ ONE undo step/);
  // the apply is the ONLY setClipProp call in the text-templates section's
  // CODE (the row ▶ rides the same apply; the section header's prose mentions
  // the API, so the count strips comments; the slice is bounded at the S77B
  // marker - the section rides ABOVE it, the documented placement that keeps
  // the S77-B "exactly two" AND the S71-B "exactly two" pins intact)
  const ttStart = appJs.indexOf('// ---------- Sprint 78B (task-136): Text Templates / Lower Thirds Browser GUI ----------');
  const ttEnd = appJs.indexOf('// ---------- Sprint 77B (task-132): Kinetic Typography GUI ----------', ttStart);
  assert.ok(ttStart > 0 && ttEnd > ttStart, 'the S78B section must exist and ride ABOVE the S77B section');
  const sectionCode = appJs
    .slice(ttStart, ttEnd)
    .split('\n')
    .filter((l) => !l.trimStart().startsWith('//'))
    .join('\n');
  const titleWrites = sectionCode.match(/setClipProp\(/g) || [];
  assert.equal(titleWrites.length, 1, 'the text-templates section carries exactly one setClipProp call site (apply)');
  // the section header documents the placement stance (the S72-B/S73-B/S77-B precedent)
  assert.match(appJs.slice(ttStart, ttEnd), /PLACEMENT: this section rides ABOVE the S77B section on purpose/);
  // the patch preview resolves through the SAME engine call (the frame-scaled
  // patch the template applies - WYSIWYG) and rides the literal knob-key map
  assert.match(appJs, /function ttSelectedPatch\(\) \{/);
  assert.match(appJs, /return templateToTitlePatch\(ttSelected\.item\.id, \{\s*\n\s*templates: ttLibrary \|\| \[\],\s*\n\s*frame: ttProjectFrame\(\),\s*\n\s*warn: null\s*\n\s*\}\);/);
  assert.match(appJs, /const TT_PATCH_KEYS = \['x', 'y', 'size', 'color', 'animation', 'bg', 'bgColor', 'bgOpacity', 'uppercase', 'font'\];/);
});

test('S78-B: the custom library persists to <userData>/text-templates.json all-or-nothing (strict write, lenient read)', () => {
  // the documented persistence choice: a dedicated userData file through the
  // EXISTING userData IPC (the luts.json / chains.json / templates.json /
  // looks.json precedent - the engine's serialize/deserialize operate on the
  // whole file text, while ui-prefs is read-modify-WHOLE-file on every prefs
  // write)
  assert.match(appJs, /ttLibPath = ud \+ '\\\\text-templates\.json';/);
  assert.match(appJs, /const text = await window\.api\.readProject\(await getTemplatesLibraryPath\(\)\);/);
  assert.match(appJs, /ttLibrary = deserializeTextTemplateLibrary\(text\);/);
  // STRICT write: serializeTextTemplateLibrary refuses a junk entry or a
  // duplicate id - nothing is written; the state commits only after the
  // write succeeded
  assert.match(appJs, /json = serializeTextTemplateLibrary\(entries\);/);
  assert.match(appJs, /await window\.api\.writeProject\(await getTemplatesLibraryPath\(\), json\);/);
  assert.match(appJs, /ttLibrary = entries; \/\/ committed only after the write succeeded/);
  // LENIENT read: an unreadable/missing/corrupt file degrades to EMPTY (the
  // engine never half-loads - one bad entry refuses the whole library)
  assert.match(appJs, /ttLibrary = \[\]; \/\/ unreadable\/missing\/corrupt file: the library degrades to empty/);
  // the cap mirrors the library caps (LOOK_MAX / CHAINS_MAX / TEMPLATES_MAX / LUT_MAX)
  assert.match(appJs, /const TEXT_TEMPLATE_MAX = 64;/);
  // 💾 Save from clip: the TEN style knobs ride the repaired state - never
  // text (the creator's content) and never on (applying forces it - the
  // engine's data model)
  assert.match(appJs, /x: base\.x, y: base\.y, size: base\.size, color: base\.color,/);
  assert.match(appJs, /const raw = \{ id: uid\(\), name, category, patch \};/);
  assert.match(appJs, /const entry = normalizeTextTemplate\(raw\);/);
  // the kinetic caveat on save: a clip's kinetic carrier is NOT capturable
  // (the template data model has no kinetic knob - the engine drops kinetic
  // ids from patch.animation and validate.js whitelists title.animation) -
  // the save toasts the caveat instead of silently losing the motion
  assert.match(appJs, /toast\(t\('tt\.save\.kinetic'\), 'warn', 6000\); \/\/ the caveat, never silent/);
  // 🗑 delete persists the filtered library (the house direct pattern)
  assert.match(appJs, /void persistTtLibrary\(next\)\.then\(\(ok\) => \{/);
  // the boot restore never blocks boot (the loadLooksLibrary precedent)
  assert.match(appJs, /try \{ await loadTextTemplateLibrary\(\); \} catch/);
});

test('S78-B: the i18n family resolves in both catalogs with natural zh-CN', () => {
  const keys = [
    'tt.title', 'tt.hint', 'tt.target.label', 'tt.catfilter', 'tt.catfilter.title',
    'tt.cats.all', 'tt.cat.lowerThird', 'tt.cat.titleCard', 'tt.cat.quote',
    'tt.cat.socialOverlay', 'tt.group.custom', 'tt.list.aria', 'tt.empty', 'tt.state',
    'tt.row.apply.title', 'tt.row.remove.title',
    'tt.preview.head', 'tt.preview.none', 'tt.preview.empty', 'tt.preview.pos',
    'tt.preview.size', 'tt.preview.color', 'tt.preview.animation', 'tt.preview.bg',
    'tt.preview.bgColor', 'tt.preview.bgOpacity', 'tt.preview.uppercase',
    'tt.preview.font', 'tt.preview.note', 'tt.yes', 'tt.no',
    'tt.entryname', 'tt.entryname.ph', 'tt.entrycat',
    'tt.save', 'tt.save.title', 'tt.save.noclip', 'tt.save.noname', 'tt.save.cap',
    'tt.save.done', 'tt.save.badentry', 'tt.save.fail', 'tt.save.kinetic',
    'tt.repair.warn', 'tt.delete.done',
    'tt.apply', 'tt.apply.title', 'tt.apply.noclip', 'tt.apply.noselect',
    'tt.apply.unknown', 'tt.apply.done', 'tt.apply.warn',
    'tt.status.noselect', 'tt.status.ready',
    'help.row.texttemplates', 'help.row.texttemplates.keys'
  ];
  const zh = I18N.CATALOGS['zh-CN'];
  const en = I18N.CATALOGS.en;
  for (const k of keys) {
    assert.equal(typeof en[k], 'string', `en.${k} must exist`);
    assert.equal(typeof zh[k], 'string', `zh-CN.${k} must exist`);
  }
  // the interpolation params ride BOTH catalogs (the {name}/{message}/{n}/
  // {value}/{x}/{y} contract)
  const paramKeys = {
    'tt.state': ['{n}'],
    'tt.row.apply.title': ['{name}'],
    'tt.row.remove.title': ['{name}'],
    'tt.preview.pos': ['{x}', '{y}'],
    'tt.preview.size': ['{value}'],
    'tt.preview.color': ['{value}'],
    'tt.preview.animation': ['{value}'],
    'tt.preview.bg': ['{value}'],
    'tt.preview.bgColor': ['{value}'],
    'tt.preview.bgOpacity': ['{value}'],
    'tt.preview.uppercase': ['{value}'],
    'tt.preview.font': ['{value}'],
    'tt.save.cap': ['{n}'],
    'tt.save.done': ['{name}'],
    'tt.save.fail': ['{message}'],
    'tt.repair.warn': ['{message}'],
    'tt.delete.done': ['{name}'],
    'tt.apply.unknown': ['{name}'],
    'tt.apply.done': ['{name}'],
    'tt.apply.warn': ['{message}'],
    'tt.status.ready': ['{name}']
  };
  for (const [k, params] of Object.entries(paramKeys)) {
    for (const cat of [en, zh]) {
      for (const p of params) {
        assert.ok(cat[k].includes(p), `${k} must carry ${p} in every catalog`);
      }
    }
  }
  // the house zh stance: no ASCII straight quotes, no internal sprint tokens
  const SQ = String.fromCharCode(34);
  const tokenRe = /\bS\d{1,2}[A-C]?\b/;
  for (const k of keys) {
    assert.ok(!zh[k].includes(SQ), `zh.${k} must not carry ASCII straight quotes`);
    assert.ok(!tokenRe.test(zh[k]), `zh.${k} must not carry internal sprint tokens`);
  }
  assert.equal(en['tt.title'], '🔤 Text templates');
  assert.equal(zh['tt.title'], '🔤 文字模板');
  assert.equal(zh['tt.cat.lowerThird'], '字幕条');
  assert.equal(zh['tt.cat.socialOverlay'], '社交浮层');
  assert.equal(zh['tt.apply'], '💧 应用到片段');
  assert.equal(zh['help.row.texttemplates.keys'], '工作室面板 → 🔤 文字模板');
  assert.notEqual(zh['tt.hint'], en['tt.hint']); // natural Chinese, not a copy
  // the help rows ride the house fragment style (no terminal punctuation)
  assert.ok(!en['help.row.texttemplates'].endsWith('.'), 'en.help.row.texttemplates must ride the house fragment style');
  assert.ok(!zh['help.row.texttemplates'].endsWith('。'), 'zh.help.row.texttemplates must ride the house fragment style');
  // the coverage bar stands (the keys were added to BOTH catalogs, none dropped)
  assert.equal(I18N.coverageReport().pct, 100);
});

test('S78-B: the help row + the ?dev=1 hooks ship (ingestLoudnessMeasure stays last)', () => {
  // the help row rides the creator group (the openHelp pattern)
  assert.match(appJs, /\[t\('help\.row\.texttemplates'\), t\('help\.row\.texttemplates\.keys'\)\],/);
  // the dev hooks expose the session + the select/save/delete/apply entry
  // points for automation parity (the S78-A engine stays a pure import; the
  // library + card state are the GUI's)
  assert.match(appJs, /getTextTemplateSession: \(\) => \(\{/);
  assert.match(appJs, /selected: ttSelected \? \{ kind: ttSelected\.kind, key: ttRowKey\(ttSelected\) \} : null,/);
  assert.match(appJs, /categories: TEXT_TEMPLATE_CATEGORIES\.slice\(\),/);
  assert.match(appJs, /builtinCount: TEXT_TEMPLATES\.length/);
  assert.match(appJs, /ttSelectNow: \(kind, id\) => \{/);
  assert.match(appJs, /ttSaveNow: \(name, category\) => ttSaveFromClipNow\(name, category\),/);
  assert.match(appJs, /ttDeleteNow: \(id\) => \{/);
  assert.match(appJs, /ttApplyNow: \(\) => ttApplyNow\(\),/);
  // the S61-B dev-hook pin still stands (ingestLoudnessMeasure stays last -
  // the S78B hooks ride ABOVE it, the S62-B/S71-B way)
  assert.match(appJs, /ingestLoudnessMeasure\s*\n\s+\};/);
});

test('S78-B: the text-templates CSS block is token-riding, motion-free and collision-free', () => {
  const css = read('renderer/css/style.css');
  const start = css.indexOf('/* ===== Sprint 78B (task-136): Text Templates / Lower Thirds Browser GUI =====');
  assert.ok(start > 0, 'the S78-B CSS block must be appended');
  const stripped = css.slice(start).replace(/\/\*[\s\S]*?\*\//g, ''); // comments out
  // the .sc-/.csc-/.lut-/.cm-/.ag-/.lk-/.gg-/.kt-* namespaces belong to the
  // scene-cut rows + the earlier cards (the S47/S69-B/.../S77-B collision
  // guards): the text-templates card rides .tt-* only
  for (const ns of ['.sc-', '.csc-', '.lut-', '.cm-', '.ag-', '.lk-', '.gg-', '.kt-']) {
    assert.ok(!stripped.includes(ns), `the S78-B block must not use the ${ns}* namespace`);
  }
  // token guard: no hardcoded hex
  const hardcoded = [];
  for (const m of stripped.matchAll(/(?:color|background|border-color):\s*([^;]+);/g)) {
    if (m[1].includes('#')) hardcoded.push(m[1].trim());
  }
  assert.deepEqual(hardcoded, [], 'S78-B color declarations must ride tokens');
  // motion stance: no transitions/animations/keyframes (the S43/S67 stance -
  // the card's motion lives in the ✨ card's canvas preview, never in CSS)
  assert.ok(!/transition\s*:/.test(stripped), 'S78-B CSS must not introduce transitions');
  assert.ok(!/animation\s*:/.test(stripped), 'S78-B CSS must not introduce animations');
  assert.ok(!/@keyframes/.test(stripped), 'S78-B CSS must not introduce keyframes');
});

// =====================================================================
// Sprint 79B (task-137) - Subtitle Styling & Burn-in GUI: the 🎨 Caption
// style & burn-in card in the Captions tab (under the legacy caption
// controls), the legacy CAPTION_STYLES base-presets contract preserved,
// the S79-A knobs (font family, outline width/colour, side margins, the
// 3x3 \an1..9 grid, italic, karaoke) writing through normalizeSubtitleStyle
// as the SINGLE path in ONE undo step, the karaoke preview riding the
// engine's word-timing model honestly, the additive project.subtitleBurn
// key + the ass-into-mp4 soft-track refusal surfaced (never silent), the
// UI-only styled preview and the ?dev=1 hooks, on the S79-A engine
// (subtitlestyle.js - READ-ONLY). Same hermetic static-assert pattern as
// the S69-B/S70-B/.../S77-B/S78-B blocks above.
// =====================================================================

test('S79-B: the caption style & burn-in card ships with the documented ids + boot wiring', () => {
  // the card rides the Captions tab BETWEEN the S30-B profile block and the
  // cue list (the documented placement: project-level caption styling lives
  // beside the profile picker + the legacy chips, not in the Studio text
  // cluster)
  assert.match(html, /<div class="card" id="cs-card">/);
  const profIdx = html.indexOf('id="sub-profile-row"');
  const csIdx = html.indexOf('id="cs-card"');
  const listIdx = html.indexOf('id="subs-list"');
  assert.ok(profIdx > 0 && profIdx < csIdx && csIdx < listIdx,
    'the 🎨 card must ride between the S30-B profile block and the cue list');
  // the fixed containers live in the markup (the alignment grid + base-style
  // options are runtime-built in app.js - direct element refs, no dynamic ids)
  for (const id of ['cs-base', 'cs-font', 'cs-family', 'cs-size', 'cs-bottom', 'cs-outlinewidth',
    'cs-mleft', 'cs-mright', 'cs-bgcolor', 'cs-bgopacity', 'cs-color', 'cs-hlcolor', 'cs-outlinecolor',
    'cs-outline', 'cs-bold', 'cs-italic', 'cs-upper', 'cs-bg', 'cs-karaoke', 'cs-anim', 'cs-align',
    'cs-mode', 'cs-format', 'cs-burn-status', 'cs-refuse', 'cs-refuse-text', 'cs-refuse-detail',
    'cs-refuse-fix', 'cs-preview', 'cs-karaoke', 'cs-karaoke-line', 'cs-karaoke-scrub',
    'cs-karaoke-warn', 'cs-warn', 'cs-status']) {
    assert.ok(htmlIds.has(id), `#${id} must exist in index.html`);
  }
  // the warn + status lines carry aria-live="polite" (the S59-B/S67 announce
  // contract); the styled preview deliberately carries NO aria-live
  assert.match(html, /<div id="cs-warn" class="cs-warn hidden" aria-live="polite"><\/div>/);
  assert.match(html, /<div id="cs-status" class="cs-status" aria-live="polite"><\/div>/);
  assert.ok(!/id="cs-preview"[^>]*aria-live/.test(html), 'the styled preview repaints per style change - no aria-live');
  // the alignment grid is a role="group" (the S58-B cb-steps precedent)
  assert.match(html, /<div id="cs-align" class="cs-align" role="group"/);
  // the S79-A engine is imported (named imports - the subtitlestyle.js surface)
  assert.match(appJs, /import \{\s*\n\s*SUBTITLE_FONT_IDS, SUBTITLE_ANIM_IDS, SUBTITLE_ALIGNMENTS, SUBTITLE_ALIGNMENT_IDS,\s*\n\s*BURN_MODE_IDS, BURN_FORMATS,\s*\n\s*normalizeSubtitleStyle, assOutlineWidth,\s*\n\s*karaokeTiming, activeKaraokeWord,\s*\n\s*softTrackArgs, buildBurnInConfig\s*\n\} from '\.\/subtitlestyle\.js';/);
  // boot wiring: wireCaptionStyleCard() rides AFTER wireTextTemplatesCard()
  // (the card order follows) and the card paints at boot
  assert.match(appJs, /function wireCaptionStyleCard\(\) \{/);
  const ttWire = appJs.indexOf('wireTextTemplatesCard(); // Sprint 78B');
  const csWire = appJs.indexOf('wireCaptionStyleCard(); // Sprint 79B');
  assert.ok(ttWire > 0 && csWire > ttWire, 'boot wires wireCaptionStyleCard() after wireTextTemplatesCard()');
  assert.match(appJs, /renderCsAll\(\); \/\/ Sprint 79B: the caption style & burn-in card's controls \+ preview \+ burn verdict \+ status/);
});

test('S79-B: the section rides above the S77B marker and carries ZERO setClipProp call sites', () => {
  // the golden-pin constraint: the subtitle writes are PROJECT-level (no
  // setClipProp), so the section may ride anywhere - it rides ABOVE the S77B
  // marker (the S78-B adjacency precedent) and the S77-B "exactly two" pin
  // (S77B -> S69B), the S71-B "exactly two" pin (marker -> EOF) AND the S78-B
  // "exactly one" pin (S78B -> S77B, whose slice includes this section) all
  // stand: this section's CODE lines carry zero setClipProp call sites.
  const csStart = appJs.indexOf('// ---------- Sprint 79B (task-137): Subtitle Styling & Burn-in GUI ----------');
  const csEnd = appJs.indexOf('// ---------- Sprint 77B (task-132): Kinetic Typography GUI ----------', csStart);
  assert.ok(csStart > 0 && csEnd > csStart, 'the S79B section must exist and ride ABOVE the S77B section');
  const sectionCode = appJs
    .slice(csStart, csEnd)
    .split('\n')
    .filter((l) => !l.trimStart().startsWith('//'))
    .join('\n');
  const clipWrites = sectionCode.match(/setClipProp\(/g) || [];
  assert.equal(clipWrites.length, 0, 'the subtitle card writes are PROJECT-level - zero setClipProp call sites');
  // the section header documents the placement stance (the S72-B/.../S78-B precedent)
  assert.match(appJs.slice(csStart, csEnd), /PLACEMENT: this section rides ABOVE the S77B section on purpose/);
  // ONE-history-step discipline: the section carries EXACTLY TWO pushHistory
  // call sites (csWriteStyle + csWriteBurn - the two write paths; every
  // control gesture rides one of them, never a second one)
  const pushes = sectionCode.match(/pushHistory\(\)/g) || [];
  assert.equal(pushes.length, 2, 'exactly two pushHistory call sites (the style write path + the burn write path)');
  // the legacy store writer is NEVER used from this section (the chips/legacy
  // controls above keep their own path; the card rides the normalized one)
  const legacyWrites = sectionCode.match(/setSubtitleStyle\(/g) || [];
  assert.equal(legacyWrites.length, 0, 'the card section must not ride the legacy setSubtitleStyle path');
});

test('S79-B: every style write rides normalizeSubtitleStyle in ONE undo step (the single write path)', () => {
  // the merge shape: patch OVER the current project style -> the engine's
  // normalizer (warnings channel surfaced, never swallowed)
  assert.match(appJs, /const merged = \{ \.\.\.cur, \.\.\.patch \};/);
  assert.match(appJs, /const next = normalizeSubtitleStyle\(merged, warnings\);/);
  // the legacy contract: project.subtitleStyle.style stays a CAPTION_STYLES
  // id (the validate.js 'custom' fallback gate) - the normalizer's canonical
  // key set drops it, so the write path re-attaches it
  assert.match(appJs, /next\.style = CAPTION_STYLE_IDS\.includes\(styleId\) \? styleId : 'custom';/);
  // ONE undo step per action burst + the in-place commit (the object identity
  // other readers hold stays valid) + the change emit
  assert.match(appJs, /pushHistory\(\); \/\/ ONE undo step per action burst/);
  assert.match(appJs, /Object\.assign\(state\.project\.subtitleStyle, next\); \/\/ in place/);
  assert.match(appJs, /csSurfaceWarnings\(warnings\);/);
  // the warnings channel: inline warn row + toast (never silent)
  assert.match(appJs, /toast\(t\('cs\.repair\.warn', \{ message: warnings\[0\] \}\), 'warn', 6000\);/);
  // the burn write path: unknown ids reject with NO history step (the
  // setSubtitleProfile stance), an identical choice is a no-op, a real change
  // is ONE undo step on the additive project.subtitleBurn key
  assert.match(appJs, /const m = BURN_MODE_IDS\.includes\(mode\) \? mode : null;/);
  assert.match(appJs, /if \(!m \|\| !f\) return false; \/\/ unknown id: reject, no history step/);
  assert.match(appJs, /if \(cur\.mode === m && cur\.format === f\) return false; \/\/ same choice: no-op, no history step/);
  assert.match(appJs, /state\.project\.subtitleBurn = \{ mode: m, format: f \};/);
  // the base-style select rides the SAME normalized path (patch + legacy id
  // in ONE csWriteStyle call - the chips above re-sync via 'change')
  assert.match(appJs, /csWriteStyle\(\{ \.\.\.st\.patch, style: st\.id \}\);/);
  // every knob control rides csWriteStyle through 'change' (never 'input':
  // one gesture = one undo entry - the S30-B sub-color precedent)
  assert.match(appJs, /\$\('cs-font'\)\.addEventListener\('change', \(e\) => csWriteStyle\(\{ font: e\.target\.value \}\)\);/);
  assert.match(appJs, /\$\('cs-karaoke'\)\.addEventListener\('change', \(e\) => \{\s*\n\s*csKaraokeScrubTime = null;\s*\n\s*csWriteStyle\(\{ karaoke: e\.target\.checked \? 'auto' : 'off' \}\);/);
  assert.match(appJs, /b\.addEventListener\('click', \(\) => csWriteStyle\(\{ alignment: a\.n \}\)\);/);
  assert.match(appJs, /\$\('cs-mode'\)\.addEventListener\('change', \(e\) => \{/);
  assert.match(appJs, /csWriteBurn\(e\.target\.value, f && BURN_FORMATS\.includes\(f\.value\) \? f\.value : 'ass'\);/);
});

test('S79-B: the burn refusal (ASS soft track into mp4) is surfaced, never silent', () => {
  // the app's export paths ride .mp4 (exportDialog('shorts.mp4') / pack /
  // batch) - the verdict runs the engine's OWN mux rule against it
  assert.match(appJs, /const CS_EXPORT_CONTAINER = 'mp4';/);
  assert.match(appJs, /if \(b\.mode === 'soft'\) soft = softTrackArgs\(b\.format, CS_EXPORT_CONTAINER, warnings\);/);
  assert.match(appJs, /return \{ mode: b\.mode, format: b\.format, soft, refused: b\.mode === 'soft' && soft === null, warnings \};/);
  // the refusal block: the engine's verbatim message + the one-click SRT fix
  // (SRT rides mov_text into mp4); the fix rides ONLY an ass refusal
  assert.match(appJs, /refuse\.classList\.remove\('hidden'\);/);
  assert.match(appJs, /refuseDetail\.textContent = v\.warnings\.length \? t\('cs\.warnline', \{ message: v\.warnings\[0\] \}\) : '';/);
  assert.match(appJs, /fix\.classList\.toggle\('hidden', v\.format !== 'ass'\);/);
  assert.match(appJs, /if \(csWriteBurn\(m && BURN_MODE_IDS\.includes\(m\.value\) \? m\.value : 'soft', 'srt'\)\) \{\s*\n\s*toast\(t\('cs\.burn\.fix\.done'\)\);/);
  // the honest read side: absent/junk project.subtitleBurn degrades to the
  // engine's defaults SILENTLY (the UI offers verified ids only; the engine's
  // verbatim junk warnings ride the csBurnConfigNow dev hook)
  assert.match(appJs, /mode: has && BURN_MODE_IDS\.includes\(b\.mode\) \? b\.mode : 'burn',/);
  assert.match(appJs, /format: has && BURN_FORMATS\.includes\(b\.format\) \? b\.format : 'ass'/);
});

test('S79-B: the karaoke preview rides the engine timing model honestly (null timing surfaces, never faked)', () => {
  // the source is the S30-B shared cue source (the cue under the playhead,
  // else the first cue) and the engine's OWN timing model
  assert.match(appJs, /const cue = subPreviewSource\(\);/);
  assert.match(appJs, /const timing = cue \? karaokeTiming\(cue\) : null;/);
  // HONESTY: no word-timings -> the engine returns null and the preview says
  // so (the localized warn row) instead of inventing words
  assert.match(appJs, /warn\.textContent = cue \? t\('cs\.karaoke\.nowords'\) : t\('cs\.karaoke\.nocues'\);/);
  // the fill word rides activeKaraokeWord at the scrubbable sample time (the
  // playhead wins inside the cue window, else the manual scrub offset)
  assert.match(appJs, /const idx = activeKaraokeWord\(timing, timing\.start \+ off\);/);
  assert.match(appJs, /if \(state\.playhead >= timing\.start && state\.playhead <= timing\.end\) \{/);
  // the inter-word gap mirrors the engine's CJK rule (a space is kept UNLESS
  // both neighbours are CJK atoms - karaokeAssText parity)
  assert.match(appJs, /const cjkPair = prevCh != null && nextCh != null && isCjkChar\(prevCh\) && isCjkChar\(nextCh\);/);
  // the karaoke switch maps to the engine's 'auto'/'off' string
  assert.match(appJs, /csWriteStyle\(\{ karaoke: e\.target\.checked \? 'auto' : 'off' \}\);/);
});

test('S79-B: the i18n family resolves in both catalogs with natural zh-CN', () => {
  const keys = [
    'cs.title', 'cs.hint', 'cs.base', 'cs.base.aria', 'cs.base.title',
    'cs.font', 'cs.font.aria', 'cs.font.rounded', 'cs.font.ui',
    'cs.family', 'cs.family.ph', 'cs.family.title',
    'cs.size', 'cs.bottom', 'cs.outlinewidth', 'cs.outlinewidth.title',
    'cs.mleft', 'cs.mright', 'cs.margin.ph', 'cs.margin.title',
    'cs.bgcolor', 'cs.bgopacity', 'cs.color', 'cs.hlcolor', 'cs.outlinecolor',
    'cs.outline', 'cs.bold', 'cs.italic', 'cs.upper', 'cs.bg',
    'cs.karaoke', 'cs.karaoke.title', 'cs.karaoke.scrub.aria',
    'cs.karaoke.nowords', 'cs.karaoke.nocues',
    'cs.align', 'cs.align.aria',
    'cs.align.1', 'cs.align.2', 'cs.align.3', 'cs.align.4', 'cs.align.5',
    'cs.align.6', 'cs.align.7', 'cs.align.8', 'cs.align.9',
    'cs.anim', 'cs.anim.aria',
    'cs.burn.head', 'cs.burn.mode', 'cs.burn.mode.title',
    'cs.burn.mode.burn', 'cs.burn.mode.soft',
    'cs.burn.format', 'cs.burn.format.title', 'cs.burn.format.ass', 'cs.burn.format.srt',
    'cs.burn.fix', 'cs.burn.fix.title', 'cs.burn.fix.done',
    'cs.burn.refused', 'cs.burn.status.soft', 'cs.burn.status.burn', 'cs.burn.status.softblocked',
    'cs.preview.head', 'cs.preview.note',
    'cs.warnline', 'cs.repair.warn', 'cs.status', 'cs.yes', 'cs.no',
    'help.row.captionstyle', 'help.row.captionstyle.keys'
  ];
  const zh = I18N.CATALOGS['zh-CN'];
  const en = I18N.CATALOGS.en;
  for (const k of keys) {
    assert.equal(typeof en[k], 'string', `en.${k} must exist`);
    assert.equal(typeof zh[k], 'string', `zh-CN.${k} must exist`);
  }
  // every literal t('...') key inside the S79B section resolves in BOTH
  // catalogs (the section-scoped extraction - the CS_ALIGN_KEYS map literals
  // are covered by the key list above)
  const csStart = appJs.indexOf('// ---------- Sprint 79B (task-137): Subtitle Styling & Burn-in GUI ----------');
  const csEnd = appJs.indexOf('// ---------- Sprint 77B (task-132): Kinetic Typography GUI ----------', csStart);
  const section = appJs.slice(csStart, csEnd);
  const sectionKeys = new Set([...section.matchAll(/\bt\(\s*'([^']+)'/g)].map((m) => m[1]));
  for (const k of sectionKeys) {
    assert.equal(typeof en[k], 'string', `en.${k} must exist (section t() key)`);
    assert.equal(typeof zh[k], 'string', `zh-CN.${k} must exist (section t() key)`);
  }
  assert.ok(sectionKeys.size >= 10, `expected a substantial section key set, got ${sectionKeys.size}`);
  // the interpolation params ride BOTH catalogs
  const paramKeys = {
    'cs.burn.status.soft': ['{format}', '{container}'],
    'cs.status': ['{style}', '{mode}', '{karaoke}'],
    'cs.warnline': ['{message}'],
    'cs.repair.warn': ['{message}']
  };
  for (const [k, params] of Object.entries(paramKeys)) {
    for (const cat of [en, zh]) {
      for (const p of params) {
        assert.ok(cat[k].includes(p), `${k} must carry ${p} in every catalog`);
      }
    }
  }
  // the house zh stance: no ASCII straight quotes, no internal sprint tokens
  const SQ = String.fromCharCode(34);
  const tokenRe = /\bS\d{1,2}[A-C]?\b/;
  for (const k of keys) {
    assert.ok(!zh[k].includes(SQ), `zh.${k} must not carry ASCII straight quotes`);
    assert.ok(!tokenRe.test(zh[k]), `zh.${k} must not carry internal sprint tokens`);
  }
  assert.equal(en['cs.title'], '🎨 Caption style & burn-in');
  assert.equal(zh['cs.title'], '🎨 字幕样式与烧录');
  assert.equal(zh['cs.karaoke'], '卡拉OK逐词填充');
  assert.equal(zh['cs.burn.fix'], '改用 SRT');
  assert.equal(zh['help.row.captionstyle.keys'], '字幕面板 → 🎨 字幕样式');
  assert.notEqual(zh['cs.hint'], en['cs.hint']); // natural Chinese, not a copy
  // the help rows ride the house fragment style (no terminal punctuation)
  assert.ok(!en['help.row.captionstyle'].endsWith('.'), 'en.help.row.captionstyle must ride the house fragment style');
  assert.ok(!zh['help.row.captionstyle'].endsWith('。'), 'zh.help.row.captionstyle must ride the house fragment style');
  // the coverage bar stands (the keys were added to BOTH catalogs, none dropped)
  assert.equal(I18N.coverageReport().pct, 100);
});

test('S79-B: the help row + the ?dev=1 hooks ship (ingestLoudnessMeasure stays last)', () => {
  // the help row rides the creator group (the openHelp pattern)
  assert.match(appJs, /\[t\('help\.row\.captionstyle'\), t\('help\.row\.captionstyle\.keys'\)\],/);
  // the dev hooks expose the session + the style/burn write entry points for
  // automation parity (the S79-A engine stays a pure import; the card state
  // is the GUI's)
  assert.match(appJs, /getCaptionStyleSession: \(\) => \(\{/);
  assert.match(appJs, /burn: csBurnRaw\(\),/);
  assert.match(appJs, /burnPersisted: !!\(state\.project\.subtitleBurn && typeof state\.project\.subtitleBurn === 'object'\),/);
  assert.match(appJs, /csSetStyleNow: \(patch\) => \{/);
  assert.match(appJs, /csSetBurnNow: \(mode, format\) => csWriteBurn\(mode, format\),/);
  assert.match(appJs, /csBurnConfigNow: \(\) => \{/);
  // the S61-B dev-hook pin still stands (ingestLoudnessMeasure stays last -
  // the S79B hooks ride ABOVE it, the S62-B/S71-B way)
  assert.match(appJs, /ingestLoudnessMeasure\s*\n\s+\};/);
});

test('S79-B: the caption style CSS block is token-riding, motion-free and collision-free', () => {
  const css = read('renderer/css/style.css');
  const start = css.indexOf('/* ===== Sprint 79B (task-137): Subtitle Styling & Burn-in GUI =====');
  assert.ok(start > 0, 'the S79-B CSS block must be appended');
  const stripped = css.slice(start).replace(/\/\*[\s\S]*?\*\//g, ''); // comments out
  // the .sc-/.csc-/.lut-/.cm-/.ag-/.lk-/.gg-/.kt-/.tt-* namespaces belong to
  // the scene-cut rows + the earlier cards (the S47/S69-B/.../S78-B collision
  // guards): the caption style card rides .cs-* only
  for (const ns of ['.sc-', '.csc-', '.lut-', '.cm-', '.ag-', '.lk-', '.gg-', '.kt-', '.tt-']) {
    assert.ok(!stripped.includes(ns), `the S79-B block must not use the ${ns}* namespace`);
  }
  // token guard: no hardcoded hex
  const hardcoded = [];
  for (const m of stripped.matchAll(/(?:color|background|border-color):\s*([^;]+);/g)) {
    if (m[1].includes('#')) hardcoded.push(m[1].trim());
  }
  assert.deepEqual(hardcoded, [], 'S79-B color declarations must ride tokens');
  // motion stance: no transitions/animations/keyframes (the S43/S67 stance -
  // the card's motion lives in the karaoke scrub, never in CSS)
  assert.ok(!/transition\s*:/.test(stripped), 'S79-B CSS must not introduce transitions');
  assert.ok(!/animation\s*:/.test(stripped), 'S79-B CSS must not introduce animations');
  assert.ok(!/@keyframes/.test(stripped), 'S79-B CSS must not introduce keyframes');
});

// =====================================================================
// Sprint 80B (task-138) - Title Layout & Positioning GUI: the 📐 Studio
// card in the text cluster (directly under 🔤 Text templates), the 3x3
// position grid + margins + safe-zone guide + wrap knobs writing through
// normalizeTextLayout as the SINGLE path in ONE undo step on the additive
// clip.title.layout carrier key (the S77-B title.kinetic precedent, probed
// empirically against validate.js), the view-only safe-zone overlay canvas
// over the preview + the frame-shape layout preview on the engine's own
// layoutToDrawtext geometry, and the ?dev=1 hooks, on the S80-A engine
// (textlayout.js - READ-ONLY). Same hermetic static-assert pattern as the
// S69-B/S70-B/.../S78-B/S79-B blocks above.
// =====================================================================

test('S80-B: the title-layout card ships with the documented ids + boot wiring', () => {
  // the card rides the Studio panel's text cluster AFTER the 🔤 card (the
  // documented text cluster: ✨ animation -> 🔤 templates -> 📐 layout; the
  // S69-B/S70-B/S74-B/S77-B/S78-B card precedent)
  assert.match(html, /<div class="card" id="tly-card">/);
  const ttIdx = html.indexOf('id="tt-card"');
  const tlyIdx = html.indexOf('id="tly-card"');
  assert.ok(ttIdx > 0 && tlyIdx > ttIdx, 'the 📐 title-layout card must ride under the 🔤 text-templates card');
  // the fixed containers live in the markup (the 3x3 grid + the safe-zone
  // options are runtime-built in app.js - direct element refs, no dynamic
  // ids; the S79-B cs-align precedent)
  for (const id of ['tly-clip-name', 'tly-empty', 'tly-controls', 'tly-align',
    'tly-mtop', 'tly-mright', 'tly-mbottom', 'tly-mleft', 'tly-safe',
    'tly-lineheight', 'tly-letterspacing', 'tly-wordspacing', 'tly-maxchars',
    'tly-preview', 'tly-clamped', 'tly-warn', 'tly-status', 'tly-safe-overlay']) {
    assert.ok(htmlIds.has(id), `#${id} must exist in index.html`);
  }
  // the status + warn lines carry aria-live="polite" (the S59-B/S67 announce
  // contract); the preview canvas repaints per layout change and deliberately
  // carries NO aria-live (the S77-B scope-canvas stance)
  assert.match(html, /<div id="tly-warn" class="tly-warn hidden" aria-live="polite"><\/div>/);
  assert.match(html, /<div id="tly-status" class="tly-status" aria-live="polite"><\/div>/);
  assert.ok(!/id="tly-preview"[^>]*aria-live/.test(html), 'the layout preview repaints per change - no aria-live');
  // the position grid is a role="group" (the S79-B cs-align / S58-B cb-steps precedent)
  assert.match(html, /<div id="tly-align" class="tly-align" role="group"/);
  // the safe-zone overlay rides its OWN canvas inside #preview-stage, ON TOP
  // of the preview canvas (view-only - it never contaminates the frame grabs)
  assert.match(html, /<canvas id="tly-safe-overlay" class="tly-safe-overlay hidden" aria-hidden="true"><\/canvas>/);
  const pcIdx = html.indexOf('id="preview-canvas"');
  const soIdx = html.indexOf('id="tly-safe-overlay"');
  assert.ok(pcIdx > 0 && soIdx > pcIdx, 'the overlay canvas rides after (on top of) the preview canvas');
  // the S80-A engine is imported (named imports - the textlayout.js surface)
  assert.match(appJs, /import \{\s*\n\s*TEXT_LAYOUT_H_ALIGN_IDS, TEXT_LAYOUT_V_ALIGN_IDS, TEXT_LAYOUT_SAFE_ZONE_IDS,\s*\n\s*TEXT_LAYOUT_LIMITS, TEXT_LAYOUT_DEFAULTS,\s*\n\s*normalizeTextLayout, safeZoneRect, layoutToDrawtext\s*\n\} from '\.\/textlayout\.js';/);
  // boot wiring: wireTitleLayoutCard() rides AFTER wireCaptionStyleCard()
  // (the card order follows) and the card paints at boot
  assert.match(appJs, /function wireTitleLayoutCard\(\) \{/);
  const csWire = appJs.indexOf('wireCaptionStyleCard(); // Sprint 79B');
  const tlyWire = appJs.indexOf('wireTitleLayoutCard(); // Sprint 80B');
  assert.ok(csWire > 0 && tlyWire > csWire, 'boot wires wireTitleLayoutCard() after wireCaptionStyleCard()');
  assert.match(appJs, /renderTlyAll\(\); \/\/ Sprint 80B: the title-layout card's target \+ empty state \+ controls \+ status/);
});

test('S80-B: the section rides above the S78B marker and carries exactly one setClipProp call site', () => {
  // the golden-pin constraint (documented in the section header): the S78-B
  // "exactly one" census slices the WHOLE S78B -> S77B band (whose slice also
  // holds the S79B section), so a one-site section may NOT ride inside that
  // band - it rides ABOVE the S78B marker (still above the S77B marker, the
  // same upper text-cluster band) and THIS slice pin stands in its place:
  // the S80B marker -> the S78B marker, exactly one setClipProp call site.
  const s80Start = appJs.indexOf('// ---------- Sprint 80B (task-138): Title Layout & Positioning GUI ----------');
  const s78Start = appJs.indexOf('// ---------- Sprint 78B (task-136): Text Templates / Lower Thirds Browser GUI ----------', s80Start);
  assert.ok(s80Start > 0 && s78Start > s80Start, 'the S80B section must exist and ride ABOVE the S78B section');
  const s77Start = appJs.indexOf('// ---------- Sprint 77B (task-132): Kinetic Typography GUI ----------', s78Start);
  assert.ok(s77Start > s78Start, 'the S78B -> S77B band still stands below (the S78-B/S79-B pins)');
  const sectionCode = appJs
    .slice(s80Start, s78Start)
    .split('\n')
    .filter((l) => !l.trimStart().startsWith('//'))
    .join('\n');
  const clipWrites = sectionCode.match(/setClipProp\(/g) || [];
  assert.equal(clipWrites.length, 1, 'the title-layout section carries exactly one setClipProp call site (the layout write)');
  // the write rides the store's setClipProp history + change emit (the card
  // never pushes history or emits directly - ONE gesture = ONE undo entry)
  const pushes = sectionCode.match(/pushHistory\(\)/g) || [];
  assert.equal(pushes.length, 0, 'the section never pushes history directly (setClipProp owns the undo step)');
  const emits = sectionCode.match(/emit\('change'\)/g) || [];
  assert.equal(emits.length, 0, 'the section never emits change directly (setClipProp owns the change emit)');
  // the section header documents the placement stance (the S72-B/.../S78-B precedent)
  assert.match(appJs.slice(s80Start, s78Start), /PLACEMENT: this section rides ABOVE the S78B section marker on purpose/);
  // the golden bands stand untouched from THIS section's side: the S78B ->
  // S77B band (S78-B "exactly one" + S79-B "exactly zero" censuses) gains no
  // setClipProp lines from it
  const bandCode = appJs
    .slice(s78Start, s77Start)
    .split('\n')
    .filter((l) => !l.trimStart().startsWith('//'))
    .join('\n');
  assert.equal((bandCode.match(/setClipProp\(/g) || []).length, 1, 'the S78B -> S77B band census stands (the S78-B pin)');
});

test('S80-B: every layout write rides normalizeTextLayout in ONE undo step (the single write path)', () => {
  // the activation gate (the documented judgment call): a clip "has a title"
  // when its title is ON - makeClip creates a title object on EVERY clip, so
  // title.on is the discriminating signal; the card never creates a title
  assert.match(appJs, /function tlyHasTitle\(clip\) \{\s*\n\s*return !!\(clip && clip\.title && typeof clip\.title === 'object' && !Array\.isArray\(clip\.title\) && clip\.title\.on === true\);\s*\n\}/);
  // the guard shape: no clip / no active title -> the write refuses (toast,
  // no history step)
  assert.match(appJs, /if \(!clip \|\| !tlyHasTitle\(clip\)\) \{ toast\(t\('tly\.write\.noclip'\), 'warn'\); return null; \}/);
  // the merge shape: patch OVER the current title.layout (absent = the
  // engine's defaults) -> the engine's normalizer (warnings surfaced, never
  // swallowed) -> the ONE setClipProp site commits it (the store pushes the
  // history + emits 'change': ONE gesture = ONE undo entry)
  assert.match(appJs, /const merged = \{ \.\.\.\(cur \|\| \{\}\), \.\.\.p \};/);
  assert.match(appJs, /const next = normalizeTextLayout\(merged, warnings\); \/\/ the engine is the authority/);
  assert.match(appJs, /setClipProp\(clip\.id, 'title', \{ layout: next \}\); \/\/ the ONE setClipProp site/);
  // the warnings channel: inline warn row + toast (never silent - the
  // csSurfaceWarnings house shape)
  assert.match(appJs, /toast\(t\('tly\.repair\.warn', \{ message: warnings\[0\] \}\), 'warn', 6000\);/);
  assert.match(appJs, /t\('tly\.warnline', \{ message: warnings\[0\] \}\) \+ ' \(\+' \+/);
  // the 3x3 grid picks the h/v pair in one click (the cs-align click stance)
  assert.match(appJs, /b\.addEventListener\('click', \(\) => tlyWriteLayout\(\{ hAlign: b\.dataset\.h, vAlign: b\.dataset\.v \}\)\);/);
  // the margin write re-sends the FULL nested margin object (the store's
  // title merge is top-level: a partial margin would drop the other sides)
  assert.match(appJs, /top: cur\.margin\.top, right: cur\.margin\.right,\s*\n\s*bottom: cur\.margin\.bottom, left: cur\.margin\.left,\s*\n\s*\[side\]: n/);
  // every knob control rides 'change' (never 'input': one gesture = one undo
  // entry - the S30-B sub-color / S79-B cs precedent)
  assert.match(appJs, /marginWrite\('tly-mtop', 'top'\);\s*\n\s*marginWrite\('tly-mright', 'right'\);\s*\n\s*marginWrite\('tly-mbottom', 'bottom'\);\s*\n\s*marginWrite\('tly-mleft', 'left'\);/);
  assert.match(appJs, /numWrite\('tly-lineheight', 'lineHeight'\);\s*\n\s*numWrite\('tly-letterspacing', 'letterSpacing'\);\s*\n\s*numWrite\('tly-wordspacing', 'wordSpacing'\);\s*\n\s*numWrite\('tly-maxchars', 'maxCharsPerLine'\);/);
  const s80Start = appJs.indexOf('// ---------- Sprint 80B (task-138): Title Layout & Positioning GUI ----------');
  const s78Start = appJs.indexOf('// ---------- Sprint 78B (task-136): Text Templates / Lower Thirds Browser GUI ----------', s80Start);
  const sectionCode = appJs.slice(s80Start, s78Start);
  assert.equal((sectionCode.match(/addEventListener\('input'/g) || []).length, 0, "the section must not ride 'input' (one gesture = one undo entry)");
  // the empty state: no clip / title off hides the controls (the house
  // tt-empty precedent - the card never creates a title implicitly)
  assert.match(appJs, /if \(controls\) controls\.classList\.toggle\('hidden', !active\);/);
});

test('S80-B: title.layout rides validate.js untouched (byte-stable round-trip)', async () => {
  // THE EMPIRICAL PROOF (the task's carrier-key gate, run against the real
  // modules): validate.js whitelists the KNOWN title keys and errors on
  // unknown VALUES of them, but passes UNKNOWN TOP-LEVEL KEYS inside title
  // through untouched (the S77-B title.kinetic precedent).
  const V = await import('../renderer/js/validate.js');
  const TL = await import('../renderer/js/textlayout.js');
  // the persisted shape the card writes (the engine's canonical model)
  const RAW = {
    hAlign: 'left', vAlign: 'top',
    margin: { top: 96, right: 72, bottom: 48, left: 72 },
    safeZone: 'title', lineHeight: 1.35,
    letterSpacing: 2.5, wordSpacing: 4,
    maxCharsPerLine: 24, boxWidth: null
  };
  const LAYOUT = TL.normalizeTextLayout(RAW, []);
  const project = {
    name: 's80b-probe', width: 1920, height: 1080, fps: 30, preset: 'youtube',
    media: [{ id: 'm1', path: 'C:\\probe\\a.mp4', name: 'a.mp4', kind: 'video', duration: 5 }],
    tracks: [{
      id: 't1', kind: 'video', visible: true, clips: [{
        id: 'c1', mediaId: 'm1', start: 0, duration: 3, inPoint: 0, speed: 1,
        volume: 1, opacity: 1, muted: false, fit: 'contain',
        transform: { x: 0, y: 0, scale: 1, rotation: 0 },
        fadeIn: 0, fadeOut: 0, transition: null,
        title: {
          on: true, text: 'Hello world', x: 960, y: 540, size: 64, color: '#ffffff',
          animation: 'fade', bg: false, bgColor: '#FF8FC7', bgOpacity: 0.9,
          uppercase: false, font: 'rounded',
          kinetic: 'slideL',   // the S77-B carrier rides alongside
          layout: RAW          // the S80-B candidate key
        }
      }]
    }],
    subtitles: [],
    subtitleStyle: { size: 48, bottom: 60, color: '#ffffff', highlightColor: '#FF5C93', outlineColor: '#000000', outline: true, outlineWidth: 2, bg: false, bgColor: '#FF8FC7', bgOpacity: 0.9, bold: false, italic: false, uppercase: false, font: 'rounded', fontFamily: '' }
  };
  // pass 1: the carrier passes through untouched, zero carrier warnings
  const p1 = V.normalizeProject(structuredClone(project));
  const w1 = Array.isArray(p1.warnings) ? p1.warnings : [];
  assert.deepEqual(p1.tracks[0].clips[0].title.layout, LAYOUT, 'normalizeProject carries title.layout through untouched');
  assert.equal(p1.tracks[0].clips[0].title.kinetic, 'slideL', 'the kinetic carrier rides alongside');
  assert.equal(w1.filter((w) => /layout|kinetic/i.test(w)).length, 0, 'zero layout/kinetic warnings');
  // pass 2: the JSON round-trip is byte-stable (save/autosave/history)
  const j1 = JSON.stringify(p1);
  const p2 = V.normalizeProject(JSON.parse(j1));
  assert.equal(JSON.stringify(p2), j1, 'byte-stable round-trip');
  assert.deepEqual(p2.tracks[0].clips[0].title.layout, LAYOUT, 'layout survives the round-trip');
  // validateProject: clean (no error about the carrier/layout keys)
  const v = V.validateProject(JSON.parse(j1));
  assert.equal(v.valid, true, 'validateProject clean: ' + JSON.stringify({ errors: v.errors }).slice(0, 300));
  // the write path's merge shape: a second gesture merges over the canonical
  // model and keeps the untouched keys (the card's merge-over-current contract)
  const merged = { ...LAYOUT, ...{ hAlign: 'right' } };
  const L2 = TL.normalizeTextLayout(merged, []);
  assert.equal(L2.hAlign, 'right', 'the merge overrides the patched key');
  assert.equal(L2.vAlign, 'top', 'the merge keeps the untouched keys');
  // normalizeTextLayout round-trips the persisted shape: byte-stable, 0
  // warnings, deep-frozen (the engine's contract)
  const warns = [];
  const L3 = TL.normalizeTextLayout(RAW, warns);
  assert.equal(warns.length, 0, 'the canonical shape normalizes with zero warnings');
  const L4 = TL.normalizeTextLayout(JSON.parse(JSON.stringify(L3)), []);
  assert.equal(JSON.stringify(L4), JSON.stringify(L3), 'normalizeTextLayout round-trip byte-stable');
  assert.ok(Object.isFrozen(L3) && Object.isFrozen(L3.margin), 'the engine output stays deep-frozen');
  // the safe-zone rect rides the PROJECT frame (a 1080x1920 portrait project:
  // title-safe = 10% inset each side - not the engine's reference frame)
  assert.deepEqual(TL.safeZoneRect({ width: 1080, height: 1920 }, 'title'), { x: 108, y: 192, w: 864, h: 1536 });
});

test('S80-B: the safe-zone overlay + the layout preview ride the engine geometry (view-only)', () => {
  // the project frame is the live one (state.project.width/height - the
  // engine's TEXT_LAYOUT_FRAME is only the reference every default is
  // authored against)
  assert.match(appJs, /function tlyProjectFrame\(\) \{\s*\n\s*const p = state\.project;/);
  // the overlay: safeZoneRect at the PROJECT frame, sentinel-guarded repaint
  assert.match(appJs, /const r = safeZoneRect\(\{ width: W, height: H \}, spec\); \/\/ the PROJECT frame/);
  assert.match(appJs, /const sentinel = spec \+ '\|' \+ W \+ 'x' \+ H;/);
  assert.match(appJs, /if \(sentinel === tlyOverlaySentinel\) return; \/\/ sentinel-guarded: repaint only on a real change/);
  // the preview: the engine's OWN layoutToDrawtext geometry (the baked
  // multi-line block - wrapText + estimateTextWidth inside - rides 1:1, no
  // manual scale), sentinel-guarded, frame-synced
  assert.match(appJs, /const res = layoutToDrawtext\(L, frame, \{ title: clip\.title, text: src\.text \}\);/);
  assert.match(appJs, /res\.block\.lines\.forEach\(\(ln, i\) => \{/);
  assert.match(appJs, /const sentinel = clip\.id \+ '\|' \+ JSON\.stringify\(L\) \+ '\|' \+ frame\.width \+ 'x' \+ frame\.height \+ '\|' \+ src\.text \+ '\|' \+ src\.size \+ '\|' \+ src\.color;/);
  assert.match(appJs, /if \(sentinel === tlyPreviewSentinel\) return; \/\/ sentinel-guarded: repaint only on a real change/);
  assert.match(appJs, /if \(cv\.width !== frame\.width \|\| cv\.height !== frame\.height\) \{/);
  // the honesty flag: layoutToDrawtext's anchorClamped surfaces the note that
  // the margins/safe zone moved the anchor (they win over it)
  assert.match(appJs, /if \(note\) note\.classList\.toggle\('hidden', !res\.anchorClamped\);/);
  // both loops start at wire time and run for the session (the ✨ card's
  // lifecycle precedent) - repaints are sentinel-guarded, never per-frame
  assert.match(appJs, /requestAnimationFrame\(tlyPreviewFrame\); \/\/ the card preview loop runs for the session \(sentinel-guarded\)/);
  assert.match(appJs, /requestAnimationFrame\(tlyOverlayFrame\); \/\/ the safe-zone overlay loop runs for the session \(sentinel-guarded\)/);
  // VIEW-ONLY stance: this sprint wires NO subtitle seam into the card (the
  // layoutToSubtitlePosition export seam stays documented-but-unwired until
  // the later export-wiring sprint) and the section never touches the
  // exporter/preview modules
  const s80Start = appJs.indexOf('// ---------- Sprint 80B (task-138): Title Layout & Positioning GUI ----------');
  const s78Start = appJs.indexOf('// ---------- Sprint 78B (task-136): Text Templates / Lower Thirds Browser GUI ----------', s80Start);
  const sectionCode = appJs.slice(s80Start, s78Start).split('\n').filter((l) => !l.trimStart().startsWith('//')).join('\n');
  assert.equal((sectionCode.match(/layoutToSubtitlePosition/g) || []).length, 0, 'the subtitle seam stays unwired this sprint');
  assert.equal((sectionCode.match(/from '\.\/(exporter|preview)\.js'/g) || []).length, 0, 'the section never imports the exporter/preview modules');
});

test('S80-B: the i18n family resolves in both catalogs with natural zh-CN', () => {
  const keys = [
    'tly.title', 'tly.hint', 'tly.target.label', 'tly.empty',
    'tly.align.head', 'tly.align.aria',
    'tly.align.topLeft', 'tly.align.topCenter', 'tly.align.topRight',
    'tly.align.middleLeft', 'tly.align.middleCenter', 'tly.align.middleRight',
    'tly.align.bottomLeft', 'tly.align.bottomCenter', 'tly.align.bottomRight',
    'tly.margins.head',
    'tly.margin.top', 'tly.margin.right', 'tly.margin.bottom', 'tly.margin.left', 'tly.margin.title',
    'tly.safe.head', 'tly.safe.head.aria', 'tly.safe.head.title',
    'tly.safe.optNone', 'tly.safe.optAction', 'tly.safe.optTitle',
    'tly.safe.overlay.action', 'tly.safe.overlay.title',
    'tly.lineheight', 'tly.lineheight.title',
    'tly.letterspacing', 'tly.letterspacing.title',
    'tly.wordspacing', 'tly.wordspacing.title',
    'tly.maxchars', 'tly.maxchars.title',
    'tly.preview.head', 'tly.preview.aria', 'tly.preview.clamped', 'tly.preview.note', 'tly.preview.sample',
    'tly.warnline', 'tly.repair.warn', 'tly.write.noclip',
    'tly.status.noclip', 'tly.status.notitle', 'tly.status.ready',
    'tly.halign.left', 'tly.halign.center', 'tly.halign.right',
    'tly.valign.top', 'tly.valign.middle', 'tly.valign.bottom',
    'help.row.textlayout', 'help.row.textlayout.keys'
  ];
  const zh = I18N.CATALOGS['zh-CN'];
  const en = I18N.CATALOGS.en;
  for (const k of keys) {
    assert.equal(typeof en[k], 'string', `en.${k} must exist`);
    assert.equal(typeof zh[k], 'string', `zh-CN.${k} must exist`);
  }
  // every literal t('...') key inside the S80B section resolves in BOTH
  // catalogs (the section-scoped extraction - the TLY_ALIGN_LABEL_KEYS /
  // TLY_SAFE_OPTION_KEYS / TLY_H_LABEL_KEYS / TLY_V_LABEL_KEYS map literals
  // are covered by the key list above)
  const s80Start = appJs.indexOf('// ---------- Sprint 80B (task-138): Title Layout & Positioning GUI ----------');
  const s78Start = appJs.indexOf('// ---------- Sprint 78B (task-136): Text Templates / Lower Thirds Browser GUI ----------', s80Start);
  const section = appJs.slice(s80Start, s78Start);
  const sectionKeys = new Set([...section.matchAll(/\bt\(\s*'([^']+)'/g)].map((m) => m[1]));
  for (const k of sectionKeys) {
    assert.equal(typeof en[k], 'string', `en.${k} must exist (section t() key)`);
    assert.equal(typeof zh[k], 'string', `zh-CN.${k} must exist (section t() key)`);
  }
  assert.ok(sectionKeys.size >= 8, `expected a substantial section key set, got ${sectionKeys.size}`);
  // the interpolation params ride BOTH catalogs
  const paramKeys = {
    'tly.warnline': ['{message}'],
    'tly.repair.warn': ['{message}'],
    'tly.status.ready': ['{clip}', '{h}', '{v}', '{safe}']
  };
  for (const [k, params] of Object.entries(paramKeys)) {
    for (const cat of [en, zh]) {
      for (const p of params) {
        assert.ok(cat[k].includes(p), `${k} must carry ${p} in every catalog`);
      }
    }
  }
  // the house zh stance: no ASCII straight quotes, no internal sprint tokens
  const SQ = String.fromCharCode(34);
  const tokenRe = /\bS\d{1,2}[A-C]?\b/;
  for (const k of keys) {
    assert.ok(!zh[k].includes(SQ), `zh.${k} must not carry ASCII straight quotes`);
    assert.ok(!tokenRe.test(zh[k]), `zh.${k} must not carry internal sprint tokens`);
  }
  assert.equal(en['tly.title'], '📐 Title layout');
  assert.equal(zh['tly.title'], '📐 标题排版');
  assert.equal(zh['tly.safe.optTitle'], '字幕安全区 —— 80%');
  assert.equal(zh['help.row.textlayout.keys'], '工作室面板 → 📐 标题排版');
  assert.notEqual(zh['tly.hint'], en['tly.hint']); // natural Chinese, not a copy
  // the help rows ride the house fragment style (no terminal punctuation)
  assert.ok(!en['help.row.textlayout'].endsWith('.'), 'en.help.row.textlayout must ride the house fragment style');
  assert.ok(!zh['help.row.textlayout'].endsWith('。'), 'zh.help.row.textlayout must ride the house fragment style');
  // the coverage bar stands (the keys were added to BOTH catalogs, none dropped)
  assert.equal(I18N.coverageReport().pct, 100);
});

test('S80-B: the help row + the ?dev=1 hooks ship (ingestLoudnessMeasure stays last)', () => {
  // the help row rides the creator group (the openHelp pattern)
  assert.match(appJs, /\[t\('help\.row\.textlayout'\), t\('help\.row\.textlayout\.keys'\)\],/);
  // the dev hooks expose the session + the layout write entry point for
  // automation parity (the S80-A engine stays a pure import; the card state
  // is the GUI's)
  assert.match(appJs, /getTextLayoutSession: \(\) => \(\{/);
  assert.match(appJs, /active: tlyHasTitle\(selectedClip\(\)\),/);
  assert.match(appJs, /persisted: !!\(selectedClip\(\) && selectedClip\(\)\.title &&/);
  assert.match(appJs, /layout: tlyCurrentLayout\(\),/);
  assert.match(appJs, /hAligns: TEXT_LAYOUT_H_ALIGN_IDS\.slice\(\),/);
  assert.match(appJs, /tlySetLayoutNow: \(patch\) => \{/);
  assert.match(appJs, /return w === null \? \{ ok: false \} : \{ ok: true, warnings: w \};/);
  // the S61-B dev-hook pin still stands (ingestLoudnessMeasure stays last -
  // the S80B hooks ride ABOVE it, the S62-B/S71-B way)
  assert.match(appJs, /ingestLoudnessMeasure\s*\n\s+\};/);
});

test('S80-B: the title-layout CSS block is token-riding, motion-free and collision-free', () => {
  const css = read('renderer/css/style.css');
  const start = css.indexOf('/* ===== Sprint 80B (task-138): Title Layout & Positioning GUI =====');
  assert.ok(start > 0, 'the S80-B CSS block must be appended');
  const stripped = css.slice(start).replace(/\/\*[\s\S]*?\*\//g, ''); // comments out
  // the .sc-/.csc-/.lut-/.cm-/.ag-/.lk-/.gg-/.kt-/.tt-/.cs-/.tl-* namespaces
  // belong to the scene-cut rows + the earlier cards + the timeline toolbar
  // (the S47/S69-B/.../S79-B collision guards): the title-layout card rides
  // .tly-* only
  for (const ns of ['.sc-', '.csc-', '.lut-', '.cm-', '.ag-', '.lk-', '.gg-', '.kt-', '.tt-', '.cs-', '.tl-']) {
    assert.ok(!stripped.includes(ns), `the S80-B block must not use the ${ns}* namespace`);
  }
  // token guard: no hardcoded hex
  const hardcoded = [];
  for (const m of stripped.matchAll(/(?:color|background|border-color):\s*([^;]+);/g)) {
    if (m[1].includes('#')) hardcoded.push(m[1].trim());
  }
  assert.deepEqual(hardcoded, [], 'S80-B color declarations must ride tokens');
  // motion stance: no transitions/animations/keyframes (the S43/S67 stance -
  // the card's motion lives in the layout preview canvas + the safe-zone
  // overlay, never in CSS)
  assert.ok(!/transition\s*:/.test(stripped), 'S80-B CSS must not introduce transitions');
  assert.ok(!/animation\s*:/.test(stripped), 'S80-B CSS must not introduce animations');
  assert.ok(!/@keyframes/.test(stripped), 'S80-B CSS must not introduce keyframes');
});

// =====================================================================
// Sprint 81B (task-139) - Text Effects GUI: the ✦ Studio card in the text
// cluster (directly under 📐 Title layout), the four effect slots (shadow /
// gradient fill / stroke / background shape) writing through
// normalizeTextEffects as the SINGLE path in ONE undo step on the additive
// clip.title.effects carrier key (the S77-B title.kinetic / S80-B
// title.layout precedent, re-proved empirically against validate.js), the
// honest DOM preview (labeled CSS approximations - the main canvas stays
// untouched), the kinetic caveat + the ?dev=1 hooks, on the S81-A engine
// (texteffects.js - READ-ONLY). Same hermetic static-assert pattern as the
// S69-B/.../S80-B blocks above.
// =====================================================================

test('S81-B: the text-effects card ships with the documented ids + boot wiring', () => {
  // the card rides the Studio panel's text cluster AFTER the 📐 card (the
  // documented text cluster: ✨ animation -> 🔤 templates -> 📐 layout ->
  // ✦ effects; the S69-B/.../S80-B card precedent)
  assert.match(html, /<div class="card" id="txe-card">/);
  const tlyIdx = html.indexOf('id="tly-card"');
  const txeIdx = html.indexOf('id="txe-card"');
  assert.ok(tlyIdx > 0 && txeIdx > tlyIdx, 'the ✦ text-effects card must ride under the 📐 title-layout card');
  // the fixed containers live in the markup (direct element refs, no dynamic
  // ids; the S80-B tly precedent)
  for (const id of ['txe-clip-name', 'txe-empty', 'txe-kinetic-note', 'txe-controls',
    'txe-sh-on', 'txe-sh-x', 'txe-sh-y', 'txe-sh-color', 'txe-sh-opacity',
    'txe-gr-on', 'txe-gr-from', 'txe-gr-to', 'txe-gr-angle',
    'txe-st-on', 'txe-st-width', 'txe-st-color', 'txe-st-opacity',
    'txe-bg-on', 'txe-bg-color', 'txe-bg-opacity', 'txe-bg-radius',
    'txe-stage', 'txe-bg', 'txe-sample', 'txe-warn', 'txe-status']) {
    assert.ok(htmlIds.has(id), `#${id} must exist in index.html`);
  }
  // the status + warn lines carry aria-live="polite" (the S59-B/S67 announce
  // contract); the preview stage repaints per model change and deliberately
  // carries NO aria-live (the S77-B scope-canvas stance)
  assert.match(html, /<div id="txe-warn" class="txe-warn hidden" aria-live="polite"><\/div>/);
  assert.match(html, /<div id="txe-status" class="txe-status" aria-live="polite"><\/div>/);
  assert.ok(!/id="txe-stage"[^>]*aria-live/.test(html), 'the preview stage repaints per change - no aria-live');
  // the preview stage is role=img (the S69-B scope-canvas stance)
  assert.match(html, /<div id="txe-stage" class="txe-stage" role="img"/);
  // the S81-A engine is imported (named imports - the texteffects.js surface)
  assert.match(appJs, /import \{\s*\n\s*TEXT_EFFECT_IDS, TEXT_EFFECT_DEFAULTS, normalizeTextEffects\s*\n\} from '\.\/texteffects\.js';/);
  // boot wiring: wireTextEffectsCard() rides AFTER wireTitleLayoutCard()
  // (the card order follows) and the card paints at boot
  assert.match(appJs, /function wireTextEffectsCard\(\) \{/);
  const tlyWire = appJs.indexOf('wireTitleLayoutCard(); // Sprint 80B');
  const txeWire = appJs.indexOf('wireTextEffectsCard(); // Sprint 81B');
  assert.ok(tlyWire > 0 && txeWire > tlyWire, 'boot wires wireTextEffectsCard() after wireTitleLayoutCard()');
  assert.match(appJs, /renderTxeAll\(\); \/\/ Sprint 81B: the text-effects card's target/);
});

test('S81-B: the section rides above the S80B marker and carries exactly one setClipProp call site', () => {
  // the golden-pin constraint (documented in the section header): the S80-B
  // "exactly one" census slices the S80B marker -> S78B marker band, so a
  // one-site section may NOT ride below the S80B marker - it rides ABOVE the
  // S80B marker and THIS slice pin stands in its place: the S81B marker ->
  // the S80B marker, exactly one setClipProp call site. Every decorated
  // marker string must occur exactly once (the census pins key off indexOf).
  const s81Marker = '// ---------- Sprint 81B (task-139): Text Effects GUI ----------';
  const s80Marker = '// ---------- Sprint 80B (task-138): Title Layout & Positioning GUI ----------';
  const s81Count = appJs.split(s81Marker).length - 1;
  const s80Count = appJs.split(s80Marker).length - 1;
  assert.equal(s81Count, 1, 'the S81B marker must occur exactly once');
  assert.equal(s80Count, 1, 'the S80B marker must occur exactly once');
  const s81Start = appJs.indexOf(s81Marker);
  const s80Start = appJs.indexOf(s80Marker, s81Start);
  assert.ok(s81Start > 0 && s80Start > s81Start, 'the S81B section must exist and ride ABOVE the S80B section');
  const s78Start = appJs.indexOf('// ---------- Sprint 78B (task-136): Text Templates / Lower Thirds Browser GUI ----------', s80Start);
  assert.ok(s78Start > s80Start, 'the S80B -> S78B band still stands below (the S80-B pin)');
  const sectionCode = appJs
    .slice(s81Start, s80Start)
    .split('\n')
    .filter((l) => !l.trimStart().startsWith('//'))
    .join('\n');
  const clipWrites = sectionCode.match(/setClipProp\(/g) || [];
  assert.equal(clipWrites.length, 1, 'the text-effects section carries exactly one setClipProp call site (the effects write)');
  // the write rides the store's setClipProp history + change emit (the card
  // never pushes history or emits directly - ONE gesture = ONE undo entry)
  const pushes = sectionCode.match(/pushHistory\(\)/g) || [];
  assert.equal(pushes.length, 0, 'the section never pushes history directly (setClipProp owns the undo step)');
  const emits = sectionCode.match(/emit\('change'\)/g) || [];
  assert.equal(emits.length, 0, 'the section never emits change directly (setClipProp owns the change emit)');
  // the section header documents the placement stance (the S72-B/.../S80-B precedent)
  assert.match(appJs.slice(s81Start, s80Start), /PLACEMENT: this section rides ABOVE the S80B section marker on purpose/);
  // the golden bands stand untouched from THIS section's side: the S80B ->
  // S78B band (the S80-B "exactly one" census) gains no setClipProp lines
  // from it (the S81B section rides ABOVE the S80B marker)
  const bandCode = appJs
    .slice(s80Start, s78Start)
    .split('\n')
    .filter((l) => !l.trimStart().startsWith('//'))
    .join('\n');
  assert.equal((bandCode.match(/setClipProp\(/g) || []).length, 1, 'the S80B -> S78B band census stands (the S80-B pin)');
});

test('S81-B: every effects write rides normalizeTextEffects in ONE undo step (the single write path)', () => {
  // the activation gate (the tly-card judgment call, mirrored): a clip
  // "has a title" when its title is ON - the card never creates one
  assert.match(appJs, /function txeHasTitle\(clip\) \{\s*\n\s*return !!\(clip && clip\.title && typeof clip\.title === 'object' && !Array\.isArray\(clip\.title\) && clip\.title\.on === true\);\s*\n\}/);
  // the guard shape: no clip / no active title -> the write refuses (toast,
  // no history step)
  assert.match(appJs, /if \(!clip \|\| !txeHasTitle\(clip\)\) \{ toast\(t\('txe\.write\.noclip'\), 'warn'\); return null; \}/);
  // THE ENGINE QUIRK the write path honors (S81-A pinned, do not
  // re-litigate): an off slot persists as the boolean `false` - an object
  // slot is always ON, so the normalized off shape would flip back on
  assert.match(appJs, /out\[id\] = rec && rec\.on \? \{ \.\.\.rec \} : false;/);
  // the merge shape: slot patch OVER the current serialized model -> the
  // engine's normalizer (warnings surfaced, never swallowed) -> the ONE
  // setClipProp site commits the serialized model (the store pushes the
  // history + emits 'change': ONE gesture = ONE undo entry)
  assert.match(appJs, /const merged = \{ \.\.\.txeSerialize\(cur\), \.\.\.p \};/);
  assert.match(appJs, /const model = normalizeTextEffects\(\{ effects: merged \}, warnings\); \/\/ the engine is the authority/);
  assert.match(appJs, /setClipProp\(clip\.id, 'title', \{ effects: txeSerialize\(model\) \}\); \/\/ the ONE setClipProp site/);
  // the warnings channel: inline warn row + toast (never silent - the
  // tlySurfaceWarnings house shape)
  assert.match(appJs, /toast\(t\('txe\.repair\.warn', \{ message: warnings\[0\] \}\), 'warn', 6000\);/);
  assert.match(appJs, /t\('txe\.warnline', \{ message: warnings\[0\] \}\) \+ ' \(\+' \+/);
  // every knob control rides 'change' (never 'input': one gesture = one
  // undo entry - the S30-B sub-color / S79-B cs / S80-B tly precedent)
  const s81Start = appJs.indexOf('// ---------- Sprint 81B (task-139): Text Effects GUI ----------');
  const s80Start = appJs.indexOf('// ---------- Sprint 80B (task-138): Title Layout & Positioning GUI ----------', s81Start);
  const sectionCode = appJs.slice(s81Start, s80Start);
  assert.equal((sectionCode.match(/addEventListener\('input'/g) || []).length, 0, "the section must not ride 'input' (one gesture = one undo entry)");
  assert.match(appJs, /toggle\('txe-sh-on', 'shadow'\);\s*\n\s*toggle\('txe-gr-on', 'gradient'\);\s*\n\s*toggle\('txe-st-on', 'stroke'\);\s*\n\s*toggle\('txe-bg-on', 'background'\);/);
  // the empty state: no clip / title off hides the controls (the house
  // tt-empty precedent - the card never creates a title implicitly)
  assert.match(appJs, /if \(controls\) controls\.classList\.toggle\('hidden', !active\);/);
});

test('S81-B: title.effects rides validate.js untouched (byte-stable round-trip)', async () => {
  // THE EMPIRICAL PROOF (the task's carrier-key gate, run against the real
  // modules): validate.js whitelists the KNOWN title keys and errors on
  // unknown VALUES of them, but passes UNKNOWN TOP-LEVEL KEYS inside title
  // through untouched (the S77-B title.kinetic / S80-B title.layout
  // precedent - re-proved for `effects` this sprint).
  const V = await import('../renderer/js/validate.js');
  const TE = await import('../renderer/js/texteffects.js');
  // the persisted shape the card writes (canonical: ON slots as full
  // objects, OFF slots as the boolean false - the engine quirk)
  const MODEL = TE.normalizeTextEffects({
    effects: {
      shadow: { on: true, x: 6, y: 6, color: '#000000', opacity: 0.6 },
      gradient: false,
      stroke: { on: true, width: 3, color: '#FFD400', opacity: 0.8 },
      background: false
    }
  }, []);
  const PERSISTED = {};
  for (const id of TE.TEXT_EFFECT_IDS) PERSISTED[id] = MODEL[id].on ? { ...MODEL[id] } : false;
  const project = {
    name: 's81b-probe', width: 1920, height: 1080, fps: 30, preset: 'youtube',
    media: [{ id: 'm1', path: 'C:\\probe\\a.mp4', name: 'a.mp4', kind: 'video', duration: 5 }],
    tracks: [{
      id: 't1', kind: 'video', visible: true, clips: [{
        id: 'c1', mediaId: 'm1', start: 0, duration: 3, inPoint: 0, speed: 1,
        volume: 1, opacity: 1, muted: false, fit: 'contain',
        transform: { x: 0, y: 0, scale: 1, rotation: 0 },
        fadeIn: 0, fadeOut: 0, transition: null,
        title: {
          on: true, text: 'Hello world', x: 960, y: 540, size: 64, color: '#ffffff',
          animation: 'fade', bg: false, bgColor: '#FF8FC7', bgOpacity: 0.9,
          uppercase: false, font: 'rounded',
          kinetic: 'slideleft',   // the S77-B carrier rides alongside
          layout: { hAlign: 'center', vAlign: 'middle', margin: { top: 48, right: 48, bottom: 48, left: 48 }, safeZone: 'none', lineHeight: 1.2, letterSpacing: 0, wordSpacing: 0, maxCharsPerLine: 0 }, // the S80-B carrier rides alongside
          effects: PERSISTED      // the S81-B candidate key
        }
      }]
    }],
    subtitles: [],
    subtitleStyle: { size: 48, bottom: 60, color: '#ffffff', highlightColor: '#FF5C93', outlineColor: '#000000', outline: true, outlineWidth: 2, bg: false, bgColor: '#FF8FC7', bgOpacity: 0.9, bold: false, italic: false, uppercase: false, font: 'rounded', fontFamily: '' }
  };
  // pass 1: the carrier passes through untouched, zero carrier warnings
  const p1 = V.normalizeProject(structuredClone(project));
  const w1 = Array.isArray(p1.warnings) ? p1.warnings : [];
  assert.deepEqual(p1.tracks[0].clips[0].title.effects, PERSISTED, 'normalizeProject carries title.effects through untouched');
  assert.equal(p1.tracks[0].clips[0].title.kinetic, 'slideleft', 'the kinetic carrier rides alongside');
  assert.equal(w1.filter((w) => /effects|kinetic|layout/i.test(w)).length, 0, 'zero effects/kinetic/layout warnings');
  // pass 2: the JSON round-trip is byte-stable (save/autosave/history)
  const j1 = JSON.stringify(p1);
  const p2 = V.normalizeProject(JSON.parse(j1));
  assert.equal(JSON.stringify(p2), j1, 'byte-stable round-trip');
  assert.deepEqual(p2.tracks[0].clips[0].title.effects, PERSISTED, 'effects survive the round-trip');
  // validateProject: clean (no error about the carrier/effects keys)
  const v = V.validateProject(JSON.parse(j1));
  assert.equal(v.valid, true, 'validateProject clean: ' + JSON.stringify({ errors: v.errors }).slice(0, 300));
  // absent stays absent: a project WITHOUT the key never grows one
  const noKey = structuredClone(project);
  delete noKey.tracks[0].clips[0].title.effects;
  const p3 = V.normalizeProject(noKey);
  assert.equal('effects' in p3.tracks[0].clips[0].title, false, 'absent stays absent');
  // the write path's merge shape: a second gesture switches the patched slot
  // off and keeps the untouched slots (the card's merge-over-current contract)
  const merged = { ...PERSISTED, ...{ shadow: false } };
  const M2 = TE.normalizeTextEffects({ effects: merged }, []);
  assert.equal(M2.shadow.on, false, 'the merge switches the patched slot off');
  assert.equal(M2.stroke.on, true, 'the merge keeps the untouched slots');
  // the canonical shape round-trips the persisted model with zero warnings
  // (the round-trip rides PERSISTED - the serialized shape - NOT the
  // normalized model: the model's off slots are { on: false, ... } objects,
  // which the engine quirk reads as ON; the serialized false slots are the
  // round-trip-safe form)
  const warns = [];
  const M3 = TE.normalizeTextEffects({ effects: PERSISTED }, warns);
  assert.equal(warns.length, 0, 'the canonical shape normalizes with zero warnings');
  const M4 = TE.normalizeTextEffects({ effects: JSON.parse(JSON.stringify(PERSISTED)) }, []);
  assert.equal(JSON.stringify(M4), JSON.stringify(M3), 'normalizeTextEffects round-trip byte-stable');
  // THE ENGINE QUIRK, pinned here as the card honors it: an object slot is
  // always ON - { on: false, ... } would flip back on, so the off shape is
  // the boolean false
  const QUIRK = TE.normalizeTextEffects({ effects: { shadow: { on: false, x: 9 } } }, []);
  assert.equal(QUIRK.shadow.on, true, 'the S81-A quirk: an object slot is always ON');
  const OFF = TE.normalizeTextEffects({ effects: { shadow: false } }, []);
  assert.equal(OFF.shadow.on, false, 'the boolean false is the off shape');
  // junk degrades to off WITH a warning (the task's junk directive)
  const junkWarns = [];
  const JUNK = TE.normalizeTextEffects({ effects: { shadow: 42 } }, junkWarns);
  assert.equal(JUNK.shadow.on, false, 'a junk slot degrades to off');
  assert.ok(junkWarns.some((w) => /shadow/.test(w)), 'a junk slot degrades WITH a warning');
});

test('S81-B: the DOM preview rides the honest CSS approximations (the main canvas stays untouched)', () => {
  // the gradient stand-in: background-clip:text (the export path is the
  // gradients+alphamerge+overlay composite - the preview never claims
  // pixel-parity). The CSS gradient angle runs +90 from the engine's
  // (0 = left->right / 90 = top->bottom).
  assert.match(appJs, /sample\.style\.backgroundImage = `linear-gradient\(\$\{\(gr\.angle \+ 90\) % 360\}deg, \$\{gr\.from\}, \$\{gr\.to\}\)`;/);
  assert.match(appJs, /sample\.style\.webkitBackgroundClip = 'text';/);
  // the shadow: the hard-offset copy (no blur - the drawtext truth)
  assert.match(appJs, /`\$\{sh\.x\}px \$\{sh\.y\}px 0 \$\{txeCssColor\(sh\.color, sh\.opacity\)\}`/);
  // the stroke: the -webkit-text-stroke outline stand-in
  assert.match(appJs, /sample\.style\.webkitTextStroke = st\.on && st\.width > 0 \? `\$\{st\.width\}px \$\{txeCssColor\(st\.color, st\.opacity\)\}` : '';/);
  // the rounded background: the CSS radius stand-in + the exporter's pad
  // formula (max(4, round(size*0.35)))
  assert.match(appJs, /const pad = Math\.max\(4, Math\.round\(fs \* 0\.35\)\);/);
  assert.match(appJs, /bg\.style\.borderRadius = `\$\{Math\.max\(0, Math\.round\(bgm\.radius\)\)\}px`;/);
  // the preview paints inside renderTxeAll (no canvas rAF loop - the ✨/📐
  // loop lifecycle is a canvas concern) and the section never touches the
  // preview/exporter modules
  const s81Start = appJs.indexOf('// ---------- Sprint 81B (task-139): Text Effects GUI ----------');
  const s80Start = appJs.indexOf('// ---------- Sprint 80B (task-138): Title Layout & Positioning GUI ----------', s81Start);
  const sectionCode = appJs.slice(s81Start, s80Start).split('\n').filter((l) => !l.trimStart().startsWith('//')).join('\n');
  assert.equal((sectionCode.match(/requestAnimationFrame/g) || []).length, 0, 'the DOM preview needs no canvas loop');
  assert.equal((sectionCode.match(/from '\.\/(exporter|preview)\.js'/g) || []).length, 0, 'the section never imports the exporter/preview modules');
  // the kinetic caveat rides the live selection (the exporter's gate, mirrored)
  assert.match(appJs, /const TXE_KINETIC_NEW_IDS = new Set\(\s*\n\s*KINETIC_ANIMATIONS\.filter\(a => !KINETIC_LEGACY_IDS\.includes\(a\.id\)\)\.map\(a => a\.id\)\s*\n\);/);
  assert.match(appJs, /el\.classList\.toggle\('hidden', !\(kin && TXE_KINETIC_NEW_IDS\.has\(kin\)\)\);/);
});

test('S81-B: the i18n family resolves in both catalogs with natural zh-CN', () => {
  const keys = [
    'txe.title', 'txe.hint', 'txe.target.label', 'txe.empty', 'txe.kinetic.note',
    'txe.shadow.head', 'txe.shadow.on', 'txe.shadow.on.title',
    'txe.shadow.x', 'txe.shadow.x.title', 'txe.shadow.y', 'txe.shadow.y.title',
    'txe.shadow.color', 'txe.shadow.color.title', 'txe.shadow.opacity', 'txe.shadow.opacity.title',
    'txe.gradient.head', 'txe.gradient.on', 'txe.gradient.on.title',
    'txe.gradient.from', 'txe.gradient.from.title', 'txe.gradient.to', 'txe.gradient.to.title',
    'txe.gradient.angle', 'txe.gradient.angle.title',
    'txe.stroke.head', 'txe.stroke.on', 'txe.stroke.on.title',
    'txe.stroke.width', 'txe.stroke.width.title', 'txe.stroke.color', 'txe.stroke.color.title',
    'txe.stroke.opacity', 'txe.stroke.opacity.title',
    'txe.background.head', 'txe.background.on', 'txe.background.on.title',
    'txe.background.color', 'txe.background.color.title', 'txe.background.opacity', 'txe.background.opacity.title',
    'txe.background.radius', 'txe.background.radius.title',
    'txe.preview.head', 'txe.preview.aria', 'txe.preview.note', 'txe.preview.sample',
    'txe.state.on', 'txe.state.off',
    'txe.warnline', 'txe.repair.warn', 'txe.write.noclip',
    'txe.status.noclip', 'txe.status.notitle', 'txe.status.ready',
    'help.row.texteffects', 'help.row.texteffects.keys'
  ];
  const zh = I18N.CATALOGS['zh-CN'];
  const en = I18N.CATALOGS.en;
  for (const k of keys) {
    assert.equal(typeof en[k], 'string', `en.${k} must exist`);
    assert.equal(typeof zh[k], 'string', `zh-CN.${k} must exist`);
  }
  // every literal t('...') key inside the S81B section resolves in BOTH
  // catalogs (the section-scoped extraction)
  const s81Start = appJs.indexOf('// ---------- Sprint 81B (task-139): Text Effects GUI ----------');
  const s80Start = appJs.indexOf('// ---------- Sprint 80B (task-138): Title Layout & Positioning GUI ----------', s81Start);
  const section = appJs.slice(s81Start, s80Start);
  const sectionKeys = new Set([...section.matchAll(/\bt\(\s*'([^']+)'/g)].map((m) => m[1]));
  for (const k of sectionKeys) {
    assert.equal(typeof en[k], 'string', `en.${k} must exist (section t() key)`);
    assert.equal(typeof zh[k], 'string', `zh-CN.${k} must exist (section t() key)`);
  }
  assert.ok(sectionKeys.size >= 8, `expected a substantial section key set, got ${sectionKeys.size}`);
  // the interpolation params ride BOTH catalogs
  const paramKeys = {
    'txe.warnline': ['{message}'],
    'txe.repair.warn': ['{message}'],
    'txe.status.ready': ['{clip}', '{shadow}', '{stroke}', '{gradient}', '{background}']
  };
  for (const [k, params] of Object.entries(paramKeys)) {
    for (const cat of [en, zh]) {
      for (const p of params) {
        assert.ok(cat[k].includes(p), `${k} must carry ${p} in every catalog`);
      }
    }
  }
  // the house zh stance: no ASCII straight quotes, no internal sprint tokens
  const SQ = String.fromCharCode(34);
  const tokenRe = /\bS\d{1,2}[A-C]?\b/;
  for (const k of keys) {
    assert.ok(!zh[k].includes(SQ), `zh.${k} must not carry ASCII straight quotes`);
    assert.ok(!tokenRe.test(zh[k]), `zh.${k} must not carry internal sprint tokens`);
  }
  assert.equal(en['txe.title'], '✦ Text effects');
  assert.equal(zh['txe.title'], '✦ 文字特效');
  assert.equal(zh['txe.state.on'], '开');
  assert.equal(zh['help.row.texteffects.keys'], '工作室面板 → ✦ 文字特效');
  assert.notEqual(zh['txe.hint'], en['txe.hint']); // natural Chinese, not a copy
  // the help rows ride the house fragment style (no terminal punctuation)
  assert.ok(!en['help.row.texteffects'].endsWith('.'), 'en.help.row.texteffects must ride the house fragment style');
  assert.ok(!zh['help.row.texteffects'].endsWith('。'), 'zh.help.row.texteffects must ride the house fragment style');
  // THE GRADIENT-HONESTY GATE (the task's): both catalogs carry the
  // approximation stance - the CSS stand-in + the composite export path +
  // the no-pixel-parity denial
  for (const cat of [en, zh]) {
    assert.ok(cat['txe.preview.note'].includes('background-clip'), 'the preview note must name the gradient stand-in');
    assert.ok(cat['txe.preview.note'].includes('alphamerge'), 'the preview note must name the export composite path');
  }
  assert.ok(en['txe.preview.note'].includes('not a pixel mirror'), 'en honesty denial');
  assert.ok(zh['txe.preview.note'].includes('并非像素级镜像'), 'zh honesty denial');
  // the coverage bar stands (the keys were added to BOTH catalogs, none dropped)
  assert.equal(I18N.coverageReport().pct, 100);
});

test('S81-B: the help row + the ?dev=1 hooks ship (ingestLoudnessMeasure stays last)', () => {
  // the help row rides the creator group (the openHelp pattern)
  assert.match(appJs, /\[t\('help\.row\.texteffects'\), t\('help\.row\.texteffects\.keys'\)\],/);
  // the dev hooks expose the session + the effects write entry point for
  // automation parity (the S81-A engine stays a pure import; the card state
  // is the GUI's)
  assert.match(appJs, /getEffectsSession: \(\) => \(\{/);
  assert.match(appJs, /active: txeHasTitle\(selectedClip\(\)\),/);
  assert.match(appJs, /persisted: !!\(selectedClip\(\) && selectedClip\(\)\.title &&/);
  assert.match(appJs, /effects: txeCurrentEffects\(\),/);
  assert.match(appJs, /ids: TEXT_EFFECT_IDS\.slice\(\),/);
  assert.match(appJs, /txeSetEffectsNow: \(patch\) => \{/);
  // the S81B hooks ride ABOVE ingestLoudnessMeasure (the S62-B/S71-B way -
  // its last-key pin stands)
  const m = appJs.match(/txeSetEffectsNow[\s\S]{0,400}?ingestLoudnessMeasure\s*\n\s+\};/);
  assert.ok(m, 'the S81B hooks ride above ingestLoudnessMeasure (its last-key pin stands)');
  assert.match(appJs, /ingestLoudnessMeasure\s*\n\s+\};/);
});

test('S81-B: the text-effects CSS block is token-riding, motion-free and collision-free', () => {
  const css = read('renderer/css/style.css');
  const start = css.indexOf('/* ===== Sprint 81B (task-139): Text Effects GUI =====');
  assert.ok(start > 0, 'the S81-B CSS block must be appended');
  const stripped = css.slice(start).replace(/\/\*[\s\S]*?\*\//g, ''); // comments out
  // the .sc-/.csc-/.lut-/.cm-/.ag-/.lk-/.gg-/.kt-/.tt-/.cs-/.tl-/.tly-*
  // namespaces belong to the scene-cut rows + the earlier cards + the
  // timeline toolbar (the S47/S69-B/.../S80-B collision guards): the
  // text-effects card rides .txe-* only (the .te-*/.txe-* census was zero
  // before this block)
  for (const ns of ['.sc-', '.csc-', '.lut-', '.cm-', '.ag-', '.lk-', '.gg-', '.kt-', '.tt-', '.cs-', '.tl-', '.tly-']) {
    assert.ok(!stripped.includes(ns), `the S81-B block must not use the ${ns}* namespace`);
  }
  // token guard: no hardcoded hex
  const hardcoded = [];
  for (const m of stripped.matchAll(/(?:color|background|border-color):\s*([^;]+);/g)) {
    if (m[1].includes('#')) hardcoded.push(m[1].trim());
  }
  assert.deepEqual(hardcoded, [], 'S81-B color declarations must ride tokens');
  // motion stance: no transitions/animations/keyframes (the S43/S67 stance -
  // the card's motion lives in the DOM preview's inline style repaints,
  // never in CSS)
  assert.ok(!/transition\s*:/.test(stripped), 'S81-B CSS must not introduce transitions');
  assert.ok(!/animation\s*:/.test(stripped), 'S81-B CSS must not introduce animations');
  assert.ok(!/@keyframes/.test(stripped), 'S81-B CSS must not introduce keyframes');
});

// =====================================================================
// Sprint 82B (task-140) - Text Presets Browser GUI: the 🎴 Studio card in
// the text cluster - the phase-10 text wave's FINAL GUI on the S82-A
// engine (renderer/js/textpresets.js, commit 2189040, READ-ONLY): the
// family-grouped built-in browser + the custom library + the WYSIWYG
// composed-patch preview + the ONE-undo-step group apply whose surfaces
// decide clip vs cue targets. Same hermetic static-assert + node-probe
// pattern as the S77-B/.../S81-B blocks above.
// =====================================================================

test('S82-B: the section rides above the S81B marker and carries exactly one setClipProp call site', () => {
  // the golden-pin constraint (documented in the section header): the S81-B
  // "exactly one" census slices the S81B marker -> S80B marker band, so a
  // one-site section may NOT ride below the S81B marker - it rides ABOVE the
  // S81B marker and THIS slice pin stands in its place: the S82B marker ->
  // the S81B marker, exactly one setClipProp call site. Every decorated
  // marker string must occur exactly once (the census pins key off indexOf).
  const s82Marker = '// ---------- Sprint 82B (task-140): Text Presets Browser GUI ----------';
  const s81Marker = '// ---------- Sprint 81B (task-139): Text Effects GUI ----------';
  const s80Marker = '// ---------- Sprint 80B (task-138): Title Layout & Positioning GUI ----------';
  const s82Count = appJs.split(s82Marker).length - 1;
  const s81Count = appJs.split(s81Marker).length - 1;
  const s80Count = appJs.split(s80Marker).length - 1;
  assert.equal(s82Count, 1, 'the S82B marker must occur exactly once');
  assert.equal(s81Count, 1, 'the S81B marker must occur exactly once');
  assert.equal(s80Count, 1, 'the S80B marker must occur exactly once');
  const s82Start = appJs.indexOf(s82Marker);
  const s81Start = appJs.indexOf(s81Marker, s82Start);
  assert.ok(s82Start > 0 && s81Start > s82Start, 'the S82B section must exist and ride ABOVE the S81B section');
  const sectionCode = appJs
    .slice(s82Start, s81Start)
    .split('\n')
    .filter((l) => !l.trimStart().startsWith('//'))
    .join('\n');
  const clipWrites = sectionCode.match(/setClipProp\(/g) || [];
  assert.equal(clipWrites.length, 1, 'the text-presets section carries exactly one setClipProp call site (the batch title write)');
  // the ONE undo step rides the house BULK pattern (the S74-B gg-card
  // precedent - unlike the single-clip cards, this section owns its history
  // step): pushHistory() ONCE + the per-clip commit=false write + ONE
  // emit('change') - exactly one of each in the section's code
  const pushes = sectionCode.match(/pushHistory\(\)/g) || [];
  assert.equal(pushes.length, 1, 'the bulk apply pushes history exactly once (the pre-pass snapshot)');
  const emits = sectionCode.match(/emit\('change'\)/g) || [];
  assert.equal(emits.length, 1, 'the bulk apply emits change exactly once (the repaint)');
  // the per-clip write rides commit=false (the store still sanitises per
  // clip; the ONE pushHistory above owns the undo step - the gg-card shape)
  assert.match(appJs, /setClipProp\(clip\.id, 'title', composed, false\);/);
  // the section header documents the placement stance (the S72-B/.../S81-B precedent)
  assert.match(appJs.slice(s82Start, s81Start), /PLACEMENT: this section rides ABOVE the S81B section marker on purpose/);
  // the golden bands stand untouched from THIS section's side: the S81B ->
  // S80B band (the S81-B "exactly one" census) gains no setClipProp lines
  // from it (the S82B section rides ABOVE the S81B marker)
  const s80Start = appJs.indexOf(s80Marker, s81Start);
  const bandCode = appJs
    .slice(s81Start, s80Start)
    .split('\n')
    .filter((l) => !l.trimStart().startsWith('//'))
    .join('\n');
  assert.equal((bandCode.match(/setClipProp\(/g) || []).length, 1, 'the S81B -> S80B band census stands (the S81-B pin)');
  // the S41 import adjacency stands: the cuesToVttProfiled -> profileById
  // pair inside the S30-B import block is untouched (the new engine imports
  // ride SEPARATE statements - the isCjkChar precedent)
  assert.match(appJs, /cuesToVttProfiled,\s*\n\s*profileById/, 'the S41 adjacency pin stands');
  assert.match(appJs, /\} from '\.\/textpresets\.js';/, 'the S82-A engine rides a separate named import');
  assert.match(appJs, /import \{ layoutToSubtitlePosition \} from '\.\/textlayout\.js';/, 'the caption-position composition rides a separate statement (the textlayout block stays byte-identical)');
});

test('S82-B: the card ships in the Studio text cluster with the documented ids + boot wiring', () => {
  // the card rides the Studio panel's text cluster, LAST of the five (the
  // 🎴 card directly under the ✦ txe-card, before the S62B ducking comment)
  const txeAt = html.indexOf('id="txe-card"');
  const tpAt = html.indexOf('id="tp-card"');
  const s62At = html.indexOf('<!-- Sprint 62B (task-110)');
  assert.ok(txeAt > 0 && tpAt > txeAt && s62At > tpAt, 'the 🎴 card rides after the ✦ card in the Studio text cluster');
  // the documented element ids all exist in index.html
  for (const id of ['tp-card', 'tp-group', 'tp-track', 'tp-group-count', 'tp-filter', 'tp-list', 'tp-empty', 'tp-state', 'tp-preview-body', 'tp-kinetic-note', 'tp-cue-note', 'tp-entry-name', 'tp-save', 'tp-apply', 'tp-warn', 'tp-status']) {
    assert.ok(htmlIds.has(id), `#${id} must exist in index.html`);
  }
  // the card head + hint carry data-i18n (static markup extraction)
  assert.match(html, /<div class="card-head" data-i18n="tp\.title">🎴 Text presets<\/div>/);
  assert.match(html, /class="beats-info" data-i18n="tp\.hint"/);
  // the browser list carries list semantics + the status/warn lines are
  // polite live regions (the S19-B house contract)
  assert.match(html, /<div id="tp-list" class="tp-list" role="list"/);
  assert.match(html, /<div id="tp-status" class="tp-status" aria-live="polite"><\/div>/);
  assert.match(html, /<div id="tp-warn" class="tp-warn hidden" aria-live="polite"><\/div>/);
  // the browser rows are keyboard-operable (the S75 a11y round-6 precedent:
  // click-to-select, Tab-discoverable, Enter/Space-operable, focus handed back)
  assert.match(appJs, /row\.tabIndex = 0;/);
  assert.match(appJs, /row\.setAttribute\('role', 'listitem'\); \/\/ #tp-list is role="list"/);
  assert.match(appJs, /if \(e\.key === 'Enter' \|\| e\.key === ' '\) \{\s*\n\s*e\.preventDefault\(\); e\.stopPropagation\(\);\s*\n\s*tpSelectRow\(r\);/);
  assert.match(appJs, /const again = \[\.\.\.host\.children\]\.find\(\(el\) => el\.dataset && el\.dataset\.tp === key\);/);
  // boot wiring: the library restores BEFORE the first render (the 🔤
  // text-templates precedent), the card wires after the ✦ card, the first
  // paint rides renderTpAll
  assert.match(appJs, /try \{ await loadTextPresetLibrary\(\); \} catch \(e\) \{ \/\* library restore must never block boot \*\/ \}/);
  // the BOOT call sites (comment-anchored - the sections' own internal calls
  // ride earlier in file order): wire after + paint after the ✦ card
  assert.ok(appJs.indexOf('wireTextPresetsCard(); // Sprint 82B') > appJs.indexOf('wireTextEffectsCard(); // Sprint 81B'), 'boot wires the 🎴 card after the ✦ card');
  assert.ok(appJs.indexOf('renderTpAll(); // Sprint 82B') > appJs.indexOf('renderTxeAll(); // Sprint 81B'), 'boot paints the 🎴 card after the ✦ card');
  // the library file + IPC ride the EXISTING userData pair (no new IPC -
  // the 🔤/🎭/🎨 library precedent)
  assert.match(appJs, /tpLibPath = ud \+ '\\\\text-presets\.json';/);
  assert.match(appJs, /window\.api\.readProject\(await getPresetsLibraryPath\(\)\)/);
  assert.match(appJs, /window\.api\.writeProject\(await getPresetsLibraryPath\(\), json\)/);
});

test('S82-B: the library file shape round-trips through serialize/deserialize (the save shape)', async () => {
  // THE EMPIRICAL PROOF of the save shape (the task's library file-shape
  // probe): what tpSaveFromSelectionNow composes (title knobs + a kinetic
  // animation surface + the project style keys + the layout + the effects
  // carrier in the AUTHORING BARE form - off slots as the boolean false,
  // the txeSerialize lesson) is a fixed point of normalizeTextPreset, the
  // serialize/deserialize round-trip is byte-stable, and the envelope is
  // ALL-OR-NOTHING (a duplicate id or a corrupt file refuses everything).
  const TP = await import('../renderer/js/textpresets.js');
  const SAVE = {
    id: 's82b-save-probe', name: 'Probe Save',
    animation: 'scalebounce', // a kinetic-only carrier id (the save captures it)
    title: { x: 960, y: 540, size: 64, color: '#ffffff', animation: 'fade', bg: true, bgColor: '#FF5C93', bgOpacity: 0.9, uppercase: true, font: 'rounded' },
    subtitleStyle: { size: 48, bottom: 60, color: '#ffffff', highlightColor: '#FF5C93', outlineColor: '#000000', outline: true, outlineWidth: 2, bg: false, bgColor: '#FF8FC7', bgOpacity: 0.9, bold: false, italic: false, uppercase: false, font: 'rounded', fontFamily: '' },
    layout: { hAlign: 'center', vAlign: 'bottom', margin: { top: 48, right: 48, bottom: 90, left: 48 }, safeZone: 'none', lineHeight: 1.2, letterSpacing: 0, wordSpacing: 0, maxCharsPerLine: 0 },
    effects: { shadow: { on: true, x: 0, y: 4, color: '#000000', opacity: 0.45 }, gradient: false, stroke: false, background: false }
  };
  const warns = [];
  const norm = TP.normalizeTextPreset(SAVE, (m) => warns.push(m));
  assert.ok(norm !== null, 'the save shape normalizes');
  assert.deepEqual(warns, [], 'the save shape normalizes with zero warnings');
  // the kinetic-only animation surface rides the entry (the save's carrier capture)
  assert.equal(norm.animation.id, 'scalebounce');
  // normalizeTextPreset is a fixed point of the saved entry (byte-stable)
  const again = TP.normalizeTextPreset(JSON.parse(JSON.stringify(norm)), () => {});
  assert.equal(JSON.stringify(again), JSON.stringify(norm), 'normalizeTextPreset is a fixed point of the saved entry');
  // the effects bare form survives the round-trip (the txeSerialize lesson:
  // off slots persist as the boolean false - a stored FULL model would flip
  // its off slots back on on the next pass)
  assert.equal(norm.effects.gradient, false, 'an off slot persists as the boolean false');
  assert.equal(typeof norm.effects.shadow, 'object', 'an on slot persists as its object');
  // the serialize/deserialize round-trip is byte-stable + re-serialization identical
  const json = TP.serializeTextPresetLibrary([norm]);
  const back = TP.deserializeTextPresetLibrary(json);
  assert.equal(back.length, 1);
  assert.equal(JSON.stringify(back[0]), JSON.stringify(norm), 'the library round-trip is byte-stable');
  assert.equal(TP.serializeTextPresetLibrary(back), json, 're-serialization is byte-identical');
  // the envelope shape (the S78 envelope precedent)
  const doc = JSON.parse(json);
  assert.equal(doc.format, TP.TEXT_PRESET_LIBRARY_FORMAT);
  assert.equal(doc.version, TP.TEXT_PRESET_LIBRARY_VERSION);
  // ALL-OR-NOTHING: a duplicate id refuses the WHOLE library (the engine's contract)
  assert.throws(() => TP.serializeTextPresetLibrary([{ id: 'dup', name: 'A' }, { id: 'dup', name: 'B' }]), /duplicate/);
  // a corrupt/missing file refuses (the GUI degrades to built-ins-only WITH the surfaced warning)
  assert.throws(() => TP.deserializeTextPresetLibrary('not json at all'), /not valid JSON/);
  assert.throws(() => TP.deserializeTextPresetLibrary('{"format":"wrong","version":1,"presets":[]}'), /format/);
  // the built-in registry is junk-free by construction (every built-in is a
  // fixed point of its own normalizer - the S82-A engine contract)
  for (const p of TP.TEXT_PRESETS) {
    const w2 = [];
    const fixed = TP.normalizeTextPreset(p, (m) => w2.push(m));
    assert.deepEqual(w2, [], `built-in ${p.id} re-normalizes with zero warnings`);
    assert.equal(JSON.stringify(fixed), JSON.stringify(p), `built-in ${p.id} is a fixed point`);
  }
});

test('S82-B: the target split rides the preset surfaces (caption-only -> cues; both -> both)', async () => {
  const TP = await import('../renderer/js/textpresets.js');
  // THE SPLIT RULE (the section header's documented judgment call), pinned
  // as the GUI's source: title-side surfaces (title / animation / effects)
  // target clips; the subtitleStyle surface targets cues; a layout surface
  // rides titles WHEN the preset carries a title surface, caption position
  // otherwise (the engine's layoutToSubtitlePosition composition)
  assert.match(appJs, /const titleSide = hasTitle \|\| patches\.animation !== undefined \|\| patches\.effects !== undefined;/);
  assert.match(appJs, /const cueSide = patches\.subtitleStyle !== undefined \|\| \(patches\.layout !== undefined && !hasTitle\);/);
  // the family grouping (the browse heads) rides the SAME rule on the entry
  assert.match(appJs, /const titleSide = hasTitle \|\| entry\.animation !== undefined \|\| entry\.effects !== undefined;/);
  assert.match(appJs, /const cueSide = entry\.subtitleStyle !== undefined \|\| \(entry\.layout !== undefined && !hasTitle\);/);
  // every built-in splits exactly as documented (the engine's own patches)
  const expected = {
    socialCaption: [true, true], cinematicTitle: [true, false], lowerThirdBold: [true, false],
    quoteElegant: [true, true], neonPop: [true, false], typewriterIntro: [true, false],
    captionKaraoke: [false, true], cleanMinimal: [true, true]
  };
  const splitOf = (patches) => {
    const hasTitle = patches.title !== undefined;
    return [
      hasTitle || patches.animation !== undefined || patches.effects !== undefined,
      patches.subtitleStyle !== undefined || (patches.layout !== undefined && !hasTitle)
    ];
  };
  for (const [id, want] of Object.entries(expected)) {
    const got = splitOf(TP.presetToPatches(id));
    assert.deepEqual(got, want, `the ${id} split is titles=${want[0]} cues=${want[1]}`);
  }
  // the captionKaraoke shape the split keys off: subtitleStyle + layout, NO
  // title/animation/effects surface (the S82-A caption-ish preset)
  const karaoke = TP.presetToPatches('captionKaraoke');
  assert.equal(karaoke.title, undefined);
  assert.equal(karaoke.animation, undefined);
  assert.equal(karaoke.effects, undefined);
  assert.ok(karaoke.subtitleStyle && karaoke.layout);
  // THE S82-A GUIDANCE: apply forces on:true per clip it receives, so
  // caption-ish presets get CUE-ONLY targets - the GUI passes the sides per
  // the split (never a title-less preset's clips)
  assert.match(appJs, /if \(plan\.titleSide\) targets\.clips = plan\.clips;/);
  assert.match(appJs, /if \(plan\.cueSide\) targets\.cues = plan\.cues;/);
  const res = TP.applyTextPresetsToGroup('captionKaraoke', { cues: [{ start: 0, end: 2, text: 'x' }] });
  assert.equal(res.titleStates.length, 0, 'a cue-only target produces zero title states');
  assert.equal(res.cues.length, 1);
  assert.ok(res.cues[0].stylePatch !== null, 'the cue carries the preset subtitleStyle patch');
  // the no-title layout composition: layoutToSubtitlePosition turns the
  // captionKaraoke layout into the S79-A stylePatch vocabulary (bottom
  // center, 90 vertical) - the GUI rides it for cue-side layouts
  const TL = await import('../renderer/js/textlayout.js');
  const pos = TL.layoutToSubtitlePosition(karaoke.layout, { width: 1920, height: 1080 }, { warnings: [] });
  assert.equal(pos.alignment, 2);
  assert.equal(pos.margins.vertical, 90);
  assert.match(appJs, /layoutToSubtitlePosition\(patches\.layout, tpProjectFrame\(\), \{ warnings: \[\] \}\)\.stylePatch/);
  // the cue span follows the group's clips (SEQUENCE: every cue)
  assert.match(appJs, /if \(tpGroupMode === 'sequence'\) return all\.slice\(\);/);
  assert.match(appJs, /return all\.filter\(\(cue\) => cue\.start < span\.end && cue\.end > span\.start\);/);
});

test('S82-B: apply is ONE undo step (the house bulk pattern) + the kinetic mapping', async () => {
  const TP = await import('../renderer/js/textpresets.js');
  // the bulk discipline (the S74-B gg-card precedent): the engine call rides
  // ONE applyTextPresetsToGroup, then pushHistory() ONCE + the per-clip
  // commit=false write + ONE emit('change')
  assert.match(appJs, /result = applyTextPresetsToGroup\(tpSelected\.item\.id, targets, \{/);
  assert.match(appJs, /pushHistory\(\);\s*\n\s*const animSpec = patches\.animation;/);
  assert.match(appJs, /emit\('change'\); \/\/ ONE repaint \(the bulk pattern's single emit\)/);
  // THE KINETIC MAPPING (the documented judgment call): kinetic-only ids
  // ride the additive title.kinetic carrier; legacy ids ride the title
  // animation knob (the engine's mirror) and CLEAR the carrier so nothing
  // masks it; no animation surface re-rides the clip's carrier untouched
  assert.match(appJs, /if \(animSpec && !KINETIC_LEGACY_IDS\.includes\(animSpec\.id\)\) \{/);
  assert.match(appJs, /composed\.kinetic = animSpec\.id;/);
  assert.match(appJs, /\} else if \(animSpec\) \{/);
  assert.match(appJs, /composed\.kinetic = null;/);
  assert.match(appJs, /\} else if \(clip\.title && typeof clip\.title\.kinetic === 'string' && KINETIC_NEW_IDS\.has\(clip\.title\.kinetic\)\) \{/);
  assert.match(appJs, /composed\.kinetic = clip\.title\.kinetic;/);
  // the engine's mirror composes the legacy id into the title patch itself
  // (the socialCaption 'pop' rides the knob - the GUI never re-derives it)
  const social = TP.presetToPatches('socialCaption');
  assert.equal(social.title.animation, 'pop', 'the legacy mirror fills the title patch animation knob');
  const neon = TP.presetToPatches('neonPop');
  assert.equal(neon.title.animation, undefined, 'a kinetic-only id never touches the legacy knob');
  assert.equal(neon.animation.id, 'scalebounce');
  // the layout rides as-is (normalizeTextLayout already ran inside the
  // engine) + the effects ride the S81-B canonical persisted shape (off
  // slots as false - the txeSerialize lesson)
  assert.match(appJs, /if \(patches\.layout !== undefined\) composed\.layout = patches\.layout;/);
  assert.match(appJs, /if \(patches\.effects !== undefined\) composed\.effects = txeSerialize\(patches\.effects\);/);
  // the composed write carries the carriers ON TOP of the engine's state
  // (normalizeTitleState's canonical key set drops them - the 🔤 precedent)
  assert.match(appJs, /const composed = \{ \.\.\.result\.titleStates\[i\] \};/);
  // the text is NEVER touched (the engine's contract - pinned on the state)
  const res = TP.applyTextPresetsToGroup('socialCaption', { clips: [{ id: 'c', title: { text: 'keep me', on: false } }] });
  assert.equal(res.titleStates[0].text, 'keep me');
  assert.equal(res.titleStates[0].on, true, 'applying a preset forces the title on (composition rule 2)');
  // unknown id: the engine throws (never half-applies) + the GUI catches it
  // BEFORE any write (the refusal toasts, nothing commits)
  assert.match(appJs, /\} catch \(e\) \{\s*\n\s*\/\/ the engine refuses loudly/);
  assert.match(appJs, /toast\(t\('tp\.apply\.unknown', \{ name: tpRowName\(tpSelected\) \}\), 'bad', 6000\);/);
  assert.throws(() => TP.applyTextPresetsToGroup('nope-not-a-preset', { clips: [{ id: 'c', title: null }] }), /refuses/);
  // the per-cue write rides the direct-mutation seam (the 🎨 cs-card
  // precedent - the store's cue API always pushes history per cue; the ONE
  // pushHistory above owns the undo step)
  assert.match(appJs, /plan\.cues\[j\]\.stylePatch = merged;/);
});

test('S82-B: the cue model is additive and rides validate.js untouched (byte-stable round-trip)', async () => {
  // THE EMPIRICAL PROOF (the task's cue-model gate, run against the real
  // modules): the project's cue model has NO per-cue style key today, so
  // the per-cue patch rides a NEW ADDITIVE cue.stylePatch key. validate.js
  // repairs the KNOWN cue keys (id/start/end/text/words) and pushes the
  // SAME object through - unknown top-level cue keys pass untouched (the
  // title.kinetic / title.layout / title.effects carrier precedent at the
  // clip level). Probed: junk-free + byte-stable round-trip + absent stays
  // absent.
  const V = await import('../renderer/js/validate.js');
  const project = {
    name: 's82b-cue-probe', width: 1920, height: 1080, fps: 30, preset: 'youtube',
    media: [{ id: 'm1', path: 'C:\\probe\\a.mp4', name: 'a.mp4', kind: 'video', duration: 5 }],
    tracks: [{
      id: 't1', kind: 'video', visible: true, clips: [{
        id: 'c1', mediaId: 'm1', start: 0, duration: 3, inPoint: 0, speed: 1,
        volume: 1, opacity: 1, muted: false, fit: 'contain',
        transform: { x: 0, y: 0, scale: 1, rotation: 0 },
        fadeIn: 0, fadeOut: 0, transition: null,
        title: { on: true, text: 'Hello', x: 960, y: 540, size: 64, color: '#ffffff', animation: 'fade', bg: false, bgColor: '#FF8FC7', bgOpacity: 0.9, uppercase: false, font: 'rounded' }
      }]
    }],
    subtitles: [
      { id: 'q1', start: 0, end: 2, text: 'one', stylePatch: { size: 52, bold: true, karaoke: 'auto', alignment: 2, marginLeft: 48, marginRight: 48, bottom: 90 } },
      { id: 'q2', start: 2, end: 4, text: 'two' }
    ],
    subtitleStyle: { size: 48, bottom: 60, color: '#ffffff', highlightColor: '#FF5C93', outlineColor: '#000000', outline: true, outlineWidth: 2, bg: false, bgColor: '#FF8FC7', bgOpacity: 0.9, bold: false, italic: false, uppercase: false, font: 'rounded', fontFamily: '' }
  };
  const p1 = V.normalizeProject(structuredClone(project));
  const w1 = Array.isArray(p1.warnings) ? p1.warnings : [];
  assert.deepEqual(p1.subtitles[0].stylePatch, project.subtitles[0].stylePatch, 'normalizeProject carries cue.stylePatch through untouched');
  assert.deepEqual(w1, [], 'zero warnings from the stylePatch cue');
  // pass 2: the JSON round-trip is byte-stable (save/autosave/history are
  // whole-project JSON - the key survives like every project field)
  const j1 = JSON.stringify(p1);
  const p2 = V.normalizeProject(JSON.parse(j1));
  assert.equal(JSON.stringify(p2), j1, 'byte-stable round-trip with the cue.stylePatch key');
  assert.deepEqual(p2.subtitles[0].stylePatch, project.subtitles[0].stylePatch, 'stylePatch survives the round-trip');
  // absent stays absent: a cue WITHOUT the key never grows one
  assert.equal('stylePatch' in p2.subtitles[1], false, 'absent stays absent');
  // validateProject: clean (no error about the additive cue key)
  const v = V.validateProject(JSON.parse(j1));
  assert.equal(v.valid, true, 'validateProject clean: ' + JSON.stringify({ errors: v.errors }).slice(0, 300));
  // the HONESTY gate: the UI names who consumes the key today (the task's
  // "wire the render/preview honesty" requirement - the seam is documented
  // in the hint + the live cue note + the preview's caption line, never a
  // silent drop): the markup fallback text + BOTH catalogs carry it
  assert.match(html, /Per-cue styling persists on the targeted cues/);
  assert.match(I18N.CATALOGS.en['tp.cue.seam'], /additive stylePatch key/);
  assert.match(I18N.CATALOGS['zh-CN']['tp.cue.seam'], /stylePatch/);
  assert.match(I18N.CATALOGS.en['tp.hint'], /documented seam, never a silent drop/);
  assert.ok(I18N.CATALOGS['zh-CN']['tp.hint'].includes('文档化的接缝'));
});

test('S82-B: save-from-selection composes through the engine normalizers (the bare effects form)', () => {
  // the save rides the SAME normalizers presetToPatches composes through
  // (normalizeTextPreset) - pinned as source: the ten title knobs from
  // normalizeTitleState's repair (never text/on), the kinetic carrier
  // captured as the animation surface (the timing caveat toasted), the
  // project style with `on` stripped (it is not a style knob), the
  // layout/effects carriers WHEN present (absent stays absent)
  assert.match(appJs, /const base = normalizeTitleState\(clip\.title, \(m\) => warns\.push\(m\)\);/);
  assert.match(appJs, /raw\.title = \{\s*\n\s*x: base\.x, y: base\.y, size: base\.size, color: base\.color,\s*\n\s*animation: base\.animation, bg: base\.bg, bgColor: base\.bgColor,\s*\n\s*bgOpacity: base\.bgOpacity, uppercase: base\.uppercase, font: base\.font\s*\n\s*\};/);
  assert.match(appJs, /if \(kineticCaptured\) raw\.animation = kineticCaptured;/);
  assert.match(appJs, /toast\(t\('tp\.save\.kinetic', \{ id: kineticCaptured \}\), 'warn', 6000\);/);
  assert.match(appJs, /if \(key !== 'on'\) patch\[key\] = style\[key\];/);
  assert.match(appJs, /if \(clip\.title && clip\.title\.layout && typeof clip\.title\.layout === 'object'\) \{\s*\n\s*raw\.layout = clip\.title\.layout;/);
  assert.match(appJs, /if \(clip\.title && clip\.title\.effects && typeof clip\.title\.effects === 'object'\) \{\s*\n\s*raw\.effects = clip\.title\.effects;/);
  // the entry composes through normalizeTextPreset + strict-writes (the
  // engine refuses a junk entry or a duplicate id - nothing is written)
  assert.match(appJs, /const entry = normalizeTextPreset\(raw, \(m\) => warns\.push\(m\)\);/);
  assert.match(appJs, /json = serializeTextPresetLibrary\(entries\);/);
  // the cap mirrors the library-cap family (TEXT_TEMPLATE_MAX et al)
  assert.match(appJs, /const TP_LIBRARY_MAX = 64;/);
  assert.match(appJs, /if \(\(tpLibrary \|\| \[\]\)\.length >= TP_LIBRARY_MAX\) \{/);
  // built-ins are undeletable (the registry is frozen engine data)
  assert.match(appJs, /function tpDeleteRow\(r\) \{\s*\n\s*if \(r\.kind !== 'custom'\) return; \/\/ built-ins are frozen engine data/);
});

test('S82-B: the i18n family resolves in both catalogs with natural zh-CN', () => {
  const keys = [
    'gg.group.modes.selection', 'gg.group.modes.sequence', 'gg.group.modes.track', 'gg.track.none',
    'help.row.textpresets', 'help.row.textpresets.keys', 'tp.apply', 'tp.apply.done',
    'tp.apply.nogroup', 'tp.apply.noselect', 'tp.apply.nothings', 'tp.apply.refused',
    'tp.apply.title', 'tp.apply.unknown', 'tp.apply.warn', 'tp.count.cues',
    'tp.count.none', 'tp.count.titles', 'tp.cue.seam', 'tp.delete.done',
    'tp.empty', 'tp.entryname', 'tp.entryname.ph', 'tp.family.both',
    'tp.family.cues', 'tp.family.titles', 'tp.filter', 'tp.filter.ph',
    'tp.group.custom', 'tp.group.label', 'tp.group.title', 'tp.hint',
    'tp.kinetic.fx', 'tp.lib.warn', 'tp.list.aria', 'tp.preview.anim.detail',
    'tp.preview.anim.type', 'tp.preview.fx.detail', 'tp.preview.head', 'tp.preview.layout.detail',
    'tp.preview.none', 'tp.preview.note', 'tp.preview.style.detail', 'tp.preview.surf.anim',
    'tp.preview.surf.fx', 'tp.preview.surf.layout.cues', 'tp.preview.surf.layout.titles', 'tp.preview.surf.style',
    'tp.preview.surf.title', 'tp.repair.warn', 'tp.row.apply.title', 'tp.row.remove.title',
    'tp.save', 'tp.save.badentry', 'tp.save.cap', 'tp.save.done',
    'tp.save.fail', 'tp.save.kinetic', 'tp.save.noclip', 'tp.save.noname',
    'tp.save.title', 'tp.state', 'tp.status.noselect', 'tp.status.ready',
    'tp.surface.animation', 'tp.surface.effects', 'tp.surface.layout', 'tp.surface.subtitleStyle',
    'tp.surface.title', 'tp.title', 'tp.track.label', 'tp.track.title',
    'tp.warnline', 'tt.no', 'tt.preview.animation', 'tt.preview.bg',
    'tt.preview.bgColor', 'tt.preview.bgOpacity', 'tt.preview.color', 'tt.preview.font',
    'tt.preview.pos', 'tt.preview.size', 'tt.preview.uppercase', 'tt.yes'
  ];
  const zh = I18N.CATALOGS['zh-CN'];
  const en = I18N.CATALOGS.en;
  for (const k of keys) {
    assert.equal(typeof en[k], 'string', `en.${k} must exist`);
    assert.equal(typeof zh[k], 'string', `zh-CN.${k} must exist`);
  }
  // every literal t('...') key inside the S82B section resolves in BOTH
  // catalogs (the section-scoped extraction - the S81-B pattern)
  const s82Start = appJs.indexOf('// ---------- Sprint 82B (task-140): Text Presets Browser GUI ----------');
  const s81Start = appJs.indexOf('// ---------- Sprint 81B (task-139): Text Effects GUI ----------', s82Start);
  const section = appJs.slice(s82Start, s81Start);
  const sectionKeys = new Set([...section.matchAll(/\bt\(\s*'([^']+)'/g)].map((m) => m[1]));
  for (const k of sectionKeys) {
    assert.equal(typeof en[k], 'string', `en.${k} must exist (section t() key)`);
    assert.equal(typeof zh[k], 'string', `zh-CN.${k} must exist (section t() key)`);
  }
  assert.ok(sectionKeys.size >= 40, `expected a substantial section key set, got ${sectionKeys.size}`);
  // the interpolation params ride BOTH catalogs
  const paramKeys = {
    'tp.lib.warn': ['{message}'],
    'tp.state': ['{n}'],
    'tp.row.apply.title': ['{name}'],
    'tp.row.remove.title': ['{name}'],
    'tp.preview.anim.detail': ['{id}', '{entrance}', '{duration}', '{exit}'],
    'tp.preview.anim.type': ['{value}'],
    'tp.preview.style.detail': ['{keys}'],
    'tp.preview.layout.detail': ['{hAlign}', '{vAlign}', '{top}', '{right}', '{bottom}', '{left}'],
    'tp.preview.fx.detail': ['{slots}'],
    'tp.count.titles': ['{n}'],
    'tp.count.cues': ['{n}'],
    'tp.status.ready': ['{name}', '{targets}'],
    'tp.warnline': ['{message}'],
    'tp.apply.unknown': ['{name}'],
    'tp.apply.refused': ['{message}'],
    'tp.apply.done': ['{name}', '{targets}'],
    'tp.apply.warn': ['{message}'],
    'tp.save.cap': ['{n}'],
    'tp.save.fail': ['{message}'],
    'tp.save.kinetic': ['{id}'],
    'tp.save.done': ['{name}'],
    'tp.delete.done': ['{name}'],
    'tp.repair.warn': ['{message}']
  };
  for (const [k, params] of Object.entries(paramKeys)) {
    for (const cat of [en, zh]) {
      for (const p of params) {
        assert.ok(cat[k].includes(p), `${k} must carry ${p} in every catalog`);
      }
    }
  }
  // the house zh stance: no ASCII straight quotes, no internal sprint tokens
  const SQ = String.fromCharCode(34);
  const tokenRe = /\bS\d{1,2}[A-C]?\b/;
  for (const k of keys) {
    assert.ok(!zh[k].includes(SQ), `zh.${k} must not carry ASCII straight quotes`);
    assert.ok(!tokenRe.test(zh[k]), `zh.${k} must not carry internal sprint tokens`);
    assert.ok(!tokenRe.test(en[k]), `en.${k} must not carry internal sprint tokens`);
  }
  assert.equal(en['tp.title'], '🎴 Text presets');
  assert.equal(zh['tp.title'], '🎴 文字预设');
  assert.equal(zh['help.row.textpresets.keys'], '工作室面板 → 🎴 文字预设');
  assert.notEqual(zh['tp.hint'], en['tp.hint']); // natural Chinese, not a copy
  // the help rows ride the house fragment style (no terminal punctuation)
  assert.ok(!en['help.row.textpresets'].endsWith('.'), 'en.help.row.textpresets must ride the house fragment style');
  assert.ok(!zh['help.row.textpresets'].endsWith('。'), 'zh.help.row.textpresets must ride the house fragment style');
  // THE HONESTY GATE: both catalogs carry the cue-seam stance (the additive
  // key + the project-style consumer + the documented-seam denial)
  for (const cat of [en, zh]) {
    assert.ok(cat['tp.cue.seam'].includes('stylePatch'), 'the cue-seam note must name the additive key');
    assert.ok(/seam|接缝/.test(cat['tp.cue.seam']), 'the cue-seam note must name the documented seam');
  }
  // the kinetic-mapping hint rides both catalogs (the legacy knob / carrier stance)
  assert.ok(en['tp.preview.surf.anim'].includes('legacy knob') && en['tp.preview.surf.anim'].includes('kinetic carrier'), 'en names the kinetic mapping');
  assert.ok(zh['tp.preview.surf.anim'].includes('传统旋钮') && zh['tp.preview.surf.anim'].includes('kinetic 载体'), 'zh names the kinetic mapping');
  // the coverage bar stands (the keys were added to BOTH catalogs, none dropped)
  assert.equal(I18N.coverageReport().pct, 100);
});

test('S82-B: the help row + the ?dev=1 hooks ship (ingestLoudnessMeasure stays last)', () => {
  // the help row rides the creator group (the openHelp pattern)
  assert.match(appJs, /\[t\('help\.row\.textpresets'\), t\('help\.row\.textpresets\.keys'\)\],/);
  // the dev hooks expose the session + the select/apply/save/delete entry
  // points for automation parity (the S82-A engine stays a pure import; the
  // library + card state are the GUI's)
  assert.match(appJs, /getPresetSession: \(\) => \(\{/);
  assert.match(appJs, /selected: tpSelected \? \{ kind: tpSelected\.kind, key: tpRowKey\(tpSelected\) \} : null,/);
  assert.match(appJs, /patches: tpSelectedPatches\(\),/);
  assert.match(appJs, /builtinCount: TEXT_PRESETS\.length,/);
  assert.match(appJs, /builtinIds: TEXT_PRESET_IDS\.slice\(\),/);
  assert.match(appJs, /format: TEXT_PRESET_LIBRARY_FORMAT,/);
  assert.match(appJs, /version: TEXT_PRESET_LIBRARY_VERSION/);
  assert.match(appJs, /tpSelectNow: \(kind, id\) => \{/);
  assert.match(appJs, /tpApplyNow: \(\) => tpApplyNow\(\),/);
  assert.match(appJs, /tpSaveNow: \(name\) => tpSaveFromSelectionNow\(name\),/);
  assert.match(appJs, /tpDeleteNow: \(id\) => \{/);
  // the S82B hooks ride ABOVE ingestLoudnessMeasure (the S62-B/S71-B way -
  // its last-key pin stands) and ABOVE the S81B hook block (which keeps its
  // own last-key adjacency: txeSetEffectsNow stays within 400 chars of the
  // ingest key - the S81-B pin stands untouched)
  const m = appJs.match(/tpDeleteNow[\s\S]{0,2500}?ingestLoudnessMeasure\s*\n\s+\};/);
  assert.ok(m, 'the S82B hooks ride above ingestLoudnessMeasure (its last-key pin stands)');
  assert.match(appJs, /txeSetEffectsNow[\s\S]{0,400}?ingestLoudnessMeasure\s*\n\s+\};/, 'the S81B hooks keep their own last-key adjacency');
  assert.match(appJs, /ingestLoudnessMeasure\s*\n\s+\};/);
});

test('S82-B: the text-presets CSS block is token-riding, motion-free and collision-free', () => {
  const css = read('renderer/css/style.css');
  const start = css.indexOf('/* ===== Sprint 82B (task-140): Text Presets Browser GUI =====');
  assert.ok(start > 0, 'the S82-B CSS block must be appended');
  const stripped = css.slice(start).replace(/\/\*[\s\S]*?\*\//g, ''); // comments out
  // the .sc-/.csc-/.lut-/.cm-/.ag-/.lk-/.gg-/.kt-/.tt-/.cs-/.tl-/.tly-/.txe-*
  // namespaces belong to the scene-cut rows + the earlier cards (the S47/
  // S69-B/.../S81-B collision guards): the text-presets card rides .tp-*
  // only (the .tp- and .tps- CSS-class census was zero before this block -
  // the transport bar's tp-* ELEMENT ids are a different namespace)
  for (const ns of ['.sc-', '.csc-', '.lut-', '.cm-', '.ag-', '.lk-', '.gg-', '.kt-', '.tt-', '.cs-', '.tl-', '.tly-', '.txe-']) {
    assert.ok(!stripped.includes(ns), `the S82-B block must not use the ${ns}* namespace`);
  }
  // token guard: no hardcoded hex
  const hardcoded = [];
  for (const m of stripped.matchAll(/(?:color|background|border-color):\s*([^;]+);/g)) {
    if (m[1].includes('#')) hardcoded.push(m[1].trim());
  }
  assert.deepEqual(hardcoded, [], 'S82-B color declarations must ride tokens');
  // motion stance: no transitions/animations/keyframes (the S43/S67 stance -
  // the card's motion lives in the row re-renders, never in CSS)
  assert.ok(!/transition\s*:/.test(stripped), 'S82-B CSS must not introduce transitions');
  assert.ok(!/animation\s*:/.test(stripped), 'S82-B CSS must not introduce animations');
  assert.ok(!/@keyframes/.test(stripped), 'S82-B CSS must not introduce keyframes');
});

// ---------- Sprint 83 (task-141): phase-10 polish + a11y/i18n audit round 7 ----------
// The audit-round pins (the round-7 table lives in docs/product/AUDIT-S83.md).
// Every test rides the two-arg test(name, fn) shape (the four-arg test()
// passes VACUOUSLY - the S75 lesson). No existing pin was edited.

test('S83: the two 3x3 position grids ride plain Tab-reachable buttons with aria-pressed (the S75 stance)', () => {
  // the audit's judgment call, documented: arrow-key navigation over the
  // grids was the ideal but the house precedent (the S75 browser rows + the
  // loudness platform chips) is plain buttons in DOM order - Tab-reachable,
  // Enter/Space-operable natively, aria-pressed as the selected state. The
  // grids ride that precedent; the audit records arrow-key nav as deferred.
  const csStart = appJs.indexOf('// ---------- Sprint 79B (task-137): Subtitle Styling & Burn-in GUI ----------');
  const csEnd = appJs.indexOf('// ---------- Sprint 77B (task-132): Kinetic Typography GUI ----------', csStart);
  const csSection = appJs.slice(csStart, csEnd);
  assert.match(csSection, /const b = document\.createElement\('button'\);\s*\n\s*b\.type = 'button';\s*\n\s*b\.className = 'cs-align-btn';/,
    'the cs \\an grid builds plain buttons (the S75 row precedent)');
  assert.match(csSection, /b\.setAttribute\('aria-pressed', 'false'\);/, 'the cs grid buttons carry aria-pressed');
  assert.match(csSection, /for \(const b of grid\.children\) b\.setAttribute\('aria-pressed', String\(Number\(b\.dataset\.an\) === st\.alignment\)\);/,
    'the cs grid re-syncs aria-pressed without rebuilding (focus survives)');
  const tlyStart = appJs.indexOf('// ---------- Sprint 80B (task-138): Title Layout & Positioning GUI ----------');
  const tlyEnd = appJs.indexOf('// ---------- Sprint 78B (task-136): Text Templates / Lower Thirds Browser GUI ----------', tlyStart);
  const tlySection = appJs.slice(tlyStart, tlyEnd);
  assert.match(tlySection, /const b = document\.createElement\('button'\);\s*\n\s*b\.type = 'button';\s*\n\s*b\.className = 'tly-align-btn';/,
    'the tly placement grid builds plain buttons (the S75 row precedent)');
  assert.match(tlySection, /b\.setAttribute\('aria-pressed', 'false'\);/, 'the tly grid buttons carry aria-pressed');
  assert.match(tlySection, /b\.setAttribute\('aria-pressed', String\(b\.dataset\.h === L\.hAlign && b\.dataset\.v === L\.vAlign\)\);/,
    'the tly grid re-syncs aria-pressed without rebuilding (focus survives)');
  // the browser rows keep the S75 round-6 shape (tabIndex + Enter/Space +
  // focus hand-back) on BOTH browsers
  for (const [fn, ds] of [['buildTtRow', 'tt'], ['buildTpRow', 'tp']]) {
    const m = appJs.match(new RegExp('function ' + fn + '\\(r\\) \\{[\\s\\S]*?\\n\\}'));
    assert.ok(m, fn + ' must exist');
    assert.ok(m[0].includes('row.tabIndex = 0;'), fn + ' rows are Tab-discoverable');
    assert.ok(new RegExp("dataset\\." + ds + " = ").test(m[0]), fn + ' rows carry the focus-hand-back dataset key');
    assert.ok(m[0].includes("e.key === 'Enter' || e.key === ' '"), fn + ' rows ride Enter/Space');
  }
});

test('S83: the row-apply paths hand focus back after the re-render (the S75 focus-survival stance)', () => {
  // the audit fix: activating a row's ▶ button applies + rebuilds every row
  // (the ▶ button is destroyed) - ttApplyRow/tpApplyNow now hand focus back
  // to the same row (the ttSelectRow/tpSelectRow precedent) so the keyboard
  // flow survives the apply.
  for (const [fn, host, ds] of [['ttApplyRow', 'tt-list', 'tt'], ['tpApplyRow', 'tp-list', 'tp']]) {
    const m = appJs.match(new RegExp('function ' + fn + '\\(r\\) \\{[\\s\\S]*?\\n\\}'));
    assert.ok(m, fn + ' must exist');
    assert.ok(m[0].includes("$('" + host + "')"), fn + ' reads the list host');
    assert.ok(m[0].includes('again.focus();'), fn + ' hands focus back to the row after the re-render');
    assert.ok(new RegExp('el\\.dataset && el\\.dataset\\.' + ds + ' === key').test(m[0]), fn + ' finds the row by its dataset key');
  }
});

test('S83: the dynamic caveat/note lines announce (aria-live polite; the status-line contract extends to them)', () => {
  // the audit fix: the four DYNAMIC caveat lines toggle on explicit actions
  // only (selection change / apply / gesture - never the 60 Hz playhead
  // path), so they ride aria-live="polite" like the status/warn rows. The
  // static note lines (.kt-note/.tt-note/.tly-note/.txe-note/.tp-note) and
  // the playhead-adjacent cs-karaoke-warn deliberately stay silent (the
  // audit table documents the cs-karaoke-warn 60 Hz judgment call).
  for (const id of ['tly-clamped', 'txe-kinetic-note', 'tp-kinetic-note', 'tp-cue-note']) {
    assert.match(html, new RegExp('<div id="' + id + '"[^>]*aria-live="polite"'), '#' + id + ' announces on its explicit-action toggle');
  }
  // the cs-karaoke-warn stays aria-live-free (the playhead re-renders it -
  // a live region there would spam at 60 Hz; documented deferral)
  assert.ok(!/<div id="cs-karaoke-warn"[^>]*aria-live/.test(html), 'the karaoke warn line must NOT ride aria-live (60 Hz playhead path)');
});

test('S83: the tp layout-detail line localizes its alignment pair (the tly label-map stance)', () => {
  // the audit fix: tp.preview.layout.detail rode the RAW engine ids (a zh
  // locale read "left × top" inside a Chinese line) - it now rides the S80B
  // card's TLY_H_LABEL_KEYS / TLY_V_LABEL_KEYS literal maps (the
  // tly.status.ready stance; runtime refs resolve fine from the S82B
  // section above - the module is fully evaluated before any render).
  assert.match(appJs, /hAlign: t\(TLY_H_LABEL_KEYS\[L\.hAlign\] \|\| 'tly\.halign\.center'\),/);
  assert.match(appJs, /vAlign: t\(TLY_V_LABEL_KEYS\[L\.vAlign\] \|\| 'tly\.valign\.middle'\),/);
  const zh = I18N.CATALOGS['zh-CN'];
  const en = I18N.CATALOGS.en;
  assert.equal(zh['tly.halign.left'], '左');
  assert.equal(zh['tly.valign.top'], '上');
  assert.equal(en['tly.halign.left'], 'left'); // the en output is byte-identical (the ids were already lowercase)
});

test('S83: the phase-10 zh-CN terminology is unified (kinetic = 动态文字, surface = 层面, no sprint tokens)', () => {
  const zh = I18N.CATALOGS['zh-CN'];
  // the audit fixes: the kinetic concept rode THREE terms across the wave
  // (动态文字 in ✨/🔤, 动感文字 in ✦, 动力学/动效 in 🎴) - the originating
  // ✨ card's term (动态文字) wins everywhere. "surface" rode 界面 (UI
  // interface - a machine-translation smell) in the 🎴 family - 层面 wins.
  const fixedKeys = ['tp.hint', 'tp.filter.ph', 'tp.apply.nothings', 'tp.apply.title',
    'tp.save.kinetic', 'tp.kinetic.fx', 'tp.preview.surf.anim', 'txe.hint', 'txe.kinetic.note',
    'help.row.textpresets'];
  for (const k of fixedKeys) {
    assert.ok(!/动力学|动感文字|动效/.test(zh[k]), `zh.${k} must not carry the pre-audit kinetic terminology`);
  }
  // the 界面-as-surface mistranslation is banned in the 🎴 family + its help
  // row (txe.hint's 界面 is the legitimate "the UI shows" sense - it stays)
  for (const k of ['tp.hint', 'tp.filter.ph', 'tp.apply.nothings', 'tp.apply.title',
    'tp.save.kinetic', 'help.row.textpresets']) {
    assert.ok(!zh[k].includes('界面'), `zh.${k} must not ride 界面 for "surface" (层面 won)`);
  }
  // the pinned exception stands (the S82-B pin): tp.preview.surf.anim keeps
  // 传统旋钮 + kinetic 载体 (pre-existing pin - the audit table documents
  // the one-line residual inconsistency as pin-locked)
  assert.ok(zh['tp.preview.surf.anim'].includes('传统旋钮') && zh['tp.preview.surf.anim'].includes('kinetic 载体'));
  // the unified terms ride the fixed values
  assert.ok(zh['txe.kinetic.note'].includes('动态文字动画'));
  assert.ok(zh['tp.kinetic.fx'].includes('动态文字动画'));
  assert.ok(zh['tp.save.kinetic'].includes('动态文字动画'));
  assert.ok(zh['tp.hint'].includes('五个文字层面'));
  // no sprint/scope token leaks in ANY of the six families' zh values
  const fams = ['kt.', 'tt.', 'cs.', 'tly.', 'txe.', 'tp.'];
  const tokenRe = /\bS\d{1,2}[A-C]?\b|\btask-\d+|\b冲刺\b/;
  for (const k of Object.keys(I18N.CATALOGS.en)) {
    if (!fams.some((f) => k.startsWith(f))) continue;
    assert.ok(!tokenRe.test(zh[k]), `zh.${k} must not carry sprint/task tokens or 冲刺`);
  }
  // the en help .keys lines ride the uniform "Studio panel ·" shape (the
  // audit fix: S77-B/S78-B shipped "Studio ·" while S80-B/.../S82-B shipped
  // "Studio panel ·")
  assert.equal(I18N.CATALOGS.en['help.row.kinetic.keys'], 'Studio panel · ✨ Text animation');
  assert.equal(I18N.CATALOGS.en['help.row.texttemplates.keys'], 'Studio panel · 🔤 Text templates');
  assert.equal(zh['help.row.kinetic.keys'], '工作室面板 → ✨ 文字动画'); // the S77-B pin stands
});

test('S83: the golden census bands stand unchanged after the audit round', () => {
  // the audit fix discipline: the round-7 edits (focus hand-back + the
  // localized layout-detail line + the aria-live attributes) added NO
  // setClipProp/pushHistory call sites and moved NO marker string. This is
  // the census re-run the audit report carries.
  const strip = (s) => s.split('\n').filter((l) => !l.trimStart().startsWith('//')).join('\n');
  const M82 = '// ---------- Sprint 82B (task-140): Text Presets Browser GUI ----------';
  const M81 = '// ---------- Sprint 81B (task-139): Text Effects GUI ----------';
  const M80 = '// ---------- Sprint 80B (task-138): Title Layout & Positioning GUI ----------';
  const M78 = '// ---------- Sprint 78B (task-136): Text Templates / Lower Thirds Browser GUI ----------';
  const M79 = '// ---------- Sprint 79B (task-137): Subtitle Styling & Burn-in GUI ----------';
  const M77 = '// ---------- Sprint 77B (task-132): Kinetic Typography GUI ----------';
  const s82 = appJs.indexOf(M82);
  const s81 = appJs.indexOf(M81);
  const s80 = appJs.indexOf(M80);
  const s78 = appJs.indexOf(M78);
  const s79 = appJs.indexOf(M79);
  const s77 = appJs.indexOf(M77);
  const s69 = appJs.indexOf('// ---------- Sprint 69B (task-119): Color Scopes GUI ----------');
  const s71 = appJs.indexOf('// ---------- Sprint 71B (task-124): Shot/Color Matching GUI ----------');
  assert.ok([s82, s81, s80, s78, s79, s77, s69, s71].every((i) => i > 0), 'every marker still exists');
  assert.ok(s82 < s81 && s81 < s80 && s80 < s78 && s78 < s79 && s79 < s77 && s77 < s69 && s69 < s71,
    'the marker order stands (the section rides documented above each census band)');
  const census = (a, b) => (strip(appJs.slice(a, b)).match(/setClipProp\(/g) || []).length;
  assert.equal(census(s82, s81), 1, 'S81B -> S80B band = 1 (the S82-B slice pin)');
  assert.equal(census(s81, s80), 1, 'S81B -> S80B slice = 1 (the S81-B pin)');
  assert.equal(census(s80, s78), 1, 'S80B -> S78B band = 1 (the S80-B pin)');
  assert.equal(census(s78, s77), 1, 'S78B -> S77B band = 1 (the S78-B pin; holds the zero-site S79B section)');
  assert.equal(census(s77, s69), 2, 'S77B -> S69B band = 2 (the S77-B pin)');
  assert.equal(census(s71, appJs.length), 2, 'S71B -> EOF = 2 (the S71-B pin)');
  // the decorated markers stay unique (the full marker string, the
  // existing pins' uniqueness stance - a bare "S82B" label legitimately
  // rides comments elsewhere in the file)
  for (const [name, markerStr] of [['S82B', M82], ['S81B', M81], ['S80B', M80], ['S78B', M78], ['S79B', M79], ['S77B', M77]]) {
    assert.equal(appJs.split(markerStr).length - 1, 1, `the ${name} decorated marker stays unique`);
  }
});

test('S83: the coverage bar stands at 100% after the audit round', () => {
  const rep = I18N.coverageReport();
  assert.equal(rep.pct, 100);
  assert.equal(rep.translated + rep.missing.length, rep.total);
  assert.ok(rep.total >= 3236, `the phase-10 catalog stands at ${rep.total} keys`);
});

// =====================================================================
// Sprint 85B (task-148) - Scale Reporting in the Project-Health Dialog +
// the perf-probe scale ladder: the FIRST GUI of phase 11 (Performance &
// Scale) on the S85-A scale model engine (renderer/js/scalemodel.js,
// commit aae0837, READ-ONLY - the GUI COMPOSES the engine's predicates,
// it never re-implements them). Same hermetic static-assert pattern as
// the blocks above; every test is two-arg (the four-arg VACUOUS trap).
// =====================================================================

test('S85-B: the section marker exists once, rides above every census marker, and carries ZERO setClipProp call sites', () => {
  const s85Marker = '// ---------- Sprint 85B (task-148): Scale Reporting in the Project-Health Dialog ----------';
  assert.equal(appJs.split(s85Marker).length - 1, 1, 'the S85B marker must occur exactly once');
  const s85Start = appJs.indexOf(s85Marker);
  assert.ok(s85Start > 0, 'the S85B section must exist');
  // the section writes NO clips: zero setClipProp call sites in its code
  const s85End = appJs.indexOf('// ---------- 🕘 project versions ----------', s85Start);
  assert.ok(s85End > s85Start, 'the section must close before the versions section');
  const sectionCode = appJs
    .slice(s85Start, s85End)
    .split('\n')
    .filter((l) => !l.trimStart().startsWith('//'))
    .join('\n');
  const clipWrites = sectionCode.match(/setClipProp\(/g) || [];
  assert.equal(clipWrites.length, 0, 'the scale section carries ZERO setClipProp call sites (it writes no clips - the census bands do not move)');
  // the census bands stand: the section rides ABOVE every census marker
  const M82 = '// ---------- Sprint 82B (task-140): Text Presets Browser GUI ----------';
  const M71 = '// ---------- Sprint 71B (task-124): Shot/Color Matching GUI ----------';
  assert.ok(s85Start < appJs.indexOf(M82) && appJs.indexOf(M82) < appJs.indexOf(M71),
    'the S85B section rides above the S82B/S71B census markers');
  // the dialog's OPEN flow is untouched (only what it SHOWS grew)
  assert.match(appJs, /async function openProjectHealth\(\) \{\r?\n\s*if \(!state\.project \|\| !healthDlg\) return;/, 'the S27 open guard stands');
});

test('S85-B: the scalemodel predicates are COMPOSED (import pinned), not re-implemented', () => {
  // the engine rides a separate named import (the S82-A engine precedent -
  // the S41 import-adjacency pin stands untouched)
  assert.match(appJs, /import \{\s*\n\s*shapeFromProject, estimateViewport, predictLodTier, staysWithinBudgets,\s*\n\s*tierBoundaryWarnings, DEFAULT_VIEWPORT\s*\n\} from '\.\/scalemodel\.js';/);
  // the section composes the engine's functions on the live project shape
  assert.match(appJs, /function scaleReportData\(\) \{/);
  assert.match(appJs, /const \{ shape \} = shapeFromProject\(state\.project\);/);
  assert.match(appJs, /const vp = estimateViewport\(shape, viewport\);/);
  assert.match(appJs, /const tier = predictLodTier\(\{\r?\n\s*visibleClipCount: vp\.visibleClips, pxPerClip: vp\.pxPerClip, zoom: vp\.zoom\r?\n\s*\}\)\.tier;/);
  // paint/frame are ALWAYS the engine's checks; startup/save are the
  // engine's documented opt-ins (opts.startup / opts.save), enabled here
  assert.match(appJs, /const verdict = staysWithinBudgets\(shape, viewport, \{ startup: true, save: true \}\);/);
  assert.match(appJs, /const boundaries = tierBoundaryWarnings\(shape, viewport\);/);
  // the tier source is the engine's mirror (timeline.js is DOM-bound and
  // cannot be imported) - no re-derived LOD constants in the section
  const s85Marker = '// ---------- Sprint 85B (task-148): Scale Reporting in the Project-Health Dialog ----------';
  const s85End = appJs.indexOf('// ---------- 🕘 project versions ----------', appJs.indexOf(s85Marker));
  const sectionCode = appJs.slice(appJs.indexOf(s85Marker), s85End);
  assert.ok(!/PAINT_BUDGET_MS|DENSE_TIER|1000 \/ 60/.test(sectionCode.replace(/\/\/.*$/gm, '')),
    'the section must not re-implement the LOD/budget constants (the engine owns them)');
});

test('S85-B: the health-dialog scale rows render from the composed engine data (the S27 scan path)', () => {
  // renderProjectHealth calls the scale renderer (the S27 scan path AND the
  // onLocaleChange re-render cover the section)
  assert.match(appJs, /renderScaleSection\(d\.list\);/);
  assert.match(appJs, /function renderScaleSection\(host\) \{/);
  // the rows ride the dialog's existing conventions: the .dks-* geometry +
  // the .dk-chip color language (HEALTH_CHIP_STYLE) + health.status.* labels
  assert.match(appJs, /row\.className = 'dks-row';/);
  assert.match(appJs, /Object\.assign\(chip\.style, HEALTH_CHIP_STYLE\[chipStatus\]\);/);
  assert.match(appJs, /const SCALE_STATUS_KEY = Object\.freeze\(\{\r?\n\s*ok: 'health\.status\.ok', warn: 'health\.status\.warn', fail: 'health\.status\.fail'\r?\n\}\);/);
  // the honesty contract: every prediction block is labeled a model
  // prediction (the modelnote rides the section head)
  assert.match(appJs, /note\.textContent = t\('scale\.modelnote'\);/);
  // the boundary rows skip unreachable geometry (nAtCrossing null would lie)
  assert.match(appJs, /if \(c\.nAtCrossing === null \|\| c\.nAtCrossing === undefined\) continue;/);
  // the dev hook exposes the section's data for automation parity
  assert.match(appJs, /getScaleReport: \(\) => scaleReportData\(\),/);
});

test('S85-B: the getScaleReport hook rides above the S82B block (ingestLoudnessMeasure stays last)', () => {
  // the S85B hook rides ABOVE the S82B hook block (the S62-B/S71-B way -
  // the S82B/S81B adjacencies and the last-key pin all stand)
  const m = appJs.match(/getScaleReport: \(\) => scaleReportData\(\),\r?\n\s*\/\/ Sprint 82B \(task-140\)/);
  assert.ok(m, 'the S85B hook rides directly above the S82B hook block');
  assert.match(appJs, /tpDeleteNow[\s\S]{0,2500}?ingestLoudnessMeasure\s*\n\s+\};/, 'the S82B pin stands');
  assert.match(appJs, /txeSetEffectsNow[\s\S]{0,400}?ingestLoudnessMeasure\s*\n\s+\};/, 'the S81B pin stands');
  assert.match(appJs, /ingestLoudnessMeasure\s*\n\s+\};/, 'ingestLoudnessMeasure stays the last key');
});

test('S85-B: the scale i18n family resolves in both catalogs (zh house stance + coverage 100%)', () => {
  const zh = I18N.CATALOGS['zh-CN'];
  const en = I18N.CATALOGS.en;
  // every scale.* literal t() key in app.js exists in BOTH catalogs
  const keys = [...new Set([...appJs.matchAll(/\bt\(\s*'(scale\.[^']+)'/g)].map((m) => m[1]))];
  assert.ok(keys.length >= 20, `expected the scale family in app.js, found ${keys.length} keys`);
  const missing = [];
  for (const k of keys) {
    if (typeof en[k] !== 'string' || en[k] === '') missing.push(`en:${k}`);
    if (typeof zh[k] !== 'string' || zh[k] === '') missing.push(`zh-CN:${k}`);
  }
  assert.deepEqual(missing, [], 'scale-family keys missing from the catalogs');
  // the help row pair (the house pattern HAS a health-dialog help row -
  // the scale feature rides its own pair, registered in the media group)
  for (const loc of ['en', 'zh-CN']) {
    for (const k of ['help.row.scale', 'help.row.scale.keys']) {
      assert.equal(typeof I18N.CATALOGS[loc][k], 'string', `${loc}.${k} must exist`);
      assert.ok(I18N.CATALOGS[loc][k].length > 0, `${loc}.${k} must not be empty`);
    }
  }
  // the help row registers in the media group, directly under the health row
  assert.match(appJs, /\[t\('help\.row\.health'\), t\('help\.row\.health\.keys'\)\],\r?\n\s*\/\/ Sprint 85B \(task-148\): the 📈 scale-model section inside the health scan\r?\n\s*\[t\('help\.row\.scale'\), t\('help\.row\.scale\.keys'\)\],/);
  // the zh house stance: no ASCII straight quotes, no sprint/task tokens
  const tokenRe = /\bS\d{1,2}[A-C]?\b|\btask-\d+|\b冲刺\b/;
  const SQ = String.fromCharCode(34);
  const offenders = [];
  for (const k of Object.keys(en)) {
    if (!k.startsWith('scale.') && !k.startsWith('help.row.scale')) continue;
    if (zh[k].includes(SQ)) offenders.push(`straight:${k}`);
    if (tokenRe.test(zh[k])) offenders.push(`token:${k}`);
  }
  assert.deepEqual(offenders, [], 'S85-B zh strings must carry no straight quotes / sprint tokens');
  // the coverage bar stands at 100% with the new family (the S19-A baseline)
  const rep = I18N.coverageReport();
  assert.equal(rep.pct, 100);
  assert.deepEqual(rep.missing, []);
});

test('S85-B: the .dks-* CSS block is namespaced at EOF (collision census + no new motion)', () => {
  const css = read('renderer/css/style.css');
  const start = css.indexOf('/* ---------- Sprint 85B');
  assert.ok(start > 0, 'the S85B CSS block must be appended');
  const stripped = css.slice(start).replace(/\/\*[\s\S]*?\*\//g, ''); // comments out (the S81-B pattern)
  assert.match(stripped, /\.dks-block \{/);
  assert.match(stripped, /\.dks-row \{/);
  assert.match(stripped, /\.dks-note \{/);
  // the collision census (the S47+ convention): the block rides .dks-* only
  // - the .sc-/.csc-/.lut-/.cm-/.ag-/.lk-/.gg-/.kt-/.tt-/.cs-/.tl-/.tly-/
  // .tp-* namespaces stay with their owners
  for (const ns of ['.sc-', '.csc-', '.lut-', '.cm-', '.ag-', '.lk-', '.gg-', '.kt-', '.tt-', '.cs-', '.tl-', '.tly-', '.tp-']) {
    assert.ok(!stripped.includes(ns), `the S85-B block must not use the ${ns}* namespace`);
  }
  // no new motion (the reduced-motion roster is unchanged)
  assert.ok(!/transition\s*:/.test(stripped), 'S85-B CSS must not introduce transitions');
  assert.ok(!/animation\s*:/.test(stripped), 'S85-B CSS must not introduce animations');
  assert.ok(!/@keyframes/.test(stripped), 'S85-B CSS must not introduce keyframes');
});

test('S85-B: the perf-probe ladder flag exists in the tool + its usage text', () => {
  const probe = fs.readFileSync(nodePath.join(ROOT, 'tools', 'perf-probe.mjs'), 'utf8');
  // the usage line carries the flag (the tool's own header comment)
  assert.match(probe, /node tools\/perf-probe\.mjs \[--no-retry\] \[--keep-temp\] \[--port N\] \[--ladder\]/, 'the usage line documents --ladder');
  // the flag parses + the rungs are the spec's five
  assert.match(probe, /ladder: argv\.includes\('--ladder'\)/);
  assert.match(probe, /const LADDER_NS = \[100, 500, 1000, 2000, 5000\];/);
  // the generator is the S85-A engine (imported as pure ESM, not re-implemented)
  assert.match(probe, /from '\.\.\/renderer\/js\/scalemodel\.js';/);
  assert.match(probe, /generateSyntheticProjectSpec\(\{ clips: n, seed: `ladder-\$\{n\}`, wrap: true \}\)/);
  // the ladder REUSES the single-run machinery (the shared sweep builder -
  // no new measurement harness beyond what the tool already had)
  assert.match(probe, /const buildMeasureExpr = \(projectPath\)/);
  assert.match(probe, /const measureExpr = buildMeasureExpr\(project\.projectPath\);/);
  // the default probe run stays fast: the ladder only runs behind the flag
  assert.match(probe, /if \(OPT\.ladder\) \{/);
});

// =====================================================================
// Sprint 86B (task-149) - Preview Cache GUI (Studio card) + the
// store-change invalidation feed: the SECOND GUI of phase 11
// (Performance & Scale) on the S86-A frame-cache engine (renderer/js/
// previewcache.js, commit 18a9f5f, READ-ONLY - the GUI COMPOSES the
// engine's policy, it never re-implements it; the executor wiring rides
// preview.js's additive S86B block). Same hermetic static-assert pattern
// as the blocks above; every test is two-arg (the four-arg VACUOUS trap).
// =====================================================================

test('S86-B: the section marker exists once, rides above every census marker, and carries ZERO setClipProp call sites', () => {
  const s86Marker = '// ---------- Sprint 86B (task-149): Preview Cache GUI (Studio card) + the store-change invalidation feed ----------';
  assert.equal(appJs.split(s86Marker).length - 1, 1, 'the S86B marker must occur exactly once');
  const s86Start = appJs.indexOf(s86Marker);
  assert.ok(s86Start > 0, 'the S86B section must exist');
  // the section writes NO clips: zero setClipProp call sites in its code
  // (the census bands do not move) - and writes NO history either (the feed
  // only reads the cache + the project)
  const s86End = appJs.indexOf('// ---------- Sprint 82B (task-140): Text Presets Browser GUI ----------', s86Start);
  assert.ok(s86End > s86Start, 'the section must close before the S82B census marker');
  const sectionCode = appJs
    .slice(s86Start, s86End)
    .split('\n')
    .filter((l) => !l.trimStart().startsWith('//'))
    .join('\n');
  const clipWrites = sectionCode.match(/setClipProp\(/g) || [];
  assert.equal(clipWrites.length, 0, 'the cache section carries ZERO setClipProp call sites (it writes no clips)');
  const historyWrites = sectionCode.match(/pushHistory\(/g) || [];
  assert.equal(historyWrites.length, 0, 'the cache section carries ZERO pushHistory call sites (the feed never mutates the project)');
  // the census bands stand: the section rides ABOVE every census marker
  // (the S85-B precedent - the newest section rides on top)
  const M82 = '// ---------- Sprint 82B (task-140): Text Presets Browser GUI ----------';
  const M71 = '// ---------- Sprint 71B (task-124): Shot/Color Matching GUI ----------';
  assert.ok(s86Start < appJs.indexOf(M82) && appJs.indexOf(M82) < appJs.indexOf(M71),
    'the S86B section rides above the S82B/S71B census markers');
  // the S85-B above-census pin stands untouched
  const s85Start = appJs.indexOf('// ---------- Sprint 85B (task-148): Scale Reporting in the Project-Health Dialog ----------');
  assert.ok(s85Start > 0 && s85Start < appJs.indexOf(M82), 'the S85B above-census pin stands');
  // the golden census bands (the S83 pin): my section moved no marker
  assert.ok(appJs.indexOf(M82) < appJs.indexOf('// ---------- Sprint 81B (task-139): Text Effects GUI ----------'),
    'the S82B marker still rides above the S81B marker');
});

test('S86-B: the card ids + boot wiring + the 1s stats tick exist (one Studio card, no health rows)', () => {
  for (const id of ['pvc-card', 'pvc-enabled', 'pvc-budget', 'pvc-clear', 'pvc-stats', 'pvc-warmup', 'pvc-status']) {
    assert.ok(htmlIds.has(id), `#${id} must exist in index.html`);
  }
  assert.match(html, /<div class="card" id="pvc-card">/);
  assert.match(html, /data-i18n="pvc\.title">⚡ Preview cache<\/div>/);
  // the toggle markup rides the autoProxies precedent (checked default - the
  // engine's strict stance: only an explicit false disables)
  assert.match(html, /<input type="checkbox" id="pvc-enabled" checked>/);
  // the discrete action feedback is aria-live; the per-second stats block is
  // deliberately NOT (the csc/tp status-line stance - it would spam AT)
  assert.match(html, /id="pvc-status" class="pvc-status" aria-live="polite"/);
  assert.ok(!/id="pvc-stats"[^>]*aria-live/.test(html), 'the stats readout must carry NO aria-live');
  // boot wiring + the feed subscription + the live tick
  assert.match(appJs, /wirePreviewCache\(\); \/\/ Sprint 86B \(task-149\)/, 'boot must wire the card');
  assert.match(appJs, /function wirePreviewCache\(\) \{/);
  assert.match(appJs, /pvcStatsTimer = setInterval\(renderPreviewCacheStats, 1000\);/, 'the readout rides a 1s tick (the autosave-timer precedent)');
  assert.match(appJs, /on\('change', pvcOnStoreChange\); \/\/ the invalidation feed rides the store's change path/);
  assert.match(appJs, /onLocaleChange\(\(\) => renderPreviewCacheStats\(\)\);/);
  // the clear action is ONE click, in-app (no native dialogs - the trap pin)
  const wireStart = appJs.indexOf('function wirePreviewCache() {');
  const wireCode = appJs.slice(wireStart, wireStart + 3200);
  assert.ok(!/confirm\(|prompt\(/.test(wireCode), 'the clear action must be one click, in-app');
});

test('S86-B: the executor wiring is additive - gate, off path, blit contract and eligibility pinned (preview.js source shape)', () => {
  // the engine rides a separate named import (the S82-A/S85-A precedent)
  assert.match(previewJs, /import \{ createFrameCache, buildFrameKey \} from '\.\/previewcache\.js';/);
  // the gate rides BEFORE the decode work in paintClip
  assert.match(previewJs, /if \(cachePaintGate\(clip, media, t, alpha, wipe\)\) return;\r?\n\s*const el = getEl\(media\);/);
  // THE OFF PATH TAKES THE LEGACY BRANCH (byte stability): the gate's first
  // check is the session/enabled guard - no engine traffic, no flag armed
  assert.match(previewJs, /function cachePaintGate\(clip, media, t, alpha, wipe\) \{\r?\n\s*cacheMissPending = null;\r?\n\s*if \(!cacheSession \|\| !cacheSession\.config\.enabled\) return false;/);
  // the layer never bakes alpha: the blit applies the SAME expression the
  // legacy draw applies (the legacy line stands untouched)
  assert.match(previewJs, /ctx\.globalAlpha = clamp\(alpha \* clip\.opacity, 0, 1\);/, 'the legacy alpha expression stands');
  assert.match(previewJs, /cacheBlitLayer\(layer, clamp\(alpha \* clip\.opacity, 0, 1\), wipe\);/);
  assert.match(previewJs, /function cacheBlitLayer\(layer, alphaTimesOpacity, wipe\) \{/);
  assert.match(previewJs, /ctx\.globalAlpha = alphaTimesOpacity;/, 'the blit alpha is blit-time math');
  // eligibility boundaries: keyframed clips (time-varying transform) + blur
  // fill (alpha compositing) stay on the legacy path
  assert.match(previewJs, /function cacheEligible\(clip\) \{/);
  assert.match(previewJs, /if \(Array\.isArray\(clip\.keyframes\) && clip\.keyframes\.length > 0\) return false;/);
  assert.match(previewJs, /return fit !== 'blur';/);
  // the miss path: build the layer, put + blit; a null layer falls through
  // to the untouched legacy draw (never a blank hole)
  assert.match(previewJs, /if \(cacheMissPending && cacheMissPending\.clipId === clip\.id\) \{/);
  assert.match(previewJs, /const cacheLayer = cacheBuildLayer\(clip, media, el, vw, vh, W, H, t\);/);
  assert.match(previewJs, /cachePutAndBlit\(cacheLayer, clip, media, t, alpha, wipe, W, H\);/);
  // the chroma perf guard refuses the put (never cache an unkeyed layer)
  assert.match(previewJs, /if \(!keyed\) return null;/);
  // the pixel mirror + watches drop together on every engine transition
  assert.match(previewJs, /function cacheDropKeys\(keys\) \{/);
  // the GUI/automation seams export
  for (const fn of ['previewCacheConfigure', 'previewCacheSetBudgetNow', 'previewCacheClearNow', 'previewCacheInvalidate', 'previewCacheStats', 'previewCacheConfigView', 'previewCacheEntrySnapshot', 'previewCacheWatchSnapshot', 'previewCacheCompositeOf']) {
    assert.match(previewJs, new RegExp(`export function ${fn}\\(`), `preview.js must export ${fn}`);
  }
});

test('S86-B: the invalidation feed maps the edit kinds it classifies (the mapping table pinned)', () => {
  assert.match(appJs, /function pvcInvalidateFromChange\(\) \{/);
  assert.match(appJs, /function pvcFeedClipDiffs\(clip, entryList, totals\) \{/);
  assert.match(appJs, /function pvcSyncBaselines\(referencedMedia, totals\) \{/);
  // the engine's OWN vocabulary rides a named import (compose, never
  // re-implement - the S85-B composed-predicates stance); planInvalidation
  // rides it too (the feed merges the planner's warnings channel - the
  // session wrapper's enabled path surfaces only directive-validation
  // warnings, smoke-observed S86-B)
  assert.match(appJs, /import \{\r?\n\s*COMPOSITE_INPUTS, classifyClipPropKey, computeCompositeHash, planInvalidation,\r?\n\s*DEFAULT_BUDGET_BYTES_EXPORT, DEFAULT_WARMUP_WINDOW_FRAMES_EXPORT\r?\n\} from '\.\/previewcache\.js';/);
  // the feed's single apply path: plan (warnings channel) + apply (executor
  // seam) + merge - the planner's warnings are never swallowed
  assert.match(appJs, /function pvcFeedRaw\(event\) \{\r?\n\s*const plan = planInvalidation\(event\);\r?\n\s*const r = preview\.previewCacheInvalidate\(event\);/);
  assert.match(appJs, /warnings: \[\.\.\.plan\.warnings, \.\.\.\(r\.warnings \|\| \[\]\)\]/);
  // clip vanished -> clipRemove (delete / track removal / split alike)
  assert.match(appJs, /pvcFeedEvent\(\{ kind: 'clipRemove', clipId \}, totals\);/);
  // style edit -> clipProp with BOTH composite contexts (the engine's
  // precise composite path: staleHash = the old hash when they differ)
  assert.match(appJs, /pvcFeedEvent\(\{ kind: 'clipProp', clipId: clip\.id, key: styleKey, previousComposite: prevComposite, nextComposite: live \}, totals\);/);
  // timing edit -> clipProp timing (clip-scope: the mapping moved)
  assert.match(appJs, /pvcFeedEvent\(\{ kind: 'clipProp', clipId: clip\.id, key: timingKey \}, totals\);/);
  // the timing fields the composite list cannot see (start/duration/inPoint)
  assert.match(appJs, /for \(const tk of \['start', 'duration', 'inPoint'\]\) \{/);
  // mediaId re-target -> the engine's unknown-key warning channel
  assert.match(appJs, /pvcFeedEvent\(\{ kind: 'clipProp', clipId: clip\.id, key: 'mediaId' \}, totals\);/);
  // media lifecycle + project format
  assert.match(appJs, /pvcFeedEvent\(\{ kind: 'mediaReplace', mediaId: m\.id \}, totals\);/);
  assert.match(appJs, /pvcFeedEvent\(\{ kind: 'mediaRemove', mediaId: id \}, totals\);/);
  assert.match(appJs, /pvcFeedEvent\(\{ kind: 'projectFormat', width: frame\.width, height: frame\.height, fps: frame\.fps \}, totals\);/);
  // the feed NEVER emits the engine's documented no-ops as junk (subtitle/
  // brand are per-frame overlays - the feed stays silent about them)
  const feedCode = appJs.slice(appJs.indexOf('function pvcInvalidateFromChange() {'), appJs.indexOf('function wirePreviewCache() {'));
  assert.ok(!/subtitleEdit|brandEdit/.test(feedCode), 'the feed must not emit the engine no-op kinds');
  // the feed skips an off session (byte stability) + never breaks the emit
  // chain (the i18n subscriber stance)
  assert.match(appJs, /if \(!view \|\| !view\.enabled\) return \{ events: 0, directives: 0, dropped: 0, warnings: \[\] \};/);
  assert.match(appJs, /function pvcOnStoreChange\(\) \{\r?\n\s*try \{\r?\n\s*pvcInvalidateFromChange\(\);/);
});

test('S86-B: the pvc i18n family resolves in both catalogs (zh house stance + coverage 100%)', () => {
  const zh = I18N.CATALOGS['zh-CN'];
  const en = I18N.CATALOGS.en;
  // every pvc.* literal t() key in app.js + every data-i18n pvc key in the
  // markup exists in BOTH catalogs
  const keys = new Set([...appJs.matchAll(/\bt\(\s*'(pvc\.[^']+)'/g)].map((m) => m[1]));
  for (const m of html.matchAll(/data-i18n(?:-title)?="(pvc\.[^"]+)"/g)) keys.add(m[1]);
  assert.ok(keys.size >= 14, `expected the pvc family, found ${keys.size} keys`);
  const missing = [];
  for (const k of keys) {
    if (typeof en[k] !== 'string' || en[k] === '') missing.push(`en:${k}`);
    if (typeof zh[k] !== 'string' || zh[k] === '') missing.push(`zh-CN:${k}`);
  }
  assert.deepEqual(missing, [], 'pvc-family keys missing from the catalogs');
  // the help row pair
  for (const loc of ['en', 'zh-CN']) {
    for (const k of ['help.row.cache', 'help.row.cache.keys']) {
      assert.equal(typeof I18N.CATALOGS[loc][k], 'string', `${loc}.${k} must exist`);
      assert.ok(I18N.CATALOGS[loc][k].length > 0, `${loc}.${k} must not be empty`);
    }
  }
  // the help row registers directly under the text-presets row
  assert.match(appJs, /\[t\('help\.row\.textpresets'\), t\('help\.row\.textpresets\.keys'\)\],\r?\n\s*\/\/ Sprint 86B \(task-149\): Preview cache GUI[^\r\n]*\r?\n\s*\[t\('help\.row\.cache'\), t\('help\.row\.cache\.keys'\)\],/);
  // the zh house stance: no ASCII straight quotes, no sprint/task tokens
  const tokenRe = /\bS\d{1,2}[A-C]?\b|\btask-\d+|\b冲刺\b/;
  const SQ = String.fromCharCode(34);
  const offenders = [];
  for (const k of Object.keys(en)) {
    if (!k.startsWith('pvc.') && !k.startsWith('help.row.cache')) continue;
    if (zh[k].includes(SQ)) offenders.push(`straight:${k}`);
    if (tokenRe.test(zh[k])) offenders.push(`token:${k}`);
    if (tokenRe.test(en[k])) offenders.push(`en-token:${k}`);
  }
  assert.deepEqual(offenders, [], 'S86-B zh/en strings must carry no straight quotes / sprint tokens');
  // the stats honesty strings: the hint names the live-traffic source in
  // BOTH catalogs, the off line names the byte-stable legacy path
  assert.match(en['pvc.hint'], /repaints/);
  assert.ok(zh['pvc.hint'].includes('重绘'), 'the zh hint must name the repaint source');
  assert.ok(en['pvc.off'].includes('byte-stable'));
  assert.ok(zh['pvc.off'].includes('字节稳定'));
  // the coverage bar stands at 100% with the new family
  const rep = I18N.coverageReport();
  assert.equal(rep.pct, 100);
  assert.deepEqual(rep.missing, []);
});

test('S86-B: the stats readout renders the engine counters (no fabricated stats) + the warm-up line quotes the engine export', () => {
  assert.match(appJs, /function renderPreviewCacheStats\(\) \{/);
  assert.match(appJs, /const s = preview\.previewCacheStats\(\);/);
  // the five rows ride the engine stat fields verbatim
  assert.match(appJs, /\[t\('pvc\.stats\.hits'\), s \? String\(s\.hits\) : '0'\],/);
  assert.match(appJs, /\[t\('pvc\.stats\.misses'\), s \? String\(s\.misses\) : '0'\],/);
  assert.match(appJs, /\[t\('pvc\.stats\.rate'\), s \? Math\.round\(s\.hitRate \* 100\) \+ '%' : '0%'\],/);
  assert.match(appJs, /\[t\('pvc\.stats\.inuse'\), `\$\{mib\(s \? s\.usedBytes : 0\)\} \/ \$\{mib\(view\.budgetBytes\)\} MiB`\],/);
  assert.match(appJs, /\[t\('pvc\.stats\.entries'\), s \? String\(s\.entryCount\) : '0'\]/);
  // the warm-up line quotes the engine's export (never a hardcoded window)
  assert.match(appJs, /warm\.textContent = t\('pvc\.warmup', \{ n: DEFAULT_WARMUP_WINDOW_FRAMES_EXPORT \}\);/);
  // the disabled readout says the legacy path; the pre-configure frame stays
  // empty (no session yet is NOT "off")
  assert.match(appJs, /host\.textContent = t\('pvc\.off'\);/);
  assert.match(appJs, /if \(!view\) \{ host\.textContent = ''; if \(warm\) warm\.textContent = ''; return; \}/);
  // persistence: the prefs ride ui-prefs with the STRICT enabled stance
  // (only an explicit false disables - the autoProxies precedent) and the
  // pixels never persist (the session-only design comment stands)
  assert.match(appJs, /prefs\.previewCacheEnabled !== false/);
  assert.match(appJs, /writeUiPrefs\(\{ previewCacheEnabled: box\.checked \}\)/);
  assert.match(appJs, /writeUiPrefs\(\{ previewCacheBudgetMiB: v \}\)/);
  assert.match(appJs, /session-only by design \(the proxy-registry precedent\)/);
});

test('S86-B: the dev hooks exist and ride above ingestLoudnessMeasure (the adjacencies stand)', () => {
  assert.match(appJs, /getCacheSession: \(\) => \{/);
  assert.match(appJs, /cacheSetEnabledNow: \(on\) => \{/);
  assert.match(appJs, /cacheSetBudgetNow: \(bytes\) => \{/);
  assert.match(appJs, /cacheClearNow: \(\) => \{/);
  assert.match(appJs, /cacheIngestEditNow: \(event\) => pvcFeedRaw\(event\),/);
  // my hook block rides between tlySetLayoutNow and getScaleReport, and the
  // S85B hook keeps its direct adjacency to the S82B block (the pin stands)
  assert.match(appJs, /tlySetLayoutNow[\s\S]{0,3000}?getCacheSession/);
  assert.match(appJs, /cacheIngestEditNow[\s\S]{0,4500}?getScaleReport/);
  assert.match(appJs, /getScaleReport: \(\) => scaleReportData\(\),\r?\n\s*\/\/ Sprint 82B \(task-140\)/);
  // the last-key pin + the S82B/S81B adjacencies stand
  assert.match(appJs, /ingestLoudnessMeasure\s*\n\s+\};/);
  assert.match(appJs, /tpDeleteNow[\s\S]{0,2500}?ingestLoudnessMeasure\s*\n\s+\};/);
  assert.match(appJs, /txeSetEffectsNow[\s\S]{0,400}?ingestLoudnessMeasure\s*\n\s+\};/);
  // the hook lines carry no setClipProp (comments stripped - the census
  // discipline)
  const hookStart = appJs.indexOf('getCacheSession: () => {');
  const hookEnd = appJs.indexOf('getScaleReport: () => scaleReportData()');
  const hookCode = appJs.slice(hookStart, hookEnd)
    .split('\n')
    .filter((l) => !l.trimStart().startsWith('//'))
    .join('\n');
  assert.equal((hookCode.match(/setClipProp\(/g) || []).length, 0, 'the cache hooks carry no setClipProp');
});

test('S86-B: the .pvc-* CSS block is namespaced at EOF (collision census + no new motion)', () => {
  const css = read('renderer/css/style.css');
  const start = css.indexOf('/* ---------- Sprint 86B');
  assert.ok(start > 0, 'the S86B CSS block must be appended');
  const stripped = css.slice(start).replace(/\/\*[\s\S]*?\*\//g, ''); // comments out (the S81-B pattern)
  assert.match(stripped, /\.pvc-stats \{/);
  assert.match(stripped, /\.pvc-row \{/);
  assert.match(stripped, /\.pvc-k \{/);
  assert.match(stripped, /\.pvc-v \{/);
  assert.match(stripped, /\.pvc-note \{/);
  assert.match(stripped, /\.pvc-status \{/);
  // the collision census (the S47+ convention): the block rides .pvc-* only
  for (const ns of ['.sc-', '.csc-', '.lut-', '.cm-', '.ag-', '.lk-', '.gg-', '.kt-', '.tt-', '.cs-', '.tl-', '.tly-', '.tp-', '.dks-', '.dk-']) {
    assert.ok(!stripped.includes(ns), `the S86-B block must not use the ${ns}* namespace`);
  }
  // no new motion (the reduced-motion roster is unchanged)
  assert.ok(!/transition\s*:/.test(stripped), 'S86-B CSS must not introduce transitions');
  assert.ok(!/animation\s*:/.test(stripped), 'S86-B CSS must not introduce animations');
  assert.ok(!/@keyframes/.test(stripped), 'S86-B CSS must not introduce keyframes');
});

test('S86-B: the README feature stack leads with the preview-cache bullet', () => {
  const readme = fs.readFileSync(nodePath.join(ROOT, 'README.md'), 'utf8');
  const idx = readme.indexOf('- **⚡ Preview cache (S86-B)**');
  assert.ok(idx > 0, 'the README must carry the S86-B feature bullet');
  const scaleIdx = readme.indexOf('- **📈 Scale model in Project health (S85-B)**');
  assert.ok(scaleIdx > 0 && idx < scaleIdx, 'the newest bullet rides on top of the feature stack');
});

// =====================================================================
// Sprint 87B (task-150) - Memory Hygiene GUI (the project-health dialog's
// 🧠 section): the THIRD GUI of phase 11 (Performance & Scale) on the S87-A
// memory-hygiene engine (renderer/js/memoryguard.js, commit e699154,
// READ-ONLY - the GUI COMPOSES memoryGuardReport, it never re-implements
// its math; the confirmed trim rides the store's additive getHistoryStats /
// trimHistoryTo API). Same hermetic static-assert pattern as the blocks
// above; every test is two-arg (the four-arg VACUOUS trap).
// =====================================================================

const s87Marker = '// ---------- Sprint 87B (task-150): Memory Hygiene GUI (Project-health dialog section) ----------';

test('S87-B: the section marker exists once, rides above every census marker, and carries ZERO setClipProp / pushHistory call sites', () => {
  assert.equal(appJs.split(s87Marker).length - 1, 1, 'the S87B marker must occur exactly once');
  const s87Start = appJs.indexOf(s87Marker);
  assert.ok(s87Start > 0, 'the S87B section must exist');
  // the section writes NO clips and NO history: zero setClipProp AND zero
  // pushHistory call sites in its code (the trim rides store.trimHistoryTo)
  const s87End = appJs.indexOf('// ---------- Sprint 86B (task-149): Preview Cache GUI (Studio card) + the store-change invalidation feed ----------', s87Start);
  assert.ok(s87End > s87Start, 'the section must close before the S86B marker');
  const sectionCode = appJs
    .slice(s87Start, s87End)
    .split('\n')
    .filter((l) => !l.trimStart().startsWith('//'))
    .join('\n');
  assert.equal((sectionCode.match(/setClipProp\(/g) || []).length, 0, 'the memory section carries ZERO setClipProp call sites (it writes no clips - the census bands do not move)');
  assert.equal((sectionCode.match(/pushHistory\(/g) || []).length, 0, 'the memory section carries ZERO pushHistory call sites (the trim is not an edit)');
  // the census bands stand: the section rides ABOVE every census marker
  // (the S85-B/S86-B precedent - the newest section rides on top)
  const M82 = '// ---------- Sprint 82B (task-140): Text Presets Browser GUI ----------';
  const M71 = '// ---------- Sprint 71B (task-124): Shot/Color Matching GUI ----------';
  assert.ok(s87Start < appJs.indexOf(M82) && appJs.indexOf(M82) < appJs.indexOf(M71),
    'the S87B section rides above the S82B/S71B census markers');
  // the S85-B/S86-B above-census pins stand untouched
  const s85Start = appJs.indexOf('// ---------- Sprint 85B (task-148): Scale Reporting in the Project-Health Dialog ----------');
  const s86Start = appJs.indexOf('// ---------- Sprint 86B (task-149): Preview Cache GUI (Studio card) + the store-change invalidation feed ----------');
  assert.ok(s85Start > 0 && s85Start < appJs.indexOf(M82), 'the S85B above-census pin stands');
  assert.ok(s86Start > s85Start && s86Start < appJs.indexOf(M82), 'the S86B above-census pin stands');
  // the S87B section rides above the S86B section (newest on top)
  assert.ok(s87Start < s86Start, 'the S87B section rides above the S86B section');
});

test('S87-B: the memoryguard engine is COMPOSED (import pinned), not re-implemented', () => {
  // the engine rides a separate named import (the S82-A/S85-A/S86-A precedent)
  assert.match(appJs, /import \{ memoryGuardReport, HISTORY_COUNT_CAP \} from '\.\/memoryguard\.js';/);
  // the section composes the report on the live project + the REAL stack stats
  assert.match(appJs, /function memReportData\(\) \{/);
  assert.match(appJs, /const stats = getHistoryStats\(\); \/\/ the REAL stack state \(the S87B additive API\)/);
  assert.match(appJs, /const report = memoryGuardReport\(\{/);
  assert.match(appJs, /project: state\.project,/);
  assert.match(appJs, /history: \{ count: stats\.count, bytes: stats\.bytes \},/);
  assert.match(appJs, /targetDepth: HISTORY_COUNT_CAP \/\/ the promise depth \(the engine's export - not a hardcoded 60\)/);
  // the section must not re-implement the engine's math: no cap literal, no
  // threshold fractions, no snapshot formula in the section's code lines
  const s87End = appJs.indexOf('// ---------- Sprint 86B (task-149): Preview Cache GUI (Studio card) + the store-change invalidation feed ----------', appJs.indexOf(s87Marker));
  const sectionCode = appJs
    .slice(appJs.indexOf(s87Marker), s87End)
    .split('\n')
    .filter((l) => !l.trimStart().startsWith('//'))
    .join('\n');
  assert.ok(!/288\s*\*\s*1024|HISTORY_MAX|JSON\.stringify\([^)]*\)\.length\s*\*\s*2/.test(sectionCode),
    'the section must not re-implement the cap/snapshot math (the engine owns them)');
  assert.ok(!/0\.8|0\.5|DEPTH_WATCH|DEPTH_WARN/.test(sectionCode.replace(/Math\.max\(0, Math\.min\(1, ratio\)\) \* 100/g, '')),
    'the section must not re-derive the severity threshold fractions (the engine owns them)');
});

test('S87-B: the health-dialog section renders from the composed report + the store-change refresh + the boot wiring', () => {
  // renderProjectHealth calls the mem renderer (the S27 scan path AND the
  // onLocaleChange re-render cover the section - the S85-B placement precedent)
  assert.match(appJs, /renderScaleSection\(d\.list\);\r?\n\s*\/\/ Sprint 87B \(task-150\): the 🧠 memory-hygiene section rides the same scan/);
  assert.match(appJs, /renderMemSection\(d\.list\);/);
  assert.match(appJs, /function renderMemSection\(host\) \{/);
  assert.match(appJs, /function buildMemBlock\(\) \{/);
  // the rows ride the dialog's existing conventions (.dks-* geometry + the
  // .dk-chip color language + the four-band severity labels)
  assert.match(appJs, /row\.className = 'dks-row';/);
  assert.match(appJs, /const MEM_SEV_KEY = Object\.freeze\(\{\r?\n\s*ok: 'mem\.sev\.ok', watch: 'mem\.sev\.watch', warn: 'mem\.sev\.warn', critical: 'mem\.sev\.critical'\r?\n\}\);/);
  assert.match(appJs, /Object\.assign\(chip\.style, memChipInk\(severity\)\);/);
  // the honesty line rides the section head (the S85-B modelnote convention)
  assert.match(appJs, /hint\.textContent = t\('mem\.hint'\);/);
  // the budget bar: fill width from the engine's ratio, ink from the severity
  assert.match(appJs, /bar\.className = 'mem-bar';/);
  assert.match(appJs, /fill\.className = 'mem-bar-fill';/);
  assert.match(appJs, /fill\.style\.width = \(Math\.max\(0, Math\.min\(100, ratio \* 100\)\)\) \+ '%';/);
  assert.match(appJs, /fill\.style\.background = memChipInk\(h\.severity\)\.color;/);
  // the refresh: the store-change subscription (wrapped - the subscriber
  // stance) + the in-place block replacement + the post-trim refresh
  assert.match(appJs, /function memOnStoreChange\(\) \{\r?\n\s*try \{/);
  assert.match(appJs, /on\('change', memOnStoreChange\); \/\/ the section refresh rides the store's change path/);
  assert.match(appJs, /host\.replaceChild\(block, memSectionEl\)/);
  // the boot wiring: the confirm dialog is built BEFORE wireModalFocus() (the
  // S19-B adoption) and the refresh feed is wired in boot
  assert.match(appJs, /wireMemTrimConfirm\(\);\r?\n\s*wireMemHygiene\(\);\r?\n\s*wireModalFocus\(\);/);
  assert.match(appJs, /function wireMemTrimConfirm\(\) \{\r?\n\s*buildMemTrimConfirmDialog\(\); \/\/ BEFORE wireModalFocus\(\) in boot\(\) - S19-B adoption/);
  assert.match(appJs, /function wireMemHygiene\(\) \{/);
});

test('S87-B: the trim action requires the in-app confirm - no direct trim, no native dialog, empty/noop guarded', () => {
  // trimHistoryTo is CALLED from exactly two places in app.js: the confirm's
  // ok-button path (memTrimConfirmApply) - plus the dev hook's explicit
  // action (memTrimNow, the same call the ok button rides). The import line
  // carries the export (no call); there is NO third path.
  const calls = appJs.split('trimHistoryTo(').length - 1;
  assert.equal(calls, 2, 'trimHistoryTo is called exactly twice: the confirm apply + the dev hook');
  assert.match(appJs, /getHistoryStats, trimHistoryTo \/\/ Sprint 87B \(task-150\)/, 'the store import must carry the additive API');
  assert.match(appJs, /function memTrimConfirmApply\(\) \{[\s\S]{0,700}const ok = trimHistoryTo\(p\.target\); \/\/ the S87B additive store API/);
  // the confirm dialog is a runtime-built house modal (the S47 skeleton
  // convention): id'd root, cancel takes autofocus, Esc cancels THIS dialog
  assert.match(appJs, /root\.id = 'mem-trim-confirm-modal';/);
  assert.match(appJs, /cancelBtn\.setAttribute\('data-autofocus', ''\); \/\/ safe default: cancel takes focus/);
  assert.match(appJs, /root\.addEventListener\('keydown', \(e\) => \{\r?\n\s*if \(e\.key === 'Escape'\) \{ e\.preventDefault\(\); e\.stopPropagation\(\); closeMemTrimConfirm\(\); \}/);
  // the ok button is the ONLY GUI path to the trim
  assert.match(appJs, /okBtn\.addEventListener\('click', \(\) => \{ memTrimConfirmApply\(\); \}\);/);
  // NO native dialogs on the path (the S47/S48 trap pins - comments stripped)
  const s87End = appJs.indexOf('// ---------- Sprint 86B (task-149): Preview Cache GUI (Studio card) + the store-change invalidation feed ----------', appJs.indexOf(s87Marker));
  const sectionCode = appJs
    .slice(appJs.indexOf(s87Marker), s87End)
    .split('\n')
    .filter((l) => !l.trimStart().startsWith('//'))
    .join('\n');
  assert.ok(!/\bconfirm\s*\(|\bprompt\s*\(|\balert\s*\(/.test(sectionCode),
    'the memory-hygiene section must never ride a native dialog');
  // the button never trims directly: it opens the confirm; the empty/noop
  // shapes toast instead (the pvc-clear no-op precedent)
  assert.match(appJs, /trimBtn\.addEventListener\('click', openMemTrim\);/);
  assert.match(appJs, /if \(!stats\.count\) \{ toast\(t\('mem\.trim\.empty'\), 'info'\); return; \}/);
  assert.match(appJs, /if \(target >= stats\.count\) \{ toast\(t\('mem\.trim\.noop'\), 'info'\); return; \}/);
  assert.match(appJs, /if \(!h\.measured \|\| !Number\.isInteger\(h\.safeDepth\) \|\| h\.safeDepth < 1\) \{/);
  // the confirm states exactly what is lost (kept vs dropped lines)
  assert.match(appJs, /d\.kept\.textContent = t\('mem\.trim\.confirm\.kept', \{ n: target \}\);/);
  assert.match(appJs, /d\.dropped\.textContent = t\('mem\.trim\.confirm\.dropped', \{ n: memTrimPending\.dropped \}\);/);
});

test('S87-B: the store additive API is additive (store.js source shape + the untouched cap literals)', () => {
  const storeJs = read('renderer/js/store.js');
  assert.match(storeJs, /export function getHistoryStats\(\) \{\r?\n\s*return \{ count: history\.length, bytes: historyBytes \};\r?\n\}/);
  assert.match(storeJs, /export function trimHistoryTo\(depth\) \{/);
  // the trim rides trimHistory's OWN shift discipline (the oldest leaves first)
  assert.match(storeJs, /while \(history\.length > n\) historyBytes -= history\.shift\(\)\.bytes;/);
  // the additive section never emits + never pushes history (freeing memory
  // is not an edit)
  const addStart = storeJs.indexOf('// ---------- Sprint 87B (task-150): memory hygiene surface (ADDITIVE) ----------');
  assert.ok(addStart > 0, 'the additive store section must exist');
  const addCode = storeJs.slice(addStart)
    .split('\n')
    .filter((l) => !l.trimStart().startsWith('//'))
    .join('\n');
  assert.ok(!/emit\(|pushHistory\(/.test(addCode), 'the additive API never emits and never pushes history');
  // the S51 cap literals stand untouched (the memoryguard mirror pins them)
  assert.match(storeJs, /const HISTORY_MAX = 60;/);
  assert.match(storeJs, /const HISTORY_MAX_BYTES = 288 \* 1024 \* 1024;/);
});

test('S87-B: the budget bar + severity + signal rows compose the engine data (the honest labels)', () => {
  // the depth guidance: the engine's safeDepth at the current size + the
  // erosion severity on the depthLoss > 0 path (the transcript-heavy shape)
  assert.match(appJs, /t\('mem\.value\.depth', \{ safe: h\.safeDepth, cap: h\.countCap \}\)/);
  assert.match(appJs, /const depthSev = h\.depthLoss > 0 \? h\.severity : 'ok';/);
  assert.match(appJs, /t\('mem\.value\.depthloss', \{ n: h\.depthLoss \}\)/);
  // the projectSizeCeiling guidance rides the report's retention ceiling
  assert.match(appJs, /const ceil = report\.retention && report\.retention\.ceiling;/);
  assert.match(appJs, /t\('mem\.value\.ceiling', \{ depth: ceil\.effectiveDepth, size: formatBytes\(ceil\.maxEntryBytes\) \}\)/);
  // the measured/projection honesty split on the budget row
  assert.match(appJs, /const measured = !!\(h\.actual && h\.actual\.bytes !== null\);/);
  assert.match(appJs, /used: formatBytes\(measured \? h\.actual\.bytes : h\.fullStackBytes\),/);
  // the pressure signals: the engine's FIXED order + the id->label map + the
  // estimated-vs-measured label from the engine's OWN flags
  assert.match(appJs, /const MEM_SIGNAL_KEY = Object\.freeze\(\{\r?\n\s*autosave: 'mem\.signal\.autosave', libraries: 'mem\.signal\.libraries',\r?\n\s*'word-timings': 'mem\.signal\.wordtimings', artifacts: 'mem\.signal\.artifacts'\r?\n\}\);/);
  assert.match(appJs, /for \(const s of \(Array\.isArray\(report\.signals\) \? report\.signals : \[\]\)\) \{/);
  assert.match(appJs, /function memMeasureLabel\(s\) \{\r?\n\s*if \(s\.measured \|\| s\.measurement === 'caller-provided'\) return t\('mem\.label\.measured'\);\r?\n\s*return t\('mem\.label\.estimated'\);/);
  // the engine's warnings render VERBATIM (the mediaorg-style reservation)
  assert.match(appJs, /line\.className = 'mem-warn-line';\r?\n\s*line\.textContent = w;/);
  // the word-timings heaviest-cue seam + the library hot-kinds note ride
  // the engine's structured data
  assert.match(appJs, /t\('mem\.signal\.words\.heavy', \{ n: s\.heaviestCues\.length, top: formatBytes\(s\.heaviestCues\[0\]\.bytes\) \}\)/);
  assert.match(appJs, /t\('mem\.signal\.libraries\.hot', \{ kinds: hot\.join\(', '\) \}\)/);
});

test('S87-B: the mem i18n family resolves in both catalogs (zh house stance + coverage 100%)', () => {
  const zh = I18N.CATALOGS['zh-CN'];
  const en = I18N.CATALOGS.en;
  // every mem.* / help.row.memory* literal key in app.js exists in BOTH
  // catalogs - the t() call literals AND the MEM_SEV_KEY/MEM_SIGNAL_KEY
  // constant literals (the dynamic lookup tables)
  const keys = new Set([...appJs.matchAll(/\bt\(\s*'((?:mem\.|help\.row\.)[^']+)'/g)].map((m) => m[1])
    .filter((k) => k.startsWith('mem.') || k.startsWith('help.row.memory')));
  for (const m of appJs.matchAll(/'(mem\.sev\.[a-z]+|mem\.signal\.[a-z.]+)'/g)) keys.add(m[1]);
  assert.ok(keys.size >= 35, `expected the mem family in app.js, found ${keys.size} keys`);
  const missing = [];
  for (const k of keys) {
    if (typeof en[k] !== 'string' || en[k] === '') missing.push(`en:${k}`);
    if (typeof zh[k] !== 'string' || zh[k] === '') missing.push(`zh-CN:${k}`);
  }
  assert.deepEqual(missing, [], 'mem-family keys missing from the catalogs');
  // the help row pair (the house pattern HAS a health-dialog help row)
  for (const loc of ['en', 'zh-CN']) {
    for (const k of ['help.row.memory', 'help.row.memory.keys']) {
      assert.equal(typeof I18N.CATALOGS[loc][k], 'string', `${loc}.${k} must exist`);
      assert.ok(I18N.CATALOGS[loc][k].length > 0, `${loc}.${k} must not be empty`);
    }
  }
  // the help row registers in the media group, directly under the scale row
  assert.match(appJs, /\[t\('help\.row\.scale'\), t\('help\.row\.scale\.keys'\)\],\r?\n\s*\/\/ Sprint 87B \(task-150\): the 🧠 memory-hygiene section inside the health scan\r?\n\s*\[t\('help\.row\.memory'\), t\('help\.row\.memory\.keys'\)\],/);
  // the zh house stance: no ASCII straight quotes, no sprint/task tokens (BOTH
  // catalogs - the S86-B pattern checks en too)
  const tokenRe = /\bS\d{1,2}[A-C]?\b|\btask-\d+|\b冲刺\b/;
  const SQ = String.fromCharCode(34);
  const offenders = [];
  for (const k of Object.keys(en)) {
    if (!k.startsWith('mem.') && !k.startsWith('help.row.memory')) continue;
    if (zh[k].includes(SQ)) offenders.push(`straight:${k}`);
    if (tokenRe.test(zh[k])) offenders.push(`token:${k}`);
    if (tokenRe.test(en[k])) offenders.push(`en-token:${k}`);
  }
  assert.deepEqual(offenders, [], 'S87-B zh/en strings must carry no straight quotes / sprint tokens');
  // the honesty strings: the hint names the reference incident in BOTH
  // catalogs (without internal tokens) + the estimated label says "never
  // process-heap"
  assert.match(en['mem.hint'], /20 of 60 steps/);
  assert.ok(zh['mem.hint'].includes('20 步'), 'the zh hint must name the reference erosion');
  assert.ok(en['mem.label.estimated'].includes('never process-heap'));
  assert.ok(zh['mem.label.estimated'].includes('绝非进程堆内存'));
  // the coverage bar stands at 100% with the new family
  const rep = I18N.coverageReport();
  assert.equal(rep.pct, 100);
  assert.deepEqual(rep.missing, []);
});

test('S87-B: the dev hooks exist and ride above ingestLoudnessMeasure (the adjacencies stand)', () => {
  assert.match(appJs, /getMemorySession: \(\) => memSessionData\(\),/);
  assert.match(appJs, /memTrimNow: \(depth\) => memTrimNow\(depth\),/);
  // my hook block rides between tlySetLayoutNow and getCacheSession (the
  // newest section on top) and the S86B/S85B/S82B adjacencies stand
  assert.match(appJs, /tlySetLayoutNow[\s\S]{0,3000}?getMemorySession/);
  assert.match(appJs, /getMemorySession[\s\S]{0,3000}?getCacheSession/);
  assert.match(appJs, /getScaleReport: \(\) => scaleReportData\(\),\r?\n\s*\/\/ Sprint 82B \(task-140\)/);
  // the last-key pin + the S82B/S81B adjacencies stand
  assert.match(appJs, /ingestLoudnessMeasure\s*\n\s+\};/);
  assert.match(appJs, /tpDeleteNow[\s\S]{0,2500}?ingestLoudnessMeasure\s*\n\s+\};/);
  assert.match(appJs, /txeSetEffectsNow[\s\S]{0,400}?ingestLoudnessMeasure\s*\n\s+\};/);
  // the hook lines carry no setClipProp (comments stripped - the census
  // discipline); the hooks are the explicit action, not a silent trim
  const hookStart = appJs.indexOf('getMemorySession: () => memSessionData(),');
  const hookEnd = appJs.indexOf('getCacheSession: () => {');
  const hookCode = appJs.slice(hookStart, hookEnd)
    .split('\n')
    .filter((l) => !l.trimStart().startsWith('//'))
    .join('\n');
  assert.equal((hookCode.match(/setClipProp\(/g) || []).length, 0, 'the memory hooks carry no setClipProp');
  // the session data + the explicit trim seam compose the section's functions
  assert.match(appJs, /function memSessionData\(\) \{\r?\n\s*const data = memReportData\(\);/);
  assert.match(appJs, /function memTrimNow\(depth\) \{/);
  assert.match(appJs, /const ok = trimHistoryTo\(n\);\r?\n\s*const after = getHistoryStats\(\);\r?\n\s*return \{ ok, before, after, dropped: before\.count - after\.count, freedBytes: before\.bytes - after\.bytes \};/);
});

test('S87-B: the .mem-* CSS block is namespaced at EOF (collision census + no new motion)', () => {
  const css = read('renderer/css/style.css');
  const start = css.indexOf('/* ---------- Sprint 87B');
  assert.ok(start > 0, 'the S87B CSS block must be appended');
  const stripped = css.slice(start).replace(/\/\*[\s\S]*?\*\//g, ''); // comments out (the S81-B pattern)
  assert.match(stripped, /\.mem-bar \{/);
  assert.match(stripped, /\.mem-bar-fill \{/);
  assert.match(stripped, /\.mem-warn-line \{/);
  assert.match(stripped, /\.mem-actions \{/);
  assert.match(stripped, /\.mem-confirm-line \{/);
  // the collision census (the S47+ convention): the block rides .mem-* only
  // (.mem-*/.mh-* censused ZERO across the renderer before this block)
  for (const ns of ['.sc-', '.csc-', '.lut-', '.cm-', '.ag-', '.lk-', '.gg-', '.kt-', '.tt-', '.cs-', '.tl-', '.tly-', '.tp-', '.dks-', '.dk-', '.pvc-', '.mh-']) {
    assert.ok(!stripped.includes(ns), `the S87-B block must not use the ${ns}* namespace`);
  }
  // no new motion (the reduced-motion roster is unchanged)
  assert.ok(!/transition\s*:/.test(stripped), 'S87-B CSS must not introduce transitions');
  assert.ok(!/animation\s*:/.test(stripped), 'S87-B CSS must not introduce animations');
  assert.ok(!/@keyframes/.test(stripped), 'S87-B CSS must not introduce keyframes');
});

test('S87-B: the README feature stack leads with the memory-hygiene bullet', () => {
  const readme = fs.readFileSync(nodePath.join(ROOT, 'README.md'), 'utf8');
  const idx = readme.indexOf('- **🧠 Memory hygiene (S87-B)**');
  assert.ok(idx > 0, 'the README must carry the S87-B feature bullet');
  const cacheIdx = readme.indexOf('- **⚡ Preview cache (S86-B)**');
  assert.ok(cacheIdx > 0 && idx < cacheIdx, 'the newest bullet rides on top of the feature stack');
});

// =====================================================================
// Sprint 88B (task-151) - Startup Deferrals + Startup Report: the FOURTH
// GUI of phase 11 (Performance & Scale) on the S88-A startup-phase ledger
// engine (renderer/js/startuptrace.js, commit 42d08ac, READ-ONLY - the GUI
// COMPOSES the engine's ledger/verdict/plan/regression/baseline surfaces,
// it never re-implements them; the boot deferrals apply the engine's
// DEFERRAL_CANDIDATES as DATA, honouring every risk note). Same hermetic
// static-assert pattern as the blocks above; every test is two-arg (the
// four-arg VACUOUS trap).
// =====================================================================

const s88Marker = '// ---------- Sprint 88B (task-151): Startup Deferrals + Startup Report (Project-health dialog section) ----------';

test('S88-B: the section marker exists once, rides above every census marker, and carries ZERO setClipProp / pushHistory call sites', () => {
  assert.equal(appJs.split(s88Marker).length - 1, 1, 'the S88B marker must occur exactly once');
  const s88Start = appJs.indexOf(s88Marker);
  assert.ok(s88Start > 0, 'the S88B section must exist');
  // the section writes NO clips and NO history: zero setClipProp AND zero
  // pushHistory call sites in its code (the deferred batch wires listeners
  // and re-renders - it edits nothing)
  const s88End = appJs.indexOf(s87Marker, s88Start);
  assert.ok(s88End > s88Start, 'the section must close before the S87B marker');
  const sectionCode = appJs
    .slice(s88Start, s88End)
    .split('\n')
    .filter((l) => !l.trimStart().startsWith('//'))
    .join('\n');
  assert.equal((sectionCode.match(/setClipProp\(/g) || []).length, 0, 'the startup section carries ZERO setClipProp call sites (it writes no clips - the census bands do not move)');
  assert.equal((sectionCode.match(/pushHistory\(/g) || []).length, 0, 'the startup section carries ZERO pushHistory call sites (it writes no history)');
  // the census bands stand: the section rides ABOVE every census marker
  const M82 = '// ---------- Sprint 82B (task-140): Text Presets Browser GUI ----------';
  const M71 = '// ---------- Sprint 71B (task-124): Shot/Color Matching GUI ----------';
  assert.ok(s88Start < appJs.indexOf(M82) && appJs.indexOf(M82) < appJs.indexOf(M71),
    'the S88B section rides above the S82B/S71B census markers');
  // the S85-B/S86-B/S87-B above-census pins stand untouched
  const s85Start = appJs.indexOf('// ---------- Sprint 85B (task-148): Scale Reporting in the Project-Health Dialog ----------');
  const s86Start = appJs.indexOf('// ---------- Sprint 86B (task-149): Preview Cache GUI (Studio card) + the store-change invalidation feed ----------');
  assert.ok(s85Start > 0 && s85Start < appJs.indexOf(M82), 'the S85B above-census pin stands');
  assert.ok(s86Start > s85Start && s86Start < appJs.indexOf(M82), 'the S86B above-census pin stands');
  assert.ok(appJs.indexOf(s87Marker) > s88Start, 'the S88B section rides above the S87B section (newest on top)');
});

test('S88-B: the startuptrace engine is COMPOSED (import pinned), not re-implemented', () => {
  // the engine rides a separate named import (the S85-A/S86-A/S87-A precedent)
  assert.match(appJs, /import \{\r?\n\s*createLedger, startupVerdict, deferralPlan, regressionCheck,\r?\n\s*serializeBaseline, parseBaseline, BOOT_PHASES\r?\n\} from '\.\/startuptrace\.js';/);
  // the session ledger composes the eager + deferred feeds (the engine's
  // input-order contract: the ledger is a measurement record)
  assert.match(appJs, /function stLedgerNow\(\) \{\r?\n\s*return createLedger\(\[\.\.\.stFeed, \.\.\.stDeferredFeed\]\);\r?\n\}/);
  assert.match(appJs, /verdict: startupVerdict\(ledger\),/);
  assert.match(appJs, /plan: deferralPlan\(ledger\),/);
  // the section must not re-implement the engine's math: no budget literal,
  // no warn-band fraction, no tolerance literal in the section's code lines
  const s88End = appJs.indexOf(s87Marker, appJs.indexOf(s88Marker));
  const sectionCode = appJs
    .slice(appJs.indexOf(s88Marker), s88End)
    .split('\n')
    .filter((l) => !l.trimStart().startsWith('//'))
    .join('\n');
  assert.ok(!/2500|2250|DEFAULT_REGRESS_TOLERANCE|phaseBudgets/.test(sectionCode),
    'the section must not re-implement the budget/warn-band/tolerance constants nor fabricate per-phase budgets (the engine owns them)');
});

test('S88-B: the deferral decision record matches the applied deferrals in boot + the deferred batch', () => {
  // the decision table: seven candidates, five applied + two skipped, every
  // entry carrying its reason key (the engine's plan is DATA - the GUI
  // decides; a skipped candidate with a reason is a legitimate outcome)
  assert.match(appJs, /const ST_DEFERRAL_DECISIONS = Object\.freeze\(\[\r?\n\s*Object\.freeze\(\{ phase: 'library-restore', applied: true, reasonKey: 'startup\.reason\.library' \}\),\r?\n\s*Object\.freeze\(\{ phase: 'card-wiring', applied: true, reasonKey: 'startup\.reason\.cardwiring' \}\),\r?\n\s*Object\.freeze\(\{ phase: 'dialog-build', applied: false, reasonKey: 'startup\.reason\.dialogbuild' \}\),\r?\n\s*Object\.freeze\(\{ phase: 'dev-hooks', applied: false, reasonKey: 'startup\.reason\.devhooks' \}\),\r?\n\s*Object\.freeze\(\{ phase: 'queue-restore', applied: true, reasonKey: 'startup\.reason\.queue' \}\),\r?\n\s*Object\.freeze\(\{ phase: 'tour-setup', applied: true, reasonKey: 'startup\.reason\.tour' \}\),\r?\n\s*Object\.freeze\(\{ phase: 'version-status', applied: true, reasonKey: 'startup\.reason\.version' \}\)\r?\n\]\);/);
  // the deferred batch records every applied phase with deferred: true
  assert.match(appJs, /async function stDeferredBoot\(\) \{/);
  assert.match(appJs, /stDeferredFeed\.push\(\{ phase: 'queue-restore', durationMs: performance\.now\(\) - tQueue, deferred: true \}\);/);
  assert.match(appJs, /stDeferredFeed\.push\(\{ phase: 'library-restore', durationMs: performance\.now\(\) - tLib, deferred: true \}\);/);
  assert.match(appJs, /stDeferredFeed\.push\(\{ phase: 'card-wiring', durationMs: performance\.now\(\) - tCards, deferred: true \}\);/);
  assert.match(appJs, /stDeferredFeed\.push\(\{ phase: 'tour-setup', durationMs: performance\.now\(\) - tTour, deferred: true \}\);/);
  assert.match(appJs, /stDeferredFeed\.push\(\{ phase: 'version-status', durationMs: performance\.now\(\) - tVer, deferred: true \}\);/);
  // boot's deferral point: the batch is kicked off (void) before the
  // welcome-open await - past the first-render phase, concurrent with the
  // remaining eager boot
  assert.match(appJs, /THE DEFERRAL POINT/);
  assert.match(appJs, /void stDeferredBoot\(\);\r?\n\r?\n\s*await openWelcome\(\);/);
  // the card-wiring split's eager half: wireWelcome stays in boot, directly
  // above the tour-deferral comment (the deferred batch carries wireTour())
  assert.match(appJs, /wireWelcome\(\);\r?\n\s*\/\/ Sprint 88B \(task-151\): wireTour\(\) rides the deferred batch/);
  // the verbatim card-wiring bodies ride the batch (the boot pins key off
  // the call literals - order preserved)
  assert.match(appJs, /const tCards = performance\.now\(\);\r?\n\s*wireMediaOrg\(\);   \/\/ Sprint 18B: bulk bar \+ album bar wiring/);
  assert.match(appJs, /wireTextPresetsCard\(\); \/\/ Sprint 82B[\s\S]{0,800}?stDeferredFeed\.push\(\{ phase: 'card-wiring'/);
  // the SKIPPED candidates stay eager: the dialog-build adjacency pin (the
  // S19-B adoption chain) and the dev-hooks install stand untouched
  assert.match(appJs, /wireMemTrimConfirm\(\);\r?\n\s*wireMemHygiene\(\);\r?\n\s*wireModalFocus\(\);/, 'the S87-B adjacency pin stands');
  assert.match(appJs, /window\.__novacut = \{/, 'the dev-hooks install stays eager (the engine dev-hooks candidate skipped - zero production cost)');
  // the skipped decisions' reasons are documented in the section head
  assert.match(appJs, /dialog-build SKIPPED \(low risk\)/);
  assert.match(appJs, /dev-hooks SKIPPED \(low risk\)/);
});

test('S88-B: the boot feed marks every eager phase in registry order + the deferred batch records deferred entries', () => {
  // the feed helper: one performance.now() delta per phase (the engine's
  // createLedger input shape - the feed is deliberately cheap)
  assert.match(appJs, /let stMark = performance\.now\(\);\r?\n\s*const stPhase = \(id\) => \{/);
  assert.match(appJs, /stFeed\.push\(\{ phase: id, durationMs: now - stMark \}\);/);
  // every eager phase mark exists, in boot order (the registry's non-
  // deferrable phases + the two the split leaves eager)
  const marks = [...appJs.matchAll(/stPhase\('([a-z-]+)'\)/g)].map((m) => m[1]);
  assert.deepEqual(marks, [
    'project-init', 'locale', 'media-token', 'font-dir', 'preview-init',
    'timeline-init', 'props-init', 'core-wiring', 'shortcuts', 'dialog-build',
    'focus-menus', 'first-render', 'store-hooks', 'autosave-arm',
    'welcome-open', 'dev-hooks'
  ], 'the eager feed marks the 16 non-deferred phases in boot order');
  // the deferred batch records exactly five deferred entries (the applied
  // candidates), each carrying deferred: true
  const deferred = [...appJs.matchAll(/stDeferredFeed\.push\(\{ phase: '([a-z-]+)', durationMs: performance\.now\(\) - t\w+, deferred: true \}\);/g)].map((m) => m[1]);
  assert.deepEqual(deferred, ['queue-restore', 'library-restore', 'card-wiring', 'tour-setup', 'version-status'], 'the deferred batch records the five applied candidates');
});

test('S88-B: the health-dialog startup rows render from the composed ledger data (the S27 scan path)', () => {
  // renderProjectHealth calls the startup renderer (the S27 scan path AND
  // the onLocaleChange re-render cover the section - the S85-B/S87-B
  // placement precedent)
  assert.match(appJs, /renderMemSection\(d\.list\);\r?\n\s*\/\/ Sprint 88B \(task-151\): the 🚀 startup-report section rides the same scan/);
  assert.match(appJs, /renderStartupSection\(d\.list\);/);
  assert.match(appJs, /function renderStartupSection\(host\) \{/);
  assert.match(appJs, /function buildStartupBlock\(\) \{/);
  // the rows ride the dialog's existing conventions (.dks-* geometry + the
  // .dk-chip color language + the health.status.* labels)
  assert.match(appJs, /row\.className = 'dks-row';/);
  assert.match(appJs, /Object\.assign\(chip\.style, HEALTH_CHIP_STYLE\[chipStatus\]\);/);
  assert.match(appJs, /chip\.textContent = t\(SCALE_STATUS_KEY\[chipStatus\]\);/);
  // the honesty contract: the hint rides the section head; the savings carry
  // the engine's OWN savingSource labels (measured vs plan estimate)
  assert.match(appJs, /hint\.textContent = t\('startup\.hint'\);/);
  assert.match(appJs, /c\.savingSource === 'measured' \? t\('startup\.label\.measured'\) : t\('startup\.label\.estimate'\)/);
  // the phase table walks the engine registry (the stable contract) and
  // skips phases the feed has not recorded (honest partials)
  assert.match(appJs, /for \(const p of BOOT_PHASES\) \{/);
  assert.match(appJs, /if \(!e\) continue; \/\/ not recorded in this session's feed \(yet\)/);
  // the pending head never shows a verdict the ledger cannot back
  assert.match(appJs, /const headSev = data\.pending \? 'ok' : sev;/);
  // the regression row + the engine recommendations compose the engine data
  assert.match(appJs, /stRegress\.ok \? 'ok' : 'warn'/);
  assert.match(appJs, /r\.action === 'defer-past-first-paint' \? t\('startup\.action\.defer'\) : t\('startup\.action\.investigate'\)/);
});

test('S88-B: the baseline persists through the engine envelope + the house ui-prefs (absent stays absent)', () => {
  assert.match(appJs, /const ST_BASELINE_KEY = 'startupBaseline'; \/\/ the house ui-prefs key \(absent stays absent until the first write\)/);
  // the engine shapes the bytes; the GUI stamps host/capturedAt at persist
  // time (the engine's documented consumer contract)
  assert.match(appJs, /serializeBaseline\(stLedgerNow\(\), \{ meta: \{ host: stHostLine\(\), capturedAt: new Date\(\)\.toISOString\(\) \} \}\)/);
  // the FIRST session records the reference; junk is refused (all-or-nothing),
  // never silently overwritten
  assert.match(appJs, /if \(stored === undefined \|\| stored === null\) \{/);
  assert.match(appJs, /await writeUiPrefs\(\{ \[ST_BASELINE_KEY\]: env \}\);/);
  assert.match(appJs, /stBaseline = parseBaseline\(stored\); \/\/ THROWS on junk - the refusal rides the catch/);
  // the regression check rides the engine (the default tolerance - no
  // fabricated literal, no phaseBudgets; the section only READS the engine's
  // toleranceMs off the regression result for the catalog copy)
  assert.match(appJs, /stRegress = regressionCheck\(stLedgerNow\(\), stBaseline\);/);
  const s88End = appJs.indexOf(s87Marker, appJs.indexOf(s88Marker));
  const sectionCode = appJs
    .slice(appJs.indexOf(s88Marker), s88End)
    .split('\n')
    .filter((l) => !l.trimStart().startsWith('//'))
    .join('\n');
  assert.equal((sectionCode.match(/toleranceMs:\s*[\d.]/g) || []).length, 0, 'the section rides the engine default tolerance (no fabricated numeric literal)');
  // the prefs I/O never breaks the app (the house writeUiPrefs stance)
  assert.match(appJs, /stBaselineError = true; \/\/ refused or prefs unreadable: honestly "not recorded"/);
});

test('S88-B: the startup i18n family resolves in both catalogs (zh house stance + coverage 100%)', () => {
  const zh = I18N.CATALOGS['zh-CN'];
  const en = I18N.CATALOGS.en;
  // every startup.* / help.row.startup* literal key in app.js exists in BOTH
  // catalogs - the t() call literals AND the dynamic lookups (the verdict
  // template + the phase-label template + the decision reason keys)
  const keys = new Set([...appJs.matchAll(/\bt\(\s*'((?:startup\.|help\.row\.)[^']+)'/g)].map((m) => m[1])
    .filter((k) => k.startsWith('startup.') || k.startsWith('help.row.startup')));
  keys.add('startup.verdict.pass');
  keys.add('startup.verdict.warn');
  keys.add('startup.verdict.fail');
  for (const p of ['project-init', 'locale', 'media-token', 'font-dir', 'preview-init',
    'timeline-init', 'props-init', 'core-wiring', 'card-wiring', 'tour-setup',
    'shortcuts', 'dialog-build', 'focus-menus', 'library-restore', 'first-render',
    'store-hooks', 'version-status', 'queue-restore', 'autosave-arm',
    'welcome-open', 'dev-hooks']) keys.add(`startup.phase.${p}`);
  for (const m of appJs.matchAll(/reasonKey: '([^']+)'/g)) keys.add(m[1]);
  assert.ok(keys.size >= 55, `expected the startup family in app.js, found ${keys.size} keys`);
  const missing = [];
  for (const k of keys) {
    if (typeof en[k] !== 'string' || en[k] === '') missing.push(`en:${k}`);
    if (typeof zh[k] !== 'string' || zh[k] === '') missing.push(`zh-CN:${k}`);
  }
  assert.deepEqual(missing, [], 'startup-family keys missing from the catalogs');
  // the help row pair (the house pattern HAS a health-dialog help row)
  for (const loc of ['en', 'zh-CN']) {
    for (const k of ['help.row.startup', 'help.row.startup.keys']) {
      assert.equal(typeof I18N.CATALOGS[loc][k], 'string', `${loc}.${k} must exist`);
      assert.ok(I18N.CATALOGS[loc][k].length > 0, `${loc}.${k} must not be empty`);
    }
  }
  // the help row registers in the media group, directly under the memory row
  assert.match(appJs, /\[t\('help\.row\.memory'\), t\('help\.row\.memory\.keys'\)\],\r?\n\s*\/\/ Sprint 88B \(task-151\): the 🚀 startup-report section inside the health scan\r?\n\s*\[t\('help\.row\.startup'\), t\('help\.row\.startup\.keys'\)\],/);
  // the zh house stance: no ASCII straight quotes, no sprint/task tokens
  // (BOTH catalogs - the S87-B pattern checks en too)
  const tokenRe = /\bS\d{1,2}[A-C]?\b|\btask-\d+|\b冲刺\b/;
  const SQ = String.fromCharCode(34);
  const offenders = [];
  for (const k of Object.keys(en)) {
    if (!k.startsWith('startup.') && !k.startsWith('help.row.startup')) continue;
    if (zh[k].includes(SQ)) offenders.push(`straight:${k}`);
    if (tokenRe.test(zh[k])) offenders.push(`token:${k}`);
    if (tokenRe.test(en[k])) offenders.push(`en-token:${k}`);
  }
  assert.deepEqual(offenders, [], 'S88-B zh/en strings must carry no straight quotes / sprint tokens');
  // the coverage bar stands at 100% with the new family
  const rep = I18N.coverageReport();
  assert.equal(rep.pct, 100);
  assert.deepEqual(rep.missing, []);
});

test('S88-B: the dev hooks exist and ride above ingestLoudnessMeasure (the adjacencies stand)', () => {
  assert.match(appJs, /getStartupLedger: \(\) => stSessionData\(\),/);
  assert.match(appJs, /startupResetBaseline: \(\) => stResetBaselineNow\(\),/);
  // my hook block rides between tlySetLayoutNow and getMemorySession (the
  // newest section on top) and the S87B/S86B/S85B/S82B adjacencies stand
  assert.match(appJs, /tlySetLayoutNow[\s\S]{0,3000}?getStartupLedger/);
  assert.match(appJs, /getStartupLedger[\s\S]{0,1000}?getMemorySession/);
  assert.match(appJs, /getMemorySession[\s\S]{0,3000}?getCacheSession/);
  assert.match(appJs, /getScaleReport: \(\) => scaleReportData\(\),\r?\n\s*\/\/ Sprint 82B \(task-140\)/);
  // the last-key pin + the S82B/S81B adjacencies stand
  assert.match(appJs, /ingestLoudnessMeasure\s*\n\s+\};/);
  assert.match(appJs, /tpDeleteNow[\s\S]{0,2500}?ingestLoudnessMeasure\s*\n\s+\};/);
  assert.match(appJs, /txeSetEffectsNow[\s\S]{0,400}?ingestLoudnessMeasure\s*\n\s+\};/);
  // the hook lines carry no setClipProp (comments stripped - the census
  // discipline)
  const hookStart = appJs.indexOf('getStartupLedger: () => stSessionData(),');
  const hookEnd = appJs.indexOf('getMemorySession: () => memSessionData(),');
  const hookCode = appJs.slice(hookStart, hookEnd)
    .split('\n')
    .filter((l) => !l.trimStart().startsWith('//'))
    .join('\n');
  assert.equal((hookCode.match(/setClipProp\(/g) || []).length, 0, 'the startup hooks carry no setClipProp');
  // the session data + the baseline re-record seam compose the section's functions
  assert.match(appJs, /function stSessionData\(\) \{/);
  assert.match(appJs, /async function stResetBaselineNow\(\) \{/);
  assert.match(appJs, /pending: !stDeferredDone,/);
});

test('S88-B: the .stu-* CSS block is namespaced at EOF (collision census + no new motion)', () => {
  const css = read('renderer/css/style.css');
  const start = css.indexOf('/* ---------- Sprint 88B');
  assert.ok(start > 0, 'the S88B CSS block must be appended');
  const stripped = css.slice(start).replace(/\/\*[\s\S]*?\*\//g, ''); // comments out (the S81-B pattern)
  assert.match(stripped, /\.stu-table \{/);
  assert.match(stripped, /\.stu-tr \{/);
  assert.match(stripped, /\.stu-td \{/);
  assert.match(stripped, /\.stu-td-ms \{/);
  assert.match(stripped, /\.stu-td-defer \{/);
  // the collision census (the S47+ convention): the block rides .stu-* only
  // (.stu-* censused ZERO across the renderer before this block; the .mem-*/
  // .pvc-*/.dks-*/.dk-*/.mh-* namespaces stay with their owners)
  for (const ns of ['.sc-', '.csc-', '.lut-', '.cm-', '.ag-', '.lk-', '.gg-', '.kt-', '.tt-', '.cs-', '.tl-', '.tly-', '.tp-', '.dks-', '.dk-', '.pvc-', '.mem-', '.mh-']) {
    assert.ok(!stripped.includes(ns), `the S88-B block must not use the ${ns}* namespace`);
  }
  // no new motion (the reduced-motion roster is unchanged)
  assert.ok(!/transition\s*:/.test(stripped), 'S88-B CSS must not introduce transitions');
  assert.ok(!/animation\s*:/.test(stripped), 'S88-B CSS must not introduce animations');
  assert.ok(!/@keyframes/.test(stripped), 'S88-B CSS must not introduce keyframes');
});

test('S88-B: the README feature stack leads with the startup-report bullet', () => {
  const readme = fs.readFileSync(nodePath.join(ROOT, 'README.md'), 'utf8');
  const idx = readme.indexOf('- **🚀 Startup report (S88-B)**');
  assert.ok(idx > 0, 'the README must carry the S88-B feature bullet');
  const memIdx = readme.indexOf('- **🧠 Memory hygiene (S87-B)**');
  assert.ok(memIdx > 0 && idx < memIdx, 'the newest bullet rides on top of the feature stack');
});

// =====================================================================
// Sprint 89B (task-152) - Proxy Policy GUI: the FIFTH GUI of phase 11
// (Performance & Scale) on the S89-A proxy-policy engine (renderer/js/
// proxypolicy.js, commit 59dc264, READ-ONLY - the GUI COMPOSES
// planProxyBatch / recommendProxy / estimateProxy + the threshold/ladder
// constants as DATA, it never re-implements the policy; the engine NEVER
// executes - the plan rides the existing queue). Same hermetic static-
// assert pattern as the blocks above; every test is two-arg (the four-arg
// VACUOUS trap).
// =====================================================================

const s89Marker = '// ---------- Sprint 89B (task-152): Proxy Policy GUI (Studio card) + the queue proxy routing ----------';
const s88Marker89 = '// ---------- Sprint 88B (task-151): Startup Deferrals + Startup Report (Project-health dialog section) ----------';

test('S89-B: the section marker exists once, rides above the S88B marker + every census marker, and carries ZERO setClipProp / pushHistory call sites', () => {
  assert.equal(appJs.split(s89Marker).length - 1, 1, 'the S89B marker must occur exactly once');
  const s89Start = appJs.indexOf(s89Marker);
  assert.ok(s89Start > 0, 'the S89B section must exist');
  // the section writes NO clips and NO history: zero setClipProp AND zero
  // pushHistory call sites in its code (the card re-renders + the queue
  // enqueues - it edits nothing)
  const s89End = appJs.indexOf(s88Marker89, s89Start);
  assert.ok(s89End > s89Start, 'the section must close before the S88B marker');
  const sectionCode = appJs
    .slice(s89Start, s89End)
    .split('\n')
    .filter((l) => !l.trimStart().startsWith('//'))
    .join('\n');
  assert.equal((sectionCode.match(/setClipProp\(/g) || []).length, 0, 'the proxy-policy section carries ZERO setClipProp call sites (it writes no clips - the census bands do not move)');
  assert.equal((sectionCode.match(/pushHistory\(/g) || []).length, 0, 'the proxy-policy section carries ZERO pushHistory call sites (it writes no history)');
  // the census bands stand: the section rides ABOVE the S88B marker and
  // therefore above every census marker (all census markers sit below it)
  const M82 = '// ---------- Sprint 82B (task-140): Text Presets Browser GUI ----------';
  const M71 = '// ---------- Sprint 71B (task-124): Shot/Color Matching GUI ----------';
  assert.ok(s89Start < appJs.indexOf(s88Marker89) && appJs.indexOf(s88Marker89) < appJs.indexOf(M82) && appJs.indexOf(M82) < appJs.indexOf(M71),
    'the S89B section rides above the S88B/S82B/S71B markers (newest on top)');
  // the phase-11 above-census pins stand untouched
  const s86Start = appJs.indexOf('// ---------- Sprint 86B (task-149): Preview Cache GUI (Studio card) + the store-change invalidation feed ----------');
  assert.ok(s86Start > 0 && s86Start < appJs.indexOf(M82), 'the S86B above-census pin stands');
});

test('S89-B: the proxypolicy engine is COMPOSED (import + plan-shape pins), not re-implemented', () => {
  // the engine rides a separate named import (the S85-A/S86-A/S87-A/S88-A precedent)
  assert.match(appJs, /import \{\r?\n\s*planProxyBatch, recommendProxy, estimateProxy,\r?\n\s*PROXY_LADDER, PROXY_DEFAULT_TARGET_HEIGHT,\r?\n\s*PROXY_AUTO_4K_MIN_DIM, PROXY_AUTO_MIN_FILESIZE_BYTES,\r?\n\s*PROXY_AUTO_MIN_PIXEL_SECONDS, PROXY_AUTO_MIN_DURATION_SECONDS\r?\n\} from '\.\/proxypolicy\.js';/);
  // the section calls the engine's own APIs (the plan is THE engine's, the
  // rows are the engine's per-source recommendations, the estimates the
  // engine's labeled ones)
  const s89End = appJs.indexOf(s88Marker89, appJs.indexOf(s89Marker));
  const sectionCode = appJs
    .slice(appJs.indexOf(s89Marker), s89End)
    .split('\n')
    .filter((l) => !l.trimStart().startsWith('//'))
    .join('\n');
  assert.match(sectionCode, /const plan = planProxyBatch\(sources, opts\);/);
  assert.match(sectionCode, /const rec = recommendProxy\(src, opts\);/);
  assert.match(sectionCode, /const est = estimateProxy\(src, \{ height: rec\.proxy\.height, encoder: rec\.proxy\.encoder \}\);/);
  // no re-implementation: the engine's internal decision functions are never
  // re-declared in the section, and no threshold literal appears (the
  // constants ride the engine's exports; the /1e6//1e5//60 divisors are
  // unit RENDERING of engine data, never policy)
  assert.ok(!/function (classify|autoProxyQualifies|tierOf|snapDownHeight|factsOf|maxDimOf)\(/.test(sectionCode),
    'the section must not re-implement the engine decision functions');
  assert.ok(!/300e6|300000000|500 \* 1000 \* 1000|2160\b/.test(sectionCode),
    'the section must not hardcode a threshold literal (the engine owns them)');
  // the fired/skip/quality vocabularies are 1:1 maps over the engine's
  // CLOSED vocabularies (never re-derived)
  assert.match(sectionCode, /const PPX_FIRED_KEYS = Object\.freeze\(\{\r?\n\s*'4K\+ source': 'ppx\.fired\.dim',/);
  assert.match(sectionCode, /const PPX_SKIP_KEYS = Object\.freeze\(\{/);
  assert.match(sectionCode, /PPX_SKIP_KEYS\[rec\.skipReason\]/);
  assert.match(sectionCode, /PPX_FIRED_KEYS\[r\] \? t\(PPX_FIRED_KEYS\[r\]\) : r/);
});

test('S89-B: the card surface + boot wiring + the import hook ride the house slots', () => {
  // the surface ids exist in index.html (the global id census covers them;
  // the card rides directly under the S8A ⚡ Playback proxies card and above
  // the S86B pvc-card comment - the proxy family stays adjacent)
  for (const id of ['ppx-card', 'ppx-auto', 'ppx-target', 'ppx-generate', 'ppx-thresholds', 'ppx-plan', 'ppx-warnings', 'ppx-status']) {
    assert.ok(htmlIds.has(id), `#${id} must exist in index.html`);
  }
  assert.match(html, /data-i18n="proxy\.auto\.hint"[\s\S]{0,2200}?id="ppx-card"[\s\S]{0,7000}?id="pvc-card"/,
    'the 💧 card rides between ⚡ Playback proxies and the ⚡ Preview cache card');
  // static markup carries the data-i18n contract (the house walker)
  assert.match(html, /data-i18n="ppx\.title"/);
  assert.match(html, /data-i18n="ppx\.generate"/);
  assert.match(html, /data-i18n="ppx\.hint"/);
  // boot wiring: the card rides between wireProxyPrefs and wirePreviewCache
  // (the S86B slot precedent) inside the deferred card-wiring batch
  assert.match(appJs, /wireProxyPrefs\(\);[\s\S]{0,400}?wireProxyPolicy\(\); \/\/ Sprint 89B \(task-152\)[\s\S]{0,900}?wirePreviewCache\(\); \/\/ Sprint 86B/);
  assert.match(appJs, /function wireProxyPolicy\(\) \{/);
  // the import hook (the house HAS one - the maybeAutoProxy('import')
  // precedent): the opt-in pass rides the import tail
  assert.match(appJs, /void maybeAutoProxy\('import'\);[\s\S]{0,700}?ppxAutoImportPass\(added\);/);
  // the S8A card + its eager pass stay byte-intact (the compatibility decision)
  assert.match(appJs, /async function maybeAutoProxy\(reason\) \{/);
  assert.match(appJs, /await ensureProxy\(m\); \/\/ null on failure: preview keeps the original \(no toast by design\)/);
});

test('S89-B: the enqueue rides the EXISTING queue wiring (the funnel call + the pump routing, not the queue internals)', () => {
  // THE wiring call: both enqueue sites ride the S53-B funnel (the house
  // rule - EVERY app-side enqueue rides it), mapping the engine's
  // queue-compatible descriptors (label/path/settings + the v2 meta) onto
  // the funnel's spec shape
  assert.match(appJs, /const added = enqueueQueueJobs\(specs\); \/\/ the S53-B funnel: the house rule/, '💧 generate rides the funnel');
  assert.match(appJs, /const n = enqueueQueueJobs\(specs\); \/\/ the S53-B funnel: the house rule/, 'the auto-import pass rides the funnel');
  assert.match(appJs, /label: j\.label, path: j\.path, settings: j\.settings,\r?\n\s*priority: j\.priority, dependsOn: j\.dependsOn\.slice\(\)/);
  // the pump routes a settings.proxy head to the app-side executor instead
  // of the exporter (the exporter's render path is timeline-export-only);
  // the busy-gate keeps the remaining heads pooled (dock rows visible +
  // ✕-cancellable) while the chain runs
  assert.match(appJs, /if \(head\.settings && typeof head\.settings === 'object' && head\.settings\.proxy && typeof head\.settings\.proxy === 'object'\) \{\r?\n\s*if \(ppxChainJobs > 0\) return;[^\n]*\r?\n\s*schedPending\.splice\(schedPending\.indexOf\(head\), 1\);\r?\n\s*ppxRunProxyHead\(head\);\r?\n\s*return;\r?\n\s*\}/,
    'the pump routes proxy heads away from the exporter (busy-gate keeps them pooled)');
  // the routing branch sits INSIDE schedPump after the cycle gate (the S53-B pins stand)
  const pumpStart = appJs.indexOf('function schedPump() {');
  const pumpSlice = appJs.slice(pumpStart, pumpStart + 2600);
  assert.match(pumpSlice, /if \(head\.settings && typeof head\.settings === 'object' && head\.settings\.proxy/);
  assert.match(pumpSlice, /if \(queueCycle\) return;/);
  // the executor rides the S8A primitive (ensureProxy = registry + dedupe +
  // window.api.proxy), never a second render path
  assert.match(appJs, /outPath = await ensureProxy\(media\); \/\/ the S8A path: registry \+ dedupe \+ media:proxy/);
  assert.match(appJs, /const res = await window\.api\.proxy\(head\.path, mediaId\);/);
  // the serial executor chain + the batch sizing read the pool (the queue
  // internals stay untouched - the funnel's own functions are unmodified);
  // the chain settle re-pumps the scheduler (pooled proxy heads hand off)
  assert.match(appJs, /ppxChain = ppxChain\.then\(async \(\) => \{/);
  assert.match(appJs, /const ppxPooledProxyCount = \(\) => schedPending\.filter\(\(p\) =>/);
  assert.match(appJs, /ppxBatchTotal = ppxPooledProxyCount\(\) \+ 1; \/\/ \+1 = the in-hand head/);
  assert.match(appJs, /schedPump\(\); \/\/ a pooled proxy head may now be handable/);
  assert.match(appJs, /function enqueueQueueJobs\(specs\) \{/);
});

test('S89-B: skip reasons + fired predicates render through the 1:1 engine vocabularies (never silent)', () => {
  // the plan's rows carry EVERY source (recommendation OR skip reason)
  const s89End = appJs.indexOf(s88Marker89, appJs.indexOf(s89Marker));
  const sectionCode = appJs
    .slice(appJs.indexOf(s89Marker), s89End)
    .split('\n')
    .filter((l) => !l.trimStart().startsWith('//'))
    .join('\n');
  // the engine's 8 skip codes all map (the plan + recommendProxy vocabulary)
  for (const code of ['already-proxied', 'not-video', 'tiny-source', 'unknown-dimensions', 'below-thresholds', 'invalid-source', 'duplicate-id', 'target-at-or-above-source']) {
    assert.ok(sectionCode.includes(`'${code}': 'ppx.skip.${code}'`), `the skip map must carry ${code}`);
  }
  // an unmapped reason degrades to the engine's own token (never dropped)
  assert.match(sectionCode, /verdict\.textContent = PPX_SKIP_KEYS\[rec\.skipReason\] \? t\(PPX_SKIP_KEYS\[rec\.skipReason\]\) : String\(rec\.skipReason\);/);
  // the engine's warnings channel surfaces verbatim (the card area carries
  // them all; the toasts are capped, the S55-B precedent)
  assert.match(sectionCode, /wr\.textContent = String\(w\);/);
  assert.match(sectionCode, /for \(const w of plan\.warnings\.slice\(0, 3\)\) toast\(t\('ppx\.warnline', \{ w: String\(w\) \}\), 'warn', 5200\);/);
  // the empty plan is announced (never a silent no-op)
  assert.match(sectionCode, /ppxStatus\(t\('ppx\.generate\.none'\)\);/);
});

test('S89-B: the prefs ride ui-prefs - absent stays absent, the auto toggle is a strict opt-in', () => {
  // the wire reads the house prefs file; absent/junk stays OFF for the
  // strict opt-in (only an explicit true enables import-time enqueueing)
  assert.match(appJs, /ppxAutoPref = prefs\.proxyPolicyAuto === true;/);
  assert.match(appJs, /auto\.checked = ppxAutoPref;/);
  // the auto pass re-reads the prefs (the import path never trusts the cache)
  assert.match(appJs, /if \(prefs\.proxyPolicyAuto !== true\) return; \/\/ absent\/junk stays OFF \(the strict opt-in stance\)/);
  // writes happen ONLY on a real user change (absent stays absent until then)
  assert.match(appJs, /void writeUiPrefs\(\{ proxyPolicyAuto: ppxAutoPref \}\); \/\/ the first real write seeds the key/);
  assert.match(appJs, /void writeUiPrefs\(\{ proxyPolicyTargetHeight: v \}\);/);
  // the target control re-seeds from the snapped project resolution only
  // while the pref is absent (a stored rung wins)
  assert.match(appJs, /target\.value = String\(PROXY_LADDER\.includes\(stored\) \? stored : ppxSuggestTarget\(\)\);/);
  // the suggestion mirrors the engine's ladder data (no fabricated rung)
  assert.match(appJs, /for \(const rung of PROXY_LADDER\) if \(rung <= target\) return rung;/);
  assert.match(appJs, /return PROXY_LADDER\[PROXY_LADDER\.length - 1\];/);
});

test('S89-B: the proxy-policy i18n family resolves in both catalogs (zh house stance + coverage 100%)', () => {
  const zh = I18N.CATALOGS['zh-CN'];
  const en = I18N.CATALOGS.en;
  // every ppx.* / help.row.proxy-policy* literal in app.js (the t() call
  // literals AND the 1:1 vocabulary maps' values) + every data-i18n ppx.*
  // key in index.html exists in BOTH catalogs
  const keys = new Set([...appJs.matchAll(/'(ppx\.[^']+|help\.row\.proxy-policy(?:\.keys)?)'/g)].map((m) => m[1]));
  for (const m of html.matchAll(/data-i18n(?:-title)?="(ppx\.[^"]+)"/g)) keys.add(m[1]);
  assert.ok(keys.size >= 40, `expected the proxy-policy family across app.js + index.html, found ${keys.size} keys`);
  const missing = [];
  for (const k of keys) {
    if (typeof en[k] !== 'string' || en[k] === '') missing.push(`en:${k}`);
    if (typeof zh[k] !== 'string' || zh[k] === '') missing.push(`zh-CN:${k}`);
  }
  assert.deepEqual(missing, [], 'proxy-policy keys missing from the catalogs');
  // the help row pair (the house pattern: the Studio cards carry help rows)
  for (const loc of ['en', 'zh-CN']) {
    for (const k of ['help.row.proxy-policy', 'help.row.proxy-policy.keys']) {
      assert.equal(typeof I18N.CATALOGS[loc][k], 'string', `${loc}.${k} must exist`);
      assert.ok(I18N.CATALOGS[loc][k].length > 0, `${loc}.${k} must not be empty`);
    }
  }
  // the help row registers directly under the cache row (the S86B precedent)
  assert.match(appJs, /\[t\('help\.row\.cache'\), t\('help\.row\.cache\.keys'\)\],\r?\n\s*\/\/ Sprint 89B \(task-152\)[\s\S]{0,220}?\[t\('help\.row\.proxy-policy'\), t\('help\.row\.proxy-policy\.keys'\)\],/);
  // the zh house stance: no ASCII straight quotes, no sprint/task tokens
  // (BOTH catalogs - the S87-B/S88-B pattern checks en too)
  const tokenRe = /\bS\d{1,2}[A-C]?\b|\btask-\d+|\b冲刺\b/;
  const SQ = String.fromCharCode(34);
  const offenders = [];
  for (const k of keys) {
    if (zh[k].includes(SQ)) offenders.push(`straight:${k}`);
    if (tokenRe.test(zh[k])) offenders.push(`token:${k}`);
    if (tokenRe.test(en[k])) offenders.push(`en-token:${k}`);
  }
  assert.deepEqual(offenders, [], 'S89-B zh/en strings must carry no straight quotes / sprint tokens');
  // the coverage bar stands at 100% with the new family
  const rep = I18N.coverageReport();
  assert.equal(rep.pct, 100);
  assert.deepEqual(rep.missing, []);
});

test('S89-B: the dev hooks exist and ride above ingestLoudnessMeasure (the adjacencies stand)', () => {
  assert.match(appJs, /getProxyPolicySession: \(\) => ppxSessionData\(\),/);
  assert.match(appJs, /proxyPlanNow: \(\) => ppxPlanNow\(\),/);
  assert.match(appJs, /proxyGenerateNow: \(\) => ppxGenerateNow\(\),/);
  // my hook block rides between tlySetLayoutNow and getStartupLedger (the
  // newest section on top) and the S88B/S87B/S86B adjacencies stand
  assert.match(appJs, /tlySetLayoutNow[\s\S]{0,3000}?getProxyPolicySession/);
  assert.match(appJs, /getProxyPolicySession[\s\S]{0,2000}?getStartupLedger/);
  assert.match(appJs, /getStartupLedger[\s\S]{0,1000}?getMemorySession/);
  // the last-key pin + the S82B/S81B adjacencies stand (the span from my
  // hook block to the last key crosses the S88B/S87B/S86B/S85B/S82B/S81B
  // blocks - the 9000 budget still pins the order: my hooks ride ABOVE
  // every older block, and the last key stays last)
  assert.match(appJs, /ingestLoudnessMeasure\s*\n\s+\};/);
  assert.match(appJs, /proxyGenerateNow: \(\) => ppxGenerateNow\(\),[\s\S]{0,9000}?ingestLoudnessMeasure\s*\n\s+\};/);
  // the hook lines carry no setClipProp (comments stripped - the census
  // discipline)
  const hookStart = appJs.indexOf('getProxyPolicySession: () => ppxSessionData(),');
  const hookEnd = appJs.indexOf('getStartupLedger: () => stSessionData(),');
  const hookCode = appJs.slice(hookStart, hookEnd)
    .split('\n')
    .filter((l) => !l.trimStart().startsWith('//'))
    .join('\n');
  assert.equal((hookCode.match(/setClipProp\(/g) || []).length, 0, 'the proxy-policy hooks carry no setClipProp');
  // the session data + the recompute seam compose the section's functions
  assert.match(appJs, /function ppxSessionData\(\) \{/);
  assert.match(appJs, /function ppxPlanNow\(\) \{/);
  assert.match(appJs, /function ppxGenerateNow\(\) \{/);
  assert.match(appJs, /engine: \{\r?\n\s*ladder: PROXY_LADDER\.slice\(\),/);
});

test('S89-B: the .ppx-* CSS block is namespaced at EOF (collision census + no new motion)', () => {
  const css = read('renderer/css/style.css');
  const start = css.indexOf('/* ---------- Sprint 89B');
  assert.ok(start > 0, 'the S89B CSS block must be appended');
  const stripped = css.slice(start).replace(/\/\*[\s\S]*?\*\//g, ''); // comments out (the S81-B pattern)
  assert.match(stripped, /\.ppx-thresholds \{/);
  assert.match(stripped, /\.ppx-plan \{/);
  assert.match(stripped, /\.ppx-row \{/);
  assert.match(stripped, /\.ppx-rec \{/);
  assert.match(stripped, /\.ppx-skip \{/);
  assert.match(stripped, /\.ppx-status \{/);
  // the collision census (the S47+ convention): the block rides .ppx-* only
  // (.ppx-* censused ZERO across the renderer before this block; the
  // .sc-/.csc-/.lut-/.cm-/.ag-/.lk-/.gg-/.kt-/.tt-/.cs-/.tl-/.tly-/.tp-/.dks-/
  // .dk-/.pvc-/.mem-/.mh-/.stu-* namespaces stay with their owners)
  for (const ns of ['.sc-', '.csc-', '.lut-', '.cm-', '.ag-', '.lk-', '.gg-', '.kt-', '.tt-', '.cs-', '.tl-', '.tly-', '.tp-', '.dks-', '.dk-', '.pvc-', '.mem-', '.mh-', '.stu-']) {
    assert.ok(!stripped.includes(ns), `the S89-B block must not use the ${ns}* namespace`);
  }
  // no new motion (the reduced-motion roster is unchanged)
  assert.ok(!/transition\s*:/.test(stripped), 'S89-B CSS must not introduce transitions');
  assert.ok(!/animation\s*:/.test(stripped), 'S89-B CSS must not introduce animations');
  assert.ok(!/@keyframes/.test(stripped), 'S89-B CSS must not introduce keyframes');
});

test('S89-B: the README feature stack leads with the proxy-policy bullet', () => {
  const readme = fs.readFileSync(nodePath.join(ROOT, 'README.md'), 'utf8');
  const idx = readme.indexOf('- **💧 Proxy policy (S89-B)**');
  assert.ok(idx > 0, 'the README must carry the S89-B feature bullet');
  const startupIdx = readme.indexOf('- **🚀 Startup report (S88-B)**');
  assert.ok(startupIdx > 0 && idx < startupIdx, 'the newest bullet rides on top of the feature stack');
});

// =====================================================================
// Sprint 90B (task-153) - Lane Virtualization + Mini-map GUI: the LAST GUI
// of phase 11 (Performance & Scale) on the S90-A virtual-lane engine
// (renderer/js/lanemodel.js, commit c6947e3, READ-ONLY - timeline.js is the
// DOM-bound EXECUTOR that composes the engine's window math in its draw
// path; the engine never touches the canvas and the threshold literal never
// leaves the engine). Same hermetic static-assert pattern as the blocks
// above; every test is two-arg (the four-arg VACUOUS trap).
// =====================================================================

const s90Marker = '// ---------- Sprint 90B (task-153): Lane Virtualization + Mini-map GUI (timeline surfaces) ----------';
const s89Marker90 = '// ---------- Sprint 89B (task-152): Proxy Policy GUI (Studio card) + the queue proxy routing ----------';
const LM90 = await import('../renderer/js/lanemodel.js');

test('S90-B: the section marker exists once, rides above the S89B marker + every census marker, and carries ZERO setClipProp / pushHistory call sites', () => {
  assert.equal(appJs.split(s90Marker).length - 1, 1, 'the S90B marker must occur exactly once');
  const s90Start = appJs.indexOf(s90Marker);
  assert.ok(s90Start > 0, 'the S90B section must exist');
  // the section writes NO clips and NO history: zero setClipProp AND zero
  // pushHistory call sites in its code (the nav + hooks select and scroll -
  // neither is a clip-prop write; the census bands do not move)
  const s90End = appJs.indexOf(s89Marker90, s90Start);
  assert.ok(s90End > s90Start, 'the section must close before the S89B marker');
  const sectionCode = appJs
    .slice(s90Start, s90End)
    .split('\n')
    .filter((l) => !l.trimStart().startsWith('//'))
    .join('\n');
  assert.equal((sectionCode.match(/setClipProp\(/g) || []).length, 0, 'the lane section carries ZERO setClipProp call sites (timeline scroll/selection are not clip-prop writes)');
  assert.equal((sectionCode.match(/pushHistory\(/g) || []).length, 0, 'the lane section carries ZERO pushHistory call sites (it writes no history)');
  // the census bands stand: the section rides ABOVE the S89B marker and
  // therefore above every census marker (all census markers sit below it)
  const M82 = '// ---------- Sprint 82B (task-140): Text Presets Browser GUI ----------';
  const M71 = '// ---------- Sprint 71B (task-124): Shot/Color Matching GUI ----------';
  assert.ok(s90Start < appJs.indexOf(s89Marker90) && appJs.indexOf(s89Marker90) < appJs.indexOf(M82) && appJs.indexOf(M82) < appJs.indexOf(M71),
    'the S90B section rides above the S89B/S82B/S71B markers (newest on top)');
});

test('S90-B: the virtualization gate is COMPOSED from the lanemodel engine (never re-implemented) and routes the threshold edge', () => {
  // timeline.js imports the engine (the executor seam contract)
  assert.match(timelineJs, /import \{\r?\n\s*laneDrawPlan, shouldVirtualize, miniMapGeometry, miniMapDragTarget,\r?\n\s*timeToMiniMapX\r?\n\} from '\.\/lanemodel\.js';/);
  // THE gate is the engine's predicate; the per-paint seam is the engine's
  // laneDrawPlan (one call per paint - windows + tier + detail + metrics)
  assert.match(timelineJs, /shouldVirtualize\(cache\.nClips\)\.virtualize/);
  assert.match(timelineJs, /return laneDrawPlan\(cache\.layout, \{/);
  // the cache invalidates through the store's change path + the project identity
  assert.match(timelineJs, /on\('change', \(\) => \{ laneLayoutCache = null; \}\);/);
  assert.match(timelineJs, /laneLayoutCache\.project !== p/);
  // no re-implementation: the threshold literal never appears in timeline.js
  // (the engine owns VIRTUALIZE_THRESHOLD; the >= edge is the engine's)
  assert.ok(!/\b2000\b/.test(timelineJs), 'timeline.js must not re-implement the threshold literal');
  assert.ok(!/VIRTUALIZE_THRESHOLD\s*=/.test(timelineJs), 'timeline.js must not re-declare the threshold constant');
  // the legacy path below the threshold stays byte-identical (the pinned literals)
  assert.match(timelineJs, /const lodMetrics = computeLodMetrics\(sl\);/);
  assert.match(timelineJs, /lodTierNow = lodEffectiveTier\(lodTier\(\{/);
  assert.match(timelineJs, /for \(const clip of clipsSorted\(track\)\) \{\r?\n\s*drawClip\(clip, track, ty, sl\);/);
  // the windowed visit consumes the engine's windows; drawClip's own viewport
  // cull stays the safety net (the engine's documented degradation stance)
  assert.match(timelineJs, /for \(const w of lanePlan\.windows\) \{/);
  assert.match(timelineJs, /drawClip\(sorted\[ci\], track, ty, sl\);/);
  assert.match(timelineJs, /if \(x \+ w < headerRight \|\| x > sl \+ canvas\.width\) return;/);
  // behavioural edge: the engine's >= boundary routes threshold-1 legacy /
  // threshold windowed (the byte-stability edge the GUI rides)
  assert.equal(LM90.shouldVirtualize(LM90.VIRTUALIZE_THRESHOLD - 1).virtualize, false, 'threshold-1 keeps the untouched full-render path');
  assert.equal(LM90.shouldVirtualize(LM90.VIRTUALIZE_THRESHOLD).virtualize, true, 'threshold engages virtualization');
  assert.equal(LM90.shouldVirtualize(LM90.VIRTUALIZE_THRESHOLD + 1).virtualize, true);
});

test('S90-B: the timeline.js pinned literals stay untouched (the mirror-parity source pins re-asserted here)', () => {
  // the constants the scalemodel/lanemodel mirrors pin against timeline.js's
  // SOURCE TEXT - virtualization is additive around them (the suites re-run
  // these mirrors; this block re-asserts the literals directly)
  assert.match(timelineJs, /const HEADER_W = 186;/);
  assert.match(timelineJs, /const RULER_H = 34;/);
  assert.match(timelineJs, /const TRACK_GAP = 6;/);
  assert.match(timelineJs, /function pxPerSec\(\) \{ return 50 \* state\.zoom; \}/);
  assert.match(timelineJs, /clamp\(state\.zoom \* factor, 0\.2, 8\)/);
  assert.match(timelineJs, /HEADER_W \+ \(dur \+ 20\) \* pxPerSec\(\)/);
  assert.match(timelineJs, /KF_KEEP_W: 16,/);
  assert.ok(timelineJs.indexOf('// >>> LOD pure helpers') >= 0, 'the marked LOD pure block start stands');
  assert.ok(timelineJs.indexOf('// <<< LOD pure helpers <<<') > timelineJs.indexOf('// >>> LOD pure helpers'), 'the marked LOD pure block end stands');
});

test('S90-B: the mini-map strip is wired (markup + the engine model + the gestures + the paint cadence)', () => {
  // the surface exists (the global id census covers it) + the aria contract
  assert.ok(htmlIds.has('lane-minimap-canvas'), '#lane-minimap-canvas must exist in index.html');
  assert.match(html, /data-i18n-aria="lane\.minimap\.aria"/);
  // the strip rides the timeline panel (after the scroll area, before the footer close)
  assert.match(html, /id="timeline-scroll"[\s\S]{0,1200}?id="lane-minimap-canvas"[\s\S]{0,300}?<\/footer>/);
  // timeline.js paints the engine's model (the strip never re-implements the math)
  assert.match(timelineJs, /miniMapGeometry\(\{/);
  assert.match(timelineJs, /miniMapDragTarget\(e\.clientX - rect\.left, geo\)/);
  assert.match(timelineJs, /timeToMiniMapX\(state\.playhead, geo\)/);
  // the gestures: drag-to-scroll (direct manipulation) + click-to-seek + the cancel path
  assert.match(timelineJs, /minimapCanvas\.addEventListener\('pointerdown'/);
  assert.match(timelineJs, /minimapCanvas\.addEventListener\('pointermove'/);
  assert.match(timelineJs, /minimapCanvas\.addEventListener\('pointerup'/);
  assert.match(timelineJs, /minimapCanvas\.addEventListener\('pointercancel'/);
  assert.match(timelineJs, /scrollEl\.scrollLeft = miniDrag\.sl0 \+ \(dx \/ geo\.scale\) \* pxPerSec\(\);/);
  // the strip paints on the house cadence: the END of paintTimeline (the
  // rAF-throttled scroll repaints + the state-change repaints), never its own rAF
  assert.match(timelineJs, /updateInfo\(\);\r?\n\s*\/\/ Sprint 90B[\s\S]{0,220}?drawMiniMap\(sl\);/);
});

test('S90-B: the keyboard nav composes the engine targets (nextClipTarget + clipScrollTarget) on the fixed [ / ] keys', () => {
  assert.match(appJs, /function laneNavStep\(dir\) \{/);
  assert.match(appJs, /const res = nextClipTarget\(nav\.layout, pos, dir, view\);/);
  assert.match(appJs, /const res = clipScrollTarget\(layout\.layout, pos, view, \{ mode: 'auto' \}\);/);
  // the fixed keys ride the fallback switch; the remappable key roster is
  // unchanged (the map can never own '[' / ']' - no conflict surface)
  assert.match(appJs, /case '\[': e\.preventDefault\(\); laneNavStep\(-1\); return;/);
  assert.match(appJs, /case '\]': e\.preventDefault\(\); laneNavStep\(1\); return;/);
  const skM = /const SHORTCUT_KEYS = new Set\(\[([\s\S]*?)\]\);/.exec(appJs);
  assert.ok(skM, 'SHORTCUT_KEYS must exist');
  assert.ok(!skM[1].includes("'['") && !skM[1].includes("']'"), '[ / ] stay OUTSIDE the remappable key roster');
  // the hop rides the store's selection (never a clip-prop write) + the
  // engine's clamped scroll target
  assert.match(appJs, /selectClip\(clip\.id\); \/\/ the selection repaint = the brief flash/);
  assert.match(appJs, /if \(el\) el\.scrollLeft = res\.scrollX; \/\/ the engine's clamped target/);
  // the no-selection landing pad is documented in the section head
  assert.match(appJs, /no selection: the documented landing pad/);
});

test('S90-B: the lane i18n family resolves in both catalogs (zh house stance + coverage 100%)', () => {
  const zh = I18N.CATALOGS['zh-CN'];
  const en = I18N.CATALOGS.en;
  // every lane.* / help.row.lane* literal key in app.js + every data-i18n
  // lane.* key in index.html exists in BOTH catalogs
  const keys = new Set([...appJs.matchAll(/'(lane\.[^']+|help\.row\.lane(?:\.keys)?)'/g)].map((m) => m[1]));
  for (const m of html.matchAll(/data-i18n(?:-title|-aria|-ph|-html)?="(lane\.[^"]+)"/g)) keys.add(m[1]);
  assert.ok(keys.size >= 5, `expected the lane family across app.js + index.html, found ${keys.size} keys`);
  const missing = [];
  for (const k of keys) {
    if (typeof en[k] !== 'string' || en[k] === '') missing.push(`en:${k}`);
    if (typeof zh[k] !== 'string' || zh[k] === '') missing.push(`zh-CN:${k}`);
  }
  assert.deepEqual(missing, [], 'lane keys missing from the catalogs');
  // the help row pair (the house pattern: every surface carries help rows)
  for (const loc of ['en', 'zh-CN']) {
    for (const k of ['help.row.lane', 'help.row.lane.keys']) {
      assert.equal(typeof I18N.CATALOGS[loc][k], 'string', `${loc}.${k} must exist`);
      assert.ok(I18N.CATALOGS[loc][k].length > 0, `${loc}.${k} must not be empty`);
    }
  }
  // the help row registers directly under the proxy-policy row (the S89B precedent)
  assert.match(appJs, /\[t\('help\.row\.proxy-policy'\), t\('help\.row\.proxy-policy\.keys'\)\],\r?\n\s*\/\/ Sprint 90B \(task-153\)[\s\S]{0,220}?\[t\('help\.row\.lane'\), t\('help\.row\.lane\.keys'\)\],/);
  // the zh house stance: no ASCII straight quotes, no sprint/task tokens
  // (BOTH catalogs - the S87-B/S88-B/S89-B pattern checks en too)
  const tokenRe = /\bS\d{1,2}[A-C]?\b|\btask-\d+|\b冲刺\b/;
  const SQ = String.fromCharCode(34);
  const offenders = [];
  for (const k of keys) {
    if (zh[k].includes(SQ)) offenders.push(`straight:${k}`);
    if (tokenRe.test(zh[k])) offenders.push(`token:${k}`);
    if (tokenRe.test(en[k])) offenders.push(`en-token:${k}`);
  }
  assert.deepEqual(offenders, [], 'S90-B zh/en strings must carry no straight quotes / sprint tokens');
  // the coverage bar stands at 100% with the new family
  const rep = I18N.coverageReport();
  assert.equal(rep.pct, 100);
  assert.deepEqual(rep.missing, []);
});

test('S90-B: the dev hooks exist and ride above the S89B block (the adjacencies stand)', () => {
  // the hook block is deliberately compact (the S86-B tlyHook->getCacheSession
  // 3000 span crosses the whole chain - the block fits its remaining budget;
  // the two self-named hooks ride the object shorthand, the S90B section
  // carries the full adjacency record)
  assert.match(appJs, /getLaneSession: \(\) => laneSessionData\(\),\r?\n      laneScrollToNow,\r?\n      laneMiniMapNow,/);
  // my hook block rides between tlySetLayoutNow and getProxyPolicySession
  // (the newest section on top) and every older span budget stands
  assert.match(appJs, /tlySetLayoutNow[\s\S]{0,3000}?getLaneSession/);
  assert.match(appJs, /getLaneSession[\s\S]{0,1500}?getProxyPolicySession/);
  assert.match(appJs, /tlySetLayoutNow[\s\S]{0,3000}?getProxyPolicySession/, 'the S89-B pin stands');
  assert.match(appJs, /getProxyPolicySession[\s\S]{0,2000}?getStartupLedger/, 'the S88-B pin stands');
  assert.match(appJs, /getStartupLedger[\s\S]{0,1000}?getMemorySession/, 'the S87-B pin stands');
  // the last-key pin + the S82B/S81B adjacencies stand
  assert.match(appJs, /ingestLoudnessMeasure\s*\n\s+\};/);
  assert.match(appJs, /proxyGenerateNow: \(\) => ppxGenerateNow\(\),[\s\S]{0,9000}?ingestLoudnessMeasure\s*\n\s+\};/);
  assert.match(appJs, /tpDeleteNow[\s\S]{0,2500}?ingestLoudnessMeasure\s*\n\s+\};/);
  assert.match(appJs, /txeSetEffectsNow[\s\S]{0,400}?ingestLoudnessMeasure\s*\n\s+\};/);
  // the hook lines carry no setClipProp (comments stripped - the census discipline)
  const hookStart = appJs.indexOf('getLaneSession: () => laneSessionData(),');
  const hookEnd = appJs.indexOf('getProxyPolicySession: () => ppxSessionData(),');
  const hookCode = appJs.slice(hookStart, hookEnd)
    .split('\n')
    .filter((l) => !l.trimStart().startsWith('//'))
    .join('\n');
  assert.equal((hookCode.match(/setClipProp\(/g) || []).length, 0, 'the lane hooks carry no setClipProp');
  // the session + scroll + mini-map seams compose the section's functions
  assert.match(appJs, /function laneSessionData\(\) \{/);
  assert.match(appJs, /function laneScrollToNow\(target\) \{/);
  assert.match(appJs, /function laneMiniMapNow\(\) \{/);
  // the session data composes the engine's gate + cull model (not stale state)
  assert.match(appJs, /const gate = shouldVirtualize\(nClips\);/);
  assert.match(appJs, /const cw = nav \? cullWindows\(nav\.layout, view\) : null;/);
});

test('S90-B: the .lane-* CSS block is namespaced at EOF (collision census + no new motion)', () => {
  const css = read('renderer/css/style.css');
  const start = css.indexOf('/* ---------- Sprint 90B');
  assert.ok(start > 0, 'the S90B CSS block must be appended');
  // the collision census (the S47+ convention): .lane-* censused ZERO across
  // the renderer before this block
  assert.ok(!css.slice(0, start).includes('.lane-'), 'the .lane-* namespace must be zero across the renderer before this block');
  const stripped = css.slice(start).replace(/\/\*[\s\S]*?\*\//g, ''); // comments out (the S81-B pattern)
  assert.match(stripped, /\.lane-minimap \{/);
  // the other owners' namespaces stay theirs
  for (const ns of ['.sc-', '.csc-', '.lut-', '.cm-', '.ag-', '.lk-', '.gg-', '.kt-', '.tt-', '.cs-', '.tl-', '.tly-', '.tp-', '.dks-', '.dk-', '.pvc-', '.mem-', '.mh-', '.stu-', '.ppx-']) {
    assert.ok(!stripped.includes(ns), `the S90-B block must not use the ${ns}* namespace`);
  }
  // no new motion (the reduced-motion roster is unchanged)
  assert.ok(!/transition\s*:/.test(stripped), 'S90-B CSS must not introduce transitions');
  assert.ok(!/animation\s*:/.test(stripped), 'S90-B CSS must not introduce animations');
  assert.ok(!/@keyframes/.test(stripped), 'S90-B CSS must not introduce keyframes');
});

test('S90-B: the README feature stack leads with the lane-navigation bullet', () => {
  const readme = fs.readFileSync(nodePath.join(ROOT, 'README.md'), 'utf8');
  const idx = readme.indexOf('- **🧭 Lane navigation + mini-map (S90-B)**');
  assert.ok(idx > 0, 'the README must carry the S90-B feature bullet');
  const proxyIdx = readme.indexOf('- **💧 Proxy policy (S89-B)**');
  assert.ok(proxyIdx > 0 && idx < proxyIdx, 'the newest bullet rides on top of the feature stack');
});

// =====================================================================
// Sprint 91 (task-154) - phase-11 polish + a11y/i18n audit round 8:
// APPEND-only audit pins (the S83 pattern). No pre-existing pin was
// edited; every test is two-arg (the four-arg VACUOUS trap).
// =====================================================================

test('S91: the trim action hands focus back across the section refresh (the S83 hand-back stance, the S19-B stack)', () => {
  // the post-confirm path: the refresh REPLACED the trim button (the S19-B
  // restoreTo target detaches) - the rAF hand-back lands focus on the NEW
  // button AFTER the MutationObserver close-sweep runs
  assert.match(appJs, /requestAnimationFrame\(\(\) => \{\r?\n\s*const btn = memSectionEl && memSectionEl\.querySelector\('#mem-trim-btn'\);/);
  // the store-change path: focus sitting on the old trim button survives the
  // replaceChild refresh (autosave can land mid-focus)
  assert.match(appJs, /const hadTrimFocus = document\.activeElement && document\.activeElement\.id === 'mem-trim-btn';/);
  assert.match(appJs, /if \(hadTrimFocus\) \{\r?\n\s*const btn = block\.querySelector\('#mem-trim-btn'\);/);
  // the confirm modal keeps its S19-B adoption pins untouched: cancel takes
  // autofocus, Escape closes THIS dialog (root handler), the wireKeys sweep
  // stays belt-and-braces
  assert.match(appJs, /cancelBtn\.setAttribute\('data-autofocus', ''\); \/\/ safe default: cancel takes focus/);
  assert.match(appJs, /if \(memTrimDlg && !memTrimDlg\.root\.classList\.contains\('hidden'\)\) closeMemTrimConfirm\(\);/);
});

test('S91: the phase-11 readout semantics ride the house list/img stance (bar hidden, rows listed, canvas imaged)', () => {
  // the mem budget bar is decorative paint of the budget row's own text
  assert.match(appJs, /bar\.setAttribute\('aria-hidden', 'true'\);/);
  // the startup phase table rows ride the block's role="list" semantics
  assert.match(appJs, /headRow\.setAttribute\('role', 'listitem'\);/);
  assert.match(appJs, /row\.setAttribute\('role', 'listitem'\); \/\/ S91: one list item per phase row/);
  // the proxy plan rows + the cache stats rows ride list semantics too
  // (scoped to the phase-11 slices - the pattern rides elsewhere app-wide)
  const s91P11 = appJs.slice(appJs.indexOf('// ---------- Sprint 90B (task-153): Lane Virtualization + Mini-map GUI (timeline surfaces) ----------'),
    appJs.indexOf('// ---------- Sprint 82B (task-140): Text Presets Browser GUI ----------'));
  assert.equal((s91P11.match(/host\.setAttribute\('role', 'list'\);/g) || []).length, 2,
    'the ppx plan host + the pvc stats host both ride role="list"');
  assert.equal((s91P11.match(/row\.setAttribute\('role', 'listitem'\); \/\/ S91: one list item per/g) || []).length, 3,
    'the ppx + pvc + stu rows all ride role="listitem" (the S91-tagged lines)');
  // the mini-map canvas reaches assistive tech as an image (the kt-card
  // canvas precedent) with the translated lane.minimap.aria label
  assert.match(html, /<canvas id="lane-minimap-canvas" class="lane-minimap" role="img" data-i18n-aria="lane\.minimap\.aria" aria-label="Timeline overview"><\/canvas>/);
});

test('S91: the zh terminology unification stands (one panel term, the house cue term) and the coverage bar holds', () => {
  const zh = I18N.CATALOGS['zh-CN'];
  // the Studio panel keeps ONE zh term across the phase-11 help rows (the
  // house 工作室面板 stance) + the house card .keys shape (→ separator)
  assert.equal(zh['help.row.cache'], '⚡ 预览缓存 —— 预览的内存帧缓存（工作室面板）');
  assert.equal(zh['help.row.cache.keys'], '工作室面板 → ⚡ 预览缓存');
  assert.equal(zh['help.row.proxy-policy.keys'], '工作室面板 → 💧 代理策略');
  for (const k of ['help.row.cache', 'help.row.proxy-policy']) {
    assert.ok(zh[k].includes('工作室面板'), `${k} names the panel the house way`);
    assert.ok(!/工作区面板|Studio 面板/.test(zh[k]), `${k} carries no stray panel term`);
  }
  // cue = 字幕 house-wide: the word-timings heavy line keeps the term (线索
  // was the machine-translation smell for "cue")
  assert.ok(!zh['mem.signal.words.heavy'].includes('线索'), 'cues keep the house 字幕 term');
  assert.ok(zh['mem.signal.words.heavy'].includes('字幕'), 'the heavy-cue line names 字幕');
  // the fixed values carry no straight quotes / sprint tokens (the house stance)
  const tokenRe = /\bS\d{1,2}[A-C]?\b|\btask-\d+|\b冲刺\b/;
  const SQ = String.fromCharCode(34);
  for (const k of ['help.row.cache', 'help.row.cache.keys', 'help.row.proxy-policy',
    'help.row.proxy-policy.keys', 'mem.signal.words.heavy', 'mem.value.depthloss', 'ppx.hint']) {
    assert.ok(!zh[k].includes(SQ), `straight quote in ${k}`);
    assert.ok(!tokenRe.test(zh[k]), `sprint token in ${k}`);
  }
  // the coverage bar stands at 100% after the audit round (the S83 re-assert)
  const rep = I18N.coverageReport();
  assert.equal(rep.pct, 100);
  assert.equal(rep.translated + rep.missing.length, rep.total);
  assert.ok(rep.total >= 3430, `the phase-11 catalog stands at ${rep.total} keys`);
});

test('S91: the census bands + hook adjacency survive the audit round unchanged (the S75 lesson)', () => {
  // the S91 edits ride the section RENDER paths only (focus hand-back +
  // aria/list semantics) - no setClipProp/pushHistory site moved, no marker
  // string moved, no hook line moved. This is the census re-run the audit
  // report carries (the S83 golden-census mirror).
  const strip = (s) => s.split('\n').filter((l) => !l.trimStart().startsWith('//')).join('\n');
  const M82 = '// ---------- Sprint 82B (task-140): Text Presets Browser GUI ----------';
  const M81 = '// ---------- Sprint 81B (task-139): Text Effects GUI ----------';
  const M80 = '// ---------- Sprint 80B (task-138): Title Layout & Positioning GUI ----------';
  const M78 = '// ---------- Sprint 78B (task-136): Text Templates / Lower Thirds Browser GUI ----------';
  const M79 = '// ---------- Sprint 79B (task-137): Subtitle Styling & Burn-in GUI ----------';
  const M77 = '// ---------- Sprint 77B (task-132): Kinetic Typography GUI ----------';
  const s82 = appJs.indexOf(M82);
  const s81 = appJs.indexOf(M81);
  const s80 = appJs.indexOf(M80);
  const s78 = appJs.indexOf(M78);
  const s79 = appJs.indexOf(M79);
  const s77 = appJs.indexOf(M77);
  const s69 = appJs.indexOf('// ---------- Sprint 69B (task-119): Color Scopes GUI ----------');
  const s71 = appJs.indexOf('// ---------- Sprint 71B (task-124): Shot/Color Matching GUI ----------');
  assert.ok([s82, s81, s80, s78, s79, s77, s69, s71].every((i) => i > 0), 'every marker still exists');
  assert.ok(s82 < s81 && s81 < s80 && s80 < s78 && s78 < s79 && s79 < s77 && s77 < s69 && s69 < s71,
    'the marker order stands');
  const census = (a, b) => (strip(appJs.slice(a, b)).match(/setClipProp\(/g) || []).length;
  assert.equal(census(s82, s81), 1, 'S82B -> S81B band = 1 (unchanged)');
  assert.equal(census(s81, s80), 1, 'S81B -> S80B band = 1 (unchanged)');
  assert.equal(census(s80, s78), 1, 'S80B -> S78B band = 1 (unchanged)');
  assert.equal(census(s78, s77), 1, 'S78B -> S77B band = 1 (unchanged)');
  assert.equal(census(s77, s69), 2, 'S77B -> S69B band = 2 (unchanged)');
  assert.equal(census(s71, appJs.length), 2, 'S71B -> EOF = 2 (unchanged)');
  // the phase-11 sections stay write-free (the S85-B..S90-B section pins
  // re-assert the zero-site discipline on the SAME markers)
  const s85 = appJs.indexOf('// ---------- Sprint 85B (task-148): Scale Reporting in the Project-Health Dialog ----------');
  const s90 = appJs.indexOf('// ---------- Sprint 90B (task-153): Lane Virtualization + Mini-map GUI (timeline surfaces) ----------');
  assert.ok(s85 > 0 && s90 > s85, 'the phase-11 markers stand');
  const p11Code = strip(appJs.slice(s90, appJs.indexOf('// ---------- Sprint 82B (task-140): Text Presets Browser GUI ----------', s90)));
  assert.equal((p11Code.match(/setClipProp\(/g) || []).length, 0, 'the S90B..S82B span (S90B/S89B/S88B/S87B/S86B sections) carries ZERO setClipProp');
  assert.equal((p11Code.match(/pushHistory\(/g) || []).length, 0, 'the same span carries ZERO pushHistory');
  // the hook adjacency spans stay within their pins (the S89-B/S90-B budgets)
  assert.match(appJs, /tlySetLayoutNow[\s\S]{0,3000}?getLaneSession/);
  assert.match(appJs, /getLaneSession[\s\S]{0,1500}?getProxyPolicySession/);
  assert.match(appJs, /getProxyPolicySession[\s\S]{0,2000}?getStartupLedger/);
  assert.match(appJs, /getStartupLedger[\s\S]{0,1000}?getMemorySession/);
  assert.match(appJs, /proxyGenerateNow: \(\) => ppxGenerateNow\(\),[\s\S]{0,9000}?ingestLoudnessMeasure\s*\n\s+\};/);
  assert.match(appJs, /ingestLoudnessMeasure\s*\n\s+\};/); // the last key stays last
});

// ============================ Sprint 93B (task-159) ============================

const mcpServerJs = read('tools/mcp-server.mjs');

test('S93-B: the section exists and writes NOTHING (zero setClipProp + zero pushHistory)', () => {
  const marker = '// ---------- Sprint 93B (task-159): MCP automation catalogue (Studio card) ----------';
  const start = appJs.indexOf(marker);
  assert.ok(start > 0, 'the S93B section marker must exist');
  assert.equal(appJs.split(marker).length - 1, 1, 'the S93B marker must be unique');
  const next = appJs.indexOf('// ---------- Sprint 90B (task-153): Lane Virtualization + Mini-map GUI (timeline surfaces) ----------', start);
  assert.ok(next > start, 'the S93B section rides directly above the S90B marker (newest on top)');
  const strip = (s) => s.split('\n').filter((l) => !l.trimStart().startsWith('//')).join('\n');
  const code = strip(appJs.slice(start, next));
  assert.equal((code.match(/setClipProp\(/g) || []).length, 0, 'the S93B section carries ZERO setClipProp (the census bands do not move)');
  assert.equal((code.match(/pushHistory\(/g) || []).length, 0, 'the S93B section carries ZERO pushHistory');
  // the data-source decision is documented in the section head (static mirror,
  // no live seam - the main.js/preload.js evidence)
  assert.ok(appJs.slice(start, next).includes('tools/mcp-server.mjs'), 'the section head documents the mirror source');
  assert.ok(appJs.slice(start, next).includes('main.js'), 'the section head carries the no-seam evidence (main.js/preload.js)');
});

test('S93-B: the catalogue mirror is contract-identical to the server (24 tools, titles, annotations)', () => {
  // extract the mirror block
  const start = appJs.indexOf('const MCP_CATALOG = Object.freeze([');
  assert.ok(start > 0, 'MCP_CATALOG must exist');
  const end = appJs.indexOf('\n]);', start);
  assert.ok(end > start, 'the MCP_CATALOG block must close');
  const block = appJs.slice(start, end);
  // the mirror's rows (name / title / klass / readOnlyHint per line)
  const rows = [];
  for (const line of block.split('\n')) {
    const m = /\{ name: '([^']+)', title: '([^']+)', klass: '([a-z]+)', description: '[\s\S]*?readOnlyHint: (true|false), destructiveHint: (true|false), openWorldHint: (true|false)/.exec(line);
    if (m) rows.push({ name: m[1], title: m[2], klass: m[3], readOnly: m[4] === 'true', destructive: m[5] === 'true', openWorld: m[6] === 'true' });
  }
  assert.equal(rows.length, 24, 'the mirror carries exactly 24 tools');
  // the SERVER's contract, extracted read-only from tools/mcp-server.mjs
  const titlesSrc = /const TOOL_TITLES = \{([\s\S]*?)\n\};/.exec(mcpServerJs);
  assert.ok(titlesSrc, 'the server TOOL_TITLES must be parseable');
  const serverTitles = new Map([...titlesSrc[1].matchAll(/(?:'([^']+)'|(\w+)): '([^']+)'/g)].map((m) => [m[1] || m[2], m[3]]));
  assert.equal(serverTitles.size, 24, 'the server catalogue is 24 tools');
  const readOnlySrc = /const READ_ONLY_TOOLS = new Set\(\[([^\]]+)\]\)/.exec(mcpServerJs);
  assert.ok(readOnlySrc, 'the server READ_ONLY_TOOLS must be parseable');
  const serverReadOnly = new Set([...readOnlySrc[1].matchAll(/'([^']+)'/g)].map((m) => m[1]));
  // the mirror rides the server's names + titles VERBATIM (engine data)
  const mirrorNames = rows.map((r) => r.name);
  assert.deepEqual(new Set(mirrorNames), new Set(serverTitles.keys()), 'the mirror tool set equals the server catalogue');
  assert.equal(new Set(mirrorNames).size, 24, 'no duplicate tool names in the mirror');
  for (const r of rows) {
    assert.equal(r.title, serverTitles.get(r.name), `the mirror title for ${r.name} rides the server's string verbatim`);
  }
  // the annotation derivation: the eight READ_ONLY_TOOLS names are the
  // readOnly rows; every other tool is destructive; openWorldHint:false across
  const mirrorReadOnly = new Set(rows.filter((r) => r.readOnly).map((r) => r.name));
  assert.deepEqual(mirrorReadOnly, serverReadOnly, 'the readOnly set equals the server READ_ONLY_TOOLS');
  assert.equal(mirrorReadOnly.size, 8, 'eight read-only tools');
  for (const r of rows) {
    assert.equal(r.destructive, !r.readOnly, `${r.name}: destructiveHint is the worst-mode complement`);
    assert.equal(r.openWorld, false, `${r.name}: openWorldHint stays false (every tool rides the local CLI)`);
  }
  // the six classes partition the catalogue (11 + 7 + 1 + 2 + 2 + 1 = 24)
  const klassCount = {};
  for (const r of rows) klassCount[r.klass] = (klassCount[r.klass] || 0) + 1;
  assert.deepEqual(klassCount, { project: 11, analysis: 7, export: 1, library: 2, bundle: 2, help: 1 }, 'the class grouping partitions the 24 tools');
  // the class keys + deferral vocabulary exist in app.js
  assert.match(appJs, /const MCP_CLASS_ORDER = Object\.freeze\(\['project', 'analysis', 'export', 'library', 'bundle', 'help'\]\);/);
  assert.match(appJs, /const MCP_DEFERRALS = Object\.freeze\(\['macro', 'queue', 'reports'\]\);/);
  // the mirror documents its stance (no live seam - documentation only)
  assert.match(appJs, /source: 'static-mirror:tools\/mcp-server\.mjs'/);
  assert.match(appJs, /liveSeam: false/);
});

test('S93-B: the card + the notes are wired (markup, boot wiring, render path)', () => {
  for (const id of ['mcp-card', 'mcp-status', 'mcp-count', 'mcp-catalog']) {
    assert.ok(htmlIds.has(id), `#${id} must exist in index.html`);
  }
  // the card rides the Studio panel between the ⚡ Preview cache card and the
  // 💗 Brand watermark card (the documented surface decision)
  assert.match(html, /id="pvc-card"[\s\S]{0,3000}?id="mcp-card"[\s\S]{0,3000}?data-i18n="studio\.brand"/);
  assert.match(html, /data-i18n="mcp\.title"/);
  // the safety + deferral + docs blocks are static markup (the i18n walker owns them)
  for (const key of ['mcp.safety.head', 'mcp.safety.line', 'mcp.deferred.head', 'mcp.deferred.macro', 'mcp.deferred.queue', 'mcp.deferred.reports', 'mcp.docs.hint']) {
    assert.ok(html.includes(`data-i18n="${key}"`), `the ${key} block must ride the card markup`);
  }
  // the render + wire + session functions exist; the wire rides boot()
  assert.match(appJs, /function mcpCatalogSession\(\) \{/);
  assert.match(appJs, /function renderMcpCatalog\(\) \{/);
  assert.match(appJs, /function wireMcpCatalog\(\) \{/);
  assert.match(appJs, /wireMcpCatalog\(\); \/\/ Sprint 93B \(task-159\)/);
  // the rows render the engine data VERBATIM (textContent - no innerHTML path)
  assert.match(appJs, /name\.textContent = tool\.title; \/\/ engine data, verbatim/);
  assert.match(appJs, /desc\.textContent = tool\.description; \/\/ engine data, verbatim/);
  // the library-apply row rides the S93-C matrix-refusal note
  assert.match(appJs, /if \(tool\.name === 'library-apply'\) \{/);
  assert.match(appJs, /note\.textContent = t\('mcp\.row\.note\.library'\); \/\/ the S93-C matrix refusal/);
  // the locale switch re-renders the catalog keys (the engine data stays verbatim)
  assert.match(appJs, /onLocaleChange\(\(\) => renderMcpCatalog\(\)\);/);
});

test('S93-B: the mcp i18n family resolves in both catalogs (zh house stance + coverage 100%)', () => {
  const zh = I18N.CATALOGS['zh-CN'];
  const en = I18N.CATALOGS.en;
  // every mcp.* literal key in app.js + every data-i18n mcp.* key in index.html
  const keys = new Set([...appJs.matchAll(/'(mcp\.[^']+)'/g)].map((m) => m[1]));
  for (const m of html.matchAll(/data-i18n(?:-title|-aria|-ph)?="(mcp\.[^"]+)"/g)) keys.add(m[1]);
  assert.ok(keys.size >= 18, `expected the mcp family across app.js + index.html, found ${keys.size} keys`);
  const missing = [];
  for (const k of keys) {
    if (typeof en[k] !== 'string' || en[k] === '') missing.push(`en:${k}`);
    if (typeof zh[k] !== 'string' || zh[k] === '') missing.push(`zh-CN:${k}`);
  }
  assert.deepEqual(missing, [], 'mcp keys missing from the catalogs');
  // the deferral notes name all three deferred classes in BOTH catalogs
  // (en rides the literal class words; zh rides the product Chinese)
  assert.match(I18N.CATALOGS.en['mcp.deferred.macro'], /macro/i);
  assert.match(I18N.CATALOGS.en['mcp.deferred.queue'], /queue/i);
  assert.match(I18N.CATALOGS.en['mcp.deferred.reports'], /report/i);
  assert.match(I18N.CATALOGS['zh-CN']['mcp.deferred.macro'], /宏/);
  assert.match(I18N.CATALOGS['zh-CN']['mcp.deferred.queue'], /队列/);
  assert.match(I18N.CATALOGS['zh-CN']['mcp.deferred.reports'], /报告/);
  // the honest stance: the status line states the documentation stance
  assert.match(en['mcp.status.doc'], /tools\/mcp-server\.mjs/);
  assert.match(zh['mcp.status.doc'], /tools\/mcp-server\.mjs/);
  // the help row pair (the house pattern: every surface carries help rows)
  for (const loc of ['en', 'zh-CN']) {
    for (const k of ['help.row.mcp', 'help.row.mcp.keys']) {
      assert.equal(typeof I18N.CATALOGS[loc][k], 'string', `${loc}.${k} must exist`);
      assert.ok(I18N.CATALOGS[loc][k].length > 0, `${loc}.${k} must not be empty`);
    }
  }
  // the help row registers directly under the lane row (the S90B precedent)
  assert.match(appJs, /\[t\('help\.row\.lane'\), t\('help\.row\.lane\.keys'\)\],\r?\n\s*\/\/ Sprint 93B \(task-159\)[\s\S]{0,220}?\[t\('help\.row\.mcp'\), t\('help\.row\.mcp\.keys'\)\],/);
  // the zh house stance: no ASCII straight quotes, no curly quotes, no
  // sprint/task tokens (BOTH catalogs - the S87-B..S90-B pattern checks en too)
  const tokenRe = /\bS\d{1,2}[A-C]?\b|\btask-\d+|\b冲刺\b/;
  const SQ = String.fromCharCode(34);
  const DQ = String.fromCharCode(8220); // the house rides 「」/（）/——, never curly
  const offenders = [];
  for (const k of keys) {
    if (zh[k].includes(SQ)) offenders.push(`straight:${k}`);
    if (zh[k].includes(DQ)) offenders.push(`curly:${k}`);
    if (tokenRe.test(zh[k])) offenders.push(`token:${k}`);
    if (tokenRe.test(en[k])) offenders.push(`en-token:${k}`);
  }
  assert.deepEqual(offenders, [], 'S93-B zh/en strings must carry no straight/curly quotes / sprint tokens');
  // the coverage bar stands at 100% with the new family
  const rep = I18N.coverageReport();
  assert.equal(rep.pct, 100);
  assert.deepEqual(rep.missing, []);
});

test('S93-B: the dev hook rides above ingestLoudnessMeasure (the measured span-budget placement) and every older pin stands', () => {
  // the hook exists exactly once and rides directly above the S80B block -
  // the MEASURED judgment: the newest-on-top slot (above S90B) would push the
  // S86-B tlySetLayoutNow->getCacheSession pin (2934 pre-change, 3000 budget)
  // over its line, so the block rides above S80B instead (no pin exists
  // between the S79B and S80B blocks)
  // the hook KEY rides exactly once (the section head's mention of the hook
  // name is prose, not a second key)
  assert.equal(appJs.split('getMcpCatalogSession: () => mcpCatalogSession(),').length - 1, 1, 'the getMcpCatalogSession hook key must be unique');
  assert.match(appJs, /getMcpCatalogSession: \(\) => mcpCatalogSession\(\),\r?\n\s*\/\/ Sprint 80B \(task-138\)/);
  // the hook block carries no setClipProp (comments stripped)
  const hookStart = appJs.indexOf('// Sprint 93B (task-159): MCP catalogue session');
  const hookEnd = appJs.indexOf('// Sprint 80B (task-138): Title Layout & Positioning GUI - session', hookStart);
  assert.ok(hookStart > 0 && hookEnd > hookStart, 'the hook block must be located');
  const hookCode = appJs.slice(hookStart, hookEnd)
    .split('\n')
    .filter((l) => !l.trimStart().startsWith('//'))
    .join('\n');
  assert.equal((hookCode.match(/setClipProp\(/g) || []).length, 0, 'the MCP hook carries no setClipProp');
  // every older span budget stands UNCHANGED (the tly->X spans are untouched
  // by the placement; the S86-B budget stays at its pre-change 2934)
  assert.match(appJs, /tlySetLayoutNow[\s\S]{0,3000}?getCacheSession/, 'the S86-B pin stands');
  assert.match(appJs, /tlySetLayoutNow[\s\S]{0,3000}?getMemorySession/, 'the S87-B pin stands');
  assert.match(appJs, /tlySetLayoutNow[\s\S]{0,3000}?getStartupLedger/, 'the S88-B pin stands');
  assert.match(appJs, /tlySetLayoutNow[\s\S]{0,3000}?getProxyPolicySession/, 'the S89-B pin stands');
  assert.match(appJs, /tlySetLayoutNow[\s\S]{0,3000}?getLaneSession/, 'the S90-B pin stands');
  assert.match(appJs, /getLaneSession[\s\S]{0,1500}?getProxyPolicySession/);
  assert.match(appJs, /getProxyPolicySession[\s\S]{0,2000}?getStartupLedger/);
  assert.match(appJs, /getStartupLedger[\s\S]{0,1000}?getMemorySession/);
  assert.match(appJs, /proxyGenerateNow: \(\) => ppxGenerateNow\(\),[\s\S]{0,9000}?ingestLoudnessMeasure\s*\n\s+\};/);
  assert.match(appJs, /tpDeleteNow[\s\S]{0,2500}?ingestLoudnessMeasure\s*\n\s+\};/);
  assert.match(appJs, /txeSetEffectsNow[\s\S]{0,400}?ingestLoudnessMeasure\s*\n\s+\};/);
  assert.match(appJs, /ingestLoudnessMeasure\s*\n\s+\};/, 'ingestLoudnessMeasure stays the last key');
});

test('S93-B: the .mcp-* CSS block is namespaced at EOF (collision census + no new motion)', () => {
  const css = read('renderer/css/style.css');
  const start = css.indexOf('/* ---------- Sprint 93B');
  assert.ok(start > 0, 'the S93B CSS block must be appended');
  assert.ok(start > css.indexOf('/* ---------- Sprint 90B'), 'the S93B block rides at EOF, above nothing');
  // the collision census (the S47+ convention): .mcp-* censused ZERO across
  // the renderer before this block
  assert.ok(!css.slice(0, start).includes('.mcp-'), 'the .mcp-* namespace must be zero across the renderer before this block');
  const stripped = css.slice(start).replace(/\/\*[\s\S]*?\*\//g, ''); // comments out (the S81-B pattern)
  assert.match(stripped, /\.mcp-row \{/);
  assert.match(stripped, /\.mcp-chip-dest \{/);
  // the other owners' namespaces stay theirs
  for (const ns of ['.sc-', '.csc-', '.lut-', '.cm-', '.ag-', '.lk-', '.gg-', '.kt-', '.tt-', '.cs-', '.tl-', '.tly-', '.tp-', '.dks-', '.dk-', '.pvc-', '.mem-', '.mh-', '.stu-', '.ppx-', '.lane-']) {
    assert.ok(!stripped.includes(ns), `the S93-B block must not use the ${ns}* namespace`);
  }
  // no new motion (the reduced-motion roster is unchanged)
  assert.ok(!/\btransition\b/.test(stripped), 'the S93-B block adds no transitions');
  assert.ok(!/\banimation\b/.test(stripped), 'the S93-B block adds no animations');
  assert.ok(!/@keyframes/.test(stripped), 'the S93-B block adds no keyframes');
});

// =====================================================================
// Sprint 95B (task-160) - Scripting surface GUI: the SECOND GUI of phase 12
// (Extensibility) on the S95-A script engine (renderer/js/scriptapi.js,
// commit 73e049d, READ-ONLY - pure ESM). The 📜 Studio card rides WITH the
// macro surface (sibling under the 🎬 macro-card); the step editor rides
// #scr-modal; the runner rides the EXISTING macro playback machinery
// (unrollLoop -> defineMacro -> macro.replay literal); the library rides
// <userData>/scripts.json through the house userData IPC (strict write /
// lenient read); the dataLoop/batch seam is the documented parseCsv glue.
// Same hermetic static-assert pattern as the blocks above; every test is
// two-arg (the four-arg VACUOUS trap).
// =====================================================================

const scriptApi = await import('../renderer/js/scriptapi.js');
const s95Marker = '// ---------- Sprint 95B (task-160): Scripting surface GUI (script library + runner + step editor) ----------';
const s93Marker95 = '// ---------- Sprint 93B (task-159): MCP automation catalogue (Studio card) ----------';

test('S95-B: the section marker exists once, rides above the S93B marker, and carries ZERO setClipProp / pushHistory / confirm / prompt sites', () => {
  assert.equal(appJs.split(s95Marker).length - 1, 1, 'the S95B marker must occur exactly once');
  const s95Start = appJs.indexOf(s95Marker);
  assert.ok(s95Start > 0, 'the S95B section must exist');
  const s95End = appJs.indexOf(s93Marker95, s95Start);
  assert.ok(s95End > s95Start, 'the S95B section must close before the S93B marker (newest on top)');
  // the runner rides the EXISTING macro replay path: the section writes NO
  // clips and NO history of its own (the census bands do not move)
  const strip = (s) => s.split('\n').filter((l) => !l.trimStart().startsWith('//')).join('\n');
  const code = strip(appJs.slice(s95Start, s95End));
  assert.equal((code.match(/setClipProp\(/g) || []).length, 0, 'the scripting section carries ZERO setClipProp call sites');
  assert.equal((code.match(/pushHistory\(/g) || []).length, 0, 'the scripting section carries ZERO pushHistory call sites');
  // no native dialogs (the house rule): the macro play path carries no
  // confirm, so a run carries none either - the caution chips are the
  // honesty affordance
  assert.equal((code.match(/[^.\w]confirm\(/g) || []).length, 0, 'the scripting section carries no confirm() call');
  assert.equal((code.match(/[^.\w]prompt\(/g) || []).length, 0, 'the scripting section carries no prompt() call');
  // the census bands stand untouched (the S91 re-assert shape): my section
  // rides ABOVE every census marker (S82B..S71B all sit below it)
  const M82 = '// ---------- Sprint 82B (task-140): Text Presets Browser GUI ----------';
  const M71 = '// ---------- Sprint 71B (task-124): Shot/Color Matching GUI ----------';
  const s82 = appJs.indexOf(M82);
  const s71 = appJs.indexOf(M71);
  assert.ok(s95Start > 0 && s95Start < s82 && s82 < s71, 'the S95B section rides above the S82B/S71B census markers');
  // the section head documents the runner path + the judgment calls
  const head = appJs.slice(s95Start, s95End);
  assert.ok(head.includes('macro.replay'), 'the section head documents the runner path (macro.replay)');
  assert.ok(head.includes('pushHistory-per-mutator'), 'the section head documents the history semantics (N undo steps)');
  assert.ok(head.includes('scriptFromRecording'), 'the section head documents the recording bridge');
  assert.ok(head.includes('parseCsv'), 'the section head documents the P7 seam glue (parseCsv)');
  assert.ok(head.includes('scripts.json'), 'the section head documents the library file');
});

test('S95-B: the engine is COMPOSED, never re-implemented (SCRIPT_OP_SPECS vocabulary + library serialization + unroll ride scriptapi)', () => {
  // the namespace import (the macro.js / projectTemplate.js / chain.js precedent)
  assert.match(appJs, /import \* as scriptapi from '\.\/scriptapi\.js';/, 'the engine import must stand');
  // the step editor's vocabulary IS the engine's export: the op select rides
  // OP_NAMES and every param control is generated from SCRIPT_OP_SPECS
  assert.match(appJs, /for \(const op of scriptapi\.OP_NAMES\) \{/, 'the op select rides the engine OP_NAMES');
  assert.match(appJs, /const spec = scriptapi\.SCRIPT_OP_SPECS\[step\.op\];/, 'the step params ride SCRIPT_OP_SPECS');
  assert.match(appJs, /const spec = scriptapi\.SCRIPT_OP_SPECS\[op\];/, 'the build path rides SCRIPT_OP_SPECS');
  assert.match(appJs, /for \(const name of \[\.\.\.spec\.required, \.\.\.spec\.optional\]\) \{/, 'the param rows ride required + optional');
  // library serialization rides the engine's functions (the envelope string
  // never appears in app.js - the engine owns the format)
  assert.match(appJs, /scriptapi\.serializeScriptLibrary\(scrLibrary\)/, 'the strict write rides the engine serializer');
  assert.match(appJs, /scriptapi\.deserializeScriptLibrary\(text\)/, 'the lenient read rides the engine deserializer');
  assert.ok(!appJs.includes(scriptApi.SCRIPT_LIBRARY_FORMAT), 'the library format string is engine data, never re-mirrored in app.js');
  assert.ok(!/novacut-script-library/.test(appJs), 'no hand-rolled envelope in app.js');
  // the composition helpers ride the engine (bridge / unroll / summary / verdict)
  assert.match(appJs, /scriptapi\.scriptFromRecording\(ops\)/, 'the recording->script bridge rides the engine');
  assert.match(appJs, /scriptapi\.unrollLoop\(norm\.script, undefined\)/, 'the run path unrolls through the engine');
  assert.match(appJs, /scriptapi\.unrollLoop\(script, rows\.length \? rows : undefined\)/, 'the preview feeds the P7 rows to the engine');
  assert.match(appJs, /scriptapi\.scriptSummary\(script\)/, 'the row summary rides the engine');
  assert.match(appJs, /const norm = scriptapi\.normalizeScript\(script\);/, 'the editor verdict rides the engine normalizer');
  // the caps ride the engine's limits (never re-mirrored literals)
  assert.match(appJs, /lib\.length >= scriptapi\.SCRIPT_LIMITS\.libraryScripts/, 'the library cap rides the engine limit');
  assert.ok(!/libraryScripts:\s*\d+/.test(appJs), 'no re-mirrored library cap literal in app.js');
});

test('S95-B: the runner rides the EXISTING macro playback machinery (defineMacro + replay literal) and refuses bad steps with the engine reason', () => {
  // the runner path: normalize -> unroll -> defineMacro (registry
  // re-validation) -> macro.replay literal (the existing playback machinery)
  assert.match(appJs, /const macroDoc = macro\.defineMacro\(norm\.script\.name, un\.steps\);/, 'the flat step list rides defineMacro');
  assert.match(appJs, /const res = macro\.replay\(macroDoc\);/, 'the run rides macro.replay (literal mode)');
  // the refusal path shape: a bad step refuses the WHOLE run with the
  // engine's reason (never half-runs) - both gates throw the engine warning
  assert.match(appJs, /if \(!norm\.ok\) throw new Error\(norm\.warnings\[0\] \|\| 'invalid script'\);/, 'the normalize gate refuses with the engine reason');
  assert.match(appJs, /if \(!un\.ok\) throw new Error\(un\.warnings\[0\] \|\| 'unroll refused'\);/, 'the unroll gate refuses with the engine reason');
  assert.match(appJs, /toast\(t\('script\.run\.fail', \{ message: \(e && e\.message\) \|\| String\(e\) \}\), 'bad', 9000\);/, 'the refusal surfaces the engine message (the restore contract)');
  // the mid-session guard mirrors the macro card's (the engine refuses replay mid-session)
  assert.match(appJs, /function runScriptByName\(name\) \{\r?\n\s+if \(macro\.isRecording\(\)\) \{/, 'the run refuses while a recording session is active');
  // the history semantics are documented (N undo steps, mirrored from macro
  // playback - the section head carries the record)
  assert.ok(appJs.slice(appJs.indexOf(s95Marker)).includes('a run of N ops is N undo steps, NOT'), 'the history semantics are documented (N undo steps)');
  // the honest warning channel: the engine's unroll warnings surface verbatim
  assert.match(appJs, /toast\(t\('script\.run\.warnings', \{ n: un\.warnings\.length, first: un\.warnings\[0\] \}\), 'warn', 7000\);/, 'the unroll warnings ride the toast channel');
});

test('S95-B: the library is strict-write / lenient-read with the engine shapes (cap, duplicate refusal, clean-entry save gate)', () => {
  // the file rides the house userData IPC (the templates/chains precedent)
  assert.match(appJs, /scrLibPath = ud \+ '\\\\scripts\.json';/, 'the library file is <userData>/scripts.json');
  assert.match(appJs, /await window\.api\.writeProject\(await getScriptLibraryPath\(\), json\);/, 'the write rides the userData IPC');
  // STRICT write: the engine throws on junk / not-clean / duplicate - the
  // refusal reason surfaces as the save's toast, the write never happens
  assert.match(appJs, /json = scriptapi\.serializeScriptLibrary\(scrLibrary\);[\s\S]{0,400}catch \(e\) \{\r?\n\s+toast\(t\('script\.save\.fail'/, 'the strict write refuses with the engine reason');
  // LENIENT read: corrupt -> empty + the surfaced warning; missing/empty -> silent
  assert.match(appJs, /scrLibrary = \[\];\r?\n\s+toast\(t\('script\.library\.corrupt', \{ message/, 'the corrupt read degrades to empty with the warning');
  assert.match(appJs, /if \(!text \|\| !String\(text\)\.trim\(\)\) return;/, 'the missing file degrades silently (the first run)');
  // the clean-entry save gate: an entry that normalizes with ANY warning is
  // refused (the engine's persistence contract, surfaced)
  assert.match(appJs, /if \(v\.warnings\.length\) \{\r?\n\s+\/\/ the library-clean rule/, 'the save gate demands library-clean');
  assert.match(appJs, /toast\(t\('script\.save\.unclean', \{ reason: v\.warnings\[0\] \}\), 'bad', 7000\);/, 'the not-clean refusal surfaces the reason');
  // the duplicate-name refusal: the in-memory collision refuses + the engine's
  // serialization refusal stays the backstop
  assert.match(appJs, /toast\(t\('script\.rename\.duplicate', \{ name: clean \}\), 'warn'\);/, 'the rename collision refuses');
  // the cap refuses a NEW entry (the full-library toast)
  assert.match(appJs, /toast\(t\('script\.library\.full', \{ max: scriptapi\.SCRIPT_LIMITS\.libraryScripts \}\), 'warn', 5200\);/, 'the full library refuses');
  // COPY-ON-WRITE (the engine's freeze contract): the deep-frozen library
  // array is NEVER mutated in place - save/rename/delete rebuild it
  assert.match(appJs, /const next = isNew \? lib\.concat\(\[v\.script\]\) : lib\.map\(\(s, i\) => \(i === idx \? v\.script : s\)\);/, 'the save builds a new library array (the freeze contract)');
  assert.match(appJs, /scrLibrary = lib\.map\(\(s, i\) => \(i === idx \? norm\.script : s\)\);/, 'the rename rebuilds the library (copy-on-write)');
  assert.match(appJs, /scrLibrary = lib\.filter\(\(s, i\) => i !== idx\);/, 'the delete rebuilds the library (copy-on-write)');
  // the write-failure rollback keeps the honest in-memory state
  assert.match(appJs, /if \(!ok\) \{\r?\n\s+scrLibrary = lib; \/\/ honest in-memory state/, 'the failed write rolls the in-memory entry back');
});

test('S95-B: the dataLoop/batch seam is the documented parseCsv glue (row-batch execution stays in the batch machinery)', () => {
  // the P7 rows source: batch.js parseCsv (already imported for the batch dialog)
  assert.match(appJs, /const parsed = parseCsv\(text\); \/\/ batch\.js - the P7 rows source/, 'the preview rows ride parseCsv');
  // the numeric coercion (the GUI glue; the engine type-checks at bind time)
  assert.match(appJs, /row\[parsed\.headers\[i\]\] = trimmed !== '' && Number\.isFinite\(num\) \? num : cell;/, 'numeric cells coerce GUI-side');
  // the seam note is user-visible static markup (NEVER a silent drop)
  assert.ok(html.includes('data-i18n="script.seam.note"'), 'the seam note rides the card markup');
  assert.match(appJs, /scriptapi\.unrollLoop\(script, rows\.length \? rows : undefined\)/, 'the sample rows feed unrollLoop (external rows win)');
  // the execution boundary is documented (the batch machinery owns row-batches)
  const head = appJs.slice(appJs.indexOf(s95Marker), appJs.indexOf(s93Marker95, appJs.indexOf(s95Marker)));
  assert.ok(head.includes('batch.js/batchRender.js'), 'the section head names the batch machinery the seam defers to');
  // the destructive-ops caution set is engine-registry data (the three content-removing ops)
  assert.match(appJs, /const SCR_DESTRUCTIVE_OPS = Object\.freeze\(\['deleteClip', 'removeTrack', 'clearTrack'\]\);/, 'the caution set is the registry content-removing surface');
  assert.ok(html.includes('data-i18n="script.safety.dest"'), 'the destructive-ops caution rides the safety block');
});

test('S95-B: the card + the editor modal are wired (markup, boot wiring, render paths, Esc sweep)', () => {
  for (const id of ['scr-card', 'scr-record', 'scr-stop', 'scr-new', 'scr-state', 'scr-list', 'scr-empty', 'scr-preview', 'scr-preview-name', 'scr-csv', 'scr-preview-run', 'scr-unroll-out', 'scr-modal', 'scr-close', 'scr-cancel', 'scr-save', 'scr-name', 'scr-add', 'scr-step-count', 'scr-steps', 'scr-steps-empty', 'scr-verdict', 'scr-verdict-error', 'scr-warnings', 'scr-summary']) {
    assert.ok(htmlIds.has(id), `#${id} must exist in index.html`);
  }
  // SURFACE DECISION (documented): the card rides the Studio panel between
  // the 🎬 macro-card and the 📋 template-card (the scripting surface rides
  // WITH the macro surface - the automation family stays adjacent)
  const mc = html.indexOf('id="macro-card"');
  const sc = html.indexOf('id="scr-card"');
  const tc = html.indexOf('id="template-card"');
  const promo = html.indexOf('data-i18n="studio.promo"');
  assert.ok(mc > 0 && mc < sc && sc < tc && tc < promo, 'the scripting card rides between the macro-card and the template-card');
  // the modal follows the chain modal (the S58-B dialog precedent)
  const cbm = html.indexOf('id="chain-modal"');
  const sm = html.indexOf('id="scr-modal"');
  assert.ok(cbm > 0 && cbm < sm, 'the script editor dialog follows the chain modal');
  // a11y: the list announces as a list, the state announces live, the state
  // span is t()-at-render (dynamic recording text - NO data-i18n)
  assert.match(html, /id="scr-list" class="macro-list" role="list"/, 'the list announces as a list');
  assert.match(html, /id="scr-state" class="macro-state" aria-live="polite"/, 'the card state announces');
  const stateTag = html.match(/<span id="scr-state"([^>]*)>/);
  assert.ok(stateTag && !stateTag[1].includes('data-i18n='), '#scr-state is t()-at-render');
  // the static markup keys ride the walker
  for (const key of ['script.title', 'script.hint', 'script.empty', 'script.preview.head', 'script.preview.csv.label', 'script.seam.note', 'script.safety.head', 'script.safety.line', 'script.safety.dest', 'script.modal.title', 'script.name.head', 'script.name.label', 'script.steps.head', 'script.step.add', 'script.steps.empty', 'script.policy.note', 'script.verdict.head', 'script.summary.head', 'script.save']) {
    assert.ok(html.includes(`data-i18n="${key}"`) || html.includes(`data-i18n-title="${key}"`) || html.includes(`data-i18n-aria="${key}"`) || html.includes(`data-i18n-ph="${key}"`), `the ${key} block must ride the markup`);
  }
  // the render + wire + session functions exist; the wire rides the deferred batch
  assert.match(appJs, /function renderScriptList\(\) \{/);
  assert.match(appJs, /function wireScriptSurface\(\) \{/);
  assert.match(appJs, /function scrSessionData\(\) \{/);
  assert.match(appJs, /wireScriptSurface\(\);\s*\/\/ Sprint 95B \(task-160\)/);
  assert.match(appJs, /try \{ await loadScriptLibrary\(\); \} catch \(e\) \{/, 'the library restore rides the deferred batch');
  assert.match(appJs, /renderScriptList\(\); \/\/ Sprint 95B: the scripting card's list \+ idle state text/, 'the first render runs eager on the degraded-empty library');
  // the Esc sweep closes the editor (the house sweep line, after the chain modal)
  assert.match(appJs, /\$\('chain-modal'\)\.classList\.add\('hidden'\);[^\n]*\r?\n\s*\$\('scr-modal'\)\.classList\.add\('hidden'\);/, 'the Esc sweep closes the script editor');
  // the engine data renders VERBATIM (textContent - no innerHTML path for op/param names)
  assert.match(appJs, /o\.textContent = op; \/\/ engine data verbatim/, 'the op names render verbatim');
  assert.match(appJs, /lab\.textContent = `\$\{name\}: \$\{scrTypeToken\(p\)\}`;/, 'the param labels render the engine tokens verbatim');
  // the locale switch re-renders the card + the open editor (the mcp-card precedent)
  assert.match(appJs, /onLocaleChange\(\(\) => \{\r?\n\s+\/\/ the card's rows \+ state text are t\(\)-driven/, 'the locale switch re-renders the scripting surface');
});

test('S95-B: the authoring flow rides the engine single session slot (start/capture/stop, the bridge, the editor)', () => {
  // the session slot: start (no anchor - documented judgment), capture the
  // live session without ending it, stop -> scriptFromRecording -> editor
  assert.match(appJs, /macro\.startRecording\(t\('script\.recording\.name', \{ n: \(scrLibrary \? scrLibrary\.length : 0\) \+ 1 \}\), \{\}\);/, 'the authoring session starts through the engine (no anchor)');
  assert.match(appJs, /const ops = macro\.recordingOps\(\);/, 'the capture rides recordingOps (the live view)');
  assert.match(appJs, /let m;\r?\n\s+try \{ m = macro\.stopRecording\(\); \} catch \(e\) \{ toast\(t\('script\.stop\.fail'/, 'the stop rides the engine');
  assert.match(appJs, /if \(!m\.ops\.length\) \{/, 'the empty capture never opens an editor (the macro guard twin)');
  assert.match(appJs, /scriptapi\.scriptFromRecording\(ops\)/, 'the captured ops ride the engine bridge');
  assert.match(appJs, /scrAuthoring = true;/, 'the authoring flag owns the stop button');
  assert.match(appJs, /if \(scrAuthoring && !macro\.isRecording\(\)\) scrAuthoring = false;/, 'the foreign-ended session clears the flag honestly');
  // the live op count rides the store change emit (the macro card precedent)
  assert.match(appJs, /on\('change', \(\) => \{ if \(macro\.isRecording\(\)\) renderScriptCardState\(\); \}\);/, 'the recording state re-renders on change');
});

test('S95-B: the script i18n family resolves in both catalogs (zh house stance + coverage 100%)', () => {
  const zh = I18N.CATALOGS['zh-CN'];
  const en = I18N.CATALOGS.en;
  // every script.* literal key in app.js + every data-i18n script.* key in index.html
  const keys = new Set([...appJs.matchAll(/'(script\.[^']+)'/g)].map((m) => m[1]));
  for (const m of html.matchAll(/data-i18n(?:-title|-aria|-ph)?="(script\.[^"]+)"/g)) keys.add(m[1]);
  assert.ok(keys.size >= 90, `expected the script family across app.js + index.html, found ${keys.size} keys`);
  const missing = [];
  for (const k of keys) {
    if (typeof en[k] !== 'string' || en[k] === '') missing.push(`en:${k}`);
    if (typeof zh[k] !== 'string' || zh[k] === '') missing.push(`zh-CN:${k}`);
  }
  assert.deepEqual(missing, [], 'script keys missing from the catalogs');
  // the help row pair (the house pattern: every surface carries help rows)
  for (const loc of ['en', 'zh-CN']) {
    for (const k of ['help.row.scripting', 'help.row.scripting.keys']) {
      assert.equal(typeof I18N.CATALOGS[loc][k], 'string', `${loc}.${k} must exist`);
      assert.ok(I18N.CATALOGS[loc][k].length > 0, `${loc}.${k} must not be empty`);
    }
  }
  // the help row registers directly under the mcp row (the S93B precedent)
  assert.match(appJs, /\[t\('help\.row\.mcp'\), t\('help\.row\.mcp\.keys'\)\],\r?\n\s*\/\/ Sprint 95B \(task-160\)[\s\S]{0,400}?\[t\('help\.row\.scripting'\), t\('help\.row\.scripting\.keys'\)\],/);
  // the zh house stance: no ASCII straight quotes, no curly quotes, no
  // sprint/task tokens (BOTH catalogs - the S87-B..S93-B pattern checks en too)
  const tokenRe = /\bS\d{1,2}[A-C]?\b|\btask-\d+|\b冲刺\b/;
  const SQ = String.fromCharCode(34);
  const DQ = String.fromCharCode(8220); // the house rides 「」/（）/——, never curly
  const offenders = [];
  for (const k of keys) {
    if (zh[k].includes(SQ)) offenders.push(`straight:${k}`);
    if (zh[k].includes(DQ)) offenders.push(`curly:${k}`);
    if (tokenRe.test(zh[k])) offenders.push(`token:${k}`);
    if (tokenRe.test(en[k])) offenders.push(`en-token:${k}`);
  }
  assert.deepEqual(offenders, [], 'S95-B zh/en strings must carry no straight/curly quotes / sprint tokens');
  // the coverage bar stands at 100% with the new family
  const rep = I18N.coverageReport();
  assert.equal(rep.pct, 100);
  assert.deepEqual(rep.missing, []);
});

test('S95-B: the dev hooks ride above the S93B hook block (the measured span-budget placement) and every older pin stands', () => {
  // the hooks exist exactly once each and ride directly above the S93B hook
  // block - the MEASURED judgment: every tly->X pin starts below
  // tlySetLayoutNow and no pin spans the S79B->S93B region, so the
  // newest-on-top slot here keeps every older span byte-identical
  assert.equal(appJs.split('getScriptSession: () => scrSessionData(),').length - 1, 1, 'the getScriptSession hook key must be unique');
  assert.equal(appJs.split('scriptRunNow: (name) => runScriptByName(name),').length - 1, 1, 'the scriptRunNow hook key must be unique');
  assert.equal(appJs.split('scriptSaveNow: (name) => scrSaveNow(name),').length - 1, 1, 'the scriptSaveNow hook key must be unique');
  // my hook block rides between the S79B block and the S93B hook comment
  assert.match(appJs, /scriptSaveNow: \(name\) => scrSaveNow\(name\),\r?\n\s*\/\/ Sprint 93B \(task-159\): MCP catalogue session/, 'the hooks ride directly above the S93B hook block');
  // the hook block carries no setClipProp (comments stripped)
  const hookStart = appJs.indexOf('// Sprint 95B (task-160): scripting surface session');
  const hookEnd = appJs.indexOf('// Sprint 93B (task-159): MCP catalogue session', hookStart);
  assert.ok(hookStart > 0 && hookEnd > hookStart, 'the hook block must be located');
  const hookCode = appJs.slice(hookStart, hookEnd)
    .split('\n')
    .filter((l) => !l.trimStart().startsWith('//'))
    .join('\n');
  assert.equal((hookCode.match(/setClipProp\(/g) || []).length, 0, 'the scripting hooks carry no setClipProp');
  // the session data composes the engine vocabulary (never re-mirrored)
  assert.match(appJs, /ops: scriptapi\.OP_NAMES\.slice\(\),/);
  assert.match(appJs, /limits: \{ \.\.\.scriptapi\.SCRIPT_LIMITS \},/);
  // every older span budget stands UNCHANGED (the measured spans - my block
  // rides above tlySetLayoutNow, so every tly->X span stays byte-identical)
  assert.match(appJs, /tlySetLayoutNow: \(patch\) => \{[\s\S]{0,3000}?getCacheSession: \(\) => \{/, 'the S86-B pin stands (measured 2978 of 3000)');
  assert.match(appJs, /tlySetLayoutNow: \(patch\) => \{[\s\S]{0,3000}?getMemorySession: \(\) => memSessionData\(\),/, 'the S87-B pin stands');
  assert.match(appJs, /tlySetLayoutNow: \(patch\) => \{[\s\S]{0,3000}?getStartupLedger: \(\) => stSessionData\(\),/, 'the S88-B pin stands');
  assert.match(appJs, /tlySetLayoutNow: \(patch\) => \{[\s\S]{0,3000}?getProxyPolicySession: \(\) => ppxSessionData\(\),/, 'the S89-B pin stands');
  assert.match(appJs, /tlySetLayoutNow: \(patch\) => \{[\s\S]{0,3000}?getLaneSession: \(\) => laneSessionData\(\),/, 'the S90-B pin stands');
  assert.match(appJs, /getLaneSession: \(\) => laneSessionData\(\),[\s\S]{0,1500}?getProxyPolicySession: \(\) => ppxSessionData\(\),/);
  assert.match(appJs, /getProxyPolicySession: \(\) => ppxSessionData\(\),[\s\S]{0,2000}?getStartupLedger: \(\) => stSessionData\(\),/);
  assert.match(appJs, /getStartupLedger: \(\) => stSessionData\(\),[\s\S]{0,1000}?getMemorySession: \(\) => memSessionData\(\),/);
  // my own hook block keeps its measured budget (926 chars measured)
  assert.match(appJs, /getScriptSession: \(\) => scrSessionData\(\),[\s\S]{0,1500}?getMcpCatalogSession: \(\) => mcpCatalogSession\(\),/, 'my hook block keeps its span budget');
  assert.match(appJs, /proxyGenerateNow: \(\) => ppxGenerateNow\(\),[\s\S]{0,9000}?ingestLoudnessMeasure\s*\n\s+\};/);
  assert.match(appJs, /tpDeleteNow: \(id\) => \{[\s\S]{0,2500}?ingestLoudnessMeasure\s*\n\s+\};/);
  assert.match(appJs, /txeSetEffectsNow: \(patch\) => \{[\s\S]{0,400}?ingestLoudnessMeasure\s*\n\s+\};/);
  assert.match(appJs, /ingestLoudnessMeasure\s*\n\s+\};/, 'ingestLoudnessMeasure stays the last key');
});

test('S95-B: the rename dialog rides the script mode (the RENAME_COPY precedent) + the README feature stack leads with the scripting bullet', () => {
  // the copy-mode table entry (the S54B/S58B precedent shape)
  assert.match(appJs, /script: \{ title: 'script\.rename\.dialog\.title', label: 'script\.rename\.dialog\.label' \}/, 'the script mode rides RENAME_COPY');
  assert.match(appJs, /if \(mode === 'script'\) d\.input\.maxLength = SCR_NAME_MAX_UI;/, 'the rename input caps at the engine mirror');
  assert.match(appJs, /if \(d\.mode === 'script'\) \{\r?\n\s+renameScriptEntry\(d\.targetId, next\.slice\(0, SCR_NAME_MAX_UI\)\);/, 'the dialog routes the script rename');
  // the README bullet rides on top of the feature stack (the newest-on-top rule)
  const readme = fs.readFileSync(nodePath.join(ROOT, 'README.md'), 'utf8');
  const idx = readme.indexOf('- **📜 Scripting (S95-B)**');
  assert.ok(idx > 0, 'the README must carry the S95-B feature bullet');
  const mcpIdx = readme.indexOf('- **🔌 MCP automation catalogue (S93-B)**');
  assert.ok(mcpIdx > 0 && idx < mcpIdx, 'the newest bullet rides on top of the feature stack');
});

test('S95-B: the .scr-* CSS block is namespaced at EOF (collision census + no new motion)', () => {
  const css = read('renderer/css/style.css');
  const start = css.indexOf('/* ---------- Sprint 95B');
  assert.ok(start > 0, 'the S95B CSS block must be appended');
  assert.ok(start > css.indexOf('/* ---------- Sprint 93B'), 'the S95B block rides at EOF, above nothing');
  // the collision census (the S47+ convention): .scr-* censused ZERO across
  // the renderer before this block
  assert.ok(!css.slice(0, start).includes('.scr-'), 'the .scr-* namespace must be zero across the renderer before this block');
  const stripped = css.slice(start).replace(/\/\*[\s\S]*?\*\//g, ''); // comments out (the S81-B pattern)
  assert.match(stripped, /\.scr-chip \{/);
  assert.match(stripped, /\.scr-chip-dest \{/);
  assert.match(stripped, /\.scr-body \{/);
  assert.match(stripped, /\.scr-step \{/);
  assert.match(stripped, /\.scr-seam-note \{/);
  // the other owners' namespaces stay theirs
  for (const ns of ['.sc-', '.csc-', '.lut-', '.cm-', '.ag-', '.lk-', '.gg-', '.kt-', '.tt-', '.cs-', '.tl-', '.tly-', '.tp-', '.dks-', '.dk-', '.pvc-', '.mem-', '.mh-', '.stu-', '.ppx-', '.lane-', '.mcp-']) {
    assert.ok(!stripped.includes(ns), `the S95-B block must not use the ${ns}* namespace`);
  }
  // no new motion (the reduced-motion roster is unchanged)
  assert.ok(!/\btransition\b/.test(stripped), 'the S95-B block adds no transitions');
  assert.ok(!/\banimation\b/.test(stripped), 'the S95-B block adds no animations');
  assert.ok(!/@keyframes/.test(stripped), 'the S95-B block adds no keyframes');
});

// =====================================================================
// Sprint 97B (task-161) - Preset import/export GUI: the THIRD GUI of
// phase 12 (Extensibility) on the S97-A interchange engine
// (renderer/js/presetio.js, commit 8a0e3d4, READ-ONLY - pure ESM). The
// consolidated 💼 Studio card rides under the 📜 scripting card (the
// extensibility family: MCP -> scripting -> interchange); the six library
// surfaces (looks/luts/textTemplates/textPresets/gradeRecipes/chains) carry
// 💾 Export + 📥 Import rows; the bundle manager previews before landing
// (validatePresetBundle is the seam); the bundle class stays all-or-nothing
// (deserializePresetBundle); the .cube export rides exportCubeLut/
// exportCubeForLook; the file path rides the house download()/file-input
// precedents (no generic dialog IPC exists - no new channel invented).
// Same hermetic static-assert pattern as the blocks above; every test is
// two-arg (the four-arg VACUOUS trap).
// =====================================================================

const presetioJs = await import('../renderer/js/presetio.js');
const s97Marker = '// ---------- Sprint 97B (task-161): Preset import/export GUI (per-library surfaces + the bundle manager) ----------';

test('S97-B: the section marker exists once, rides above the S95B marker + every census marker, and carries ZERO setClipProp / pushHistory / confirm / prompt sites', () => {
  assert.equal(appJs.split(s97Marker).length - 1, 1, 'the S97B marker must occur exactly once');
  const s97Start = appJs.indexOf(s97Marker);
  assert.ok(s97Start > 0, 'the S97B section must exist');
  const s97End = appJs.indexOf(s95Marker, s97Start);
  assert.ok(s97End > s97Start, 'the S97B section must close before the S95B marker (newest on top)');
  // the section writes NO clips and NO history: library writes ride the
  // EXISTING persistence sections' semantics (the census bands do not move)
  const strip = (s) => s.split('\n').filter((l) => !l.trimStart().startsWith('//')).join('\n');
  const code = strip(appJs.slice(s97Start, s97End));
  assert.equal((code.match(/setClipProp\(/g) || []).length, 0, 'the preset-interchange section carries ZERO setClipProp call sites');
  assert.equal((code.match(/pushHistory\(/g) || []).length, 0, 'the preset-interchange section carries ZERO pushHistory call sites');
  // no native dialogs (the house rule): the import preview/confirm rides the
  // in-app modal (the S19-B focus manager + the Esc sweep cover it)
  assert.equal((code.match(/[^.\w]confirm\(/g) || []).length, 0, 'the section carries no confirm() call');
  assert.equal((code.match(/[^.\w]prompt\(/g) || []).length, 0, 'the section carries no prompt() call');
  // the census bands stand untouched (the S91 re-assert shape): my section
  // rides ABOVE every census marker (S82B..S71B all sit below it)
  const M82 = '// ---------- Sprint 82B (task-140): Text Presets Browser GUI ----------';
  const M71 = '// ---------- Sprint 71B (task-124): Shot/Color Matching GUI ----------';
  const s82 = appJs.indexOf(M82);
  const s71 = appJs.indexOf(M71);
  assert.ok(s97Start > 0 && s97Start < s82 && s82 < s71, 'the S97B section rides above the S82B/S71B census markers');
  // the section head documents the judgment calls (the task's report items)
  const head = appJs.slice(s97Start, s97End);
  assert.ok(head.includes('download()'), 'the section head documents the file-path constraint (the house download() text path)');
  assert.ok(head.includes('new channel'), 'the section head documents the no-new-IPC stance');
  assert.ok(head.includes('validatePresetBundle'), 'the section head documents the preview seam');
  assert.ok(head.includes('deserializePresetBundle'), 'the section head documents the all-or-nothing load');
  assert.ok(head.includes('buildBundleFromLibraries'), 'the section head documents the export-side validation');
  assert.ok(head.includes('exportCubeForLook'), 'the section head documents the .cube export helpers');
  assert.ok(head.includes('DUPLICATE POLICY'), 'the section head documents the per-library duplicate policy');
  assert.ok(head.includes('all-or-nothing'), 'the section head documents the all-or-nothing stance');
});

test('S97-B: the engine is COMPOSED, never re-implemented (the presetio import + every surface call rides it)', () => {
  // the namespace import (the macro.js / scriptapi.js precedent)
  assert.match(appJs, /import \* as presetio from '\.\/presetio\.js';/, 'the engine import must stand');
  // the envelope constants ride the engines' exports (the GUI never
  // re-mirrors the format strings - the engine owns them)
  assert.match(appJs, /import \{ LOOK_LIBRARY_FORMAT, LOOK_LIBRARY_VERSION \} from '\.\/looks\.js';/);
  assert.match(appJs, /import \{ LUT_LIBRARY_FORMAT, LUT_LIBRARY_VERSION \} from '\.\/lutmanager\.js';/);
  assert.match(appJs, /import \{ TEXT_TEMPLATE_LIBRARY_FORMAT, TEXT_TEMPLATE_LIBRARY_VERSION \} from '\.\/texttemplates\.js';/);
  // the bundle surface: every call site says presetio.X
  assert.match(appJs, /built = presetio\.buildBundleFromLibraries\(libraries, \{/, 'the export build rides the engine');
  assert.match(appJs, /text = presetio\.serializePresetBundle\(built\.bundle\);/, 'the bundle serialize rides the engine');
  assert.match(appJs, /const report = presetio\.validatePresetBundle\(text, \{\}\);/, 'the import preview rides the report class');
  assert.match(appJs, /doc = presetio\.deserializePresetBundle\(p\.text, \{\}\);/, 'the all-or-nothing load rides the engine');
  assert.match(appJs, /built = presetio\.buildBundleFromLibraries\(\{ \[def\.engineId\]: entries \}, \{\}\);/, 'the single-library per-entry report rides the engine');
  // the .cube helpers ride the engine (byte-stability is the engine's)
  assert.match(appJs, /const res = presetio\.exportCubeLut\(ref, opts\);/, 'the LUT .cube export rides exportCubeLut');
  assert.match(appJs, /const res = presetio\.exportCubeForLook\(look, opts\);/, 'the look .cube export rides exportCubeForLook');
  // the vocabulary rides the engine exports (never re-mirrored)
  assert.match(appJs, /for \(const id of presetio\.ENGINE_ORDER\) \{/, 'the report rows ride ENGINE_ORDER');
  assert.match(appJs, /if \(doc\.format === presetio\.BUNDLE_FORMAT\) \{/, 'the shape detection rides BUNDLE_FORMAT');
  assert.match(appJs, /filename: presetio\.BUNDLE_FORMAT \+ '\.json',/, 'the bundle filename derives from the engine constant');
  // no re-mirrored envelope strings in the section (the engines own them)
  assert.ok(!/novacut-preset-bundle/.test(appJs), 'no hand-rolled bundle format string in app.js');
  assert.ok(!/novacut-lut-library/.test(appJs), 'no hand-rolled LUT-library format string in app.js');
  assert.ok(!/novacut-chain-library/.test(appJs), 'no hand-rolled chain-library format string in app.js');
  assert.ok(!/entriesPerLibrary/.test(appJs), 'the engine cap vocabulary is never re-mirrored in app.js');
});

test('S97-B: the card + the modal + the .cube buttons ride the house slots (markup, boot wiring, Esc sweep)', () => {
  for (const id of ['pxio-card', 'pxio-surfaces', 'pxio-engines', 'pxio-creator', 'pxio-export-bundle', 'pxio-import-bundle', 'pxio-file-input', 'pxio-state', 'pxio-modal', 'pxio-report', 'pxio-close', 'pxio-cancel', 'pxio-apply', 'lut-export-cube', 'lk-export-cube']) {
    assert.ok(htmlIds.has(id), `#${id} must exist in index.html`);
  }
  // SURFACE DECISION (documented): the consolidated card rides between the
  // 📜 scripting card and the 📋 template-card (the extensibility family
  // stays adjacent: MCP -> scripting -> interchange)
  const sc = html.indexOf('id="scr-card"');
  const pc = html.indexOf('id="pxio-card"');
  const tc = html.indexOf('id="template-card"');
  assert.ok(sc > 0 && sc < pc && pc < tc, 'the interchange card rides between the scripting card and the template card');
  // the preview modal follows the script editor modal (the dialog precedent)
  const sm = html.indexOf('id="scr-modal"');
  const pm = html.indexOf('id="pxio-modal"');
  assert.ok(sm > 0 && sm < pm, 'the import preview modal follows the script editor modal');
  // the .cube export buttons ride their own surfaces (deliverable 3)
  const li = html.indexOf('id="lut-import"');
  const lc = html.indexOf('id="lut-export-cube"');
  const ll = html.indexOf('id="lut-list"');
  assert.ok(li > 0 && li < lc && lc < ll, 'the LUT .cube export button rides the LUT card control row');
  const lks = html.indexOf('id="lk-save"');
  const lkc = html.indexOf('id="lk-export-cube"');
  const lka = html.indexOf('id="lk-apply"');
  assert.ok(lks > 0 && lks < lkc && lkc < lka, 'the looks .cube export button rides the looks action row');
  // a11y: the surface list announces as a list, the state announces live and
  // is t()-at-render (NO data-i18n), the modal's safe default is [data-autofocus]
  assert.match(html, /id="pxio-surfaces" class="pxio-surfaces" role="list"/);
  assert.match(html, /id="pxio-state" class="csc-status" aria-live="polite"/);
  const stateTag = html.match(/<div id="pxio-state"([^>]*)>/);
  assert.ok(stateTag && !stateTag[1].includes('data-i18n='), '#pxio-state is t()-at-render');
  assert.match(html, /id="pxio-cancel"[^>]*data-autofocus/, 'the modal focus lands on Cancel (the safe default)');
  assert.match(html, /id="pxio-modal" class="modal hidden" role="dialog" aria-modal="true"/, 'the preview modal rides the house modal skeleton');
  // the static markup keys ride the walker
  for (const key of ['pxio.title', 'pxio.hint', 'pxio.surfaces.head', 'pxio.bundle.head', 'pxio.bundle.hint', 'pxio.engines.head', 'pxio.creator.label', 'pxio.export.bundle', 'pxio.import.bundle', 'pxio.modal.title', 'pxio.modal.apply', 'pxio.lut.cube', 'pxio.lk.cube']) {
    assert.ok(html.includes(`data-i18n="${key}"`) || html.includes(`data-i18n-title="${key}"`) || html.includes(`data-i18n-aria="${key}"`) || html.includes(`data-i18n-ph="${key}"`), `the ${key} block must ride the markup`);
  }
  // the render + wire functions exist; the wire rides the deferred batch
  assert.match(appJs, /function renderPresetInterchangeCard\(\) \{/);
  assert.match(appJs, /function wirePresetInterchange\(\) \{/);
  assert.match(appJs, /wirePresetInterchange\(\); \/\/ Sprint 97B \(task-161\)/);
  // the Esc sweep closes the preview (the house sweep line, after scr-modal)
  assert.match(appJs, /\$\('scr-modal'\)\.classList\.add\('hidden'\);[^\n]*\r?\n\s*\$\('pxio-modal'\)\.classList\.add\('hidden'\);/, 'the Esc sweep closes the import preview');
  // the locale switch re-renders the card (the rows are t()-driven)
  assert.match(appJs, /onLocaleChange\(\(\) => renderPresetInterchangeCard\(\)\);/, 'the locale switch re-renders the interchange surface');
  // the engine data renders VERBATIM (textContent - engine ids + reasons)
  assert.match(appJs, /span\.textContent = id; \/\/ the engine id, verbatim \(engine data\)/, 'the engine picker ids render verbatim');
  assert.match(appJs, /reason: r\.reason \/\/ the engine's reason, verbatim/, 'the rejected reasons render verbatim');
});

test('S97-B: the preview-before-landing path is the honesty core (report shape + confirm + final report)', () => {
  // the preview renders BEFORE anything lands (the modal opens on the report)
  assert.match(appJs, /function renderPxioPreview\(\) \{/);
  assert.match(appJs, /renderPxioPreview\(\);\r?\n\s+const m = \$\('pxio-modal'\);\r?\n\s+if \(m\) m\.classList\.remove\('hidden'\);/, 'the preview modal opens on the report');
  // the report shape: accepted counts per engine + the rejected list +
  // errors + warnings + the all-or-nothing note
  assert.match(appJs, /t\('pxio\.report\.accepted\.head', \{ n: \(rep\.accepted \|\| \[\]\)\.length \}\)/);
  assert.match(appJs, /t\('pxio\.report\.accepted\.engine', \{ engine: id, n \}\)/);
  assert.match(appJs, /t\('pxio\.report\.rejected\.head', \{ n: rep\.rejected\.length \}\)/);
  assert.match(appJs, /t\('pxio\.report\.rejected\.row'/);
  assert.match(appJs, /t\('pxio\.report\.errors\.head', \{ n: rep\.errors\.length \}\)/);
  assert.match(appJs, /t\('pxio\.report\.warnings\.head', \{ n: rep\.warnings\.length \}\)/);
  assert.match(appJs, /t\('pxio\.report\.note\.allornoth'\)/, 'the all-or-nothing note rides the preview');
  assert.match(appJs, /row\.textContent = e; \/\/ engine reason verbatim/, 'the structural errors render verbatim');
  assert.match(appJs, /row\.textContent = w; \/\/ engine warning verbatim/, 'the warnings render verbatim');
  // the confirm lands; the bundle class stays all-or-nothing (a dirty
  // bundle's deserialize refusal surfaces LOUD with the engine message)
  assert.match(appJs, /async function pxioImportApplyNow\(\) \{/);
  assert.match(appJs, /try \{\r?\n\s+doc = presetio\.deserializePresetBundle\(p\.text, \{\}\);\r?\n\s+\} catch \(e\) \{/, 'the confirm rides the all-or-nothing deserialize');
  assert.match(appJs, /const msg = t\('pxio\.import\.refused', \{ message \}\);\r?\n\s+toast\(msg, 'bad', 10000\);/, 'the refusal surfaces the engine message (never silent)');
  // a surface-scoped bundle import lands ONLY its own library
  assert.match(appJs, /const landIds = p\.scope\.kind === 'surface'/);
  assert.match(appJs, /\? PXIO_SURFACE_IDS\.filter\(\(id\) => id === p\.scope\.engineId\)/);
  // the single-library class lands the report's accepted entries
  assert.match(appJs, /results\.push\(await pxioLandLibrary\(p\.engineId, accepted, p\.raw\)\);/);
  // the FINAL report replaces the preview body (landed/skipped/overwritten/
  // refused per library - never silent)
  assert.match(appJs, /function renderPxioFinal\(results\) \{/);
  assert.match(appJs, /renderPxioFinal\(results\);\r?\n\s+renderPresetInterchangeCard\(\); \/\/ the rows' counts moved/);
  assert.match(appJs, /t\('pxio\.final\.summary'/);
  // the close discards the pending preview (nothing has landed)
  assert.match(appJs, /function closePxioModal\(\) \{\r?\n\s+const m = \$\('pxio-modal'\);\r?\n\s+if \(m\) m\.classList\.add\('hidden'\);\r?\n\s+pxioPending = null;/);
});

test('S97-B: per-library duplicate policy adherence (the merge call shape per library touched)', () => {
  // the surface table glues the six libraries to their OWN persistence
  // sections (the persist call shape per library)
  assert.match(appJs, /persist: \(next\) => persistLkLibrary\(next\),/, 'looks rides persistLkLibrary');
  assert.match(appJs, /persist: \(next\) => persistLutLibrary\(next\),/, 'luts rides persistLutLibrary');
  assert.match(appJs, /persist: \(next\) => persistTtLibrary\(next\),/, 'text-templates rides persistTtLibrary');
  assert.match(appJs, /persist: \(next\) => persistTpLibrary\(next\),/, 'text-presets rides persistTpLibrary');
  assert.match(appJs, /persist: \(next\) => persistGgRecipes\(next\),/, 'grade-recipes rides persistGgRecipes');
  assert.match(appJs, /persist: \(\) => persistChainLibrary\(\),/, 'chains rides persistChainLibrary (the map mutates)');
  // the caps ride the library constants (never re-mirrored literals)
  assert.match(appJs, /cap: \(\) => LOOK_MAX, lib: \(\) => lkLibrary \|\| \[\],/);
  assert.match(appJs, /cap: \(\) => LUT_MAX, lib: \(\) => lutLibrary \|\| \[\],/);
  assert.match(appJs, /cap: \(\) => TEXT_TEMPLATE_MAX, lib: \(\) => ttLibrary \|\| \[\],/);
  assert.match(appJs, /cap: \(\) => TP_LIBRARY_MAX, lib: \(\) => tpLibrary \|\| \[\],/);
  assert.match(appJs, /cap: \(\) => GG_RECIPE_MAX, lib: \(\) => ggRecipes,/, 'the recipe cap rides GG_RECIPE_MAX');
  assert.match(appJs, /cap: \(\) => CHAINS_MAX, lib: \(\) => chainLibrary \|\| \{\},/, 'the chains cap rides CHAINS_MAX');
  // the id-identity libraries: skip an existing identity + refuse cap
  // overflow (the STRICT-write duplicate refusal + the lut.save.cap
  // precedent - both reported, never silent)
  assert.match(appJs, /if \(curKeys\.has\(key\)\) \{\r?\n\s+skipped\.push\(\{ key, reason: t\('pxio\.land\.dup', \{ key, lib: t\(def\.labelKey\) \}\) \}\);/, 'the duplicate skip reports the identity');
  assert.match(appJs, /if \(next\.length >= def\.cap\(\)\) \{\r?\n\s+refused\.push\(\{ key, reason: t\('pxio\.land\.cap', \{ max: def\.cap\(\), lib: t\(def\.labelKey\) \}\) \}\);/, 'the cap refusal reports the reason');
  // chains: SAME NAME = OVERWRITE (the saveChainToLibrary cover-plans
  // precedent) + the write-failure rollback (the same precedent)
  assert.match(appJs, /lib\[name\] = a\.entry\.chain;/, 'chains overwrite by name (the library merge precedent)');
  assert.match(appJs, /for \(const tu of touched\) \{\r?\n\s+if \(tu\.prev === undefined\) delete lib\[tu\.name\];\r?\n\s+else lib\[tu\.name\] = tu\.prev;/, 'the chains write failure rolls the touched entries back');
  // grade-recipes: the name comes from the RAW entry when the report index
  // resolves one, else the id (the GUI load fallback's stance)
  assert.match(appJs, /next\.push\(\{ id: key, name, recipe: a\.entry\.recipe \}\);/, 'the recipe entry keeps the GUI envelope shape');
  // the single-library export rides THAT engine's own serialize
  assert.match(appJs, /serialize: \(lib\) => serializeLookLibrary\(lib\),/);
  assert.match(appJs, /serialize: \(lib\) => serializeLutLibrary\(lib\),/);
  assert.match(appJs, /serialize: \(lib\) => serializeTextTemplateLibrary\(lib\),/);
  assert.match(appJs, /serialize: \(lib\) => serializeTextPresetLibrary\(lib\),/);
  assert.match(appJs, /serialize: \(lib\) => chainEngine\.serializeChainLibrary\(lib\),/);
  // the chains bundle library lifts the { name: chain } map into the
  // engine's { name, chain } entry-pair array (the bundle shape)
  assert.match(appJs, /bundleLib: \(\) => Object\.entries\(chainLibrary \|\| \{\}\)\.map\(\(\[name, chain\]\) => \(\{ name, chain \}\)\),/, 'the chains bundle library lifts the map into entry pairs');
  assert.match(appJs, /format: \(\) => GG_RECIPE_FORMAT, version: \(\) => GG_RECIPE_VERSION,/, 'the recipe envelope rides the GUI-owned constants (lazy readers - the TDZ guard)');
  // the shape detection gates on the engines' format + version constants
  assert.match(appJs, /format: LOOK_LIBRARY_FORMAT, version: LOOK_LIBRARY_VERSION,/);
  assert.match(appJs, /format: LUT_LIBRARY_FORMAT, version: LUT_LIBRARY_VERSION,/);
  assert.match(appJs, /format: TEXT_TEMPLATE_LIBRARY_FORMAT, version: TEXT_TEMPLATE_LIBRARY_VERSION,/);
  assert.match(appJs, /format: TEXT_PRESET_LIBRARY_FORMAT, version: TEXT_PRESET_LIBRARY_VERSION,/);
  assert.match(appJs, /format: chainEngine\.CHAIN_LIBRARY_FORMAT, version: chainEngine\.CHAIN_VERSION,/);
  assert.match(appJs, /if \(doc\.version !== pxioDefVersion\(def\)\) \{/, 'the version gate refuses loudly');
  assert.match(appJs, /if \(doc\.format !== pxioDefFormat\(def\)\) continue;/, 'the format gate rides the table readers (TDZ-safe)');
});

test('S97-B: the export path rides the engine + the house file precedent (the constraint documented)', () => {
  // the single-library export: the engine serialize -> download() (the
  // house text path); a junk entry refuses with the engine message
  assert.match(appJs, /async function pxioExportSurfaceNow\(engineId\) \{/);
  assert.match(appJs, /json = def\.serialize\(def\.exportLib\(\)\);/);
  assert.match(appJs, /toast\(t\('pxio\.export\.fail', \{ message: \(e && e\.message\) \|\| String\(e\) \}\), 'bad', 8000\);/, 'the serialize refusal surfaces the engine message');
  assert.match(appJs, /download\(def\.fileBase, json\); \/\/ the house text path \(the SRT-export precedent\)/);
  // the bundle export: build -> refuse-on-rejection (the strict-write
  // stance kept on the way out) -> serialize -> download()
  assert.match(appJs, /function pxioRunBundleExport\(engines, creator\) \{/);
  assert.match(appJs, /if \(built\.report\.rejected\.length\) \{/, 'the export refuses on any rejection (nothing is written)');
  assert.match(appJs, /toast\(t\('pxio\.export\.rejected', \{ n: res\.rejected\.length, reason: first \}\), 'bad', 9000\);/, 'the export rejections are listed (never silent)');
  assert.match(appJs, /download\(res\.filename, res\.text\); \/\/ the house text path \(the constraint above\)/);
  // the creator label is optional + junk-tolerant (the engine drops a bad
  // label with a warning - the GUI passes it through, never pre-validates)
  assert.match(appJs, /manifest: \(typeof creator === 'string' && creator\.trim\(\)\) \? \{ creator \} : undefined/, 'the creator rides only when non-empty');
  assert.match(appJs, /if \(res\.warnings\.length\) toast\(t\('pxio\.export\.warnings', \{ first: res\.warnings\[0\] \}\), 'warn', 7000\);/, 'the engine warnings surface verbatim');
  // the file-pick route rides the S70-B .cube import precedent (hidden
  // input + getPathForFile + the readProject text-read IPC)
  assert.match(appJs, /const p = window\.api\.getPathForFile\(f\);/);
  assert.match(appJs, /text = await window\.api\.readProject\(p\);/);
  // the shape detection: bundle / single-library / foreign / junk - every
  // refusal is loud (never silent)
  assert.match(appJs, /function pxioAnalyzeText\(text, scope\) \{/);
  assert.match(appJs, /toast\(t\('pxio\.import\.fail\.json', \{ name: filename \}\), 'bad', 8000\);/);
  assert.match(appJs, /msg = t\('pxio\.import\.fail\.format', \{ found: analysis\.found \|\| t\('pxio\.import\.fail\.unknown'\) \}\);/);
});

test('S97-B: the .cube export rides the engine helpers + the injection seams (byte-stability is the engine stance)', () => {
  // the LUT surface: pack ids ride the generator path; custom paths inject
  // their text through the house readProject read (the engine never reads disks)
  assert.match(appJs, /async function pxioCubeExportLutNow\(\) \{/);
  assert.match(appJs, /ref = r\.item\.id; \/\/ a pack id string \(the engine's pack path - byte-stable\)/);
  assert.match(appJs, /text = await window\.api\.readProject\(path\);/);
  assert.match(appJs, /opts = \{ cubeText: text \};/);
  assert.match(appJs, /download\(\(res\.name \|\| 'LUT'\) \+ '\.cube', res\.text\);/);
  assert.match(appJs, /toast\(t\('pxio\.lut\.cube\.fail', \{ errors: res\.errors\.join\(' · '\) \}\), 'bad', 9000\);/, 'the engine refusal reasons surface verbatim');
  // the looks surface: exportCubeForLook + the readText injection seam for
  // library-entry references (the GUI pre-resolves the one entry it reads)
  assert.match(appJs, /async function pxioCubeExportLookNow\(\) \{/);
  assert.match(appJs, /opts\.readText = \(p\) => \(String\(p\)\.trim\(\) === entryPath \? text : null\);/);
  assert.match(appJs, /const opts = \{ library: lutLibrary \|\| \[\] \};/, 'the look resolution rides the LUT library');
  assert.match(appJs, /download\(\(res\.name \|\| 'look'\) \+ '\.cube', res\.text\);/);
  assert.match(appJs, /toast\(t\('pxio\.lk\.cube\.fail', \{ errors: res\.errors\.join\(' · '\) \}\), 'bad', 9000\);/);
  // the buttons ride their surfaces (the wiring)
  assert.match(appJs, /if \(lutCube\) lutCube\.addEventListener\('click', \(\) => \{ void pxioCubeExportLutNow\(\); \}\);/);
  assert.match(appJs, /if \(lkCube\) lkCube\.addEventListener\('click', \(\) => \{ void pxioCubeExportLookNow\(\); \}\);/);
});

test('S97-B: the pxio i18n family resolves in both catalogs (zh house stance + coverage 100%)', () => {
  const zh = I18N.CATALOGS['zh-CN'];
  const en = I18N.CATALOGS.en;
  // every pxio.* literal key in app.js + every data-i18n pxio.* key in index.html
  const keys = new Set([...appJs.matchAll(/'(pxio\.[^']+)'/g)].map((m) => m[1]));
  for (const m of html.matchAll(/data-i18n(?:-title|-aria|-ph)?="(pxio\.[^"]+)"/g)) keys.add(m[1]);
  assert.ok(keys.size >= 60, `expected the pxio family across app.js + index.html, found ${keys.size} keys`);
  const missing = [];
  for (const k of keys) {
    if (typeof en[k] !== 'string' || en[k] === '') missing.push(`en:${k}`);
    if (typeof zh[k] !== 'string' || zh[k] === '') missing.push(`zh-CN:${k}`);
  }
  assert.deepEqual(missing, [], 'pxio keys missing from the catalogs');
  // the help row pair (the house pattern: every surface carries help rows)
  for (const loc of ['en', 'zh-CN']) {
    for (const k of ['help.row.presetio', 'help.row.presetio.keys']) {
      assert.equal(typeof I18N.CATALOGS[loc][k], 'string', `${loc}.${k} must exist`);
      assert.ok(I18N.CATALOGS[loc][k].length > 0, `${loc}.${k} must not be empty`);
    }
  }
  // the help row registers directly under the scripting row (the S95B precedent)
  assert.match(appJs, /\[t\('help\.row\.scripting'\), t\('help\.row\.scripting\.keys'\)\],\r?\n\s*\/\/ Sprint 97B \(task-161\)[\s\S]{0,400}?\[t\('help\.row\.presetio'\), t\('help\.row\.presetio\.keys'\)\],/);
  // the zh house stance: no ASCII straight quotes, no curly quotes, no
  // sprint/task tokens (BOTH catalogs - the S87-B..S95-B pattern checks en too)
  const tokenRe = /\bS\d{1,2}[A-C]?\b|\btask-\d+|\b冲刺\b/;
  const SQ = String.fromCharCode(34);
  const DQ = String.fromCharCode(8220);
  const offenders = [];
  for (const k of keys) {
    if (zh[k].includes(SQ)) offenders.push(`straight:${k}`);
    if (zh[k].includes(DQ)) offenders.push(`curly:${k}`);
    if (tokenRe.test(zh[k])) offenders.push(`token:${k}`);
    if (tokenRe.test(en[k])) offenders.push(`en-token:${k}`);
  }
  assert.deepEqual(offenders, [], 'S97-B zh/en strings must carry no straight/curly quotes / sprint tokens');
  // the coverage bar stands at 100% with the new family
  const rep = I18N.coverageReport();
  assert.equal(rep.pct, 100);
  assert.deepEqual(rep.missing, []);
});

test('S97-B: the dev hooks ride above the S95B hook block (the measured span-budget placement) and every older pin stands', () => {
  // the hooks exist exactly once each and ride directly above the S95B hook
  // block - the MEASURED judgment: every tly->X pin starts below
  // tlySetLayoutNow and no pin spans the S79B->S95B region, so the
  // newest-on-top slot here keeps every older span byte-identical
  assert.equal(appJs.split('getBundleSession: () => pxioSessionData(),').length - 1, 1, 'the getBundleSession hook key must be unique');
  assert.equal(appJs.split('bundleExportNow: (opts) => pxioBundleExportNow(opts),').length - 1, 1, 'the bundleExportNow hook key must be unique');
  assert.equal(appJs.split('bundleImportPreviewNow: (input) => pxioBundleImportPreviewNow(input),').length - 1, 1, 'the bundleImportPreviewNow hook key must be unique');
  assert.equal(appJs.split('bundleImportApplyNow: () => pxioImportApplyNow(),').length - 1, 1, 'the bundleImportApplyNow hook key must be unique');
  // my hook block rides between the S79B block and the S95B hook comment
  assert.match(appJs, /bundleImportApplyNow: \(\) => pxioImportApplyNow\(\),\r?\n\s*\/\/ Sprint 95B \(task-160\): scripting surface session/, 'the hooks ride directly above the S95B hook block');
  // the hook block carries no setClipProp (comments stripped)
  const hookStart = appJs.indexOf('// Sprint 97B (task-161): preset interchange session');
  const hookEnd = appJs.indexOf('// Sprint 95B (task-160): scripting surface session', hookStart);
  assert.ok(hookStart > 0 && hookEnd > hookStart, 'the hook block must be located');
  const hookCode = appJs.slice(hookStart, hookEnd)
    .split('\n')
    .filter((l) => !l.trimStart().startsWith('//'))
    .join('\n');
  assert.equal((hookCode.match(/setClipProp\(/g) || []).length, 0, 'the interchange hooks carry no setClipProp');
  // the session data composes the engine vocabulary (never re-mirrored)
  assert.match(appJs, /engines: presetio\.ENGINE_ORDER\.slice\(\),/);
  // the headless seams: the export rides opts.path through the house
  // writeProject IPC (the smoke seam); the preview->apply pair rides the
  // SAME pending state the modal does
  assert.match(appJs, /async function pxioBundleExportNow\(opts\) \{/);
  assert.match(appJs, /await window\.api\.writeProject\(o\.path, res\.text\);/, 'the headless export writes through the house IPC');
  assert.match(appJs, /pxioLastExport = \{\r?\n\s+kind: 'bundle', ok: true, filename: res\.filename, bytes: res\.bytes,/, 'the headless export records the session export (the hook + the button share the record)');
  assert.match(appJs, /async function pxioBundleImportPreviewNow\(input\) \{/);
  assert.match(appJs, /pxioPending = \{\r?\n\s+scope: \{ kind: 'auto' \},/, 'the headless preview holds the same pending state');
  // every older span budget stands UNCHANGED (the measured spans - my block
  // rides above tlySetLayoutNow, so every tly->X span stays byte-identical)
  assert.match(appJs, /tlySetLayoutNow: \(patch\) => \{[\s\S]{0,3000}?getCacheSession: \(\) => \{/, 'the S86-B pin stands');
  assert.match(appJs, /tlySetLayoutNow: \(patch\) => \{[\s\S]{0,3000}?getLaneSession: \(\) => laneSessionData\(\),/, 'the S90-B pin stands');
  assert.match(appJs, /scriptSaveNow: \(name\) => scrSaveNow\(name\),\r?\n\s*\/\/ Sprint 93B \(task-159\): MCP catalogue session/, 'the S95-B adjacency stands');
  assert.match(appJs, /getMcpCatalogSession: \(\) => mcpCatalogSession\(\),\r?\n\s*\/\/ Sprint 80B \(task-138\)/, 'the S93-B adjacency stands');
  // my own hook block keeps its measured budget
  assert.match(appJs, /getBundleSession: \(\) => pxioSessionData\(\),[\s\S]{0,1200}?bundleImportApplyNow: \(\) => pxioImportApplyNow\(\),/, 'my hook block keeps its span budget');
  assert.match(appJs, /proxyGenerateNow: \(\) => ppxGenerateNow\(\),[\s\S]{0,9000}?ingestLoudnessMeasure\s*\n\s+\};/);
  assert.match(appJs, /txeSetEffectsNow: \(patch\) => \{[\s\S]{0,400}?ingestLoudnessMeasure\s*\n\s+\};/);
  assert.match(appJs, /ingestLoudnessMeasure\s*\n\s+\};/, 'ingestLoudnessMeasure stays the last key');
});

test('S97-B: the .pxio-* CSS block is namespaced at EOF (collision census + no new motion)', () => {
  const css = read('renderer/css/style.css');
  const start = css.indexOf('/* ---------- Sprint 97B');
  assert.ok(start > 0, 'the S97B CSS block must be appended');
  assert.ok(start > css.indexOf('/* ---------- Sprint 95B'), 'the S97B block rides at EOF, above nothing');
  // the collision census (the S47+ convention): .pxio-* AND .bundle-* censused
  // ZERO across the renderer before this block
  assert.ok(!css.slice(0, start).includes('.pxio-'), 'the .pxio-* namespace must be zero across the renderer before this block');
  assert.ok(!css.slice(0, start).includes('.bundle-'), 'the .bundle-* alternative must be zero too');
  const stripped = css.slice(start).replace(/\/\*[\s\S]*?\*\//g, ''); // comments out (the S81-B pattern)
  assert.match(stripped, /\.pxio-row \{/);
  assert.match(stripped, /\.pxio-engines \{/);
  assert.match(stripped, /\.pxio-report \{/);
  assert.match(stripped, /\.pxio-final-row \{/);
  // the other owners' namespaces stay theirs
  for (const ns of ['.sc-', '.csc-', '.lut-', '.cm-', '.ag-', '.lk-', '.gg-', '.kt-', '.tt-', '.cs-', '.tl-', '.tly-', '.tp-', '.dks-', '.dk-', '.pvc-', '.mem-', '.mh-', '.stu-', '.ppx-', '.lane-', '.mcp-', '.scr-']) {
    assert.ok(!stripped.includes(ns), `the S97-B block must not use the ${ns}* namespace`);
  }
  // no new motion (the reduced-motion roster is unchanged)
  assert.ok(!/\btransition\b/.test(stripped), 'the S97-B block adds no transitions');
  assert.ok(!/\banimation\b/.test(stripped), 'the S97-B block adds no animations');
  assert.ok(!/@keyframes/.test(stripped), 'the S97-B block adds no keyframes');
});

test('S97-B: the README feature stack leads with the preset-interchange bullet', () => {
  // the bullet rides on top of the feature stack (the newest-on-top rule)
  const readme = fs.readFileSync(nodePath.join(ROOT, 'README.md'), 'utf8');
  const idx = readme.indexOf('- **💼 Preset interchange (S97-B)**');
  assert.ok(idx > 0, 'the README must carry the S97-B feature bullet');
  const s95Idx = readme.indexOf('- **📜 Scripting (S95-B)**');
  assert.ok(s95Idx > 0 && idx < s95Idx, 'the newest bullet rides on top of the feature stack');
});

// =====================================================================
// Sprint 99 (task-162) - phase-12 polish + a11y/i18n audit round 9 (the
// S91 round-8 pattern): the audit-round pins appended for the five phase-12
// surfaces (🔌 MCP card, 📜 scripting card + step editor, 💼 interchange
// card + import preview, the .cube export buttons, the CLI/MCP
// documentation stance). Every test is two-arg (the four-arg VACUOUS
// trap). NO pre-existing pin was edited (the S75 lesson) - the additions
// are pure appends at the tail.
// =====================================================================

test('S99: the phase-12 modals hand focus back across their rebuilds (the S91 mem-trim precedent) + the step editor SR-names every param control', () => {
  // the stable focus keys: the op select + the move/remove buttons carry them
  // (the op change / move / remove paths ALL rebuild the rows)
  assert.match(appJs, /opSel\.setAttribute\('data-scr-key', index \+ '\|op'\);/);
  assert.match(appJs, /upBtn\.setAttribute\('data-scr-key', index \+ '\|up'\);/);
  assert.match(appJs, /downBtn\.setAttribute\('data-scr-key', index \+ '\|down'\);/);
  assert.match(appJs, /removeBtn\.setAttribute\('data-scr-key', index \+ '\|remove'\);/);
  // the rebuild is focus-safe: WITHOUT an explicit key, the focused
  // control's own key is captured BEFORE the rebuild + handed back after
  assert.match(appJs, /function scrRenderSteps\(focusKey\) \{/);
  assert.match(appJs, /if \(act && host\.contains\(act\)\) focusKey = act\.getAttribute\('data-scr-key'\);/);
  assert.match(appJs, /host\.querySelector\('\[data-scr-key="' \+ focusKey \+ '"\]'\)/);
  // the move rides the role through to the step's NEW position; the remove
  // clamps to the new length (or the Add step button when the list empties)
  assert.match(appJs, /function scrMoveStep\(index, delta, role\) \{/);
  assert.match(appJs, /scrRenderSteps\(j \+ '\|' \+ \(role === 'down' \? 'down' : 'up'\)\);/);
  assert.match(appJs, /Math\.min\(index, scrEditor\.steps\.length - 1\) \+ '\|up'/);
  assert.match(appJs, /scrMoveStep\(index, -1, 'up'\)/, 'the up button rides the role');
  assert.match(appJs, /scrMoveStep\(index, 1, 'down'\)/, 'the down button rides the role');
  assert.ok(!/function scrMoveStep\(index, delta\) \{/.test(appJs), 'the focus-losing move shape is gone');
  // the param controls carry the label's text as their accessible name (the
  // label span is a sibling, not a wrapper) + the stable focus key
  assert.match(appJs, /function scrRenderStepParams\(host, step, index\) \{/);
  assert.match(appJs, /focusable\.setAttribute\('aria-label', lab\.textContent\);/);
  assert.match(appJs, /focusable\.setAttribute\('data-scr-key', index \+ '\|param\|' \+ name\);/);
  // the byKey rebind rebuild is focus-safe too (the key select rebinds in place)
  assert.match(appJs, /const prevKey = \(act && host\.contains\(act\)\) \? act\.getAttribute\('data-scr-key'\) : null;/);
  assert.match(appJs, /const next = host\.querySelector\('\[data-scr-key="' \+ prevKey \+ '"\]'\);/);
  // the patch slot controls carry their OWN SR name
  assert.match(appJs, /slotFocusable\.setAttribute\('aria-label', `\$\{slotName\}: \$\{scrTypeToken\(slotSpec\)\}`\);/);
  // the engine data still renders verbatim (the S95-B pins' lines untouched)
  assert.match(appJs, /o\.textContent = op; \/\/ engine data verbatim/);
  assert.match(appJs, /lab\.textContent = `\$\{name\}: \$\{scrTypeToken\(p\)\}`;/);
  // the import preview's confirm hand-back: the apply button hides under the
  // final report - focus rides to Cancel when it held focus (the S91 shape)
  assert.match(appJs, /const hadFocus = apply === document\.activeElement \|\| apply\.contains\(document\.activeElement\);/);
  assert.match(appJs, /if \(hadFocus\) \{\r?\n\s+const cancel = \$\('pxio-cancel'\);/);
});

test('S99: the MCP catalogue announces as lists (the S91 phase-table stance) and the annotation chips ride TEXT', () => {
  // the group announces as a list; the head + every tool row are list items
  // (the S91 stu precedent: one list item per row, the head first)
  assert.match(appJs, /g\.className = 'mcp-group';[\s\S]{0,500}?g\.setAttribute\('role', 'list'\);/);
  assert.match(appJs, /head\.className = 'mcp-group-head';\r?\n\s+head\.setAttribute\('role', 'listitem'\);/);
  assert.match(appJs, /row\.className = 'mcp-row' \+ \(tool\.annotations\.destructiveHint \? ' mcp-row-dest' : ''\);\r?\n\s+row\.setAttribute\('role', 'listitem'\);/);
  // the annotation chips ride TEXT (read-only / destructive / local-only -
  // never colour alone): the chip's textContent is the catalog key's value
  assert.match(appJs, /s\.textContent = t\(keys\[kind\]\);/);
  // the titles + descriptions stay verbatim engine data (the S93-B pins stand)
  assert.match(appJs, /name\.textContent = tool\.title; \/\/ engine data, verbatim/);
  assert.match(appJs, /desc\.textContent = tool\.description; \/\/ engine data, verbatim/);
});

test('S99: the phase-12 zh terminology rides the house terms (GUI / 数据批量 / 内置风格 / 包含) + the coverage bar stands', () => {
  const zh = I18N.CATALOGS['zh-CN'];
  const en = I18N.CATALOGS.en;
  const fams = ['mcp.', 'script.', 'pxio.'];
  const keys = Object.keys(zh).filter((k) => fams.some((f) => k.startsWith(f))
    || k.startsWith('help.row.mcp') || k.startsWith('help.row.scripting') || k.startsWith('help.row.presetio'));
  assert.ok(keys.length >= 195, `the phase-12 zh families stand at ${keys.length} keys`);
  // the round-9 residual smells are ZERO across the families (the fixes are
  // value-only in place - the S83/S91 discipline)
  const smells = ['图形界面', '携带', '佩戴', '打包外观', '即将要', '从数据批量', '洁净'];
  const hits = [];
  for (const s of smells) for (const k of keys) if (String(zh[k]).includes(s)) hits.push(s + ':' + k);
  assert.deepEqual(hits, [], 'the round-9 zh smells are zero across the phase-12 families');
  // the house terms ride: GUI raw (the S54B/S58B GUI-application precedent),
  // 数据批量 (the batch surface's own name), 内置风格/内置 LUT (the
  // lut.kinds.pack house term), 包含 for the no-local-paths rule
  assert.match(zh['mcp.status.doc'], /本 GUI/);
  assert.match(zh['mcp.deferred.macro'], /GUI 侧/);
  assert.match(zh['mcp.deferred.queue'], /由 GUI 执行/);
  assert.match(zh['script.seam.note'], /「数据批量」/);
  assert.match(zh['script.preview.csv.label'], /数据批量的接缝/);
  assert.match(zh['pxio.lut.cube.title'], /内置风格/);
  assert.match(zh['pxio.lk.cube.title'], /内置 LUT/);
  assert.match(zh['pxio.hint'], /绝不包含机器本地路径/);
  assert.match(zh['pxio.export.bundle.title'], /绝不包含机器本地路径/);
  assert.match(zh['script.save.unclean'], /库级干净/);
  assert.match(zh['script.safety.dest'], /会显示警示标注/);
  assert.match(zh['script.policy.note'], /须清理干净后才能保存/);
  assert.match(zh['mcp.row.note.library'], /无法无头应用到项目/);
  // the deferred notes keep the pinned class words (the S93-B pins stand)
  assert.match(zh['mcp.deferred.macro'], /宏/);
  assert.match(zh['mcp.deferred.queue'], /队列/);
  assert.match(zh['mcp.deferred.reports'], /报告/);
  // the house stance re-asserts: no straight/curly quotes, no sprint tokens
  const tokenRe = /\bS\d{1,2}[A-C]?\b|\btask-\d+|\b冲刺\b/;
  const SQ = String.fromCharCode(34);
  const DQ = String.fromCharCode(8220);
  const offenders = [];
  for (const k of keys) {
    if (zh[k].includes(SQ)) offenders.push(`straight:${k}`);
    if (zh[k].includes(DQ)) offenders.push(`curly:${k}`);
    if (tokenRe.test(zh[k])) offenders.push(`token:${k}`);
    if (tokenRe.test(en[k])) offenders.push(`en-token:${k}`);
  }
  assert.deepEqual(offenders, [], 'the phase-12 families stay quote/token clean');
  // coverage: 100% with the phase-12 catalog standing
  const rep = I18N.coverageReport();
  assert.equal(rep.pct, 100);
  assert.deepEqual(rep.missing, []);
  assert.ok(rep.total >= 3625, `the phase-12 catalog stands at ${rep.total} keys`);
});

test('S99: the census bands + the hook-adjacency chain re-assert after the round-9 edits', () => {
  // the round-9 edits ride the phase-12 section bodies (ABOVE every census
  // marker), the help-row roster (untouched - the S93/95/97-B registration
  // pins stand) + the i18n values: no band moves, no marker shifts, no span
  // crosses its pin (the S91 census-pin precedent).
  const strip = (s) => s.split('\n').filter((l) => !l.trimStart().startsWith('//')).join('\n');
  // the phase-12 span (S97B -> S95B -> S93B -> the S90B boundary) carries
  // ZERO setClipProp / pushHistory / confirm / prompt sites
  const s97 = appJs.indexOf(s97Marker);
  const s90 = appJs.indexOf('// ---------- Sprint 90B (task-153): Lane Virtualization + Mini-map GUI (timeline surfaces) ----------');
  assert.ok(s97 > 0 && s90 > s97, 'the phase-12 span must be located');
  const p12 = strip(appJs.slice(s97, s90));
  assert.equal((p12.match(/setClipProp\(/g) || []).length, 0, 'the phase-12 sections carry ZERO setClipProp call sites');
  assert.equal((p12.match(/pushHistory\(/g) || []).length, 0, 'the phase-12 sections carry ZERO pushHistory call sites');
  assert.equal((p12.match(/[^.\w]confirm\(/g) || []).length, 0, 'the phase-12 sections carry no confirm() call');
  assert.equal((p12.match(/[^.\w]prompt\(/g) || []).length, 0, 'the phase-12 sections carry no prompt() call');
  // the golden census bands stand unchanged (the S83 re-assert shape)
  const M82 = '// ---------- Sprint 82B (task-140): Text Presets Browser GUI ----------';
  const M81 = '// ---------- Sprint 81B (task-139): Text Effects GUI ----------';
  const M80 = '// ---------- Sprint 80B (task-138): Title Layout & Positioning GUI ----------';
  const M78 = '// ---------- Sprint 78B (task-136): Text Templates / Lower Thirds Browser GUI ----------';
  const M79 = '// ---------- Sprint 79B (task-137): Subtitle Styling & Burn-in GUI ----------';
  const M77 = '// ---------- Sprint 77B (task-132): Kinetic Typography GUI ----------';
  const s82 = appJs.indexOf(M82);
  const s81 = appJs.indexOf(M81);
  const s80 = appJs.indexOf(M80);
  const s78 = appJs.indexOf(M78);
  const s79 = appJs.indexOf(M79);
  const s77 = appJs.indexOf(M77);
  const s69 = appJs.indexOf('// ---------- Sprint 69B (task-119): Color Scopes GUI ----------');
  const s71 = appJs.indexOf('// ---------- Sprint 71B (task-124): Shot/Color Matching GUI ----------');
  assert.ok([s82, s81, s80, s78, s79, s77, s69, s71].every((i) => i > 0), 'every census marker still exists');
  assert.ok(s97 < s82, 'the phase-12 sections ride above every census marker');
  const census = (a, b) => (strip(appJs.slice(a, b)).match(/setClipProp\(/g) || []).length;
  assert.equal(census(s82, s81), 1, 'S82B -> S81B band = 1 (the S82-B slice pin)');
  assert.equal(census(s81, s80), 1, 'S81B -> S80B band = 1 (the S81-B pin)');
  assert.equal(census(s80, s78), 1, 'S80B -> S78B band = 1 (the S80-B pin)');
  assert.equal(census(s78, s77), 1, 'S78B -> S77B band = 1 (the S78-B pin)');
  assert.equal(census(s77, s69), 2, 'S77B -> S69B band = 2 (the S77-B pin)');
  assert.equal(census(s71, appJs.length), 2, 'S71B -> EOF band = 2 (the S71-B pin)');
  // the decorated census markers stay unique
  for (const [name, markerStr] of [['S82B', M82], ['S81B', M81], ['S80B', M80], ['S78B', M78], ['S79B', M79], ['S77B', M77]]) {
    assert.equal(appJs.split(markerStr).length - 1, 1, `the ${name} decorated marker stays unique`);
  }
  // the phase-12 hook adjacency chain stands (the S93/95/97-B pins' lines)
  assert.match(appJs, /bundleImportApplyNow: \(\) => pxioImportApplyNow\(\),\r?\n\s*\/\/ Sprint 95B \(task-160\): scripting surface session/, 'the S97B hook block rides above the S95B block');
  assert.match(appJs, /scriptSaveNow: \(name\) => scrSaveNow\(name\),\r?\n\s*\/\/ Sprint 93B \(task-159\): MCP catalogue session/, 'the S95B hook block rides above the S93B block');
  assert.match(appJs, /getMcpCatalogSession: \(\) => mcpCatalogSession\(\),\r?\n\s*\/\/ Sprint 80B \(task-138\)/, 'the S93B hook block rides above the S80B block');
  // every tly->X span budget stands UNCHANGED (the round-9 edits ride the
  // section bodies, ABOVE the hook block - every span stays byte-identical)
  assert.match(appJs, /tlySetLayoutNow: \(patch\) => \{[\s\S]{0,3000}?getCacheSession: \(\) => \{/, 'the S86-B pin stands');
  assert.match(appJs, /tlySetLayoutNow: \(patch\) => \{[\s\S]{0,3000}?getMemorySession: \(\) => memSessionData\(\),/, 'the S87-B pin stands');
  assert.match(appJs, /tlySetLayoutNow: \(patch\) => \{[\s\S]{0,3000}?getStartupLedger: \(\) => stSessionData\(\),/, 'the S88-B pin stands');
  assert.match(appJs, /tlySetLayoutNow: \(patch\) => \{[\s\S]{0,3000}?getProxyPolicySession: \(\) => ppxSessionData\(\),/, 'the S89-B pin stands');
  assert.match(appJs, /tlySetLayoutNow: \(patch\) => \{[\s\S]{0,3000}?getLaneSession: \(\) => laneSessionData\(\),/, 'the S90-B pin stands');
  assert.match(appJs, /getLaneSession: \(\) => laneSessionData\(\),[\s\S]{0,1500}?getProxyPolicySession: \(\) => ppxSessionData\(\),/);
  assert.match(appJs, /getProxyPolicySession: \(\) => ppxSessionData\(\),[\s\S]{0,2000}?getStartupLedger: \(\) => stSessionData\(\),/);
  assert.match(appJs, /getStartupLedger: \(\) => stSessionData\(\),[\s\S]{0,1000}?getMemorySession: \(\) => memSessionData\(\),/);
  assert.match(appJs, /getScriptSession: \(\) => scrSessionData\(\),[\s\S]{0,1500}?getMcpCatalogSession: \(\) => mcpCatalogSession\(\),/, 'the S95B hook block keeps its span budget');
  assert.match(appJs, /getBundleSession: \(\) => pxioSessionData\(\),[\s\S]{0,1200}?bundleImportApplyNow: \(\) => pxioImportApplyNow\(\),/, 'the S97B hook block keeps its span budget');
  assert.match(appJs, /ingestLoudnessMeasure\s*\n\s+\};/, 'ingestLoudnessMeasure stays the last key');
});

// ---------- Sprint 101-B-lite (task-168): locale menu picker ----------
// The S19-A binary EN/中文 toggle becomes a major-5 picker: the toolbar
// button opens a runtime-built menu (the recentSwitcher precedent), every
// SUPPORTED_LOCALES entry is an item, selecting calls i18n.js setLocale,
// html lang/dir follow the active locale (dir via the localedata contract),
// and the wireKeys Esc sweep closes the popover.
test('S101-B-lite: the locale button opens a major-5 menu (registry-driven items, setLocale on select)', () => {
  // the menu iterates the LIVE registry - no hard-coded locale list in the GUI
  assert.match(appJs, /for \(const loc of SUPPORTED_LOCALES\) \{/, 'menu items iterate SUPPORTED_LOCALES');
  assert.match(appJs, /function openLocaleMenu\(\)/);
  assert.match(appJs, /function closeLocaleMenu\(\)/);
  assert.match(appJs, /function toggleLocaleMenu\(\)/);
  // the button is wired to the menu toggle (the binary "switch to the other" handler is gone)
  assert.match(appJs, /btn\.addEventListener\('click', toggleLocaleMenu\);/);
  assert.doesNotMatch(appJs, /SUPPORTED_LOCALES\.find\(l => l !== cur\)/, 'the binary toggle logic is gone');
  // selecting a locale rides i18n.js setLocale (persists via ui-prefs + notifies)
  assert.match(appJs, /if \(loc !== getLocale\(\)\) setLocale\(loc\);/, 'selection calls setLocale');
  // a11y semantics: menu/menuitemradio + aria-checked + the current marker
  assert.match(appJs, /root\.setAttribute\('role', 'menu'\);/);
  assert.match(appJs, /b\.setAttribute\('role', 'menuitemradio'\);/);
  assert.match(appJs, /b\.setAttribute\('aria-checked', loc === cur \? 'true' : 'false'\);/);
  // popover conventions: runtime-built module ref, viewport clamp, outside-click close
  assert.match(appJs, /let localeMenu = null; \/\/ runtime-built popover \(module ref, not \$\(\)\)/);
  assert.match(appJs, /root\.style\.left = Math\.max\(8, Math\.min\(r\.right - w, window\.innerWidth - w - 8\)\) \+ 'px';\r?\n\s*localeMenu = root;/);
  assert.match(appJs, /if \(localeMenu\.contains\(e\.target\)\) return;/);
  // the Esc sweep closes it (the S49 precedent)
  assert.match(appJs, /if \(localeMenu\) closeLocaleMenu\(\);/, 'the wireKeys sweep closes the locale menu');
  // html lang + dir follow the active locale (dir rides the localedata contract)
  assert.match(appJs, /document\.documentElement\.lang = getLocale\(\);/);
  assert.match(appJs, /document\.documentElement\.dir = localeSwitchState\(getLocale\(\)\)\.dir;/);
  assert.match(appJs, /import \{ localeSwitchState \} from '\.\/localedata\.js';/);
  // the button shows the CURRENT locale's label (menu semantics, not "the other")
  assert.match(appJs, /btn\.textContent = LOCALE_LABELS\[cur\] \|\| cur;/);
});

// =====================================================================
// Sprint 113B (task-173) - Delivery-Spec GUI: the phase-14 "Review &
// Delivery" GUI on the S109-A delivery-spec engine
// (renderer/js/deliveryspecs.js, commit ea2daee, READ-ONLY - pure ESM
// registry + honest checker + additive pack bridge). The export dialog
// grows the platform picker row + conformance badge strip (S93-B chip
// language) with the EXPLICIT apply; the publish-pack card gains the
// per-target spec selects (mapped targets only - documented honesty) +
// the pack-wide conformance report line (the S31-B card precedent, legacy
// byte-stable). Same hermetic static-assert pattern as the blocks above;
// every test is two-arg (the four-arg VACUOUS trap).
// =====================================================================

const deliverySpecs = await import('../renderer/js/deliveryspecs.js');
const s113Marker = '// ---------- Sprint 113B (task-173): Delivery-Spec GUI (export-modal platform picker + conformance badge strip + publish-pack spec selects) ----------';

// The engine's FROZEN user-facing vocabulary (READ-ONLY module - the golden
// list the five catalogs must carry): the 8 registry labelKeys + the 28
// conformance detailKeys. The probe below re-extracts them from the engine
// source so a registry/vocabulary change trips the pin loudly.
const S113_ENGINE_VOCAB = [
  'delivery.platform.youtube', 'delivery.platform.youtube_shorts',
  'delivery.platform.instagram_reels', 'delivery.platform.instagram_stories',
  'delivery.platform.instagram_feed', 'delivery.platform.tiktok',
  'delivery.platform.twitter_x', 'delivery.platform.facebook_feed',
  'delivery.conform.resolution.unknown', 'delivery.conform.resolution.pass',
  'delivery.conform.resolution.offtier', 'delivery.conform.resolution.fail',
  'delivery.conform.aspect.unknown', 'delivery.conform.aspect.pass',
  'delivery.conform.aspect.reframe', 'delivery.conform.aspect.fail',
  'delivery.conform.fps.unknown', 'delivery.conform.fps.pass',
  'delivery.conform.fps.fail',
  'delivery.conform.quality.bitrate.inband', 'delivery.conform.quality.bitrate.above',
  'delivery.conform.quality.bitrate.below', 'delivery.conform.quality.pass',
  'delivery.conform.quality.warn', 'delivery.conform.quality.fail',
  'delivery.conform.quality.unknown',
  'delivery.conform.container.pass', 'delivery.conform.container.mov',
  'delivery.conform.container.webm', 'delivery.conform.container.audioonly',
  'delivery.conform.container.unknown',
  'delivery.conform.audio.aac', 'delivery.conform.audio.opus',
  'delivery.conform.audio.mp3', 'delivery.conform.audio.pcm',
  'delivery.conform.audio.unknown',
];

test('S113-B: the export-modal platform picker iterates the registry + the apply is explicit + the badge strip rides the chip language', () => {
  // the engine import rides the house import block (the S109-A exports only)
  assert.match(appJs, /import \{\r?\n\s*PLATFORM_SPECS, PLATFORM_SPEC_IDS, checkConformance, applySpecToSettings,\r?\n\s*packTargetSpecId\r?\n\} from '\.\/deliveryspecs\.js';/, 'the delivery-spec engine import must exist');
  // the picker exists + iterates the LIVE registry - NO hard-coded platform list
  assert.match(appJs, /function renderExpPlatformPicker\(\) \{/);
  const pickerBody = appJs.slice(appJs.indexOf('function renderExpPlatformPicker'), appJs.indexOf('function updateExpConformance'));
  assert.match(pickerBody, /for \(const id of PLATFORM_SPEC_IDS\)/, 'the picker iterates PLATFORM_SPEC_IDS');
  assert.match(pickerBody, /o\.textContent = t\(PLATFORM_SPECS\[id\]\.labelKey\);/, 'the labels ride the registry labelKey via t()');
  assert.ok(!/'youtube'/.test(pickerBody) && !/'tiktok'/.test(pickerBody) && !/'instagram/.test(pickerBody), 'the picker body carries NO hard-coded platform id');
  // the picker rebuilds per open (locale-aware) + the wiring rides the export funnel
  assert.match(appJs, /renderExportTargets\(\);\r?\n\s*setResolutionSelect\(\);[\s\S]{0,400}?renderExpPlatformPicker\(\);/, 'openExportModal rebuilds the picker before the strip renders');
  assert.match(appJs, /wireLoudTarget\(\);[\s\S]{0,400}?wireDeliverySpecs\(\);/, 'the S113B wiring rides wireExport like the S61-B loudness picker');
  // the strip recomputes on ANY relevant select change: the platform change
  // handler recomputes ONLY (the apply stays explicit - NEVER silent), the
  // resolution/fps/quality handlers ride the strip, the format funnel
  // (syncExportFormatUI) recomputes on its tail, and the custom W/H inputs
  // recompute too.
  assert.match(appJs, /if \(plat\) plat\.addEventListener\('change', \(\) => \{\r?\n\s*dsvPlatformId = plat\.value;\r?\n\s*updateExpConformance\(\);[^\n]*\r?\n\s*\}\);/, 'the platform change recomputes only');
  const changeSlice = appJs.slice(appJs.indexOf("plat.addEventListener('change'"), appJs.indexOf("apply.addEventListener('click'"));
  assert.ok(!/deliveryApplySuggestion/.test(changeSlice), 'the change handler never applies (the apply is the click alone)');
  assert.match(appJs, /if \(apply\) apply\.addEventListener\('click', \(\) => \{ deliveryApplySuggestion\(\); \}\);/, 'the apply button is the explicit click path');
  assert.equal((appJs.match(/\r?\n\s*updateExpConformance\(\); \/\/ Sprint 113B: the strip rides every relevant select/g) || []).length, 3, 'resolution + fps + quality handlers ride the strip');
  assert.match(appJs, /updateExportSummary\(\);\r?\n\s*\/\/ Sprint 113B \(task-173\): the conformance badge strip recomputes over the\r?\n\s*\/\/ modal's current settings on every funnel pass \(format change \+ open\)\.\r?\n\s*updateExpConformance\(\);/, 'syncExportFormatUI recomputes the strip on its tail');
  assert.match(appJs, /for \(const id of \['exp-custom-w', 'exp-custom-h'\]\) \{\r?\n\s*const el = \$\(id\);\r?\n\s*if \(el\) el\.addEventListener\('input', \(\) => \{ updateExpConformance\(\); \}\);/, 'the custom W/H inputs recompute the strip');
  // the explicit apply: the engine's suggestion lands on the modal's selects
  // (the engine never mutates - the GUI decides), the fps snaps onto the
  // select ladder, and the shipped funnel refreshes everything.
  assert.match(appJs, /function deliveryApplySuggestion\(\) \{/);
  assert.match(appJs, /const suggested = applySpecToSettings\(\r?\n\s*expDeliverySettings\(\), specId, \{ project: state\.project \}\);/, 'the apply rides applySpecToSettings with the project aspect');
  assert.match(appJs, /\$\('exp-resolution'\)\.value = suggested\.resolution;/);
  assert.match(appJs, /\$\('exp-fps'\)\.value = String\(deliverySnapFps\(suggested\.fps\)\);/);
  assert.match(appJs, /\$\('exp-quality'\)\.value = suggested\.quality;/);
  assert.match(appJs, /function deliverySnapFps\(fps\) \{[\s\S]{0,600}?Math\.abs\(o - fps\) < Math\.abs\(best - fps\)/, 'the fps snap takes the nearest select option');
  // the conformance input = the project + the settings as currently selected
  assert.match(appJs, /function expDeliverySettings\(\) \{[\s\S]{0,400}?const \{ width, height \} = resolutionForExport\(\);/, 'the settings compose the shipped resolution reader');
  assert.match(appJs, /checkConformance\(\r?\n\s*\{ project: state\.project, settings: expDeliverySettings\(\) \}, specId\);/, 'the strip checks the project + the modal settings');
  // the badge strip rides the S93-B chip language (.dk-chip + the
  // HEALTH_CHIP_STYLE inks - mint=pass/warn butter/red=fail), the visible
  // text is dimension · verdict (color-independent), the tooltip is the
  // engine's detail translated (t(detailKey, params)).
  assert.match(appJs, /chip\.className = 'dk-chip dsv-chip';/);
  assert.match(appJs, /Object\.assign\(chip\.style, HEALTH_CHIP_STYLE\[check\.verdict === 'pass' \? 'ok' : check\.verdict\]\);/);
  assert.match(appJs, /chip\.title = t\(check\.detailKey, check\.params\);/, 'each chip tooltip rides the engine detail key + params');
  assert.match(appJs, /chip\.setAttribute\('aria-label', dim \+ ' — ' \+ verdict\);/, 'the chips announce dimension + verdict');
  assert.match(appJs, /for \(const check of report\.checks\) \{/, 'one chip per engine check (the fixed six-dimension order)');
  // the surfaces live INSIDE the two existing dialogs (no new modal - the
  // S19-B focus manager + the Esc sweeps cover them; native select + button
  // are tab-reachable under the generic focus ring) + the HTML order/labels.
  const expModalAt = html.indexOf('id="export-modal"');
  const batchAt = html.indexOf('id="exp-batch"');
  const platRowAt = html.indexOf('id="exp-platform-row"');
  const chipsAt = html.indexOf('id="exp-conform-chips"');
  const applyAt = html.indexOf('id="exp-conform-apply"');
  const fmtAt = html.indexOf('id="lbl-exp-format"');
  assert.ok([expModalAt, batchAt, platRowAt, chipsAt, applyAt, fmtAt].every((i) => i > 0), 'the S113B ids must exist');
  assert.ok(expModalAt < batchAt && batchAt < platRowAt && platRowAt < chipsAt && chipsAt < applyAt && applyAt < fmtAt, 'the picker row + strip ride between the batch checkbox and the Format row inside #export-modal');
  assert.match(html, /<label id="lbl-exp-platform" for="exp-platform"/, 'the picker label is wired for=');
  assert.match(html, /<select id="exp-platform"><\/select>/, 'the picker is a native select (options runtime-built)');
  assert.match(html, /<button id="exp-conform-apply" class="mini pill dsv-apply"/, 'the apply is a native button riding .mini .pill');
  assert.match(html, /<div id="exp-conform-chips" class="dsv-chips" role="group"/, 'the chip container is a labelled group (the S59-B AT contract)');
});

test('S113-B: the publish-pack card carries per-target spec selects for mapped targets only + the pack-wide report line (legacy byte-stable)', () => {
  // the additive extension rides renderPublishPackTargets: the engine's
  // bridge decides; NULL-MAPPED targets show NO affordance (documented
  // honesty - no single spec clearly exists, nothing is fabricated).
  assert.match(appJs, /const mappedSpec = packTargetSpecId\(id\);\r?\n\s*if \(mappedSpec !== null\) \{\r?\n\s*const sel = document\.createElement\('select'\);/, 'the spec select is built for mapped targets only');
  assert.match(appJs, /sel\.className = 'dsv-spec';/);
  assert.match(appJs, /sel\.id = 'pp-spec-' \+ id;/);
  assert.match(appJs, /sel\.setAttribute\('aria-label', t\('publishpack\.spec\.aria', \{ target: dataLabel\('pack', id, 'name', target\.name\) \}\)\);/, 'the select names its target through the pack label');
  assert.match(appJs, /for \(const pid of PLATFORM_SPEC_IDS\) \{\r?\n\s*const o = document\.createElement\('option'\);\r?\n\s*o\.value = pid;\r?\n\s*o\.textContent = t\(PLATFORM_SPECS\[pid\]\.labelKey\);/, 'the pack select iterates the registry (no hard-coded list)');
  assert.match(appJs, /sel\.value = PLATFORM_SPEC_IDS\.includes\(held\) \? held : mappedSpec;/, 'the default = the engine mapped spec (the session pick wins when held)');
  assert.match(appJs, /sel\.addEventListener\('change', \(\) => \{\r?\n\s*ppSpecSelections\.set\(id, sel\.value\);\r?\n\s*ppRenderConformReport\(\);\r?\n\s*\}\);/, 'the pick recomputes the report line ONLY');
  // the report line: reviewSummary-style counts composed with t(); the
  // check input mirrors the S31-B queue contract (the target's own geometry
  // + quality, format mp4 - the queue path pins it - and fpsForExport(),
  // the fps the job renders at).
  assert.match(appJs, /function ppRenderConformReport\(\) \{/);
  assert.match(appJs, /el\.textContent = counts\.checked\r?\n\s*\? t\('publishpack\.conform\.report', \{ pass: counts\.pass, warn: counts\.warn, fail: counts\.fail \}\)\r?\n\s*: t\('publishpack\.conform\.none'\);/, 'the line counts pass/warn/fail (or says so when nothing is checkable)');
  assert.match(appJs, /format: 'mp4', \/\/ the S31-B queue path pins mp4 for the video jobs/);
  assert.match(appJs, /fps: fpsForExport\(\) \/\/ the fps the job renders at \(queue-time supply, mirroring S24\)/);
  assert.match(appJs, /function ppConformRows\(\) \{[\s\S]{0,700}?if \(!target \|\| target\.kind !== 'video'\) continue;/, 'the subs deliverables (no video geometry) are never checked');
  assert.match(appJs, /if \(!specId \|\| !Object\.prototype\.hasOwnProperty\.call\(PLATFORM_SPECS, specId\)\) continue;/, 'a missing/junk spec degrades to not-checked, never fabricated');
  // the line recomputes with every plan recompute (toggles + preset chips)
  assert.match(appJs, /if \(qBtn\) qBtn\.disabled = !plan\.jobs\.length;\r?\n\s*\/\/ Sprint 113B[\s\S]{0,300}?ppRenderConformReport\(\);/, 'ppRecompute rides the report line');
  // LEGACY BYTE-STABILITY: the S31-B plan/queue path is untouched - the
  // spec selects feed the report only, the plan never reads them.
  assert.match(appJs, /function ppCurrentOpts\(\) \{\r?\n\s*return \{\r?\n\s*targets: ppSelectedTargets\(\),\r?\n\s*naming: \{ prefix: \$\('pp-prefix'\)\.value \},\r?\n\s*subtitleProfile: \$\('pp-profile'\)\.value\r?\n\s*\};/, 'ppCurrentOpts keeps the S31-B shape');
  assert.equal((appJs.match(/publishPackPlan\(state\.project, ppCurrentOpts\(\)\)/g) || []).length, 2, 'the two S31-B plan sites stand (ppRecompute + queuePublishPack)');
  assert.match(appJs, /enqueueQueueJobs\(specs\); \/\/ Sprint 53B/, 'the queue funnel is untouched');
  // the HTML: the report line rides under #pp-targets inside #publishpack-modal
  const ppModalAt = html.indexOf('id="publishpack-modal"');
  const ppTargetsAt = html.indexOf('id="pp-targets"');
  const ppConformAt = html.indexOf('id="pp-conform"');
  const ppSaveAt = html.indexOf('class="pp-save-row"');
  assert.ok([ppModalAt, ppTargetsAt, ppConformAt, ppSaveAt].every((i) => i > 0), 'the S113B pack ids must exist');
  assert.ok(ppModalAt < ppTargetsAt && ppTargetsAt < ppConformAt && ppConformAt < ppSaveAt, 'the report line rides between #pp-targets and the save row inside #publishpack-modal');
  assert.match(html, /<div id="pp-conform" class="dsv-report" aria-live="polite"><\/div>/, 'the report line is a polite live region (the S59-B precedent)');
});

test('S113-B: the section marker + census discipline + dev-hook placement (the measured span-budget slot) + every older pin stands', () => {
  const strip = (s) => s.split('\n').filter((l) => !l.trimStart().startsWith('//')).join('\n');
  // my section marker exists once + rides above the S97B marker (newest on top)
  assert.equal(appJs.split(s113Marker).length - 1, 1, 'the S113B marker must occur exactly once');
  const s113Start = appJs.indexOf(s113Marker);
  const s97Start = appJs.indexOf(s97Marker);
  assert.ok(s113Start > 0 && s113Start < s97Start, 'the S113B section rides above the S97B section (newest on top)');
  // the section carries ZERO setClipProp / pushHistory / confirm / prompt
  // sites (the conformance surface reads; the apply writes the MODAL's
  // selects - the census bands do not move).
  const secCode = strip(appJs.slice(s113Start, s97Start));
  assert.equal((secCode.match(/setClipProp\(/g) || []).length, 0, 'the S113B section carries ZERO setClipProp call sites');
  assert.equal((secCode.match(/pushHistory\(/g) || []).length, 0, 'the S113B section carries ZERO pushHistory call sites');
  assert.equal((secCode.match(/[^.\w]confirm\(/g) || []).length, 0, 'the S113B section carries no confirm() call');
  assert.equal((secCode.match(/[^.\w]prompt\(/g) || []).length, 0, 'the S113B section carries no prompt() call');
  // the golden census bands stand unchanged (the S91/S99 re-assert shape)
  const M82 = '// ---------- Sprint 82B (task-140): Text Presets Browser GUI ----------';
  const M81 = '// ---------- Sprint 81B (task-139): Text Effects GUI ----------';
  const M80 = '// ---------- Sprint 80B (task-138): Title Layout & Positioning GUI ----------';
  const M78 = '// ---------- Sprint 78B (task-136): Text Templates / Lower Thirds Browser GUI ----------';
  const M79 = '// ---------- Sprint 79B (task-137): Subtitle Styling & Burn-in GUI ----------';
  const M77 = '// ---------- Sprint 77B (task-132): Kinetic Typography GUI ----------';
  const s82 = appJs.indexOf(M82);
  const s81 = appJs.indexOf(M81);
  const s80 = appJs.indexOf(M80);
  const s78 = appJs.indexOf(M78);
  const s79 = appJs.indexOf(M79);
  const s77 = appJs.indexOf(M77);
  const s69 = appJs.indexOf('// ---------- Sprint 69B (task-119): Color Scopes GUI ----------');
  const s71 = appJs.indexOf('// ---------- Sprint 71B (task-124): Shot/Color Matching GUI ----------');
  assert.ok([s82, s81, s80, s78, s79, s77, s69, s71].every((i) => i > 0), 'every census marker still exists');
  assert.ok(s113Start < s82, 'the S113B section rides above every census marker');
  const census = (a, b) => (strip(appJs.slice(a, b)).match(/setClipProp\(/g) || []).length;
  assert.equal(census(s82, s81), 1, 'S82B -> S81B band = 1 (the S82-B slice pin)');
  assert.equal(census(s81, s80), 1, 'S81B -> S80B band = 1 (the S81-B pin)');
  assert.equal(census(s80, s78), 1, 'S80B -> S78B band = 1 (the S80-B pin)');
  assert.equal(census(s78, s77), 1, 'S78B -> S77B band = 1 (the S78-B pin)');
  assert.equal(census(s77, s69), 2, 'S77B -> S69B band = 2 (the S77-B pin)');
  assert.equal(census(s71, appJs.length), 2, 'S71B -> EOF band = 2 (the S71-B pin)');
  for (const [name, markerStr] of [['S82B', M82], ['S81B', M81], ['S80B', M80], ['S78B', M78], ['S79B', M79], ['S77B', M77]]) {
    assert.equal(appJs.split(markerStr).length - 1, 1, `the ${name} decorated marker stays unique`);
  }
  // the dev hooks: each key rides exactly once, the block rides directly
  // above the S97B hook comment (the newest-on-top slot - the MEASURED
  // span-budget judgment: every tly->X pin starts below tlySetLayoutNow and
  // no pin spans the cs*->S97B region, so the slot keeps every older span
  // byte-identical; the S93-B/S95-B/S97-B precedent).
  for (const key of [
    'getDeliverySession: () => dsvSessionData(),',
    'deliverySetPlatformNow: (specId) => dsvSetPlatformNow(specId),',
    'deliveryApplyNow: () => deliveryApplySuggestion(),',
    'getPackSpecSession: () => ppSpecSessionData(),',
    'ppSetSpecNow: (targetId, specId) => ppSetSpecNow(targetId, specId),',
  ]) {
    assert.equal(appJs.split(key).length - 1, 1, `the hook key must be unique: ${key}`);
  }
  assert.match(appJs, /ppSetSpecNow: \(targetId, specId\) => ppSetSpecNow\(targetId, specId\),\r?\n\s*\/\/ Sprint 97B \(task-161\): preset interchange session/, 'the S113B hooks ride directly above the S97B hook block');
  // my own hook block keeps its measured budget (233 chars measured)
  assert.match(appJs, /getDeliverySession: \(\) => dsvSessionData\(\),[\s\S]{0,1500}?ppSetSpecNow: \(targetId, specId\) => ppSetSpecNow\(targetId, specId\),/, 'my hook block keeps its span budget');
  // the hook block carries no setClipProp (comments stripped)
  const hookStart = appJs.indexOf('// Sprint 113B (task-173): delivery-spec session');
  const hookEnd = appJs.indexOf('// Sprint 97B (task-161): preset interchange session', hookStart);
  assert.ok(hookStart > 0 && hookEnd > hookStart, 'the hook block must be located');
  const hookCode = appJs.slice(hookStart, hookEnd)
    .split('\n')
    .filter((l) => !l.trimStart().startsWith('//'))
    .join('\n');
  assert.equal((hookCode.match(/setClipProp\(/g) || []).length, 0, 'the delivery-spec hooks carry no setClipProp');
  // every older span budget stands UNCHANGED (the measured spans - my block
  // rides above tlySetLayoutNow, so every tly->X span stays byte-identical)
  assert.match(appJs, /tlySetLayoutNow: \(patch\) => \{[\s\S]{0,3000}?getCacheSession: \(\) => \{/, 'the S86-B pin stands (measured 2978 of 3000)');
  assert.match(appJs, /tlySetLayoutNow: \(patch\) => \{[\s\S]{0,3000}?getMemorySession: \(\) => memSessionData\(\),/, 'the S87-B pin stands');
  assert.match(appJs, /tlySetLayoutNow: \(patch\) => \{[\s\S]{0,3000}?getStartupLedger: \(\) => stSessionData\(\),/, 'the S88-B pin stands');
  assert.match(appJs, /tlySetLayoutNow: \(patch\) => \{[\s\S]{0,3000}?getProxyPolicySession: \(\) => ppxSessionData\(\),/, 'the S89-B pin stands');
  assert.match(appJs, /tlySetLayoutNow: \(patch\) => \{[\s\S]{0,3000}?getLaneSession: \(\) => laneSessionData\(\),/, 'the S90-B pin stands');
  assert.match(appJs, /getLaneSession: \(\) => laneSessionData\(\),[\s\S]{0,1500}?getProxyPolicySession: \(\) => ppxSessionData\(\),/);
  assert.match(appJs, /getProxyPolicySession: \(\) => ppxSessionData\(\),[\s\S]{0,2000}?getStartupLedger: \(\) => stSessionData\(\),/);
  assert.match(appJs, /getStartupLedger: \(\) => stSessionData\(\),[\s\S]{0,1000}?getMemorySession: \(\) => memSessionData\(\),/);
  assert.match(appJs, /scriptSaveNow: \(name\) => scrSaveNow\(name\),\r?\n\s*\/\/ Sprint 93B \(task-159\): MCP catalogue session/, 'the S95-B adjacency stands');
  assert.match(appJs, /getMcpCatalogSession: \(\) => mcpCatalogSession\(\),\r?\n\s*\/\/ Sprint 80B \(task-138\)/, 'the S93-B adjacency stands');
  assert.match(appJs, /getScriptSession: \(\) => scrSessionData\(\),[\s\S]{0,1500}?getMcpCatalogSession: \(\) => mcpCatalogSession\(\),/, 'the S95B hook block keeps its span budget');
  assert.match(appJs, /getBundleSession: \(\) => pxioSessionData\(\),[\s\S]{0,1200}?bundleImportApplyNow: \(\) => pxioImportApplyNow\(\),/, 'the S97B hook block keeps its span budget');
  assert.match(appJs, /bundleImportApplyNow: \(\) => pxioImportApplyNow\(\),\r?\n\s*\/\/ Sprint 95B \(task-160\): scripting surface session/, 'the S97B hooks ride directly above the S95B block');
  assert.match(appJs, /proxyGenerateNow: \(\) => ppxGenerateNow\(\),[\s\S]{0,9000}?ingestLoudnessMeasure\s*\n\s+\};/);
  assert.match(appJs, /tpDeleteNow: \(id\) => \{[\s\S]{0,2500}?ingestLoudnessMeasure\s*\n\s+\};/);
  assert.match(appJs, /txeSetEffectsNow: \(patch\) => \{[\s\S]{0,400}?ingestLoudnessMeasure\s*\n\s+\};/);
  assert.match(appJs, /ingestLoudnessMeasure\s*\n\s+\};/, 'ingestLoudnessMeasure stays the last key');
  // the help row registers directly under the presetio row (the S97B precedent)
  assert.match(appJs, /\[t\('help\.row\.presetio'\), t\('help\.row\.presetio\.keys'\)\],\r?\n\s*\/\/ Sprint 113B[\s\S]{0,400}?\[t\('help\.row\.delivery'\), t\('help\.row\.delivery\.keys'\)\],/, 'the delivery help row rides the phase-12 rows');
});

test('S113-B: the i18n family resolves in ALL FIVE catalogs (engine vocabulary complete + zh house stance + coverage 100%)', () => {
  const en = I18N.CATALOGS.en;
  const zh = I18N.CATALOGS['zh-CN'];
  // the engine's frozen vocabulary: the golden 36 keys + a re-extraction of
  // the literal delivery.* keys from the READ-ONLY engine source (a registry
  // or vocabulary change trips the pin loudly).
  const engineSrc = fs.readFileSync(nodePath.join(ROOT, 'renderer', 'js', 'deliveryspecs.js'), 'utf8');
  const engineLits = new Set([...engineSrc.matchAll(/'(delivery\.[a-z0-9_.]+)'/g)].map((m) => m[1]));
  assert.equal(engineLits.size, 36, 'the engine source carries exactly the 36 frozen user-facing keys');
  for (const k of S113_ENGINE_VOCAB) {
    assert.ok(engineLits.has(k), `the engine source must carry ${k}`);
  }
  // the GUI-side literals: every delivery.* key in app.js + index.html and
  // the new publishpack trio + the help pair (the S97-B scan pattern).
  const keys = new Set(S113_ENGINE_VOCAB);
  for (const m of appJs.matchAll(/'(delivery\.[^']+)'/g)) keys.add(m[1]);
  for (const m of html.matchAll(/data-i18n(?:-title|-aria|-ph)?="(delivery\.[^"]+)"/g)) keys.add(m[1]);
  for (const m of appJs.matchAll(/'(publishpack\.(?:conform|spec)\.[^']+)'/g)) keys.add(m[1]);
  for (const m of appJs.matchAll(/'(help\.row\.delivery[^']*)'/g)) keys.add(m[1]);
  // the dynamic template-key families (the fixed six-dimension + three-
  // verdict vocabulary - the t(`health.status.${status}`) precedent)
  for (const dim of ['resolution', 'aspect', 'fps', 'quality', 'container', 'audio']) keys.add('delivery.dim.' + dim);
  for (const v of ['pass', 'warn', 'fail']) keys.add('delivery.verdict.' + v);
  assert.equal(keys.size, 55, 'the S113-B family stands at exactly 55 keys');
  // ALL FIVE catalogs carry every key non-empty (the major-5 lock)
  const missing = [];
  for (const loc of I18N.SUPPORTED_LOCALES) {
    const cat = I18N.CATALOGS[loc];
    for (const k of keys) {
      if (typeof cat[k] !== 'string' || cat[k] === '') missing.push(`${loc}:${k}`);
    }
  }
  assert.deepEqual(missing, [], 'S113-B keys missing from the five catalogs');
  // the zh house stance: no ASCII straight quotes, no curly quotes, no
  // sprint/task tokens (BOTH catalogs - the S87-B..S97-B pattern checks en too)
  const tokenRe = /\bS\d{1,2}[A-C]?\b|\btask-\d+|\b冲刺\b/;
  const SQ = String.fromCharCode(34);
  const DQ = String.fromCharCode(8220);
  const offenders = [];
  for (const k of keys) {
    if (zh[k].includes(SQ)) offenders.push(`straight:${k}`);
    if (zh[k].includes(DQ)) offenders.push(`curly:${k}`);
    if (tokenRe.test(zh[k])) offenders.push(`token:${k}`);
    if (tokenRe.test(en[k])) offenders.push(`en-token:${k}`);
  }
  assert.deepEqual(offenders, [], 'S113-B zh/en strings must carry no straight/curly quotes / sprint tokens');
  // the placeholder integrity over the family (the S102 contract, five-wide)
  const re = /\{(\w+)\}/g;
  const drift = [];
  for (const loc of ['zh-CN', 'es', 'pt-BR', 'hi']) {
    const cat = I18N.CATALOGS[loc];
    for (const k of keys) {
      const a = [...String(en[k]).matchAll(re)].map((m) => m[1]).sort().join(',');
      const b = [...String(cat[k]).matchAll(re)].map((m) => m[1]).sort().join(',');
      if (a !== b) drift.push(`${loc}:${k}`);
    }
  }
  assert.deepEqual(drift, [], 'S113-B placeholder-set drift across the five catalogs');
  // the coverage bar stands at 100% with the documented expansion
  const rep = I18N.coverageReport();
  assert.equal(rep.pct, 100);
  assert.deepEqual(rep.missing, []);
  assert.ok(rep.total >= 3680, `the catalog stands at ${rep.total} keys (the S113-B family included)`);
  // the engine agreement: the registry's labelKeys are the catalog keys
  for (const id of deliverySpecs.PLATFORM_SPEC_IDS) {
    const spec = deliverySpecs.PLATFORM_SPECS[id];
    assert.ok(keys.has(spec.labelKey), `the registry labelKey must be in the family: ${spec.labelKey}`);
  }
});

test('S113-B: the .dsv-* CSS block is namespaced at EOF (collision census + no new motion)', () => {
  const css = read('renderer/css/style.css');
  const start = css.indexOf('/* ---------- Sprint 113B');
  assert.ok(start > 0, 'the S113B CSS block must be appended');
  assert.ok(start > css.indexOf('/* ---------- Sprint 97B'), 'the S113B block rides at EOF, above nothing');
  // the collision census (the S47+ convention): .dsv-* censused ZERO across
  // the renderer before this block
  assert.ok(!css.slice(0, start).includes('.dsv-'), 'the .dsv-* namespace must be zero across the renderer before this block');
  const stripped = css.slice(start).replace(/\/\*[\s\S]*?\*\//g, ''); // comments out (the S81-B pattern)
  assert.match(stripped, /\.dsv-strip \{/);
  assert.match(stripped, /\.dsv-chips \{/);
  assert.match(stripped, /\.dsv-chip \{/);
  assert.match(stripped, /\.dsv-apply \{/);
  assert.match(stripped, /\.dsv-report \{/);
  assert.match(stripped, /\.dsv-spec \{/);
  // the other owners' namespaces stay theirs
  for (const ns of ['.sc-', '.csc-', '.lut-', '.cm-', '.ag-', '.lk-', '.gg-', '.kt-', '.tt-', '.cs-', '.tl-', '.tly-', '.tp-', '.dks-', '.dk-', '.pvc-', '.mem-', '.mh-', '.stu-', '.ppx-', '.lane-', '.mcp-', '.scr-', '.pxio-']) {
    assert.ok(!stripped.includes(ns), `the S113-B block must not use the ${ns}* namespace`);
  }
  // no new motion (the reduced-motion roster is unchanged)
  assert.ok(!/\btransition\b/.test(stripped), 'the S113-B block adds no transitions');
  assert.ok(!/\banimation\b/.test(stripped), 'the S113-B block adds no animations');
  assert.ok(!/@keyframes/.test(stripped), 'the S113-B block adds no keyframes');
});

test('S113-B: the README feature stack leads with the delivery-spec bullet', () => {
  // the bullet rides on top of the feature stack (the newest-on-top rule)
  const readme = fs.readFileSync(nodePath.join(ROOT, 'README.md'), 'utf8');
  const idx = readme.indexOf('- **🎯 Delivery specs (S113-B)**');
  assert.ok(idx > 0, 'the README must carry the S113-B feature bullet');
  const pxioIdx = readme.indexOf('- **💼 Preset interchange (S97-B)**');
  assert.ok(pxioIdx > 0 && idx < pxioIdx, 'the newest bullet rides on top of the feature stack');
});

// =====================================================================
// Sprint 112B (task-172) - Review Walkthrough GUI: the S110 engine's status
// flow + the ordered walkthrough + the frame-accurate anchoring in the
// review dialog. Static contract checks in this file's established
// source-regex/DOM patterns (the S113-B block is the template); every test
// is two-arg (the four-arg VACUOUS trap).
// =====================================================================

const s112Marker = '// ---------- Sprint 112B (task-172): Review Walkthrough GUI (status flow + frame-accurate anchoring in the review dialog) ----------';

test('S112-B: the status controls ride setCommentStatus (never direct mutation) + the segment/aria contract', () => {
  // the segmented control iterates the engine's frozen vocabulary and every
  // write rides store.setCommentStatus (the store's ONE-history-step API)
  assert.match(appJs, /for \(const stId of COMMENT_STATUSES\) \{/);
  assert.match(appJs, /if \(!setCommentStatus\(c\.id, stId\)\) return;/);
  assert.match(appJs, /sb\.setAttribute\('aria-pressed', String\(st === stId\)\);/);
  assert.match(appJs, /sb\.setAttribute\('data-pin', c\.id\);/);
  assert.match(appJs, /sb\.setAttribute\('data-status', stId\);/);
  // the status chip + the frame chip ride the row head (the S93-B chip
  // language: the open stance + the success ink classes)
  assert.match(appJs, /chip\.className = 'rvw-status ' \+ \(st === 'open' \? 'rvw-status-open' : 'rvw-status-done'\);/);
  assert.match(appJs, /frame\.className = 'rvw-frame';/);
  // NO direct status mutation anywhere on the review surface (the S17-B band
  // OR the S112B section): the store owns the shape (the S110-F discipline -
  // the GUI never writes c.status itself)
  const rvStart = appJs.indexOf('// ---------- 💬 Review & Feedback Lite (Sprint 17B, GUI half) ----------');
  const rvEnd = appJs.indexOf('// ---------- timeline rename dialog', rvStart);
  assert.ok(rvStart > 0 && rvEnd > rvStart, 'the review surface must be located');
  const s112Start = appJs.indexOf(s112Marker);
  const s113Start = appJs.indexOf(s113Marker);
  assert.ok(s112Start > 0 && s113Start > s112Start, 'the S112B section must be located');
  const strip = (s) => s.split('\n').filter((l) => !l.trimStart().startsWith('//')).join('\n');
  for (const [label, code] of [['review band', appJs.slice(rvStart, rvEnd)], ['S112B section', appJs.slice(s112Start, s113Start)]]) {
    assert.ok(!/\.status\s*=[^=]/.test(strip(code)), `the ${label} never mutates .status directly`);
  }
});

test('S112-B: the walkthrough rides walkthroughOrder + nextPin/prevPin (WRAP) + the frame-accurate jump', () => {
  assert.match(appJs, /const order = walkthroughOrder\(rvComments\(\)\);/);
  assert.match(appJs, /const step = dir > 0 \? nextPin\(order, rvWalkId\) : prevPin\(order, rvWalkId\);/);
  // { id: null } = the engine refused to guess -> the GUI restarts + says so
  // (a first step with no cursor is a quiet fresh start - no pass to restart)
  assert.match(appJs, /rvWalkId = dir > 0 \? order\[0\] : order\[order\.length - 1\];/);
  assert.match(appJs, /toast\(t\('review\.walk\.restart'\), 'info', 2600\);/);
  assert.match(appJs, /toast\(t\('review\.walk\.nopins'\), 'warn'\);/);
  // every review-surface seek snaps through the engine's grid (N62): the
  // walkthrough jump + the row's own Jump ride rvJumpToPin; the pin add
  // snaps at birth
  assert.match(appJs, /setPlayhead\(snapToFrame\(c\.time, state\.project\.fps\)\.time\);/);
  assert.match(appJs, /time: snapToFrame\(state\.playhead, state\.project\.fps\)\.time,/);
  // the frame index rides beside the timecode (the row) + in the playhead label
  assert.match(appJs, /frameIndexOf\(c\.time, fps\)\.index/);
  assert.match(appJs, /frameIndexOf\(state\.playhead, fps\)\.index/);
  assert.match(appJs, /t\('review\.playhead\.frame'/);
  // the walkthrough buttons exist + ride the step (Tab-reachable native
  // buttons - no mouse-only gaps)
  assert.match(html, /id="rvw-prev"/);
  assert.match(html, /id="rvw-next"/);
  assert.match(appJs, /\$\('rvw-prev'\)\.addEventListener\('click', \(\) => rvWalkStep\(-1\)\);/);
  assert.match(appJs, /\$\('rvw-next'\)\.addEventListener\('click', \(\) => rvWalkStep\(1\)\);/);
});

test('S112-B: the progress pill rides reviewSummary + the contact-sheet checkbox defaults OFF (legacy pinned)', () => {
  // the pill: the engine's summary counts + the integer progressPct, live
  assert.match(appJs, /const sum = reviewSummary\(comments\);/);
  assert.match(appJs, /prog\.textContent = t\('review\.progress', \{ done: sum\.resolved \+ sum\.approved, total: sum\.total, pct: sum\.progressPct \}\);/);
  // the sheet row carries the opt-in checkbox; UNCHECKED = the default
  assert.match(html, /id="rv-sheet-chips"/);
  assert.ok(!/<input type="checkbox" id="rv-sheet-chips"[^>]*checked/.test(html), 'the sheet-chips checkbox must default UNCHECKED');
  // the export feeds the engine's ADDITIVE opt (STRICT true rides the box);
  // the legacy single-arg geometry stays the engine's pinned default (the
  // call keeps its first argument - the layout input - untouched)
  assert.match(appJs, /const chipsOn = !!\(chipsBox && chipsBox\.checked === true\);/);
  assert.match(appJs, /\}, \{ statusChips: chipsOn \}\);/);
  assert.match(appJs, /const layout = contactSheetLayout\(\{\s*\n\s*count: comments\.length,/);
});

test('S112-B: the S112B section + dev hooks ride above S113B + every older pin stands', () => {
  const strip = (s) => s.split('\n').filter((l) => !l.trimStart().startsWith('//')).join('\n');
  // the marker exists once + rides above the S113B section (newest on top)
  assert.equal(appJs.split(s112Marker).length - 1, 1, 'the S112B marker must occur exactly once');
  const s112Start = appJs.indexOf(s112Marker);
  const s113Start = appJs.indexOf(s113Marker);
  assert.ok(s112Start > 0 && s112Start < s113Start, 'the S112B section rides above the S113B section');
  // the section carries ZERO setClipProp / pushHistory / confirm / prompt
  // sites (the status write rides the store's own history step - the census
  // bands do not move)
  const secCode = strip(appJs.slice(s112Start, s113Start));
  assert.equal((secCode.match(/setClipProp\(/g) || []).length, 0, 'the S112B section carries ZERO setClipProp call sites');
  assert.equal((secCode.match(/pushHistory\(/g) || []).length, 0, 'the S112B section carries ZERO pushHistory call sites');
  assert.equal((secCode.match(/[^.\w]confirm\(/g) || []).length, 0, 'the S112B section carries no confirm() call');
  assert.equal((secCode.match(/[^.\w]prompt\(/g) || []).length, 0, 'the S112B section carries no prompt() call');
  // the hook keys ride exactly once + ride directly above the S113B hook
  // comment (the newest-on-top slot - the MEASURED span-budget judgment:
  // every tly->X pin starts below tlySetLayoutNow, so the slot keeps every
  // older span byte-identical; the S93-B/S95-B/S97-B/S113-B precedent)
  for (const key of [
    'getReviewWalkSession: () => rvwSessionData(),',
    'rvSetStatusNow: (id, status) => rvwSetStatusNow(id, status),',
    'rvWalkStepNow: (dir) => rvWalkStepNow(dir),',
    'rvSheetChipsNow: (on) => rvSheetChipsNow(on),',
  ]) {
    assert.equal(appJs.split(key).length - 1, 1, `the hook key must be unique: ${key}`);
  }
  assert.match(appJs, /rvSheetChipsNow: \(on\) => rvSheetChipsNow\(on\),\r?\n\s*\/\/ Sprint 113B \(task-173\): delivery-spec session/, 'the S112B hooks ride directly above the S113B hook block');
  // the hook block carries no setClipProp (comments stripped)
  const hookStart = appJs.indexOf('// Sprint 112B (task-172): review walkthrough session');
  const hookEnd = appJs.indexOf('// Sprint 113B (task-173): delivery-spec session', hookStart);
  assert.ok(hookStart > 0 && hookEnd > hookStart, 'the hook block must be located');
  const hookCode = appJs.slice(hookStart, hookEnd)
    .split('\n')
    .filter((l) => !l.trimStart().startsWith('//'))
    .join('\n');
  assert.equal((hookCode.match(/setClipProp\(/g) || []).length, 0, 'the review-walkthrough hooks carry no setClipProp');
  // every older span budget stands UNCHANGED (my block rides ABOVE
  // tlySetLayoutNow, so every tly->X span stays byte-identical)
  assert.match(appJs, /tlySetLayoutNow: \(patch\) => \{[\s\S]{0,3000}?getCacheSession: \(\) => \{/, 'the S86-B pin stands (measured 2978 of 3000)');
  assert.match(appJs, /tlySetLayoutNow: \(patch\) => \{[\s\S]{0,3000}?getMemorySession: \(\) => memSessionData\(\),/, 'the S87-B pin stands');
  assert.match(appJs, /tlySetLayoutNow: \(patch\) => \{[\s\S]{0,3000}?getStartupLedger: \(\) => stSessionData\(\),/, 'the S88-B pin stands');
  assert.match(appJs, /tlySetLayoutNow: \(patch\) => \{[\s\S]{0,3000}?getProxyPolicySession: \(\) => ppxSessionData\(\),/, 'the S89-B pin stands');
  assert.match(appJs, /tlySetLayoutNow: \(patch\) => \{[\s\S]{0,3000}?getLaneSession: \(\) => laneSessionData\(\),/, 'the S90-B pin stands');
  assert.match(appJs, /getDeliverySession: \(\) => dsvSessionData\(\),[\s\S]{0,1500}?ppSetSpecNow: \(targetId, specId\) => ppSetSpecNow\(targetId, specId\),/, 'the S113B hook block keeps its span budget');
  assert.match(appJs, /getScriptSession: \(\) => scrSessionData\(\),[\s\S]{0,1500}?getMcpCatalogSession: \(\) => mcpCatalogSession\(\),/, 'the S95B hook block keeps its span budget');
  assert.match(appJs, /getBundleSession: \(\) => pxioSessionData\(\),[\s\S]{0,1200}?bundleImportApplyNow: \(\) => pxioImportApplyNow\(\),/, 'the S97B hook block keeps its span budget');
  assert.match(appJs, /ingestLoudnessMeasure\s*\n\s+\};/, 'ingestLoudnessMeasure stays the last key');
  // the help row rides directly under the delivery row (the S113B precedent)
  assert.match(appJs, /\[t\('help\.row\.delivery'\), t\('help\.row\.delivery\.keys'\)\],\r?\n\s*\/\/ Sprint 112B[\s\S]{0,400}?\[t\('help\.row\.reviewwalk'\), t\('help\.row\.reviewwalk\.keys'\)\],/, 'the review-walkthrough help row rides the phase-14 rows');
});

test('S112-B: the Esc/focus conventions ride the review modal + the keyboard flow has no mouse-only gaps', () => {
  // the modal rides the house roots: .modal (the S19-B focus manager watches
  // it - focus in / Tab trap / restore) + the wireKeys Esc sweep line (the
  // historical close sweep) - both pre-existing conventions, re-pinned here
  assert.match(html, /id="review-modal" class="modal hidden"/);
  assert.match(appJs, /\$\('review-modal'\)\.classList\.add\('hidden'\);/);
  // the status buttons are native buttons (Tab-reachable by construction;
  // the walkthrough buttons are too - nothing is mouse-only)
  assert.match(appJs, /sb\.type = 'button';/);
  // the icon-only walkthrough buttons carry the accessible name (the S8 a11y
  // census: aria-label + title in the markup, translated at render)
  assert.match(html, /id="rvw-prev"[^>]*aria-label="/);
  assert.match(html, /id="rvw-prev"[^>]*title="/);
  assert.match(html, /id="rvw-next"[^>]*aria-label="/);
  assert.match(html, /id="rvw-next"[^>]*title="/);
  // the progress pill announces (role=status rides the polite live region)
  assert.match(html, /id="rvw-progress"[^>]*role="status"/);
});

test('S112-B: the i18n family resolves in ALL FIVE catalogs (zh house stance + coverage 100%)', () => {
  const en = I18N.CATALOGS.en;
  const zh = I18N.CATALOGS['zh-CN'];
  const keys = [
    'review.status.open', 'review.status.resolved', 'review.status.approved',
    'review.status.aria', 'review.status.chip.title', 'review.status.toast',
    'review.walk.prev.aria', 'review.walk.prev.title',
    'review.walk.next.aria', 'review.walk.next.title',
    'review.walk.nopins', 'review.walk.restart',
    'review.frame.anchor', 'review.playhead.frame', 'review.progress',
    'review.sheet.chips', 'review.sheet.chips.title',
    'help.row.reviewwalk', 'help.row.reviewwalk.keys'
  ];
  assert.equal(keys.length, 19, 'the S112-B family stands at exactly 19 keys');
  for (const loc of I18N.SUPPORTED_LOCALES) {
    const cat = I18N.CATALOGS[loc];
    const missing = keys.filter(k => typeof cat[k] !== 'string' || cat[k] === '');
    assert.deepEqual(missing, [], `S112-B keys missing from ${loc}`);
  }
  // identical key order: the appended family rides the END of every catalog
  // in one order (the S102 contract)
  const enTail = Object.keys(en).slice(-19);
  for (const loc of ['zh-CN', 'es', 'pt-BR', 'hi']) {
    assert.deepEqual(Object.keys(I18N.CATALOGS[loc]).slice(-19), enTail, `${loc}: the appended family rides the same order`);
  }
  // the placeholder sets ride en exactly (the S102 discipline)
  const re = /\{(\w+)\}/g;
  for (const loc of ['zh-CN', 'es', 'pt-BR', 'hi']) {
    const bad = [];
    for (const k of keys) {
      const a = [...String(en[k]).matchAll(re)].map(m => m[1]).sort().join(',');
      const b = [...String(I18N.CATALOGS[loc][k]).matchAll(re)].map(m => m[1]).sort().join(',');
      if (a !== b) bad.push(`${k}: en{${a}} != ${loc}{${b}}`);
    }
    assert.deepEqual(bad, [], `S112-B placeholder drift (${loc})`);
  }
  // the zh house stance: no ASCII straight quotes, no curly quotes, no
  // sprint tokens (the S97-B/S113-B scan pattern - en rides the token check)
  const tokenRe = /\bS\d{1,2}[A-C]?\b/;
  const offenders = [];
  for (const k of keys) {
    if (/["“”]/.test(zh[k])) offenders.push('zh:' + k);
    if (tokenRe.test(zh[k])) offenders.push('zh-token:' + k);
    if (tokenRe.test(en[k])) offenders.push('en-token:' + k);
  }
  assert.deepEqual(offenders, [], 'S112-B zh/en strings must carry no straight/curly quotes / sprint tokens');
  // the coverage bar stands with the new family (3680 -> 3699)
  const rep = I18N.coverageReport();
  assert.ok(rep.total >= 3699, `the catalog stands at ${rep.total} keys (the S112-B family included)`);
  assert.equal(rep.pct, 100);
});

test('S112-B: the .rvw-* CSS block is namespaced at EOF (collision census + no new motion)', () => {
  const css = read('renderer/css/style.css');
  const start = css.indexOf('/* ---------- Sprint 112B');
  assert.ok(start > 0, 'the S112B CSS block must be appended');
  // the collision census (the S47+ convention): .rvw-* censused ZERO across
  // the renderer before this block
  assert.ok(!css.slice(0, start).includes('.rvw-'), 'the .rvw-* namespace must be zero across the renderer before this block');
  const stripped = css.slice(start).replace(/\/\*[\s\S]*?\*\//g, ''); // comments out (the S81-B pattern)
  assert.match(stripped, /\.rvw-bar \{/);
  assert.match(stripped, /\.rvw-progress \{/);
  assert.match(stripped, /\.rvw-frame \{/);
  assert.match(stripped, /\.rvw-status \{/);
  assert.match(stripped, /\.rvw-seg \{/);
  assert.match(stripped, /\.rvw-segbtn \{/);
  // token-only: no hardcoded hex (the house CSS stance - the status inks
  // ride the S51 status tokens, ZERO new colors)
  const hardcoded = [];
  for (const m of stripped.matchAll(/(?:color|background|border-color):\s*([^;]+);/g)) {
    if (m[1].includes('#')) hardcoded.push(m[1].trim());
  }
  assert.deepEqual(hardcoded, [], 'S112-B color declarations must ride tokens');
  // no new motion (the reduced-motion roster is unchanged)
  assert.ok(!/\btransition\b/.test(stripped), 'the S112-B block adds no transitions');
  assert.ok(!/\banimation\b/.test(stripped), 'the S112-B block adds no animations');
  assert.ok(!/@keyframes/.test(stripped), 'the S112-B block adds no keyframes');
});

test('S112-B: the README feature stack carries the review-walkthrough bullet above the delivery-spec bullet', () => {
  // the bullet rides on top of the feature stack (the newest-on-top rule)
  const readme = fs.readFileSync(nodePath.join(ROOT, 'README.md'), 'utf8');
  const idx = readme.indexOf('- **💬 Review walkthrough (S112-B)**');
  assert.ok(idx > 0, 'the README must carry the S112-B feature bullet');
  const dsvIdx = readme.indexOf('- **🎯 Delivery specs (S113-B)**');
  assert.ok(dsvIdx > 0 && idx < dsvIdx, 'the newest bullet rides on top of the feature stack');
});

// =====================================================================
// Sprint 114B (task-174) - Archive GUI: the S111 engine's bundle
// create/list/restore surface + the validation report on the S111 IPC.
// Static contract checks in this file's established source-regex/DOM
// patterns (the S112-B block is the template); every test is two-arg
// (the four-arg VACUOUS trap).
// =====================================================================

const s114Marker = '// ---------- Sprint 114B (task-174): Archive GUI (bundle create/list/restore + validation report) ----------';

test('S114-B: the surface exists + the placement rides the media-org trio + the throw-channel pattern', () => {
  // the trigger button rides the mini-toolbar directly beside 📦 Disk (the
  // documented media-org neighborhood placement - the S18-B trio)
  assert.match(html, /id="btn-archive"/);
  const diskAt = html.indexOf('id="btn-disk"');
  const arcAt = html.indexOf('id="btn-archive"');
  const verAt = html.indexOf('id="btn-versions"');
  assert.ok(diskAt > 0 && verAt > 0 && arcAt > diskAt && arcAt < verAt, 'the archive button sits between Disk and Versions (the 📦 family adjacency)');
  // the marker exists once + rides above the S112B section (newest on top)
  assert.equal(appJs.split(s114Marker).length - 1, 1, 'the S114B marker must occur exactly once');
  const s114Start = appJs.indexOf(s114Marker);
  const s112Start = appJs.indexOf(s112Marker);
  assert.ok(s114Start > 0 && s112Start > s114Start, 'the S114B section rides above the S112B section');
  // the section carries ZERO setClipProp / pushHistory / confirm / prompt
  // sites (the census bands do not move; no native dialogs - the house rule)
  const strip = (s) => s.split('\n').filter((l) => !l.trimStart().startsWith('//')).join('\n');
  const secCode = strip(appJs.slice(s114Start, s112Start));
  assert.equal((secCode.match(/setClipProp\(/g) || []).length, 0, 'the S114B section carries ZERO setClipProp call sites');
  assert.equal((secCode.match(/pushHistory\(/g) || []).length, 0, 'the S114B section carries ZERO pushHistory call sites');
  assert.equal((secCode.match(/[^.\w]confirm\(/g) || []).length, 0, 'the S114B section carries no confirm() call');
  assert.equal((secCode.match(/[^.\w]prompt\(/g) || []).length, 0, 'the S114B section carries no prompt() call');
  // the create/extract calls ride the throw-channel pattern (try/catch; the
  // diskUsage/snapshots precedent) - NO {ok} assumptions on the IPC results
  // (main.js THROWS channel-prefixed Errors; there is no {ok} shape)
  assert.match(appJs, /res = await window\.api\.archiveCreate\(\{/);
  assert.match(appJs, /res = await window\.api\.archiveExtract\(\{ bundlePath: row\.path \}\);/);
  assert.ok(!/res\.ok|result\.ok/.test(secCode), 'the section never reads an {ok} flag off the archive IPC (the throw-channel shape)');
  // the list renders the BARE array (no wrapper assumptions)
  assert.match(appJs, /const rows = await window\.api\.archiveList\(\);/);
  assert.match(appJs, /archiveLastRows = Array\.isArray\(rows\) \? rows : \[\];/);
  // DELETE IS DEFERRED (documented): no fake delete path rides the section
  assert.ok(!/archiveDelete|deleteArchive/.test(appJs), 'no fake delete path (the deferral is documented, not faked)');
  assert.match(appJs, /DELETE IS DEFERRED \(documented\)/, 'the delete deferral is documented');
});

test('S114-B: the preview rides planArchiveBundle over the disk-report rows (no duplicated engine math)', () => {
  // the engine import rides the shipped module (READ-ONLY)
  assert.match(appJs, /import \{ planArchiveBundle \} from '\.\/archivebundle\.js';/);
  // the plan call rides the engine DIRECTLY over the disk-report rows
  assert.match(appJs, /archiveLastPlan = planArchiveBundle\(\{/);
  assert.match(appJs, /diskRows: diskReport \? diskReport\.rows : \[\],/);
  assert.match(appJs, /mediaList: state\.project\.media,/);
  assert.match(appJs, /opts: \{ projectPath: state\.currentFile \}/);
  // the totals ride the engine's plan (fileCount + bytes) + the disk report's
  // humanizer - NO re-computation in the GUI (the engine owns the math)
  assert.match(appJs, /plan\.plan\.totals\.fileCount/);
  assert.match(appJs, /formatBytes\(plan\.plan\.totals\.bytes\)/);
  // the orphan count + the warnings ride the engine's output verbatim
  assert.match(appJs, /plan\.excludedOrphans/);
  assert.match(appJs, /for \(const w of plan\.warnings\) box\.appendChild\(line\('arc-warn', String\(w\)\)\);/);
  // the createdAt is CALLER-SUPPLIED (the engine never reads clocks)
  assert.match(appJs, /createdAt: new Date\(\)\.toISOString\(\)/);
  // the DEFAULT home: userData/archives (no directory-dialog channel exists
  // in preload - the IPC contract is frozen this sprint; documented)
  assert.match(appJs, /const ud = await window\.api\.userData\(\);/);
  assert.match(appJs, /\/archives\/\$\{name\}/);
});

test('S114-B: the report modal rides the relink vocabulary + the hand-off reuses the S18-B entry point', () => {
  // the report modal rides the engine's report shape (the main-side
  // validateArchiveManifest output) - ok banner + the three row families
  assert.match(appJs, /banner\.textContent = rep\.ok \? t\('archive\.report\.ok'\) : t\('archive\.report\.bad'\);/);
  assert.match(appJs, /t\('archive\.report\.section\.missing', \{ n: rep\.missing\.length \}\)/);
  assert.match(appJs, /t\('archive\.report\.section\.extra', \{ n: rep\.extra\.length \}\)/);
  assert.match(appJs, /t\('archive\.report\.section\.mismatch', \{ n: rep\.sizeMismatch\.length \}\)/);
  assert.match(appJs, /if \(rep\.versionWarn\) \{/);
  // the relink vocabulary rides the engine's relinkKey/relinkParams through
  // t() (the S18-B hint shape - 'relink.button' + { name })
  assert.match(appJs, /btn\.textContent = t\(row\.relinkKey, row\.relinkParams \|\| \{\}\);/);
  // the per-row relink reuses relinkMedia (the S18-B disk-report entry point)
  assert.match(appJs, /void relinkMedia\(m\);/);
  // the modal-level hand-off reuses openRelinkBatch (the existing wizard the
  // disk report's action row exposes)
  assert.match(appJs, /function archiveRelinkHandoff\(\) \{/);
  assert.match(appJs, /closeArchiveReport\(\);\r?\n\s*void openRelinkBatch\(\);/);
});

test('S114-B: the S114B section + dev hooks ride above S112B + every older pin stands', () => {
  // the hook keys ride exactly once + ride directly above the S112B hook
  // comment (the newest-on-top slot - the MEASURED span-budget judgment:
  // every tly->X pin starts below tlySetLayoutNow, so the slot keeps every
  // older span byte-identical; the S93-B/S95-B/S97-B/S112-B/S113-B precedent)
  for (const key of [
    'getArchiveSession: () => archiveSessionData(),',
    'archiveOpenNow: () => { void openArchive(); return { ok: !!state.project }; },',
    'archiveCreateNow: () => archiveCreateNow(),',
    'archiveRestoreNow: (name) => archiveRestoreNow(name),',
  ]) {
    assert.equal(appJs.split(key).length - 1, 1, `the hook key must be unique: ${key}`);
  }
  assert.match(appJs, /archiveRestoreNow: \(name\) => archiveRestoreNow\(name\),\r?\n\s*\/\/ Sprint 112B \(task-172\): review walkthrough session/, 'the S114B hooks ride directly above the S112B hook block');
  // the hook block carries no setClipProp (comments stripped)
  const hookStart = appJs.indexOf('// Sprint 114B (task-174): archive session');
  const hookEnd = appJs.indexOf('// Sprint 112B (task-172): review walkthrough session', hookStart);
  assert.ok(hookStart > 0 && hookEnd > hookStart, 'the hook block must be located');
  const hookCode = appJs.slice(hookStart, hookEnd)
    .split('\n')
    .filter((l) => !l.trimStart().startsWith('//'))
    .join('\n');
  assert.equal((hookCode.match(/setClipProp\(/g) || []).length, 0, 'the archive hooks carry no setClipProp');
  // every older span budget stands UNCHANGED (my block rides ABOVE
  // tlySetLayoutNow, so every tly->X span stays byte-identical)
  assert.match(appJs, /tlySetLayoutNow: \(patch\) => \{[\s\S]{0,3000}?getCacheSession: \(\) => \{/, 'the S86-B pin stands');
  assert.match(appJs, /tlySetLayoutNow: \(patch\) => \{[\s\S]{0,3000}?getMemorySession: \(\) => memSessionData\(\),/, 'the S87-B pin stands');
  assert.match(appJs, /tlySetLayoutNow: \(patch\) => \{[\s\S]{0,3000}?getStartupLedger: \(\) => stSessionData\(\),/, 'the S88-B pin stands');
  assert.match(appJs, /tlySetLayoutNow: \(patch\) => \{[\s\S]{0,3000}?getProxyPolicySession: \(\) => ppxSessionData\(\),/, 'the S89-B pin stands');
  assert.match(appJs, /tlySetLayoutNow: \(patch\) => \{[\s\S]{0,3000}?getLaneSession: \(\) => laneSessionData\(\),/, 'the S90-B pin stands');
  assert.match(appJs, /getDeliverySession: \(\) => dsvSessionData\(\),[\s\S]{0,1500}?ppSetSpecNow: \(targetId, specId\) => ppSetSpecNow\(targetId, specId\),/, 'the S113B hook block keeps its span budget');
  assert.match(appJs, /getScriptSession: \(\) => scrSessionData\(\),[\s\S]{0,1500}?getMcpCatalogSession: \(\) => mcpCatalogSession\(\),/, 'the S95B hook block keeps its span budget');
  assert.match(appJs, /getBundleSession: \(\) => pxioSessionData\(\),[\s\S]{0,1200}?bundleImportApplyNow: \(\) => pxioImportApplyNow\(\),/, 'the S97B hook block keeps its span budget');
  assert.match(appJs, /rvSheetChipsNow: \(on\) => rvSheetChipsNow\(on\),\r?\n\s*\/\/ Sprint 113B \(task-173\): delivery-spec session/, 'the S112B hooks ride directly above the S113B hook block');
  assert.match(appJs, /scriptSaveNow: \(name\) => scrSaveNow\(name\),\r?\n\s*\/\/ Sprint 93B \(task-159\): MCP catalogue session/, 'the S95-B adjacency stands');
  assert.match(appJs, /getMcpCatalogSession: \(\) => mcpCatalogSession\(\),\r?\n\s*\/\/ Sprint 80B \(task-138\)/, 'the S93-B adjacency stands');
  assert.match(appJs, /ingestLoudnessMeasure\s*\n\s+\};/, 'ingestLoudnessMeasure stays the last key');
  // the help row rides directly under the review-walkthrough row (the S112B precedent)
  assert.match(appJs, /\[t\('help\.row\.reviewwalk'\), t\('help\.row\.reviewwalk\.keys'\)\],\r?\n\s*\/\/ Sprint 114B[\s\S]{0,400}?\[t\('help\.row\.archive'\), t\('help\.row\.archive\.keys'\)\],/, 'the archive help row rides the phase-14 rows');
});

test('S114-B: the Esc/focus conventions ride the dialogs + the keyboard flow has no mouse-only gaps', () => {
  // the modals ride the house roots: .modal (the S19-B focus manager watches
  // them - focus in / Tab trap / restore) + the wireKeys Esc sweep lines
  assert.match(html, /id="archive-modal" class="modal hidden"/);
  assert.match(html, /id="archive-report-modal" class="modal hidden"/);
  assert.match(appJs, /\$\('archive-modal'\)\.classList\.add\('hidden'\);/);
  assert.match(appJs, /\$\('archive-report-modal'\)\.classList\.add\('hidden'\);/);
  // the trigger + the dialog actions are native buttons (Tab-reachable by
  // construction; the bundle rows' Restore buttons are native too - nothing
  // is mouse-only)
  assert.match(html, /id="btn-archive" class="mini pill"/);
  assert.match(appJs, /restore\.type = 'button';/);
  // the dialogs announce (aria-modal + the composed row aria-labels)
  assert.match(html, /id="archive-modal"[^>]*aria-modal="true"/);
  assert.match(appJs, /row\.setAttribute\('aria-label', t\('archive\.list\.row\.aria'/);
  // the boot wiring rides the card-wiring batch beside the S18-B trio
  assert.match(appJs, /wireVersions\(\);[^\n]*\r?\n\s*wireArchive\(\);/);
});

test('S114-B: the i18n family resolves in ALL FIVE catalogs (zh house stance + coverage 100%)', () => {
  const en = I18N.CATALOGS.en;
  const zh = I18N.CATALOGS['zh-CN'];
  const keys = [
    'archive.button', 'archive.button.title', 'archive.aria', 'archive.title',
    'archive.close.aria', 'archive.close.title', 'archive.intro', 'archive.unsaved.hint',
    'archive.preview.title', 'archive.preview.failed', 'archive.preview.project',
    'archive.preview.media.one', 'archive.preview.media.many', 'archive.preview.totals',
    'archive.preview.orphans.one', 'archive.preview.orphans.many', 'archive.diagnostics',
    'archive.create', 'archive.create.title', 'archive.create.status', 'archive.create.started',
    'archive.create.done', 'archive.create.done.status', 'archive.create.failed',
    'archive.refresh', 'archive.done', 'archive.list.title', 'archive.list.loading',
    'archive.list.empty', 'archive.list.failed', 'archive.list.row.aria',
    'archive.restore', 'archive.restore.title', 'archive.restore.status',
    'archive.restore.done', 'archive.restore.done.status', 'archive.restore.failed',
    'archive.report.aria', 'archive.report.title', 'archive.report.close.aria',
    'archive.report.close.title', 'archive.report.ok', 'archive.report.bad',
    'archive.report.dest', 'archive.report.section.missing', 'archive.report.section.extra',
    'archive.report.section.mismatch', 'archive.report.row.withsize', 'archive.report.row.label',
    'archive.report.mismatch.row', 'archive.report.versionwarn', 'archive.report.relink',
    'archive.report.relink.title', 'archive.report.relink.nolink', 'archive.report.done',
    'help.row.archive', 'help.row.archive.keys'
  ];
  assert.equal(keys.length, 57, 'the S114-B family stands at exactly 57 keys');
  for (const loc of I18N.SUPPORTED_LOCALES) {
    const cat = I18N.CATALOGS[loc];
    const missing = keys.filter(k => typeof cat[k] !== 'string' || cat[k] === '');
    assert.deepEqual(missing, [], `S114-B keys missing from ${loc}`);
  }
  // identical key order: the appended family rides the END of every catalog
  // in one order (the S102 contract)
  const enTail = Object.keys(en).slice(-57);
  for (const loc of ['zh-CN', 'es', 'pt-BR', 'hi']) {
    assert.deepEqual(Object.keys(I18N.CATALOGS[loc]).slice(-57), enTail, `${loc}: the appended family rides the same order`);
  }
  // the placeholder sets ride en exactly (the S102 discipline)
  const re = /\{(\w+)\}/g;
  for (const loc of ['zh-CN', 'es', 'pt-BR', 'hi']) {
    const bad = [];
    for (const k of keys) {
      const a = [...String(en[k]).matchAll(re)].map(m => m[1]).sort().join(',');
      const b = [...String(I18N.CATALOGS[loc][k]).matchAll(re)].map(m => m[1]).sort().join(',');
      if (a !== b) bad.push(`${k}: en{${a}} != ${loc}{${b}}`);
    }
    assert.deepEqual(bad, [], `S114-B placeholder drift (${loc})`);
  }
  // the zh house stance: no ASCII straight quotes, no curly quotes, no
  // sprint tokens (the S112-B scan pattern - en rides the token check too)
  const tokenRe = /\bS\d{1,2}[A-C]?\b/;
  const offenders = [];
  for (const k of keys) {
    if (/["“”]/.test(zh[k])) offenders.push('zh:' + k);
    if (tokenRe.test(zh[k])) offenders.push('zh-token:' + k);
    if (tokenRe.test(en[k])) offenders.push('en-token:' + k);
  }
  assert.deepEqual(offenders, [], 'S114-B zh/en strings must carry no straight/curly quotes / sprint tokens');
  // the coverage bar stands with the new family (3699 -> 3756)
  const rep = I18N.coverageReport();
  assert.ok(rep.total >= 3756, `the catalog stands at ${rep.total} keys (the S114-B family included)`);
  assert.equal(rep.pct, 100);
});

test('S114-B: the .arc-* CSS block is namespaced at EOF (collision census + no new motion)', () => {
  const css = read('renderer/css/style.css');
  const start = css.indexOf('/* ---------- Sprint 114B');
  assert.ok(start > 0, 'the S114B CSS block must be appended');
  // the collision census (the S47+ convention): .arc-* censused ZERO across
  // the renderer before this block
  assert.ok(!css.slice(0, start).includes('.arc-'), 'the .arc-* namespace must be zero across the renderer before this block');
  const stripped = css.slice(start).replace(/\/\*[\s\S]*?\*\//g, ''); // comments out (the S81-B pattern)
  assert.match(stripped, /\.arc-line \{/);
  assert.match(stripped, /\.arc-head \{/);
  assert.match(stripped, /\.arc-warn \{/);
  assert.match(stripped, /\.arc-banner \{/);
  // token-only: no hardcoded hex (the house CSS stance - the banner inks ride
  // the S51 status tokens, ZERO new colors)
  const hardcoded = [];
  for (const m of stripped.matchAll(/(?:color|background|border-color):\s*([^;]+);/g)) {
    if (m[1].includes('#')) hardcoded.push(m[1].trim());
  }
  assert.deepEqual(hardcoded, [], 'S114-B color declarations must ride tokens');
  // no new motion (the reduced-motion roster is unchanged)
  assert.ok(!/\btransition\b/.test(stripped), 'the S114-B block adds no transitions');
  assert.ok(!/\banimation\b/.test(stripped), 'the S114-B block adds no animations');
  assert.ok(!/@keyframes/.test(stripped), 'the S114-B block adds no keyframes');
});

test('S114-B: the README feature stack leads with the archive-bundles bullet', () => {
  // the bullet rides on top of the feature stack (the newest-on-top rule)
  const readme = fs.readFileSync(nodePath.join(ROOT, 'README.md'), 'utf8');
  const idx = readme.indexOf('- **📦 Archive bundles (S114-B)**');
  assert.ok(idx > 0, 'the README must carry the S114-B feature bullet');
  const rvwIdx = readme.indexOf('- **💬 Review walkthrough (S112-B)**');
  assert.ok(rvwIdx > 0 && idx < rvwIdx, 'the newest bullet rides on top of the feature stack');
});

// =====================================================================
// Sprint 115 (task-175) - Phase-14 Polish + Audit (round 11): the
// phase-14 surfaces (S112-B review walkthrough / S113-B delivery specs /
// S114-B archive GUI) through the round-11 lenses - keyboard/SR/focus/
// contrast/reduced-motion/error-identification + the es/pt-BR/hi
// naturalness pass (the S102 glossary discipline). Pure tail appends, every
// test two-arg (the four-arg VACUOUS trap). The round-11 fixes these pins
// lock: the review dialog's playhead label riding every walkthrough/row
// jump (the S91/S99 focus-hand-back precedent rides the status path), the
// timeline ruler ink riding the S46 house muted pair (the S43 deferral #1
// remainder - the canvas twin of --nc-text-muted), the phase-14 es/pt-BR/hi
// value pass (the tier term, the você/tú imperative forms, the hi danda),
// and the phase-14 chip/pill contrast pairs (the S46/S51 recompute pattern).
// =====================================================================

test('S115: the review walkthrough keeps the frame label fresh + the segmented controls ride aria-pressed + the focus hand-back', () => {
  // the label sync rides EVERY jump (the walkthrough + the row's Jump both
  // route through rvJumpToPin; the list does not rebuild on a jump, so the
  // label would go stale between the store-driven re-renders without this)
  assert.match(appJs, /setPlayhead\(snapToFrame\(c\.time, state\.project\.fps\)\.time\);[\s\S]{0,900}?ph\.textContent = t\('review\.playhead\.frame'/,
    'the jump path must refresh the dialog playhead label in place (the S115 round-11 fix)');
  // the segmented status buttons announce their pressed state + carry the name
  assert.match(appJs, /sb\.setAttribute\('aria-pressed', String\(st === stId\)\);/);
  assert.match(appJs, /sb\.setAttribute\('aria-label', segLabel\);/);
  // the focus hand-back across the status re-render (the S91/S99 precedent):
  // the capture rides BEFORE the store write (the 'change' subscriber
  // rebuilds the list synchronously), the restore re-finds the same pin's
  // same button by its data attributes after the rebuild
  assert.match(appJs, /const hadFocus = list && list\.contains\(document\.activeElement\);/);
  assert.match(appJs, /if \(again\) again\.focus\(\{ preventScroll: true \}\);/);
  // the progress pill announces (role=status rides the polite live region)
  assert.match(html, /id="rvw-progress"[^>]*role="status"/);
});

test('S115: the timeline ruler ink rides the S46 house pair and holds AA (the S43/S45/S46 recompute pattern)', () => {
  // the palette literal the paints consume (the S45 pin's extraction pattern)
  const cm = /const COLORS = \{([\s\S]*?)\n\};/.exec(timelineJs);
  assert.ok(cm, 'timeline.js must define the COLORS palette');
  const str = (key) => {
    const r = new RegExp('(?:^|[\\s{])' + key + ":\\s*'([^']+)'").exec(cm[1]);
    assert.ok(r, `COLORS.${key} must be defined`);
    return r[1];
  };
  assert.equal(str('rulerText').toLowerCase(), '#74667c',
    'the ruler ink must ride the S46 house muted pair (the canvas twin of --nc-text-muted)');
  // the ratios recomputed against the REAL painted surfaces: the white ruler
  // band (the timecodes 10px + the TRACKS header 9.5px - the text tier) and
  // the #FFF3F8 zone-glyph buttons (off state)
  const lum = (r, g, b) => {
    const f = (c) => { c /= 255; return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4); };
    return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
  };
  const ratio = (fg, bg) => {
    const a = Math.max(lum(...fg), lum(...bg)), b = Math.min(lum(...fg), lum(...bg));
    return (a + 0.05) / (b + 0.05);
  };
  const hex = (h) => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];
  const ink = hex(str('rulerText'));
  const rWhite = ratio(ink, hex(str('rulerBg')));
  assert.ok(rWhite >= 4.5, `COLORS.rulerText vs rulerBg = ${rWhite.toFixed(2)} < 4.5 (WCAG AA text)`);
  const rZone = ratio(ink, hex('#FFF3F8'));
  assert.ok(rZone >= 4.5, `COLORS.rulerText vs the zone-glyph ground = ${rZone.toFixed(2)} < 4.5 (WCAG AA text)`);
});

test('S115: the phase-14 es/pt-BR/hi families ride the S102 glossary discipline (the round-11 value pass)', () => {
  const es = I18N.CATALOGS.es;
  const pt = I18N.CATALOGS['pt-BR'];
  const hi = I18N.CATALOGS.hi;
  // es/pt: the delivery family rides the house tier term (nivel/nível - the
  // S86-B scale rows' precedent), never the raw EN loanword
  const tierRe = /\btiers?\b/i;
  const esOffenders = Object.keys(es).filter(k => /^(delivery|publishpack)\./.test(k) && tierRe.test(es[k]));
  const ptOffenders = Object.keys(pt).filter(k => /^(delivery|publishpack)\./.test(k) && tierRe.test(pt[k]));
  assert.deepEqual(esOffenders, [], 'es: the delivery family must ride nivel, not the EN tier loanword');
  assert.deepEqual(ptOffenders, [], 'pt-BR: the delivery family must ride nível, not the EN tier loanword');
  // pt-BR: the phase-14 families ride the você imperative (never the tu form)
  assert.ok(pt['archive.create.title'].startsWith('Crie '), 'pt-BR: the você imperative (the family list.empty rides crie)');
  assert.ok(pt['delivery.apply.title'].startsWith('Ajuste '), 'pt-BR: the você imperative');
  assert.ok(pt['review.sheet.chips.title'].startsWith('Coloque '), 'pt-BR: the você imperative');
  assert.ok(pt['archive.restore.title'].startsWith('Extraia '), 'pt-BR: the você imperative + the object rides');
  // es: the tú imperative pair + no voseo blend (the glossary's tú-form voice)
  assert.ok(es['archive.restore.title'].includes('Extrae "{name}" y validalo '), 'es: the tú imperative pair');
  assert.ok(!es['archive.report.relink.title'].includes('Pásale'), 'es: no voseo blend in the tú-form catalog');
  // hi: the danda mirrors en's terminal period (the house disk/versions
  // precedent) + the family rides मैनिफ़ेस्ट से जाँच (book-Hindi विरुद्ध out)
  assert.ok(hi['archive.unsaved.hint'].includes('(Ctrl+S)।'), 'hi: the danda after (Ctrl+S) rides the house precedent');
  assert.ok(!hi['archive.intro'].includes('विरुद्ध'), 'hi: the family rides मैनिफ़ेस्ट से जाँच');
  // coverage holds at 100% x5 (the round-11 pass moved VALUES only - no keys)
  for (const loc of I18N.SUPPORTED_LOCALES) {
    assert.equal(I18N.coverageReport(loc).pct, 100, `${loc}: coverage must hold at 100%`);
  }
  // S119-B count refresh: 3756 -> 3823 (the documented 67-key sample-gallery
  // family; the round-11 pass ITSELF still moved VALUES only - this catalog-
  // total pin moves under the authorized count-refresh protocol, exactly as
  // tests/i18n.test.mjs + tests/localedata.test.mjs do). S120-B count
  // refresh: 3823 -> 3864 (the documented 41-key onboarding family - the
  // same authorized protocol; the S120-B tour folds also moved VALUES only).
  assert.equal(I18N.coverageReport().total, 3864, 'the catalog stands at 3864 keys (the S120-B pass moved VALUES only on the tour folds; S120-B appended the documented 41-key family)');
});

test('S115: contrast - the phase-14 chip/pill inks hold WCAG AA on their real grounds (recomputed from the shipped CSS)', () => {
  // the S46 pin's pattern: resolve the var() chain through :root (first
  // definition in file order wins = the default theme) + recompute the
  // ratios, so the round-11 audit table is machine-checkable
  const lum = (r, g, b) => {
    const f = (c) => { c /= 255; return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4); };
    return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
  };
  const ratio = (fg, bg) => {
    const a = Math.max(lum(...fg), lum(...bg)), b = Math.min(lum(...fg), lum(...bg));
    return (a + 0.05) / (b + 0.05);
  };
  const hex6 = (h) => {
    const s = h.trim();
    const x = s.length === 4 ? '#' + s[1] + s[1] + s[2] + s[2] + s[3] + s[3] : s;
    return [parseInt(x.slice(1, 3), 16), parseInt(x.slice(3, 5), 16), parseInt(x.slice(5, 7), 16)];
  };
  const resolve = (v) => {
    const varM = v.match(/^var\((--[\w-]+)\)$/);
    if (!varM) return v.trim();
    const m = css.match(new RegExp('--' + varM[1].slice(2) + ':\\s*([^;]+);'));
    assert.ok(m, `token ${varM[1]} must be defined in :root`);
    return resolve(m[1]);
  };
  const ruleOf = (sel) => {
    const rule = css.match(new RegExp(sel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*\\{([^}]*)\\}'));
    assert.ok(rule, `${sel} rule missing from style.css`);
    return rule[1];
  };
  const WHITE = hex6(resolve('var(--nc-surface)'));
  const BLUSH50 = hex6(resolve('var(--blush-50)'));
  const BLUSH100 = hex6(resolve('var(--blush-100)'));
  const MINT100 = hex6(resolve('var(--mint-100)'));
  const INK = hex6(resolve('var(--nc-text)'));
  const SOFT = hex6(resolve('var(--nc-text-soft)'));
  const MUTED = hex6(resolve('var(--nc-text-muted)'));
  const OK = hex6(resolve('var(--nc-status-ok)'));
  const FAIL = hex6(resolve('var(--nc-status-fail)'));
  // the phase-14 pairs the round-11 audit measured (text tier >= 4.5)
  const pairs = [
    ['.rvw-progress text on blush-100', SOFT, BLUSH100],
    ['.rvw-progress-done ok on mint-100', OK, MINT100],
    ['.rvw-frame / .rvw-status-open muted on blush-50 (rv-row)', MUTED, BLUSH50],
    ['.rvw-status-open muted on white (the chip surface)', MUTED, WHITE],
    ['.rvw-segbtn-open pressed text on white', INK, WHITE],
    ['.arc-head / .arc-warn muted on white (modal body)', MUTED, WHITE],
    ['.arc-ok banner ok on white', OK, WHITE],
    ['.arc-bad banner fail on white', FAIL, WHITE]
  ];
  for (const [label, fg, bg] of pairs) {
    const r = ratio(fg, bg);
    assert.ok(r >= 4.5, `${label} = ${r.toFixed(2)} < 4.5 (WCAG AA)`);
  }
  // the CSS the pairs ride declares them (the shipped values, not a copy)
  assert.match(ruleOf('.rvw-status-done'), /color:\s*var\(--nc-status-ok\)/);
  assert.match(ruleOf('.rvw-status-done'), /background:\s*var\(--mint-100\)/);
  assert.match(ruleOf('.rvw-progress'), /color:\s*var\(--nc-text-soft\)/);
  assert.match(ruleOf('.arc-ok'), /color:\s*var\(--nc-status-ok\)/);
  assert.match(ruleOf('.arc-bad'), /color:\s*var\(--nc-status-fail\)/);
});
// =====================================================================
// Sprint 119B (task-180) - Sample-Gallery GUI: the welcome "What are you
// making?" section becomes the gallery (the S117-A engine's frozen recipes,
// ITERATED - never hard-coded) + the toolbar 🎁 picker's in-app twin, both
// riding the S41/S48 consent + coalescing flow. Static contract checks in
// this file's established source-regex/DOM patterns (the S114-B block is
// the template); every test is two-arg (the four-arg VACUOUS trap).
// =====================================================================

const s119Marker = '// ---------- Sprint 119B (task-180): Sample-Gallery GUI (welcome starters + the in-app gallery picker) ----------';
const GALLERY = await import('../renderer/js/gallery.js');

test('S119-B: the section exists + rides above the S114B section + writes nothing of its own', () => {
  assert.equal(appJs.split(s119Marker).length - 1, 1, 'the S119B marker must occur exactly once');
  const s119Start = appJs.indexOf(s119Marker);
  const s114Start = appJs.indexOf(s114Marker);
  assert.ok(s119Start > 0 && s114Start > s119Start, 'the S119B section rides above the S114B section (newest on top)');
  const strip = (s) => s.split('\n').filter((l) => !l.trimStart().startsWith('//')).join('\n');
  const secCode = strip(appJs.slice(s119Start, s114Start));
  assert.equal((secCode.match(/setClipProp\(/g) || []).length, 0, 'the S119B section carries ZERO setClipProp call sites');
  assert.equal((secCode.match(/pushHistory\(/g) || []).length, 0, 'the S119B section carries ZERO pushHistory');
  assert.equal((secCode.match(/[^.\w]confirm\(/g) || []).length, 0, 'the S119B section carries no confirm() call');
  assert.equal((secCode.match(/[^.\w]prompt\(/g) || []).length, 0, 'the S119B section carries no prompt() call');
  // NO hard-coded recipe list: the section iterates the engine registry
  assert.ok(secCode.includes('for (const recipe of GALLERY_RECIPES)'), 'the cards iterate GALLERY_RECIPES (the registry is the single source)');
  for (const id of ['podcast-intro', 'reels-promo', 'tutorial-intro', 'shorts-montage', 'product-showcase']) {
    assert.ok(!secCode.includes(id), `the section code must not hard-code the recipe id "${id}"`);
  }
});

test('S119-B: the loader mirrors the S41/S48 flow (consent first, coalescing, status progress, honest failure)', () => {
  const body = appJs.match(/async function loadGalleryProject\(recipeId\) \{([\s\S]*?)\n\}/);
  assert.ok(body, 'loadGalleryProject must exist');
  const src = body[1];
  // the plan rides the engine (never re-implemented)
  assert.match(src, /buildGalleryPlan\(recipeId\)/);
  // CONSENT FIRST: the dirty question precedes anything touched (S48)
  const consentAt = src.indexOf('openSampleReloadConfirm()');
  const doNewAt = src.indexOf('doNew(getPreset(');
  assert.ok(consentAt > 0 && doNewAt > consentAt, 'the consent guard precedes the load');
  // COALESCING: the shared S41 slot + the re-entry check after the await
  assert.ok((src.match(/sampleLoadInFlight/g) || []).length >= 4, 'the coalescing guard rides the flow');
  assert.match(src, /sampleReloadConsent = true;/);
  // the step execution rides the EXISTING primitives (the engine mapping)
  assert.match(src, /drawCard\(\{/);
  assert.match(src, /window\.api\.saveCard\(dataUrl, cardFileName\(title\)\)/);
  assert.match(src, /await importMedia\(cardPaths\)/);
  assert.match(src, /insertCard\(media\[i\]\.id, step\.start, step\.duration/);
  assert.match(src, /addSubtitleCue\(\{ start: step\.start, end: step\.end, text: t\(step\.textKey\) \}\)/);
  assert.match(src, /addMarker\(step\.time, t\(step\.labelKey\)\)/);
  assert.match(src, /setProjectName\(t\(step\.nameKey\)\)/);
  // progress rides the status line (never silent) + honest failure
  assert.match(src, /setStatus\(t\('gallery\.progress'/);
  assert.match(src, /toast\(t\('gallery\.failed', \{ label:[\s\S]*?message:/);
  assert.match(src, /closeWelcome\(\);/);
  // generated content only: no file dialog, no external media
  assert.ok(!/openMediaDialog|testmedia/.test(src), 'the gallery flow must not import external media');
});

test('S119-B: the welcome section becomes the gallery + the legacy sample path stays intact', () => {
  // the section head keeps its slot; the gallery rides between it and the format cards
  assert.match(html, /data-i18n="welcome\.what">1 · What are you making\?<\/div>/);
  assert.match(html, /<div class="gal-head" data-i18n="gallery\.head"/);
  assert.match(html, /<div id="gallery-cards" class="gal-cards"><\/div>/);
  const galleryAt = html.indexOf('id="gallery-cards"');
  const presetAt = html.indexOf('id="preset-cards"');
  assert.ok(galleryAt > 0 && presetAt > galleryAt, 'the gallery cards ride above the format cards inside section 1');
  // the legacy 🎁 button KEEPS WORKING (the acceptance floor)
  const m = html.match(/<button id="welcome-sample"([^>]*)>/);
  assert.ok(m, '#welcome-sample must survive');
  assert.match(m[1], /data-i18n="welcome\.sample"/);
  assert.match(appJs, /\$\('welcome-sample'\)\.addEventListener\('click', loadSampleProject\);/);
  // the builder iterates the registry + the labels/blurbs ride t()
  assert.match(appJs, /function buildGalleryCards\(\) \{[\s\S]{0,900}?for \(const recipe of GALLERY_RECIPES\)/);
  assert.match(appJs, /label\.textContent = t\(recipe\.labelKey\);/);
  assert.match(appJs, /blurb\.textContent = t\(recipe\.blurbKey\);/);
  // openWelcome builds the gallery alongside the preset cards
  assert.match(appJs, /buildWelcomePresetCards\(\);\r?\n\s*buildGalleryCards\(\);/);
});

test('S119-B: the in-app picker entry exists + rides the Esc/focus conventions', () => {
  // the toolbar trigger rides the project-file group (the New/Open/Save/Recent family)
  assert.match(html, /id="btn-gallery" class="tbtn"/);
  const recentAt = html.indexOf('id="btn-recent"');
  const galAt = html.indexOf('id="btn-gallery"');
  const importAt = html.indexOf('id="btn-import"');
  assert.ok(recentAt > 0 && galAt > recentAt && importAt > galAt, 'the gallery button rides the project-file group beside 🕘 Recent');
  // the popover: role=dialog + aria-label + the close-button focus landing
  // (the S49 recentSwitcher precedent)
  assert.match(appJs, /root\.className = 'gal-picker';/);
  assert.match(appJs, /root\.setAttribute\('role', 'dialog'\);/);
  assert.match(appJs, /root\.setAttribute\('aria-label', t\('gallery\.picker\.title'\)\);/);
  assert.match(appJs, /closeBtn\.focus\(\{ preventScroll: true \}\);/);
  // the wiring: the toggle + the outside-click close + the wireKeys sweep line
  assert.match(appJs, /wireGalleryPicker\(\);/);
  assert.match(appJs, /if \(galleryPicker\) closeGalleryPicker\(\);/);
  // native buttons only (Tab-reachable by construction - no mouse-only gaps)
  assert.match(appJs, /b\.type = 'button';/);
});

test('S119-B: the dev hooks ride above the S114B block + the hook chain stands', () => {
  for (const key of [
    'getGallerySession: () => gallerySessionData(),',
    'galleryLoadNow: (recipeId) => loadGalleryProject(recipeId),',
    'galleryRecipesNow: () => galleryRecipesData(),',
  ]) {
    assert.equal(appJs.split(key).length - 1, 1, `the hook key must be unique: ${key}`);
  }
  assert.match(appJs, /galleryRecipesNow: \(\) => galleryRecipesData\(\),\r?\n\s*\/\/ Sprint 114B \(task-174\): archive session/, 'the S119B hooks ride directly above the S114B hook block');
  // the hook block carries no setClipProp (comments stripped)
  const hookStart = appJs.indexOf('// Sprint 119B (task-180): sample-gallery session');
  const hookEnd = appJs.indexOf('// Sprint 114B (task-174): archive session', hookStart);
  assert.ok(hookStart > 0 && hookEnd > hookStart, 'the hook block must be located');
  const hookCode = appJs.slice(hookStart, hookEnd)
    .split('\n')
    .filter((l) => !l.trimStart().startsWith('//'))
    .join('\n');
  assert.equal((hookCode.match(/setClipProp\(/g) || []).length, 0, 'the gallery hooks carry no setClipProp');
  // every older span budget stands UNCHANGED (my block rides ABOVE
  // tlySetLayoutNow, so every tly->X span stays byte-identical)
  assert.match(appJs, /tlySetLayoutNow: \(patch\) => \{[\s\S]{0,3000}?getCacheSession: \(\) => \{/, 'the S86-B pin stands');
  assert.match(appJs, /tlySetLayoutNow: \(patch\) => \{[\s\S]{0,3000}?getMemorySession: \(\) => memSessionData\(\),/, 'the S87-B pin stands');
  assert.match(appJs, /tlySetLayoutNow: \(patch\) => \{[\s\S]{0,3000}?getStartupLedger: \(\) => stSessionData\(\),/, 'the S88-B pin stands');
  assert.match(appJs, /tlySetLayoutNow: \(patch\) => \{[\s\S]{0,3000}?getProxyPolicySession: \(\) => ppxSessionData\(\),/, 'the S89-B pin stands');
  assert.match(appJs, /tlySetLayoutNow: \(patch\) => \{[\s\S]{0,3000}?getLaneSession: \(\) => laneSessionData\(\),/, 'the S90-B pin stands');
  assert.match(appJs, /archiveRestoreNow: \(name\) => archiveRestoreNow\(name\),\r?\n\s*\/\/ Sprint 112B \(task-172\): review walkthrough session/, 'the S114B hooks keep their adjacency');
  assert.match(appJs, /ingestLoudnessMeasure\s*\n\s+\};/, 'ingestLoudnessMeasure stays the last key');
});

test('S119-B: the i18n family resolves in ALL FIVE catalogs (zh house stance + coverage 100%)', () => {
  const en = I18N.CATALOGS.en;
  const zh = I18N.CATALOGS['zh-CN'];
  // the engine's key set DERIVES from the frozen registry (the mirror
  // discipline): every label/blurb/card/caption/marker/name key the
  // recipes reference must exist as a catalog string in all five locales
  const engineKeys = [];
  for (const r of GALLERY.GALLERY_RECIPES) {
    engineKeys.push(r.labelKey, r.blurbKey);
    for (const s of r.steps) {
      if (s.kind === 'card') {
        engineKeys.push(s.titleKey);
        if (s.subtitleKey) engineKeys.push(s.subtitleKey);
        if (s.handleKey) engineKeys.push(s.handleKey);
      } else if (s.kind === 'caption') engineKeys.push(s.textKey);
      else if (s.kind === 'marker') engineKeys.push(s.labelKey);
      else if (s.kind === 'name') engineKeys.push(s.nameKey);
    }
  }
  // the GUI chrome + the toolbar trio + the help pair
  const guiKeys = [
    'gallery.head', 'gallery.card.title', 'gallery.picker.title', 'gallery.picker.hint',
    'gallery.picker.close.aria', 'gallery.progress', 'gallery.status', 'gallery.toast',
    'gallery.failed', 'gallery.unknown', 'toolbar.gallery', 'toolbar.gallery.title',
    'toolbar.gallery.aria', 'help.row.gallery', 'help.row.gallery.keys'
  ];
  const keys = [...engineKeys, ...guiKeys];
  assert.equal(new Set(keys).size, keys.length, 'the family must carry no duplicate keys');
  assert.equal(keys.length, 67, 'the S119-B family stands at exactly 67 keys');
  for (const loc of I18N.SUPPORTED_LOCALES) {
    const cat = I18N.CATALOGS[loc];
    const missing = keys.filter(k => typeof cat[k] !== 'string' || cat[k] === '');
    assert.deepEqual(missing, [], `S119-B keys missing from ${loc}`);
  }
  // identical key order: the appended family rides the END of every catalog
  // in one order (the S102 contract). S120-B re-baseline (documented - the
  // authorized append moved the catalog end): the S120-B 41-key family
  // appended AFTER this family, so the family-equality stance survives as
  // the CONTIGUITY pin (the gallery family rides directly above the
  // appended S120-B family, in canonical order, all five locales) + the
  // cross-locale tail-order equality (the S112-B/S114-B form). The 67-key
  // total + values + placeholder pins above are untouched.
  const enAll = Object.keys(en);
  assert.deepEqual(enAll.slice(-108, -41), keys, 'the gallery family rides contiguously above the appended S120-B family (the S120-B re-baseline)');
  const enTail = enAll.slice(-67);
  for (const loc of ['zh-CN', 'es', 'pt-BR', 'hi']) {
    const locAll = Object.keys(I18N.CATALOGS[loc]);
    assert.deepEqual(locAll.slice(-108, -41), keys, `${loc}: the gallery family rides contiguously above the S120-B family`);
    assert.deepEqual(locAll.slice(-67), enTail, `${loc}: the appended family rides the same order`);
  }
  // the placeholder sets ride en exactly (the S102 discipline)
  const re = /\{(\w+)\}/g;
  for (const loc of ['zh-CN', 'es', 'pt-BR', 'hi']) {
    const bad = [];
    for (const k of keys) {
      const a = [...String(en[k]).matchAll(re)].map(m => m[1]).sort().join(',');
      const b = [...String(I18N.CATALOGS[loc][k]).matchAll(re)].map(m => m[1]).sort().join(',');
      if (a !== b) bad.push(`${k}: en{${a}} != ${loc}{${b}}`);
    }
    assert.deepEqual(bad, [], `S119-B placeholder drift (${loc})`);
  }
  // the zh house stance: no ASCII straight quotes, no curly quotes, no
  // sprint tokens (the S112-B/S114-B scan pattern - en rides the token check)
  const tokenRe = /\bS\d{1,2}[A-C]?\b/;
  const offenders = [];
  for (const k of keys) {
    if (/["“”]/.test(zh[k])) offenders.push('zh:' + k);
    if (tokenRe.test(zh[k])) offenders.push('zh-token:' + k);
    if (tokenRe.test(en[k])) offenders.push('en-token:' + k);
  }
  assert.deepEqual(offenders, [], 'S119-B zh/en strings must carry no straight/curly quotes / sprint tokens');
  // the coverage bar stands with the new family (3756 -> 3823)
  const rep = I18N.coverageReport();
  assert.ok(rep.total >= 3823, `the catalog stands at ${rep.total} keys (the S119-B family included)`);
  assert.equal(rep.pct, 100);
});

test('S119-B: the .gal-* CSS block is namespaced at EOF (collision census + no new motion)', () => {
  const css = read('renderer/css/style.css');
  const start = css.indexOf('/* ---------- Sprint 119B');
  assert.ok(start > 0, 'the S119B CSS block must be appended');
  // the collision census (the S47+ convention): .gal-* censused ZERO
  assert.ok(!css.slice(0, start).includes('.gal-'), 'the .gal-* namespace must be zero across the renderer before this block');
  const stripped = css.slice(start).replace(/\/\*[\s\S]*?\*\//g, ''); // comments out (the S81-B pattern)
  assert.match(stripped, /\.gal-card \{/);
  assert.match(stripped, /\.gal-chip \{/);
  assert.match(stripped, /\.gal-picker \{/);
  // token-only: no hardcoded hex (the house CSS stance - ZERO new colors)
  const hardcoded = [];
  for (const m of stripped.matchAll(/(?:color|background|border-color):\s*([^;]+);/g)) {
    if (m[1].includes('#')) hardcoded.push(m[1].trim());
  }
  assert.deepEqual(hardcoded, [], 'S119-B color declarations must ride tokens');
  // no new motion (the reduced-motion roster is unchanged)
  assert.ok(!/\btransition\b/.test(stripped), 'the S119-B block adds no transitions');
  assert.ok(!/\banimation\b/.test(stripped), 'the S119-B block adds no animations');
  assert.ok(!/@keyframes/.test(stripped), 'the S119-B block adds no keyframes');
});

test('S119-B: the README feature stack leads with the sample-gallery bullet', () => {
  // the bullet rides on top of the feature stack (the newest-on-top rule)
  const readme = fs.readFileSync(nodePath.join(ROOT, 'README.md'), 'utf8');
  const idx = readme.indexOf('- **🎁 Sample gallery (S119-B)**');
  assert.ok(idx > 0, 'the README must carry the S119-B feature bullet');
  const arcIdx = readme.indexOf('- **📦 Archive bundles (S114-B)**');
  assert.ok(arcIdx > 0 && idx < arcIdx, 'the newest bullet rides on top of the feature stack');
});

// =====================================================================
// Sprint 120B (task-181) - Onboarding GUI: the first-run checklist panel
// (the S118-A engine's GOALS registry, ITERATED - never hard-coded) + the
// tour refresh to the v3 surface set (the S20A precedent: the visible 📦
// archive step added; the modal-internal delivery specs + review
// walkthrough folded into the export/review copy) + the progressive
// welcome tip rotation. Static contract checks in this file's established
// source-regex/DOM patterns (the S119-B block is the template); every
// test is two-arg (the four-arg VACUOUS trap).
// =====================================================================

const s120Marker = '// ---------- Sprint 120B (task-181): Onboarding GUI (first-run checklist panel + tour refresh + tip rotation) ----------';
const ONBOARDING = await import('../renderer/js/onboarding.js');

test('S120-B: the section exists + rides above the S119B section + writes nothing of its own', () => {
  assert.equal(appJs.split(s120Marker).length - 1, 1, 'the S120B marker must occur exactly once');
  const s120Start = appJs.indexOf(s120Marker);
  const s119Start = appJs.indexOf(s119Marker);
  assert.ok(s120Start > 0 && s119Start > s120Start, 'the S120B section rides above the S119B section (newest on top)');
  const strip = (s) => s.split('\n').filter((l) => !l.trimStart().startsWith('//')).join('\n');
  const secCode = strip(appJs.slice(s120Start, s119Start));
  assert.equal((secCode.match(/setClipProp\(/g) || []).length, 0, 'the S120B section carries ZERO setClipProp call sites');
  assert.equal((secCode.match(/pushHistory\(/g) || []).length, 0, 'the S120B section carries ZERO pushHistory');
  assert.equal((secCode.match(/[^.\w]confirm\(/g) || []).length, 0, 'the S120B section carries no confirm() call');
  assert.equal((secCode.match(/[^.\w]prompt\(/g) || []).length, 0, 'the S120B section carries no prompt() call');
  // NO hard-coded goal/step list: the render iterates the engine registry
  // and the progress/what's-next ride the engine's resolvers (the
  // predicates are the engine's - the GUI never re-implements them)
  assert.ok(secCode.includes('for (const goal of GOALS)'), 'the panel iterates GOALS (the registry is the single source)');
  assert.ok(secCode.includes('checklistProgress(GOALS, state.project,'), 'the progress rides the engine resolver over the LIVE project');
  assert.ok(secCode.includes('nextSuggestedStep(GOALS, state.project,'), 'the what\'s-next hint rides the engine resolver');
  // NO hard-coded goal ids: the side-goal ids DERIVE from the registry's
  // kind field (the S119-B no-hard-coded-list stance, applied to goals)
  for (const id of ['first-export', 'multicam', 'covers', 'archive']) {
    assert.ok(!new RegExp(`'${id}'`).test(secCode), `the section code must not hard-code the goal id "${id}"`);
  }
  // the engine import rides the shipped module (READ-ONLY)
  assert.match(appJs, /import \{ GOALS, STEP_TARGETS, checklistProgress, nextSuggestedStep \} from '\.\/onboarding\.js';/);
});

test('S120-B: the panel markup exists + every step-target selector resolves in index.html', () => {
  // the panel root: static markup, role=group, i18n-wired, hidden by default
  assert.match(html, /id="onboarding-panel" class="ob-panel hidden" role="group" data-i18n-aria="onboarding\.aria"/);
  // the dock: its own row between #middle and #timeline-panel (the #app flex column)
  const midAt = html.indexOf('id="middle"');
  const panelAt = html.indexOf('id="onboarding-panel"');
  const tlAt = html.indexOf('id="timeline-panel"');
  assert.ok(midAt > 0 && panelAt > midAt && tlAt > panelAt, 'the panel rides between the middle area and the timeline');
  // the anatomy ids the render code looks up
  for (const id of ['ob-progress', 'ob-steps', 'ob-next', 'ob-dismiss']) {
    assert.ok(html.includes(`id="${id}"`), `#${id} must exist`);
  }
  // the dismiss ✕ rides the .mini family (NOT .mini.close - that class is
  // absolutely positioned for modal headers, the S54-B note) + the a11y name
  assert.match(html, /id="ob-dismiss" class="mini" data-i18n-aria="onboarding\.dismiss\.aria" data-i18n-title="onboarding\.dismiss\.title" aria-label="/);
  // EVERY step-target selector resolves in index.html (the engine header's
  // VERIFIED claim, re-checked against the shipped markup)
  for (const sel of Object.values(ONBOARDING.STEP_TARGETS)) {
    assert.ok(htmlIds.has(sel.slice(1)), `the step-target selector ${sel} must exist in index.html`);
  }
});

test('S120-B: the progress derivation matches the engine sessionLike shape + the dismiss/visit/export facts persist', () => {
  // the sessionLike shape: { exportCompleted, visited } (the engine's
  // documented contract - the GUI maps the ui-prefs file onto it)
  assert.match(appJs, /function onboardingSessionLike\(\) \{/);
  assert.match(appJs, /return \{ exportCompleted: onboardingFacts\.exportCompleted === true, visited \};/);
  // the visited mirror keys off the registry-derived side-goal ids (NO
  // hard-coded list - the kind === 'side' gate is the engine's own field)
  assert.match(appJs, /function onboardingSideGoalIds\(\) \{\r?\n\s*return GOALS\.filter\(\(g\) => g\.kind === 'side'\)\.map\(\(g\) => g\.id\);/);
  // the export fact rides the queue's settle/done branch (the ONE completion
  // point - the S53-B funnel carries every export) + the ui-prefs write
  assert.match(appJs, /onboardingNoteExportDone\(\); \/\/ Sprint 120B/);
  assert.match(appJs, /void writeUiPrefs\(\{ exportCompleted: true \}\);/);
  // the dismiss: never-show-again rides ui-prefs (absent = show) + hides
  assert.match(appJs, /onboardingDismissed = prefs\.onboardingDismissed === true;/);
  assert.match(appJs, /void writeUiPrefs\(\{ onboardingDismissed: true \}\);/);
  // the visit facts: true-only persistence under one ui-prefs object
  assert.match(appJs, /void writeUiPrefs\(\{ onboardingVisits: visits \}\);/);
  // the registry gate: an unknown/spine id is refused, never stored
  assert.match(appJs, /if \(!GOALS\.some\(\(g\) => g\.kind === 'side' && g\.id === goalId\)\) return;/);
  // the live re-derivation: every project change re-renders the strip
  assert.match(appJs, /on\('change', onboardingRefresh\);/);
  assert.match(appJs, /on\('media', onboardingRefresh\);/);
  // the step done states ride the engine's progress list (the (goalId,
  // stepId) pair - step ids repeat across goals: 'visit' rides three)
  assert.match(appJs, /progress\.steps\.find\(\(x\) => x\.goalId === goal\.id && x\.id === step\.id\)/);
  // the highlight: the next step's target via STEP_TARGETS (cleared per render)
  assert.match(appJs, /STEP_TARGETS\[step\.targetKey\]/);
  assert.match(appJs, /target\.classList\.add\('ob-target'\);/);
  assert.match(appJs, /onboardingHighlight\.classList\.remove\('ob-target'\);/);
});

test('S120-B: the dev hooks ride above the S119B block + the hook chain stands', () => {
  for (const key of [
    'getOnboardingSession: () => onboardingSessionData(),',
    'onboardingVisitNow: (goalId) => { onboardingNoteVisit(goalId); return onboardingFacts.visited[goalId] === true; },',
    'onboardingDismissNow: () => { onboardingDismissPanel(); return true; },',
  ]) {
    assert.equal(appJs.split(key).length - 1, 1, `the hook key must be unique: ${key}`);
  }
  assert.match(appJs, /onboardingDismissNow: \(\) => \{ onboardingDismissPanel\(\); return true; \},\r?\n\s*\/\/ Sprint 119B \(task-180\): sample-gallery session/, 'the S120B hooks ride directly above the S119B hook block');
  // the hook block carries no setClipProp (comments stripped)
  const hookStart = appJs.indexOf('// Sprint 120B (task-181): onboarding session');
  const hookEnd = appJs.indexOf('// Sprint 119B (task-180): sample-gallery session', hookStart);
  assert.ok(hookStart > 0 && hookEnd > hookStart, 'the hook block must be located');
  const hookCode = appJs.slice(hookStart, hookEnd)
    .split('\n')
    .filter((l) => !l.trimStart().startsWith('//'))
    .join('\n');
  assert.equal((hookCode.match(/setClipProp\(/g) || []).length, 0, 'the onboarding hooks carry no setClipProp');
  // every older span budget stands UNCHANGED (my block rides ABOVE
  // tlySetLayoutNow, so every tly->X span stays byte-identical)
  assert.match(appJs, /tlySetLayoutNow: \(patch\) => \{[\s\S]{0,3000}?getCacheSession: \(\) => \{/, 'the S86-B pin stands');
  assert.match(appJs, /tlySetLayoutNow: \(patch\) => \{[\s\S]{0,3000}?getMemorySession: \(\) => memSessionData\(\),/, 'the S87-B pin stands');
  assert.match(appJs, /tlySetLayoutNow: \(patch\) => \{[\s\S]{0,3000}?getStartupLedger: \(\) => stSessionData\(\),/, 'the S88-B pin stands');
  assert.match(appJs, /tlySetLayoutNow: \(patch\) => \{[\s\S]{0,3000}?getProxyPolicySession: \(\) => ppxSessionData\(\),/, 'the S89-B pin stands');
  assert.match(appJs, /tlySetLayoutNow: \(patch\) => \{[\s\S]{0,3000}?getLaneSession: \(\) => laneSessionData\(\),/, 'the S90-B pin stands');
  assert.match(appJs, /archiveRestoreNow: \(name\) => archiveRestoreNow\(name\),\r?\n\s*\/\/ Sprint 112B \(task-172\): review walkthrough session/, 'the S114B hooks keep their adjacency');
  assert.match(appJs, /ingestLoudnessMeasure\s*\n\s+\};/, 'ingestLoudnessMeasure stays the last key');
});

test('S120-B: the focus/Esc conventions hold (the panel is not a modal; no focus is ever moved)', () => {
  // the panel is NOT a .modal root: the S19-B focus manager does not adopt
  // it and the wireKeys Esc sweep leaves it alone (dismissal is the ✕)
  const panelTag = html.match(/<div id="onboarding-panel"[^>]*>/);
  assert.ok(panelTag, 'the panel root must exist');
  assert.ok(!panelTag[0].includes('modal'), 'the panel must not ride the modal class');
  assert.match(appJs, /if \(tourOpen\) \{ endTour\(true\); return; \}/, 'the Esc tour skip stands');
  // the section never moves focus (the highlight is a class only)
  const strip = (s) => s.split('\n').filter((l) => !l.trimStart().startsWith('//')).join('\n');
  const secCode = strip(appJs.slice(appJs.indexOf(s120Marker), appJs.indexOf(s119Marker)));
  assert.ok(!/\.focus\(/.test(secCode), 'the onboarding section never moves focus');
  // the dismiss ✕ is a native button (Tab-reachable by construction)
  assert.match(html, /<button id="ob-dismiss" class="mini"/);
  // the wireOnboarding call rides the deferred batch's tour-setup span
  // (the prefs read is fire-and-forget; NO new deferred phase - the
  // startuptrace registry's five applied candidates stand)
  assert.match(appJs, /wireTour\(\);\r?\n\s*wireOnboarding\(\);/);
  assert.match(appJs, /stDeferredFeed\.push\(\{ phase: 'tour-setup'/);
});

test('S120-B: the tour refresh keeps the S20 pins + covers the v3 surface set', () => {
  // the S20 skeleton + surface targets all survive (the pin's own lists)
  for (const sel of [...S20_TOUR_SKELETON, ...S20_TOUR_SURFACES]) {
    assert.ok(appJs.includes(`target: '${sel}'`), `the tour must keep/cover ${sel}`);
  }
  // the new archive step: the visible target + the catalog keys
  assert.match(appJs, /target: '#btn-archive',\r?\n\s*titleKey: 'tour\.archive\.title',\r?\n\s*textKey: 'tour\.archive\.text'/);
  // the archive step rides the manage step (the media-org family adjacency)
  const manageAt = appJs.indexOf("target: '#btn-albums'");
  const archiveAt = appJs.indexOf("target: '#btn-archive'");
  const localeAt = appJs.indexOf("target: '#btn-locale'");
  assert.ok(manageAt > 0 && archiveAt > manageAt && localeAt > archiveAt, 'the archive step rides between manage and locale');
  // the folds: the review/export step copy carries the walkthrough /
  // delivery-spec mention (the modal-internal surfaces fold into their
  // entry step - a spotlight step cannot anchor a closed dialog)
  assert.ok(I18N.CATALOGS.en['tour.review.text'].includes('walkthrough'), 'the review fold names the walkthrough');
  assert.ok(I18N.CATALOGS.en['tour.export.text'].includes('delivery platform'), 'the export fold names the delivery platform');
  // the tour chrome stays untouched (skip + never-show-again + the flag)
  assert.match(appJs, /\$\('tour-skip'\)\.addEventListener\('click', \(\) => endTour\(true\)\);/);
  assert.match(appJs, /if \(markDone\) writeUiPrefs\(\{ tourDone: true \}\);/);
});

test('S120-B: the tip rotation keeps the static slot + advances per open', () => {
  // the static slot stays byte-identical (the slot + the data-i18n-html
  // attribute - the no-JS baseline keeps the static tip)
  assert.match(html, /<span id="welcome-tip" data-i18n-html="welcome\.tip">/);
  // the rotation list anchors the static tip + rides three rotating keys
  assert.match(appJs, /const ONBOARDING_TIPS = \[\r?\n\s*'welcome\.tip',/);
  for (const key of ['welcome.tip.gallery', 'welcome.tip.captions', 'welcome.tip.keyboard']) {
    assert.ok(appJs.includes(`'${key}'`), `the rotation list must ride ${key}`);
  }
  // the open advances (paint the current, then wrap)
  assert.match(appJs, /function renderWelcomeTip\(\) \{\r?\n\s*paintWelcomeTip\(\);\r?\n\s*welcomeTipShown = \(welcomeTipShown \+ 1\) % ONBOARDING_TIPS\.length;/);
  assert.match(appJs, /renderWelcomeTip\(\); \/\/ Sprint 120B/);
  // the locale switch repaints the CURRENT tip after the walker
  assert.match(appJs, /paintWelcomeTip\(\);\r?\n\s*\/\/ Re-render the JS-built/);
});

test('S120-B: the i18n family resolves in ALL FIVE catalogs (zh house stance + coverage 100%)', () => {
  const en = I18N.CATALOGS.en;
  const zh = I18N.CATALOGS['zh-CN'];
  // the engine's key set DERIVES from the frozen registry (the mirror
  // discipline): every goal label + every step label/hint/target key the
  // registry references must exist as a catalog string in all five locales
  const engineKeys = [];
  for (const goal of ONBOARDING.GOALS) {
    engineKeys.push(goal.labelKey);
    for (const step of goal.steps) engineKeys.push(step.labelKey, step.hintKey, step.targetKey);
  }
  // the GUI chrome + the help pair + the tour archive pair + the tips
  const guiKeys = [
    'onboarding.head', 'onboarding.aria', 'onboarding.progress', 'onboarding.next',
    'onboarding.allDone', 'onboarding.dismiss.aria', 'onboarding.dismiss.title',
    'onboarding.step.done.aria', 'onboarding.step.todo.aria',
    'help.row.onboarding', 'help.row.onboarding.keys',
    'tour.archive.title', 'tour.archive.text',
    'welcome.tip.gallery', 'welcome.tip.captions', 'welcome.tip.keyboard'
  ];
  const keys = [...engineKeys, ...guiKeys];
  assert.equal(new Set(keys).size, keys.length, 'the family must carry no duplicate keys');
  assert.equal(keys.length, 41, 'the S120-B family stands at exactly 41 keys');
  for (const loc of I18N.SUPPORTED_LOCALES) {
    const cat = I18N.CATALOGS[loc];
    const missing = keys.filter(k => typeof cat[k] !== 'string' || cat[k] === '');
    assert.deepEqual(missing, [], `S120-B keys missing from ${loc}`);
  }
  // identical key order: the appended family rides the END of every catalog
  // in one order (the S102 contract)
  const enTail = Object.keys(en).slice(-41);
  assert.deepEqual(enTail, keys, 'the family rides the catalog end in the canonical order');
  for (const loc of ['zh-CN', 'es', 'pt-BR', 'hi']) {
    assert.deepEqual(Object.keys(I18N.CATALOGS[loc]).slice(-41), enTail, `${loc}: the appended family rides the same order`);
  }
  // the placeholder sets ride en exactly (the S102 discipline)
  const re = /\{(\w+)\}/g;
  for (const loc of ['zh-CN', 'es', 'pt-BR', 'hi']) {
    const bad = [];
    for (const k of keys) {
      const a = [...String(en[k]).matchAll(re)].map(m => m[1]).sort().join(',');
      const b = [...String(I18N.CATALOGS[loc][k]).matchAll(re)].map(m => m[1]).sort().join(',');
      if (a !== b) bad.push(`${k}: en{${a}} != ${loc}{${b}}`);
    }
    assert.deepEqual(bad, [], `S120-B placeholder drift (${loc})`);
  }
  // the zh house stance: no ASCII straight quotes, no curly quotes, no
  // sprint tokens (the S112-B/S114-B scan pattern - en rides the token check)
  const tokenRe = /\bS\d{1,2}[A-C]?\b/;
  const offenders = [];
  for (const k of keys) {
    if (/["“”]/.test(zh[k])) offenders.push('zh:' + k);
    if (tokenRe.test(zh[k])) offenders.push('zh-token:' + k);
    if (tokenRe.test(en[k])) offenders.push('en-token:' + k);
  }
  assert.deepEqual(offenders, [], 'S120-B zh/en strings must carry no straight/curly quotes / sprint tokens');
  // the coverage bar stands with the new family (3823 -> 3864)
  const rep = I18N.coverageReport();
  assert.ok(rep.total >= 3864, `the catalog stands at ${rep.total} keys (the S120-B family included)`);
  assert.equal(rep.pct, 100);
});

test('S120-B: the .ob-* CSS block is namespaced at EOF (collision census + no new motion)', () => {
  const css = read('renderer/css/style.css');
  const start = css.indexOf('/* ---------- Sprint 120B');
  assert.ok(start > 0, 'the S120B CSS block must be appended');
  // the collision census (the S47+ convention): .ob-* censused ZERO
  assert.ok(!css.slice(0, start).includes('.ob-'), 'the .ob-* namespace must be zero across the renderer before this block');
  const stripped = css.slice(start).replace(/\/\*[\s\S]*?\*\//g, ''); // comments out (the S81-B pattern)
  assert.match(stripped, /\.ob-panel \{/);
  assert.match(stripped, /\.ob-chip \{/);
  assert.match(stripped, /\.ob-next \{/);
  assert.match(stripped, /\.ob-target \{/);
  // token-only: no hardcoded hex (the house CSS stance - ZERO new colors;
  // the ink pairs are the S115-audited tokens: ok-on-mint-100 +
  // muted-on-white chips + soft-on-blush-100 progress)
  const hardcoded = [];
  for (const m of stripped.matchAll(/(?:color|background|border-color):\s*([^;]+);/g)) {
    if (m[1].includes('#')) hardcoded.push(m[1].trim());
  }
  assert.deepEqual(hardcoded, [], 'S120-B color declarations must ride tokens');
  // no new motion (the reduced-motion roster is unchanged)
  assert.ok(!/\btransition\b/.test(stripped), 'the S120-B block adds no transitions');
  assert.ok(!/\banimation\b/.test(stripped), 'the S120-B block adds no animations');
  assert.ok(!/@keyframes/.test(stripped), 'the S120-B block adds no keyframes');
});

test('S120-B: the README feature stack leads with the onboarding bullet', () => {
  // the bullet rides on top of the feature stack (the newest-on-top rule)
  const readme = fs.readFileSync(nodePath.join(ROOT, 'README.md'), 'utf8');
  const idx = readme.indexOf('- **✨ First-run checklist (S120-B)**');
  assert.ok(idx > 0, 'the README must carry the S120-B feature bullet');
  const galIdx = readme.indexOf('- **🎁 Sample gallery (S119-B)**');
  assert.ok(galIdx > 0 && idx < galIdx, 'the newest bullet rides on top of the feature stack');
});

// =====================================================================
// Sprint 121 (task-182) - Stability Hardening I: the house-wide
// delete-focus hand-back class (the S99/S115 ledger: ONE shared pattern -
// capture the focused control's data-fb identity BEFORE the removal write,
// re-find + refocus AFTER the synchronous re-render - the S112-B status
// hand-back generalized, the S99 data-scr-key row precedent) + the #rv-
// playhead live-region FINAL stance (the S115 deferred call) + the pt-BR
// tu-form drift fixes (the S115 round-11 value-pass precedent: VALUES only,
// never keys). Pure tail appends, every test two-arg (the four-arg VACUOUS
// trap). No golden pin was edited; no hash re-baseline (the en/zh catalogs
// did not move - the S102 anti-regression hashes stand in i18n.test.mjs).
// =====================================================================

test('S121: the delete-focus hand-back rides ONE shared pattern (the S112-B status hand-back generalized)', () => {
  // the section marker exists once + rides above the S120B section (newest on top)
  const s121Marker = '---------- Sprint 121 (task-182)';
  assert.equal(appJs.split(s121Marker).length - 1, 1, 'the S121 section marker must occur exactly once');
  const s121Start = appJs.indexOf(s121Marker);
  const s120Start = appJs.indexOf('// ---------- Sprint 120B');
  assert.ok(s121Start > 0 && s120Start > s121Start, 'the S121 section must exist and ride ABOVE the S120B section');
  // the census discipline: the section slice carries ZERO setClipProp /
  // pushHistory / native-dialog call sites (comments stripped - the S81-B pattern)
  const code = appJs.slice(s121Start, s120Start).replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
  assert.equal((code.match(/setClipProp\(/g) || []).length, 0, 'the S121 section carries ZERO setClipProp');
  assert.equal((code.match(/pushHistory\(/g) || []).length, 0, 'the S121 section carries ZERO pushHistory');
  assert.equal((code.match(/\bconfirm\s*\(/g) || []).length, 0, 'the S121 section carries ZERO native confirm');
  assert.equal((code.match(/\bprompt\s*\(/g) || []).length, 0, 'the S121 section carries ZERO native prompt');
  assert.equal((code.match(/\balert\s*\(/g) || []).length, 0, 'the S121 section carries ZERO native alert');
  // the shared pattern's parts exist exactly once (the class is fixed ONCE -
  // no site re-implements the capture/hand-back logic)
  assert.equal(appJs.split('function fbPeers(scope, key) {').length - 1, 1, 'fbPeers exists once');
  assert.equal(appJs.split('function fbAnchor(scope, key) {').length - 1, 1, 'fbAnchor exists once');
  assert.equal(appJs.split('function fbCapture(scope, key, anchorEl) {').length - 1, 1, 'fbCapture exists once');
  assert.equal(appJs.split('function fbHandback(scope, cap, rekey) {').length - 1, 1, 'fbHandback exists once');
  assert.equal(appJs.split('function focusHandback(scope, key, writeFn, anchorEl, rekey) {').length - 1, 1, 'focusHandback exists once');
  // the pattern's stance lines: the capture reads the active element BEFORE
  // the write (the S112-B stance), the hand-back re-finds by data-fb and
  // focuses with preventScroll inside the never-block stance (the S99 idiom)
  assert.match(appJs, /else if \(active && scope\.contains\(active\)\) ctrl = active\.closest\('\[data-fb\]'\);/,
    'the capture anchors on the focused control inside the scope (before the write)');
  assert.match(appJs, /const again = peers\.find\(\(el\) => el\.getAttribute\('data-fb'\) === \(rekey \|\| cap\.key\)\)/,
    'the hand-back re-finds the same data-fb control (rename: exact; delete: rekey or adjacent)');
  assert.match(appJs, /if \(again && typeof again\.focus === 'function'\) again\.focus\(\{ preventScroll: true \}\);/,
    'the hand-back focuses with preventScroll (the S99/S112-B idiom)');
  assert.match(appJs, /if \(out !== false\) fbHandback\(scope, cap, rekey\);/,
    'a refused write (false) never moves focus');
});

test('S121: every enumerated library surface carries the data-fb stamp (the 14-site census)', () => {
  // the census: review ✕ + macro delete/rename + EVERY library surface
  // (the audit's class) - each enumerated delete/rename control carries the
  // stable focus key stamped at its row builder
  const kinds = ['rv-del', 'macro-del', 'macro-ren', 'tpl-del', 'chain-del', 'chain-ren',
    'script-del', 'script-ren', 'sa-del', 'tp-del', 'tt-del', 'lut-del', 'gg-del', 'lk-del'];
  for (const kind of kinds) {
    assert.ok(
      new RegExp("setAttribute\\('data-fb', '" + kind.replace(/-/g, '\\-') + "\\|'").test(appJs),
      `the ${kind} control must carry the data-fb focus key`);
  }
  // the sync family rides focusHandback; the async-persist family brackets
  // fbCapture/fbHandback around its settle - both ride the SAME helper parts
  assert.match(appJs, /focusHandback\(\$\('macro-list'\), 'macro-del\|' \+ id,/, 'the macro delete rides the shared wrapper');
  assert.match(appJs, /focusHandback\(\$\('chain-list'\), 'chain-del\|' \+ name,/, 'the chain delete rides the shared wrapper');
  assert.match(appJs, /focusHandback\(\$\('scr-list'\), 'script-del\|' \+ name,/, 'the script delete rides the shared wrapper');
  assert.match(appJs, /focusHandback\(\$\('template-list'\), 'tpl-del\|' \+ id,/, 'the template delete rides the shared wrapper');
  assert.match(appJs, /focusHandback\(\$\('sa-albums'\), 'sa-del\|' \+ id,/, 'the smart-album delete rides the shared wrapper');
  assert.match(appJs, /const cap = fbCapture\(\$\('tp-list'\), 'tp-del\|' \+ r\.item\.id\);/, 'the tp async bracket captures before the persist');
  assert.match(appJs, /fbHandback\(\$\('tp-list'\), cap\);/, 'the tp async bracket hands back after the rebuild');
  assert.match(appJs, /const cap = fbCapture\(\$\('gg-recipe-list'\), 'gg-del\|' \+ r\.id\);/, 'the gg async bracket captures before the persist');
  assert.match(appJs, /fbHandback\(\$\('gg-recipe-list'\), cap\);/, 'the gg async bracket hands back after the rebuild');
  // the rename anchors: the dialog's confirm holds focus during the write,
  // so the row's ✎ button anchors the capture (macro exact; chain/script rekey)
  assert.match(appJs, /fbAnchor\(\$\('macro-list'\), 'macro-ren\|' \+ id\)/, 'the macro rename anchors on the row ✎');
  assert.match(appJs, /fbAnchor\(\$\('chain-list'\), 'chain-ren\|' \+ oldName\), 'chain-ren\|' \+ clean/, 'the chain rename anchors + rekeys');
  assert.match(appJs, /fbAnchor\(\$\('scr-list'\), 'script-ren\|' \+ oldName\), 'script-ren\|' \+ clean/, 'the script rename anchors + rekeys');
  // the census documents the non-library sites (the in-editor/in-flight
  // surfaces ride the S19-B fallback - the S115 audit's documented stance)
  assert.match(appJs, /ENUMERATED, NOT LIBRARY ROWS/, 'the census comment enumerates the non-library sites');
});

test('S121: representative sites — the review ✕ + the macro delete/rename + the async tp bracket', () => {
  // site 1: the review-row ✕ (the S115 deferral, now fixed)
  assert.match(appJs, /del\.setAttribute\('data-fb', 'rv-del\|' \+ c\.id\);/, 'the review ✕ carries the focus key');
  assert.match(appJs, /focusHandback\(\$\('rv-list'\), 'rv-del\|' \+ c\.id, \(\) => \{/, 'the review ✕ delete rides the shared wrapper');
  // site 2: the macro delete + rename (the audit's named functions)
  assert.match(appJs, /actions\.lastElementChild\.setAttribute\('data-fb', 'macro-del\|' \+ entry\.id\);/, 'the macro 🗑 carries the focus key');
  assert.match(appJs, /actions\.lastElementChild\.setAttribute\('data-fb', 'macro-ren\|' \+ entry\.id\);/, 'the macro ✎ carries the focus key');
  assert.match(appJs, /focusHandback\(\$\('macro-list'\), 'macro-ren\|' \+ id, \(\) => \{/, 'the macro rename rides the shared wrapper');
  // the golden pins stand: the macro 🗑 line keeps its deleteMacroEntry shape
  // (the S54-B pin) and the dialog confirm shapes are byte-identical
  assert.match(appJs, /deleteMacroEntry\(entry\.id\)/, 'the S54-B macro delete pin shape stands');
  assert.match(appJs, /if \(d\.mode === 'macro'\) \{[\s\S]*?renameMacroEntry\(d\.targetId, next\.slice\(0, MACRO_NAME_MAX_UI\)\);/,
    'the macro dialog confirm shape stands');
  // site 3: the async family (tp) - the persist settle brackets the pattern
  assert.match(appJs, /function tpDeleteRow\(r\) \{\s*\n\s*if \(r\.kind !== 'custom'\) return; \/\/ built-ins are frozen engine data/,
    'the tpDeleteRow golden shape stands (the first two lines byte-identical)');
});

test('S121: the #rv-playhead live-region call — the FINAL documented stance (silent label; pill + toasts announce)', () => {
  // the S115 deferred call, made + documented + pinned (the S121 spec accepts
  // either disposition; this is the documented-stance one, with evidence):
  // (1) the label tag stays SILENT in index.html - no aria-live (the house
  //     index.html stance: high-frequency repaint surfaces stay silent, the
  //     S83 "the 60 Hz karaoke warning deliberately stays silent" precedent)
  const tag = /<div id="rv-playhead"[^>]*>/.exec(html);
  assert.ok(tag, '#rv-playhead must exist in index.html');
  assert.ok(!tag[0].includes('aria-live'), '#rv-playhead must NOT carry aria-live (the repaints-on-every-re-render noise risk)');
  // (2) the app.js stance comments record the decision at BOTH label-write
  //     sites (the render path + the jump path)
  assert.match(appJs, /S121 LIVE-REGION STANCE \(the S115 deferred call, FINAL\)/, 'the render-path stance comment records the call');
  assert.match(appJs, /S121: the jump path announces NOTHING here/, 'the jump-path stance comment records the call');
  // (3) the evidence the SR path stays covered: the progress pill rides
  //     role=status (the S115 pin re-asserted) + the walk feedback rides the
  //     toast announcer (the restart toast rides rvWalkStep)
  assert.match(html, /id="rvw-progress"[^>]*role="status"/, 'the progress pill still rides role=status (the SR path)');
  assert.match(html, /id="toast-wrap" role="status" aria-live="polite"/, 'the toast announcer stands (the walk feedback rides it)');
  assert.match(appJs, /toast\(t\('review\.walk\.restart'\), 'info', 2600\)/, 'the walkthrough restart still announces via the toast');
});

test('S121: the pt-BR tu-form drift fixes are value-level (the S115 round-11 precedent)', () => {
  const pt = I18N.CATALOGS['pt-BR'];
  const en = I18N.CATALOGS.en;
  // the documented S121 ticket: the disk family's tu-form "Seleciona" mixed
  // with the você "marque/avalie/remova" in ONE string (the S115 audit's
  // out-of-scope drift note) - now the whole string rides the você imperative
  assert.ok(pt['disk.selectorphans.title'].startsWith('Selecione '),
    'pt-BR: disk.selectorphans.title rides the você imperative (the S121 ticket)');
  // the sweep found the same documented class in the queue-restore family
  // (the S115 verb precedent: "Coloca um chip" -> "Coloque um chip", pinned
  // at the S115 block; the house "Remova" precedent rides queue.cycle.fix)
  assert.ok(pt['queue.restore.requeue.title'].startsWith('Coloque '),
    'pt-BR: queue.restore.requeue.title rides the você imperative (the S115 verb precedent)');
  assert.ok(pt['queue.restore.discard.title'].startsWith('Remova '),
    'pt-BR: queue.restore.discard.title rides the você imperative (the house Remova precedent)');
  // the es/hi sweeps found NO drift of the class (es rides tú consistently -
  // the glossary; hi rides the formal imperative register) - the en value of
  // the fixed family is UNTOUCHED (values only, never keys; the en/zh
  // anti-regression hashes stand in i18n.test.mjs)
  assert.ok(en['disk.selectorphans.title'].startsWith('Select every orphaned'),
    'en: disk.selectorphans.title is untouched');
  assert.equal(Object.keys(pt).length, 3864, 'pt-BR: the key count is unchanged (value-only pass)');
  assert.equal(Object.keys(en).length, 3864, 'en: the key count is unchanged');
});

