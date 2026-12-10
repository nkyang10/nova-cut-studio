// tests/archivebundle.test.mjs - Sprint 111 archive-bundle suite (hermetic).
//
// Decision (per the sprint lead + the tests/proxy.test.mjs precedent): NO
// real-bsdtar round-trip test here. main.js is CommonJS + Electron-bound
// (app.getPath, ipcMain) and not importable from node --test, and the scope
// allows no new source files to extract the staging logic into. The archive
// handlers mirror battle-tested patterns already in main.js (the M-22
// isInsideDir confinement like media:thumb, the <out>.part + rename atomic
// finalize like export:start/media:proxy, the userData temp staging like
// export:prepareTexts), so this suite pins the parts that ARE pure and
// testable:
//  - the archivebundle.js engine: manifest shape/determinism/field order,
//    plan math (referenced vs orphan counts, totals, asset opts, size
//    precedence), validation-report edges (missing/extra/size mismatch,
//    newer-appVersion warn, relink hints), hardened parse refusals,
//    purity/deep-freeze;
//  - the CJS mirror inside main.js, pinned BEHAVIOURALLY: the marked mirror
//    block is extracted from main.js source, executed, and compared against
//    the ESM engine on live vectors (same policy as tests/proxy.test.mjs,
//    stronger - byte-identical manifest JSON pins the field order across the
//    CJS/ESM boundary);
//  - the handler CONTRACT strings (confinement, atomicity, bsdtar shape,
//    archives dir, error shape) + the preload surface.
// The real create -> list -> extract round-trip is exercised by the lead at
// integration time (ROADMAP S111 acceptance).
//
// node:test trap honored throughout: test(name, fn) is TWO arguments - a
// four-arg test(name, opts, opts2, fn) would PASS VACUOUSLY. Every test
// below is strictly two-arg.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import nodePath from 'node:path';
import { ROOT, core, media, clip, track, project } from './helpers.mjs';

const A = await core('archivebundle');

const CREATED_AT = '2026-12-10T08:00:00.000Z';
const APP_VERSION = '2.11.0';

// ---------- fixtures ----------

const mkMedia = () => [
  media('m1', 'clip-one.mp4', 'video', 10),
  media('m2', 'clip-two.mp4', 'video', 10),
  media('m3', 'orphan.jpg', 'image', 5),
  media('m4', 'music.mp3', 'audio', 100)
];
// m1 + m2 via timeline clips, m4 via the brand watermark, m3 = orphan.
const mkProject = () => project(
  [
    track('t1', 'video', [clip('c1', 'm1', 0, 5)]),
    track('t2', 'audio', [clip('c2', 'm2', 0, 5)])
  ],
  mkMedia(),
  { brand: { on: true, mediaId: 'm4', corner: 'br', margin: 48, scale: 0.16, opacity: 0.9 } }
);
const DISK_ROWS = {
  rows: [
    { mediaId: 'm1', name: 'clip-one.mp4', sizeBytes: 111, usedByClips: true, clipCount: 1 },
    { mediaId: 'm2', name: 'clip-two.mp4', sizeBytes: null, usedByClips: true, clipCount: 1 },
    { mediaId: 'm4', name: 'music.mp3', sizeBytes: 444, usedByClips: false, clipCount: 0 }
  ],
  totalBytes: 555, orphanBytes: 444, missingBytes: 1
};
const OPTS = { projectPath: 'C:/proj/myshow.ncproj', projectBytes: 2048 };

const isAscii = (s) => !/[^\x20-\x7e]/.test(s);
const deepSnapshot = (v) => JSON.parse(JSON.stringify(v));

// ---------- constants + source purity ----------

test('format constants and asset kinds are pinned', () => {
  assert.equal(A.ARCHIVE_FORMAT, 'novacut-archive');
  assert.equal(A.ARCHIVE_VERSION, 1);
  assert.deepEqual(A.ASSET_KINDS, ['cards', 'thumbs', 'proxies']);
  assert.equal(A.ARCHIVE_LIMITS.media, 5000, 'media cap mirrors validate.js LIMITS.media');
  assert.equal(A.ARCHIVE_LIMITS.warnings, 100, 'warning cap mirrors the house MAX_WARNINGS');
});

test('the engine source is pure: no DOM, no node:, no clock reads', () => {
  const src = fs.readFileSync(nodePath.join(ROOT, 'renderer', 'js', 'archivebundle.js'), 'utf8');
  // comments are stripped first (prose may legitimately name DOM/window);
  // the pin is about CODE. (//... up to, not including, the newline - CRLF-safe.)
  const code = src.replace(/\/\/[^\n]*/g, '');
  assert.ok(!/\brequire\s*\(/.test(code), 'no CommonJS require');
  assert.ok(!/from\s+'node:/.test(code), 'no node: imports');
  assert.ok(!/\bdocument\b|\bwindow\b/.test(code), 'no DOM references');
  // the engine NEVER reads clocks (createdAt is caller-supplied):
  assert.ok(!/Date\.now|new\s+Date|performance\.now/.test(code), 'no clock reads');
});

// ---------- planArchiveBundle: reference math ----------

test('plan includes referenced media only; orphans excluded with the count', () => {
  const { plan, excludedOrphans, warnings } = A.planArchiveBundle({
    project: mkProject(), mediaList: mkMedia(), diskRows: DISK_ROWS, opts: OPTS
  });
  assert.equal(excludedOrphans, 1, 'm3 (orphan.jpg) is the only unreferenced media');
  const ids = plan.mediaEntries.map((e) => e.id);
  assert.deepEqual(ids, ['m1', 'm2', 'm4'], 'clip refs + brand ref ride; mediaList order preserved');
  assert.ok(warnings.some((w) => w.includes('orphan') && w.includes('excluded')), 'the exclusion is reported');
});

test('includeOrphans pulls every media in and zeroes the exclusion count', () => {
  const { plan, excludedOrphans, warnings } = A.planArchiveBundle({
    project: mkProject(), mediaList: mkMedia(), diskRows: DISK_ROWS, opts: { ...OPTS, includeOrphans: true }
  });
  assert.equal(excludedOrphans, 0);
  assert.deepEqual(plan.mediaEntries.map((e) => e.id), ['m1', 'm2', 'm3', 'm4']);
  assert.ok(warnings.some((w) => w.includes('included per opts.includeOrphans')));
});

test('chroma-image backgrounds count as media references', () => {
  const proj = project(
    [track('t1', 'video', [clip('c1', 'm1', 0, 5, { chroma: { on: true, bg: { type: 'image', mediaId: 'm4' } } })])],
    mkMedia()
  );
  const { plan } = A.planArchiveBundle({ project: proj, mediaList: mkMedia(), opts: OPTS });
  assert.deepEqual(plan.mediaEntries.map((e) => e.id), ['m1', 'm4'], 'clip media + chroma bg media ride');
});

// ---------- planArchiveBundle: size precedence ----------

test('sizes: diskRows byId beats byName beats row bytes; unknown is 0 + warned', () => {
  const mediaList = [
    media('m1', 'clip-one.mp4', 'video', 10, { bytes: 999 }), // row bytes lose to diskRows
    media('m2', 'clip-two.mp4', 'video', 10),                  // byId 222 beats byName 333
    media('m3', 'row-bytes.mp4', 'video', 10, { bytes: 777 })  // no disk row -> row bytes
  ];
  const proj = project(
    [track('t1', 'video', [clip('c1', 'm1', 0, 5), clip('c2', 'm2', 0, 5), clip('c3', 'm3', 0, 5)])],
    mediaList
  );
  const diskRows = {
    rows: [
      { mediaId: 'm1', name: 'clip-one.mp4', sizeBytes: 111 },
      { mediaId: 'm2', sizeBytes: 222 },
      { name: 'clip-two.mp4', sizeBytes: 333 }
    ]
  };
  const { plan, warnings } = A.planArchiveBundle({ project: proj, mediaList, diskRows, opts: OPTS });
  const byId = Object.fromEntries(plan.mediaEntries.map((e) => [e.id, e]));
  assert.equal(byId.m1.bytes, 111, 'diskRows byId wins over the row bytes');
  assert.equal(byId.m2.bytes, 222, 'byId exact match wins over byName');
  assert.equal(byId.m3.bytes, 777, 'row bytes ride when diskRows has nothing');
  assert.ok(warnings.every((w) => !w.includes('unknown')), 'no unknown-size warning here');
});

test('sizes: the diskReportRows null marker falls through to unknown (0) + totals exclude it', () => {
  const { plan, warnings } = A.planArchiveBundle({
    project: mkProject(), mediaList: mkMedia(), diskRows: DISK_ROWS, opts: OPTS
  });
  const byId = Object.fromEntries(plan.mediaEntries.map((e) => [e.id, e]));
  assert.equal(byId.m2.bytes, 0, 'the null sizeBytes marker is the missing-file signal');
  assert.ok(warnings.some((w) => w.includes('unknown')), 'the unknown size is reported');
  // totals: project 2048 + m1 111 + m4 444 + m2 0 (unknown contributes nothing)
  assert.equal(plan.totals.bytes, 2048 + 111 + 444);
  assert.equal(plan.totals.fileCount, 1 + 3, 'project + 3 media, no assets');
});

test('diskRows accepts the rows report, the raw files payload and a bare array', () => {
  const base = { project: mkProject(), mediaList: mkMedia(), opts: OPTS };
  const fromRows = A.planArchiveBundle({ ...base, diskRows: DISK_ROWS });
  const fromFiles = A.planArchiveBundle({
    ...base,
    diskRows: { files: [
      { name: 'clip-one.mp4', path: 'C:/m/clip-one.mp4', sizeBytes: 111 },
      { name: 'music.mp3', path: 'C:/m/music.mp3', sizeBytes: 444 }
    ] }
  });
  const fromArray = A.planArchiveBundle({ ...base, diskRows: DISK_ROWS.rows });
  const bytesOf = (r) => Object.fromEntries(r.plan.mediaEntries.map((e) => [e.id, e.bytes]));
  assert.deepEqual(bytesOf(fromRows), bytesOf(fromFiles));
  assert.deepEqual(bytesOf(fromRows), bytesOf(fromArray));
});

// ---------- planArchiveBundle: assets ----------

test('assets ride only when opts.assets requests them (fixed kind order, staged paths)', () => {
  const none = A.planArchiveBundle({ project: mkProject(), mediaList: mkMedia(), diskRows: DISK_ROWS, opts: OPTS });
  assert.deepEqual(none.plan.assetEntries, []);

  const withAssets = A.planArchiveBundle({
    project: mkProject(), mediaList: mkMedia(), diskRows: DISK_ROWS,
    opts: {
      ...OPTS,
      assets: {
        proxies: [{ name: 'proxy-1.mp4', path: 'C:/ud/proxies/abc.mp4', bytes: 900 }],
        cards: [{ name: 'card-1.png', path: 'C:/ud/cards/card-1.png', bytes: 50 }],
        thumbs: [{ name: 'thumb-1.jpg', path: 'C:/ud/thumbs/thumb-1.jpg' }]
      }
    }
  });
  // kind order is the FIXED ASSET_KINDS order, not the input object order:
  assert.deepEqual(withAssets.plan.assetEntries.map((e) => e.kind), ['cards', 'thumbs', 'proxies']);
  assert.equal(withAssets.plan.assetEntries[0].file, 'assets/cards/card-1.png');
  assert.equal(withAssets.plan.assetEntries[1].file, 'assets/thumbs/thumb-1.jpg');
  assert.equal(withAssets.plan.assetEntries[2].file, 'assets/proxies/proxy-1.mp4');
  assert.equal(withAssets.plan.assetEntries[1].bytes, 0, 'missing bytes ride as unknown 0');
  assert.equal(withAssets.plan.totals.fileCount, 1 + 3 + 3);
  assert.equal(withAssets.plan.totals.bytes, 2048 + 111 + 444 + 50 + 0 + 900);
});

test('asset junk degrades with warnings (missing path dropped, non-object dropped)', () => {
  const { plan, warnings } = A.planArchiveBundle({
    project: mkProject(), mediaList: mkMedia(),
    opts: { ...OPTS, assets: { cards: [null, { name: 'x.png' }, { name: 'y.png', path: 'C:/ud/cards/y.png' }], thumbs: 'junk' } }
  });
  assert.deepEqual(plan.assetEntries.map((e) => e.name), ['y.png']);
  assert.ok(warnings.some((w) => w.includes('missing path')));
  assert.ok(warnings.some((w) => w.includes('thumbs') && w.includes('not an array')));
});

// ---------- planArchiveBundle: staged names (ASCII confinement) ----------

test('staged media names are pure ASCII even for unicode source names', () => {
  const mediaList = [media('m1', 'clip-\u00fc\u00ef\u00e7\u00f8d\u00e9-\ud83c\udfac.mp4', 'video', 10)];
  const proj = project([track('t1', 'video', [clip('c1', 'm1', 0, 5)])], mediaList);
  const { plan } = A.planArchiveBundle({ project: proj, mediaList, opts: OPTS });
  const file = plan.mediaEntries[0].file;
  assert.ok(isAscii(file), `staged name must be ASCII for the host bsdtar: ${file}`);
  assert.ok(file.startsWith('media/'));
  // the ORIGINAL name survives in the manifest payload (the bundle's map):
  const manifest = A.buildArchiveManifest({ plan, createdAt: CREATED_AT, appVersion: APP_VERSION });
  assert.equal(manifest.media[0].name, 'clip-\u00fc\u00ef\u00e7\u00f8d\u00e9-\ud83c\udfac.mp4');
  assert.ok(!isAscii(manifest.media[0].file) === false, 'the staged file key stays ASCII');
});

test('staged names dedupe case-insensitively (Windows paths are case-insensitive)', () => {
  const mediaList = [
    media('a', 'a b.mp4', 'video', 10),   // sanitizes to 'a_b.mp4'
    media('b', 'a_b.mp4', 'video', 10),   // collides with 'a'
    media('c', 'A_B.MP4', 'video', 10)    // collides case-insensitively
  ];
  const proj = project(
    [track('t1', 'video', [clip('c1', 'a', 0, 5), clip('c2', 'b', 0, 5), clip('c3', 'c', 0, 5)])],
    mediaList
  );
  const { plan } = A.planArchiveBundle({ project: proj, mediaList, opts: OPTS });
  const files = plan.mediaEntries.map((e) => e.file);
  assert.equal(new Set(files).size, 3, 'every staged name must be unique');
  assert.ok(files.every(isAscii));
  // the -2 suffix lands BEFORE the extension (the prepareTexts precedent):
  assert.ok(files.some((f) => /-2\.[Mm][Pp]4$/.test(f)), `extension survives the dedupe: ${files.join(', ')}`);
});

// ---------- planArchiveBundle: junk tolerance + purity ----------

test('junk project/mediaList degrade to warnings, never throw', () => {
  const junk = A.planArchiveBundle({ project: null, mediaList: mkMedia(), opts: OPTS });
  assert.ok(junk.warnings.some((w) => w.includes('project')));
  assert.equal(junk.excludedOrphans, 4, 'without a project every media is an orphan');
  assert.deepEqual(junk.plan.mediaEntries, []);

  const noList = A.planArchiveBundle({ project: mkProject(), mediaList: 'junk', opts: OPTS });
  assert.ok(noList.warnings.some((w) => w.includes('mediaList')));
  assert.deepEqual(noList.plan.mediaEntries, []);

  const badRows = A.planArchiveBundle({
    project: mkProject(),
    mediaList: [null, 42, { name: 'no-id.mp4', kind: 'video' }, mkMedia()[0]],
    opts: OPTS
  });
  assert.deepEqual(badRows.plan.mediaEntries.map((e) => e.id), ['m1']);
  assert.ok(badRows.warnings.length >= 2);
});

test('missing opts.projectPath warns and falls back to the house base name', () => {
  const { plan, warnings } = A.planArchiveBundle({ project: mkProject(), mediaList: mkMedia() });
  assert.equal(plan.projectEntry.file, 'project.ncproj');
  assert.ok(warnings.some((w) => w.includes('opts.projectPath')));
  assert.equal(plan.projectEntry.name, 'test', 'the project name rides from the document');
});

test('plan is deterministic, deep-frozen and never mutates its inputs', () => {
  const args = { project: mkProject(), mediaList: mkMedia(), diskRows: DISK_ROWS, opts: OPTS };
  const before = deepSnapshot(args);
  const a = A.planArchiveBundle(args);
  const b = A.planArchiveBundle(args);
  assert.equal(JSON.stringify(a), JSON.stringify(b), 'same input -> byte-identical plan');
  assert.deepEqual(args, before, 'inputs are never mutated');
  assert.ok(Object.isFrozen(a) && Object.isFrozen(a.plan) && Object.isFrozen(a.plan.mediaEntries));
  assert.ok(Object.isFrozen(a.plan.mediaEntries[0]) && Object.isFrozen(a.plan.totals));
  assert.ok(Object.isFrozen(a.warnings));
  assert.throws(() => { a.plan.totals.fileCount = 99; }, TypeError, 'frozen outputs refuse mutation');
});

// ---------- buildArchiveManifest ----------

test('manifest shape: deterministic field order at every level', () => {
  const { plan } = A.planArchiveBundle({
    project: mkProject(), mediaList: mkMedia(), diskRows: DISK_ROWS,
    opts: { ...OPTS, assets: { cards: [{ name: 'card-1.png', path: 'C:/ud/cards/card-1.png', bytes: 50 }] } }
  });
  const manifest = A.buildArchiveManifest({ plan, createdAt: CREATED_AT, appVersion: APP_VERSION });
  assert.deepEqual(Object.keys(manifest), ['format', 'version', 'createdAt', 'project', 'media', 'assets', 'appVersion']);
  assert.deepEqual(Object.keys(manifest.project), ['name', 'file', 'bytes']);
  assert.deepEqual(Object.keys(manifest.media[0]), ['id', 'name', 'role', 'bytes', 'file'], 'no sha -> no sha key');
  assert.deepEqual(Object.keys(manifest.assets.cards[0]), ['file', 'name', 'bytes']);
  assert.equal(manifest.format, 'novacut-archive');
  assert.equal(manifest.version, 1);
  assert.equal(manifest.createdAt, CREATED_AT, 'createdAt passes through byte-identical');
  assert.equal(manifest.appVersion, APP_VERSION);
  // role rides the media KIND vocabulary (store.js addMediaInfo's 'kind'):
  assert.deepEqual(manifest.media.map((m) => m.role), ['video', 'video', 'audio']);
  // optional asset kinds stay ABSENT when empty (byte-stable manifests):
  assert.deepEqual(Object.keys(manifest.assets), ['cards']);
});

test('manifest sha passthrough lands last (optional key, spec order)', () => {
  const { plan } = A.planArchiveBundle({
    project: mkProject(),
    mediaList: [{ ...mkMedia()[0], sha: 'abc123' }],
    opts: OPTS
  });
  const manifest = A.buildArchiveManifest({ plan, createdAt: CREATED_AT, appVersion: APP_VERSION });
  assert.deepEqual(Object.keys(manifest.media[0]), ['id', 'name', 'role', 'bytes', 'file', 'sha']);
  assert.equal(manifest.media[0].sha, 'abc123');
});

test('buildArchiveManifest refuses junk inputs with null (never throws)', () => {
  const { plan } = A.planArchiveBundle({ project: mkProject(), mediaList: mkMedia(), opts: OPTS });
  assert.equal(A.buildArchiveManifest(null), null);
  assert.equal(A.buildArchiveManifest({ plan, createdAt: '', appVersion: APP_VERSION }), null);
  assert.equal(A.buildArchiveManifest({ plan, createdAt: '   ', appVersion: APP_VERSION }), null);
  assert.equal(A.buildArchiveManifest({ plan, createdAt: CREATED_AT, appVersion: 42 }), null);
  assert.equal(A.buildArchiveManifest({ plan: {}, createdAt: CREATED_AT, appVersion: APP_VERSION }), null);
});

test('manifest is deep-frozen', () => {
  const { plan } = A.planArchiveBundle({ project: mkProject(), mediaList: mkMedia(), opts: OPTS });
  const manifest = A.buildArchiveManifest({ plan, createdAt: CREATED_AT, appVersion: APP_VERSION });
  assert.ok(Object.isFrozen(manifest) && Object.isFrozen(manifest.project) && Object.isFrozen(manifest.media));
  assert.ok(Object.isFrozen(manifest.media[0]) && Object.isFrozen(manifest.assets));
  assert.throws(() => { manifest.format = 'x'; }, TypeError);
});

// ---------- validateArchiveManifest ----------

const stagedOf = (plan) => {
  const files = [plan.projectEntry.file, ...plan.mediaEntries.map((e) => e.file), ...plan.assetEntries.map((e) => e.file)];
  return files.map((file) => {
    const entry = plan.mediaEntries.find((e) => e.file === file) || plan.assetEntries.find((e) => e.file === file);
    return { file, bytes: entry ? entry.bytes : plan.projectEntry.bytes };
  });
};

test('a complete bundle validates ok with no findings', () => {
  const { plan } = A.planArchiveBundle({ project: mkProject(), mediaList: mkMedia(), diskRows: DISK_ROWS, opts: OPTS });
  const manifest = A.buildArchiveManifest({ plan, createdAt: CREATED_AT, appVersion: APP_VERSION });
  const present = [...stagedOf(plan), { file: 'manifest.json', bytes: 300 }];
  const report = A.validateArchiveManifest(manifest, { presentEntries: present, appVersion: APP_VERSION });
  assert.equal(report.ok, true);
  assert.deepEqual(report.missing, []);
  assert.deepEqual(report.extra, []);
  assert.deepEqual(report.sizeMismatch, []);
  assert.equal(report.versionWarn, false);
});

test('manifest.json is never an extra entry (the bundle descriptor)', () => {
  const { plan } = A.planArchiveBundle({ project: mkProject(), mediaList: mkMedia(), diskRows: DISK_ROWS, opts: OPTS });
  const manifest = A.buildArchiveManifest({ plan, createdAt: CREATED_AT, appVersion: APP_VERSION });
  const report = A.validateArchiveManifest(manifest, {
    presentEntries: [...stagedOf(plan), 'manifest.json'], appVersion: APP_VERSION
  });
  assert.deepEqual(report.extra, []);
  assert.equal(report.ok, true);
});

test('missing media carry the S18-B relink hint (relink.button + {name})', () => {
  const { plan } = A.planArchiveBundle({ project: mkProject(), mediaList: mkMedia(), diskRows: DISK_ROWS, opts: OPTS });
  const manifest = A.buildArchiveManifest({ plan, createdAt: CREATED_AT, appVersion: APP_VERSION });
  // drop the first media from the present tree:
  const present = stagedOf(plan).filter((e) => e.file !== plan.mediaEntries[0].file);
  const report = A.validateArchiveManifest(manifest, { presentEntries: present, appVersion: APP_VERSION });
  assert.equal(report.ok, false, 'missing media fails the restore');
  assert.equal(report.missing.length, 1);
  const row = report.missing[0];
  assert.equal(row.kind, 'media');
  assert.equal(row.id, 'm1');
  assert.equal(row.name, 'clip-one.mp4');
  assert.equal(row.relinkKey, 'relink.button', 'the S18-B relink button key');
  assert.deepEqual(row.relinkParams, { name: 'clip-one.mp4' }, 'the relink.title {name} param shape');
  assert.equal(report.versionWarn, false);
});

test('extra entries warn but never fail the restore (additive stance)', () => {
  const { plan } = A.planArchiveBundle({ project: mkProject(), mediaList: mkMedia(), diskRows: DISK_ROWS, opts: OPTS });
  const manifest = A.buildArchiveManifest({ plan, createdAt: CREATED_AT, appVersion: APP_VERSION });
  const report = A.validateArchiveManifest(manifest, {
    presentEntries: [...stagedOf(plan), { file: 'stray-note.txt', bytes: 10 }], appVersion: APP_VERSION
  });
  assert.equal(report.ok, true);
  assert.deepEqual(report.extra, [{ file: 'stray-note.txt' }]);
  assert.ok(report.warnings.some((w) => w.includes('unexpected')));
});

test('size mismatches fail the report; a 0 ("unknown") manifest size never flags', () => {
  const { plan } = A.planArchiveBundle({ project: mkProject(), mediaList: mkMedia(), diskRows: DISK_ROWS, opts: OPTS });
  const manifest = A.buildArchiveManifest({ plan, createdAt: CREATED_AT, appVersion: APP_VERSION });
  const present = stagedOf(plan).map((e) => (e.file === plan.mediaEntries[0].file ? { file: e.file, bytes: e.bytes + 1 } : e));
  const report = A.validateArchiveManifest(manifest, { presentEntries: present, appVersion: APP_VERSION });
  assert.equal(report.ok, false);
  assert.equal(report.sizeMismatch.length, 1);
  assert.equal(report.sizeMismatch[0].manifestBytes, 111);
  assert.equal(report.sizeMismatch[0].presentBytes, 112);
  // m2 has unknown size (0): even a wildly different present size must not flag:
  const present2 = stagedOf(plan).map((e) => (e.file === plan.mediaEntries[1].file ? { file: e.file, bytes: 999999 } : e));
  const report2 = A.validateArchiveManifest(manifest, { presentEntries: present2, appVersion: APP_VERSION });
  assert.equal(report2.ok, true);
  assert.deepEqual(report2.sizeMismatch, []);
});

test('a NEWER appVersion is a warn, not a fail; older/junk never warn', () => {
  const { plan } = A.planArchiveBundle({ project: mkProject(), mediaList: mkMedia(), diskRows: DISK_ROWS, opts: OPTS });
  const present = stagedOf(plan);
  const newer = A.buildArchiveManifest({ plan, createdAt: CREATED_AT, appVersion: '9.0.1' });
  const rNewer = A.validateArchiveManifest(newer, { presentEntries: present, appVersion: '2.11.0' });
  assert.equal(rNewer.versionWarn, true, 'newer appVersion warns');
  assert.equal(rNewer.ok, true, '...and does NOT fail the restore');

  const older = A.buildArchiveManifest({ plan, createdAt: CREATED_AT, appVersion: '1.0.0' });
  const rOlder = A.validateArchiveManifest(older, { presentEntries: present, appVersion: '2.11.0' });
  assert.equal(rOlder.versionWarn, false);
  assert.equal(rOlder.ok, true);

  const junk = A.buildArchiveManifest({ plan, createdAt: CREATED_AT, appVersion: APP_VERSION });
  const rJunk = A.validateArchiveManifest(junk, { presentEntries: present, appVersion: 'not-a-version' });
  assert.equal(rJunk.versionWarn, false, 'no verdict on junk, no fail');
  assert.ok(rJunk.warnings.some((w) => w.includes('appVersion')));
});

test('manifest version > 1 warns (additive evolution) instead of failing', () => {
  const { plan } = A.planArchiveBundle({ project: mkProject(), mediaList: mkMedia(), diskRows: DISK_ROWS, opts: OPTS });
  const base = A.buildArchiveManifest({ plan, createdAt: CREATED_AT, appVersion: APP_VERSION });
  const future = { ...base, version: 2 };
  const report = A.validateArchiveManifest(future, { presentEntries: stagedOf(plan), appVersion: APP_VERSION });
  assert.equal(report.versionWarn, true);
  assert.equal(report.ok, true);
});

test('junk manifests fail closed (ok:false) with warnings, never throw', () => {
  const junkNull = A.validateArchiveManifest(null, { presentEntries: [] });
  assert.equal(junkNull.ok, false);
  assert.ok(junkNull.warnings.length >= 1);
  const wrongFormat = A.validateArchiveManifest({ format: 'something-else', version: 1 }, {});
  assert.equal(wrongFormat.ok, false);
  const badVersion = A.validateArchiveManifest({ format: 'novacut-archive', version: 'junk' }, {});
  assert.equal(badVersion.ok, false);
  // presentEntries junk degrades, not crashes:
  const { plan } = A.planArchiveBundle({ project: mkProject(), mediaList: mkMedia(), opts: OPTS });
  const manifest = A.buildArchiveManifest({ plan, createdAt: CREATED_AT, appVersion: APP_VERSION });
  const r = A.validateArchiveManifest(manifest, { presentEntries: [null, 42, '', ...stagedOf(plan)], appVersion: APP_VERSION });
  assert.equal(r.ok, true);
  assert.ok(r.warnings.some((w) => w.includes('skipped')));
});

test('the validation report is deep-frozen', () => {
  const report = A.validateArchiveManifest(null, {});
  assert.ok(Object.isFrozen(report) && Object.isFrozen(report.missing) && Object.isFrozen(report.warnings));
  assert.throws(() => { report.ok = true; }, TypeError);
});

// ---------- parseArchiveManifest ----------

const validManifestText = (plan = null) => {
  const p = plan || A.planArchiveBundle({ project: mkProject(), mediaList: mkMedia(), diskRows: DISK_ROWS, opts: OPTS }).plan;
  return JSON.stringify(A.buildArchiveManifest({ plan: p, createdAt: CREATED_AT, appVersion: APP_VERSION }));
};

test('parseArchiveManifest round-trips a valid manifest', () => {
  const text = validManifestText();
  const { manifest, errors, warnings } = A.parseArchiveManifest(text);
  assert.deepEqual(errors, []);
  assert.ok(manifest, 'a clean manifest parses');
  assert.equal(manifest.format, 'novacut-archive');
  assert.equal(manifest.version, 1);
  assert.equal(manifest.createdAt, CREATED_AT);
  assert.deepEqual(Object.keys(manifest), ['format', 'version', 'createdAt', 'project', 'media', 'assets', 'appVersion']);
  assert.equal(manifest.media.length, 3);
  // the parse result is frozen too:
  assert.ok(Object.isFrozen(manifest));
});

test('parseArchiveManifest refuses forbidden keys anywhere (prototype-pollution wall)', () => {
  // inject the key as raw JSON text: JSON.parse creates it as an OWN
  // property (the setter never runs), which is exactly the attack shape
  // assertSafe must refuse.
  const pollutedText = validManifestText().replace(/^\{/, '{"__proto__":{"polluted":true},');
  const r = A.parseArchiveManifest(pollutedText);
  assert.equal(r.manifest, null);
  assert.ok(r.errors.some((e) => e.includes('__proto__')), `forbidden key refused: ${r.errors.join('; ')}`);
  // the wall holds: Object.prototype stays clean
  assert.equal({}.polluted, undefined);

  const ctor = JSON.parse(validManifestText());
  // a serializable value (a function would be OMITTED by JSON.stringify and
  // never reach the parser - the wall must refuse the key, not the value):
  ctor.media[0].constructor = 'polluted';
  const r2 = A.parseArchiveManifest(JSON.stringify(ctor));
  assert.equal(r2.manifest, null);
  assert.ok(r2.errors.some((e) => e.includes('constructor')));
});

test('parseArchiveManifest refuses bad JSON, non-strings and depth bombs', () => {
  assert.equal(A.parseArchiveManifest(null).manifest, null);
  assert.equal(A.parseArchiveManifest(42).manifest, null);
  assert.ok(A.parseArchiveManifest('{not json').errors.length >= 1);
  // depth cap: 40 levels of nesting > MAX_DEPTH (32):
  let deep = { v: 1 };
  for (let i = 0; i < 40; i++) deep = { nested: deep };
  const bomb = JSON.parse(validManifestText());
  bomb.project.deep = deep;
  const r = A.parseArchiveManifest(JSON.stringify(bomb));
  assert.equal(r.manifest, null);
  assert.ok(r.errors.some((e) => e.includes('too deep')), `depth refused: ${r.errors.join('; ')}`);
});

test('parseArchiveManifest refuses structurally broken manifests (errors -> null)', () => {
  const good = JSON.parse(validManifestText());
  const noFormat = { ...good, format: 'wrong' };
  assert.equal(A.parseArchiveManifest(JSON.stringify(noFormat)).manifest, null);
  const noCreated = { ...good }; delete noCreated.createdAt;
  assert.equal(A.parseArchiveManifest(JSON.stringify(noCreated)).manifest, null);
  const noApp = { ...good }; delete noApp.appVersion;
  assert.equal(A.parseArchiveManifest(JSON.stringify(noApp)).manifest, null);
  const noProjectFile = { ...good, project: { name: 'x', bytes: 1 } };
  assert.equal(A.parseArchiveManifest(JSON.stringify(noProjectFile)).manifest, null);
  const mediaNotArray = { ...good, media: 'junk' };
  assert.equal(A.parseArchiveManifest(JSON.stringify(mediaNotArray)).manifest, null);
});

test('parseArchiveManifest repairs field junk with warnings (additive N65 stance)', () => {
  const good = JSON.parse(validManifestText());
  // unknown top-level key: ignored with a warning, manifest survives:
  good.futureField = { whatever: true };
  // version 2: additive stance - warn, keep:
  good.version = 2;
  // junk media entries drop; junk bytes repair to 0; long names truncate:
  good.media = [good.media[0], null, { id: 'x' }, { id: 'y', file: 'media/y.mp4', bytes: -5, name: '\ud83c\udfac'.repeat(250) }];
  good.assets.unknownKind = [{ file: 'x' }];
  const { manifest, errors, warnings } = A.parseArchiveManifest(JSON.stringify(good));
  assert.deepEqual(errors, [], `field junk must not error: ${errors.join('; ')}`);
  assert.ok(manifest);
  assert.equal(manifest.version, 2, 'the newer version rides (validator warns)');
  assert.ok(warnings.some((w) => w.includes('futureField')), 'unknown keys warn');
  assert.ok(warnings.some((w) => w.includes('unknown asset kind')), 'unknown asset kinds warn');
  assert.equal(manifest.media.length, 2, 'null + id-less entries drop');
  assert.equal(manifest.media[1].bytes, 0, 'negative bytes repair to 0');
  assert.equal(Array.from(manifest.media[1].name).length, 200, 'the name cap counts CODE POINTS (emoji-safe)');
});

test('parseArchiveManifest output is deep-frozen', () => {
  const { manifest } = A.parseArchiveManifest(validManifestText());
  assert.ok(Object.isFrozen(manifest) && Object.isFrozen(manifest.media[0]));
  assert.throws(() => { manifest.version = 9; }, TypeError);
});

// ---------- main.js behavioral mirror pin (the tests/proxy.test.mjs precedent) ----------

const MAIN_SRC = fs.readFileSync(nodePath.join(ROOT, 'main.js'), 'utf8');
const PRELOAD_SRC = fs.readFileSync(nodePath.join(ROOT, 'preload.js'), 'utf8');

function extractMirrorBlock() {
  const start = MAIN_SRC.indexOf('// >>> archiveBundle mirror (renderer/js/archivebundle.js) >>>');
  const end = MAIN_SRC.indexOf('// <<< archiveBundle mirror <<<');
  assert.ok(start >= 0 && end > start, 'main.js must carry the marked archiveBundle mirror');
  return MAIN_SRC.slice(start, end);
}

test('main.js mirror of the archive functions agrees with the engine byte-for-byte', () => {
  const snippet = extractMirrorBlock();
  // The mirror block is pure (no require/fs/spawn/electron references):
  // execute it and compare against the ESM engine on live vectors. Comments
  // are stripped first (the documentation legitimately names app.js et al);
  // (//... up to, not including, the newline - CRLF-safe).
  const code = snippet.replace(/\/\/[^\n]*/g, '');
  assert.ok(!/require\s*\(/.test(code), 'mirror must stay require-free');
  assert.ok(!/\bfs\.|\bspawn\(|ipcMain|app\.|dialog|BrowserWindow/.test(code), 'mirror must stay electron/fs-free');
  const mirror = new Function(`${snippet}\nreturn { buildArchiveManifest, validateArchiveManifest };`)();

  // Vector 1: full plan (unicode name + sha + assets) -> BYTE-identical JSON
  // (pins the deterministic field order across the CJS/ESM boundary).
  const plan = A.planArchiveBundle({
    project: mkProject(),
    mediaList: [
      { ...mkMedia()[0], sha: 'deadbeef' },
      media('m2', 'clip-two.mp4', 'video', 10),
      media('m4', 'music.mp3', 'audio', 100)
    ],
    diskRows: DISK_ROWS,
    opts: { ...OPTS, assets: { cards: [{ name: 'card-\u00fc.png', path: 'C:/ud/cards/card.png', bytes: 50 }] } }
  }).plan;
  const esmManifest = A.buildArchiveManifest({ plan, createdAt: CREATED_AT, appVersion: APP_VERSION });
  const mirrorManifest = mirror.buildArchiveManifest({ plan, createdAt: CREATED_AT, appVersion: APP_VERSION });
  assert.equal(JSON.stringify(mirrorManifest), JSON.stringify(esmManifest), 'manifest field order must not drift');
  assert.deepEqual(mirrorManifest, esmManifest);

  // Vector 2: junk builder inputs degrade identically.
  assert.equal(mirror.buildArchiveManifest(null), null);
  assert.equal(mirror.buildArchiveManifest({ plan: {}, createdAt: CREATED_AT, appVersion: APP_VERSION }), null);
  assert.equal(mirror.buildArchiveManifest({ plan, createdAt: 42, appVersion: APP_VERSION }), null);

  // Vector 3: the validator on the full report matrix - deep-equal reports.
  const present = stagedOf(plan);
  const vectors = [
    [esmManifest, { presentEntries: present, appVersion: APP_VERSION }],
    [esmManifest, { presentEntries: present.filter((e) => e.file !== plan.mediaEntries[0].file), appVersion: APP_VERSION }],
    [esmManifest, { presentEntries: [...present, { file: 'stray.txt', bytes: 1 }], appVersion: APP_VERSION }],
    [esmManifest, { presentEntries: present.map((e) => (e.bytes ? { ...e, bytes: e.bytes + 7 } : e)), appVersion: '2.11.0' }],
    [esmManifest, { presentEntries: present, appVersion: '99.0.0' }],
    [null, { presentEntries: present, appVersion: APP_VERSION }],
    [{ format: 'wrong', version: 1 }, { presentEntries: [], appVersion: APP_VERSION }],
    [esmManifest, { presentEntries: 'junk', appVersion: APP_VERSION }]
  ];
  for (const [manifest, opts] of vectors) {
    assert.deepEqual(mirror.validateArchiveManifest(manifest, opts), A.validateArchiveManifest(manifest, opts),
      `validator drift for ${JSON.stringify(opts).slice(0, 80)}`);
  }
});

test('main.js archive handlers carry the documented contract', () => {
  // the three channels exist:
  assert.ok(MAIN_SRC.includes("handle('archive:create'"), 'main.js must handle archive:create');
  assert.ok(MAIN_SRC.includes("handle('archive:list'"), 'main.js must handle archive:list');
  assert.ok(MAIN_SRC.includes("handle('archive:extract'"), 'main.js must handle archive:extract');
  // M-22 confinement: assets are isInsideDir-checked against userData; the
  // staging destinations get the same rule; outPath/destDir get allowed-root
  // confinement:
  assert.ok(MAIN_SRC.includes('isInsideDir(userData, aResolved)'), 'asset userData confinement');
  assert.ok(MAIN_SRC.includes('asset path must be absolute and inside userData (M-22)'), 'asset confinement error shape');
  assert.ok(MAIN_SRC.includes('escapes the staging dir'), 'staging-dir confinement');
  assert.ok(MAIN_SRC.includes('escapes the allowed root'), 'outPath/destDir allowed-root confinement');
  // atomic finalize (the S8-A .part + rename pattern) + cross-volume fallback:
  assert.ok(MAIN_SRC.includes("outResolved + '.part'"), 'atomic .part write');
  assert.ok(MAIN_SRC.includes('renameSync(partPath, outResolved)'), 'atomic rename finalize');
  assert.ok(MAIN_SRC.includes("e.code === 'EXDEV'"), 'cross-volume fallback documented');
  // bsdtar invocation shape (proven on this host): create via cwd + relative
  // out name OUTSIDE the traversed tree; extract via a unique ASCII copy name:
  assert.ok(MAIN_SRC.includes("['-a', '-cf', '../bundle.zip', '.']"), 'create command shape');
  assert.ok(MAIN_SRC.includes("['-xf', copyName]"), 'extract command shape');
  assert.ok(MAIN_SRC.includes("spawn('tar', args, { cwd: dir, windowsHide: true"), 'tar spawn shape');
  // the archives dir + the default extraction root:
  assert.ok(MAIN_SRC.includes("'archives'"), 'userData/archives dir');
  assert.ok(MAIN_SRC.includes("'extracted'"), 'default extraction root');
  // error shape: the house THROW convention (channel-prefixed messages):
  assert.ok(MAIN_SRC.includes('archive:create requires an absolute outPath'));
  assert.ok(MAIN_SRC.includes('archive:extract requires an absolute bundle path'));
  assert.ok(MAIN_SRC.includes('house error shape'), 'the throw convention is documented');
  // the staging temp dir rides the house tempRoot convention:
  assert.ok(MAIN_SRC.includes("path.join(tempRoot, `archive-${Date.now()}"), 'staging under userData/temp');
  // preload surface:
  assert.ok(PRELOAD_SRC.includes("ipcRenderer.invoke('archive:create'"), 'preload must expose archiveCreate');
  assert.ok(PRELOAD_SRC.includes("ipcRenderer.invoke('archive:list'"), 'preload must expose archiveList');
  assert.ok(PRELOAD_SRC.includes("ipcRenderer.invoke('archive:extract'"), 'preload must expose archiveExtract');
});

test('asset caps apply per kind, so a large card set cannot starve thumbs/proxies', () => {
  const cards = Array.from({ length: A.ARCHIVE_LIMITS.assetsPerKind + 5 }, (_, i) => ({
    name: `card-${i}.png`, path: `C:/u/cards/card-${i}.png`, bytes: 1
  }));
  const { plan, warnings } = A.planArchiveBundle({
    project: mkProject(), mediaList: mkMedia(), diskRows: DISK_ROWS,
    opts: {
      ...OPTS,
      assets: {
        cards,
        thumbs: [{ name: 'thumb-1.jpg', path: 'C:/u/thumbs/thumb-1.jpg', bytes: 2 }],
        proxies: [{ name: 'proxy-1.mp4', path: 'C:/u/proxies/proxy-1.mp4', bytes: 3 }]
      }
    }
  });
  const kinds = plan.assetEntries.map((e) => e.kind);
  assert.equal(kinds.filter((k) => k === 'cards').length, A.ARCHIVE_LIMITS.assetsPerKind);
  assert.equal(kinds.filter((k) => k === 'thumbs').length, 1, 'the thumb survives the card cap');
  assert.equal(kinds.filter((k) => k === 'proxies').length, 1, 'the proxy survives the card cap');
  assert.ok(warnings.some((w) => /assets capped at .* per kind/.test(w)), 'the card overflow is warned');
});