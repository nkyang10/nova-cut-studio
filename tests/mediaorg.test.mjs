// tests/mediaorg.test.mjs - Sprint 18A media & project organization engine
// (hermetic suite). mediaorg.js is pure ESM and dependency-free, so every
// function here is tested directly - no DOM, no disk, no ffmpeg. The main.js
// IPC handlers cannot be imported (Electron-bound CJS), so they are pinned
// the house way: the marked snapshot-stamp mirror block is extracted from
// main.js and compared against the mediaorg.js export on live vectors (the
// tests/proxy.test.mjs proxyCacheName policy), plus static contract checks
// for the handler shapes and the preload surface.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import nodePath from 'node:path';
import { ROOT, CORE, core } from './helpers.mjs';

const MO = await core('mediaorg');

// ---------- shared fixtures ----------
const med = (id, name, extra = {}) => ({
  id, path: `C:/m/${name}`, name, kind: 'video', duration: 10,
  width: 1920, height: 1080, fps: 30, hasVideo: true, hasAudio: true, thumbUrl: null, ...extra
});

// ---------- normalizeMediaTags / normalizeMediaKeywords ----------

test('normalizeMediaTags lowercases, dedupes, trims, strips control chars', () => {
  const r = MO.normalizeMediaTags(['Beach', 'beach', '  Drone ', 'sun\tset', 42]);
  assert.deepEqual(r.tags, ['beach', 'drone', 'sunset', '42']);
  assert.deepEqual(r.warnings, []);
  // null/undefined entries normalize to empty and drop WITH a warning
  // (the repair-with-warning policy, like cue.words)
  const r2 = MO.normalizeMediaTags(['ok', null, undefined]);
  assert.deepEqual(r2.tags, ['ok']);
  assert.ok(r2.warnings.some(w => w.includes('dropped 2')));
});

test('normalizeMediaTags caps chars (code points) and count, warns on drops', () => {
  const long = 'x'.repeat(40);
  const r = MO.normalizeMediaTags([long, '', '   ', ...Array.from({ length: 20 }, (_, i) => 'tag' + i)]);
  assert.equal(r.tags.length, MO.MEDIA_TAG_MAX); // 12
  assert.equal(r.tags[0], long.slice(0, MO.MEDIA_TAG_CHAR_MAX)); // 24 chars
  assert.equal(r.tags[0].length, 24);
  assert.equal(r.tags[1], 'tag0'); // tag0..tag8 fill the cap; the rest drop
  assert.ok(r.warnings.some(w => w.includes('dropped')));
  assert.ok(r.warnings.some(w => w.includes('truncated')));
  // emoji-safe: a 24-CODE-POINT cap never splits a surrogate pair
  const emoji = Array.from({ length: 30 }, () => '🎬').join('');
  const r2 = MO.normalizeMediaTags([emoji]);
  assert.equal(Array.from(r2.tags[0]).length, 24);
});

test('normalizeMediaTags rejects non-array input with a warning', () => {
  for (const bad of ['nope', 42, null, undefined, { a: 1 }]) {
    const r = MO.normalizeMediaTags(bad);
    assert.deepEqual(r.tags, []);
    assert.ok(r.warnings.length >= 1, `expected a warning for ${String(bad)}`);
  }
});

test('normalizeMediaKeywords applies the keyword caps', () => {
  const r = MO.normalizeMediaKeywords(['Sunset', 'SUNSET', ' beach ', 'k'.repeat(30), ...Array.from({ length: 30 }, (_, i) => 'kw' + i)]);
  assert.equal(r.keywords[0], 'sunset'); // dedupe keeps the first spelling
  assert.equal(r.keywords[1], 'beach');
  assert.equal(r.keywords[2].length, MO.MEDIA_KEYWORD_CHAR_MAX);
  assert.equal(r.keywords.length, MO.MEDIA_KEYWORD_MAX); // 24
  assert.ok(r.warnings.some(w => w.includes('dropped')));
  assert.deepEqual(MO.normalizeMediaKeywords('junk').keywords, []);
});

// ---------- clampMediaRating ----------

test('clampMediaRating clamps, rounds and degrades junk to null', () => {
  assert.equal(MO.clampMediaRating(3), 3);
  assert.equal(MO.clampMediaRating(9), 5);
  assert.equal(MO.clampMediaRating(-2), 0);
  assert.equal(MO.clampMediaRating(4.4), 4);
  assert.equal(MO.clampMediaRating(4.5), 5); // half-up
  assert.equal(MO.clampMediaRating('3'), 3);
  assert.equal(MO.clampMediaRating(0), 0); // 0 is a rating, not "unrated"
  for (const junk of [null, undefined, '', '   ', 'abc', true, false, {}, NaN, Infinity]) {
    assert.equal(MO.clampMediaRating(junk), null, `expected null for ${String(junk)}`);
  }
});

// ---------- smartAlbumQuery ----------

test('smartAlbumQuery composes criteria with AND, any-match within tags', () => {
  const list = [
    med('a1', 'drone-beach.mp4', { tags: ['beach', 'drone'], rating: 4, keywords: ['sunset'] }),
    med('b2', 'city.mp4', { tags: ['city'], rating: 2, keywords: ['night'] }),
    med('c3', 'sunset-music.mp3', { kind: 'audio', rating: 5, keywords: ['sunset'] }),
    med('d4', 'untagged.mp4'), // no metadata at all
  ];
  // any-match within tags
  assert.deepEqual(MO.smartAlbumQuery(list, { tags: ['beach', 'city'] }).media.map(m => m.id), ['a1', 'b2']);
  // AND across criteria
  assert.deepEqual(MO.smartAlbumQuery(list, { kinds: ['video'], tags: ['beach'], ratingMin: 3, keyword: 'sunset' }).media.map(m => m.id), ['a1']);
  assert.deepEqual(MO.smartAlbumQuery(list, { tags: ['city'], ratingMin: 3 }).media.map(m => m.id), []);
  // ratingMin excludes unrated even at 0
  assert.deepEqual(MO.smartAlbumQuery(list, { ratingMin: 0 }).media.map(m => m.id).sort(), ['a1', 'b2', 'c3']);
  // keyword is a whole-token match, not a substring
  assert.deepEqual(MO.smartAlbumQuery(list, { keyword: 'sun' }).media.map(m => m.id), []);
  assert.deepEqual(MO.smartAlbumQuery(list, { keyword: 'SUNSET' }).media.map(m => m.id).sort(), ['a1', 'c3']);
  // nameIncludes is a case-insensitive substring
  assert.deepEqual(MO.smartAlbumQuery(list, { nameIncludes: 'DRONE' }).media.map(m => m.id), ['a1']);
  // no criteria -> everything (sorted)
  assert.equal(MO.smartAlbumQuery(list, {}).media.length, 4);
});

test('smartAlbumQuery sorts rating desc then name asc (unrated sinks)', () => {
  const list = [
    med('x1', 'zebra.mp4', { rating: 2 }),
    med('x2', 'Alpha.mp4', { rating: 5 }),
    med('x3', 'beta.mp4'), // unrated
    med('x4', 'alpha.mp4', { rating: 5 }), // same rating as x2, name tie (case-insensitive)
    med('x5', 'charlie.mp4', { rating: 4 }),
  ];
  const ids = MO.smartAlbumQuery(list, {}).media.map(m => m.id);
  // 5-stars first (name asc case-insensitive: alpha.mp4 ties -> id asc: x2 before x4),
  // then 4, then 2, unrated last
  assert.deepEqual(ids, ['x2', 'x4', 'x5', 'x1', 'x3']);
});

test('smartAlbumQuery is junk-tolerant and never mutates its inputs', () => {
  const list = [med('a', 'ok.mp4', { tags: ['beach'] }), 'junk', null, 42, med('b', 'other.mp4')];
  const frozenOrder = list.map(m => (m && typeof m === 'object') ? m.id : m);
  const r = MO.smartAlbumQuery(list, { tags: ['BEACH'] });
  assert.deepEqual(r.media.map(m => m.id), ['a']);
  assert.ok(r.warnings.some(w => w.includes('skipped')));
  assert.deepEqual(list.map(m => (m && typeof m === 'object') ? m.id : m), frozenOrder, 'input order preserved');
  assert.deepEqual(list[0].tags, ['beach'], 'media object untouched');
  // junk criteria are ignored with warnings, not thrown
  const r2 = MO.smartAlbumQuery([med('a', 'ok.mp4')], { tags: 'nope', ratingMin: 'abc', keyword: 42, nameIncludes: null, kinds: [] });
  assert.equal(r2.media.length, 1);
  assert.ok(r2.warnings.length >= 3);
  // non-array mediaList
  const r3 = MO.smartAlbumQuery('nope', {});
  assert.deepEqual(r3.media, []);
  assert.ok(r3.warnings.length >= 1);
  // junk media tags/keywords/rating do not crash matching
  const r4 = MO.smartAlbumQuery([med('a', 'x.mp4', { tags: 'junk', keywords: 7, rating: 'junk' })], { tags: ['a'], ratingMin: 1, keyword: 'k' });
  assert.deepEqual(r4.media, []);
});

// ---------- diskReportRows ----------

test('diskReportRows computes orphan/missing/total math', () => {
  const list = [
    med('a', 'used.mp4'),
    med('b', 'orphan.mp4'),
    med('c', 'missing.mp4'), // absent from sizesByName
  ];
  const sizes = { 'used.mp4': 1000, 'orphan.mp4': 500, 'junk.mp4': 999 };
  const clips = [
    { id: 'c1', mediaId: 'a' }, { id: 'c2', mediaId: 'a' }, // a used twice
    { id: 'c3', mediaId: 'ghost' }, // reference to unknown media: ignored for rows
    'bare-string-ref', // junk entry: not counted
  ];
  const r = MO.diskReportRows(list, sizes, clips);
  assert.equal(r.rows.length, 3);
  const [a, b, c] = r.rows;
  assert.deepEqual(a, { mediaId: 'a', name: 'used.mp4', sizeBytes: 1000, usedByClips: true, clipCount: 2 });
  assert.deepEqual(b, { mediaId: 'b', name: 'orphan.mp4', sizeBytes: 500, usedByClips: false, clipCount: 0 });
  assert.deepEqual(c, { mediaId: 'c', name: 'missing.mp4', sizeBytes: null, usedByClips: false, clipCount: 0 });
  assert.equal(r.totalBytes, 1500); // known sizes only
  assert.equal(r.orphanBytes, 500); // orphan b (c contributes nothing: missing)
  assert.equal(r.missingBytes, 1); // COUNT of missing entries (documented)
  // row order = mediaList order
  assert.deepEqual(r.rows.map(row => row.name), ['used.mp4', 'orphan.mp4', 'missing.mp4']);
});

test('diskReportRows tolerates junk inputs', () => {
  // non-array mediaList -> empty report
  assert.deepEqual(MO.diskReportRows('nope', {}), { rows: [], totalBytes: 0, orphanBytes: 0, missingBytes: 0 });
  // non-object sizesByName -> everything missing
  const r = MO.diskReportRows([med('a', 'x.mp4')], 'nope', []);
  assert.equal(r.rows[0].sizeBytes, null);
  assert.equal(r.missingBytes, 1);
  // junk sizesByName values (negative, NaN, strings) count as missing
  const r2 = MO.diskReportRows([med('a', 'x.mp4'), med('b', 'y.mp4')], { 'x.mp4': -5, 'y.mp4': 'big' }, []);
  assert.equal(r2.missingBytes, 2);
  // junk media entries are skipped; id-less media still get a row (orphan, name fallback)
  const r3 = MO.diskReportRows([null, 42, { id: 'noid', name: '' }, med('a', 'x.mp4')], { '': 10, 'x.mp4': 20 }, [{ mediaId: 'a' }]);
  assert.equal(r3.rows.length, 2);
  assert.equal(r3.rows[0].name, 'noid'); // name falls back to the id
  assert.equal(r3.rows[0].usedByClips, false);
  assert.equal(r3.rows[1].usedByClips, true);
  // bare mediaId string clip references count too
  const r4 = MO.diskReportRows([med('a', 'x.mp4')], { 'x.mp4': 1 }, ['a']);
  assert.equal(r4.rows[0].clipCount, 1);
  // 2-arg call (no clips): EVERY media reads as orphan (documented default)
  const r5 = MO.diskReportRows([med('a', 'x.mp4')], { 'x.mp4': 1 });
  assert.equal(r5.rows[0].usedByClips, false);
  assert.equal(r5.orphanBytes, 1);
});

// ---------- snapshot naming ----------

test('snapshotName is the spec-pinned literal format, deterministic per Date', () => {
  const d = new Date(2026, 11, 9, 13, 44, 25); // local-time constructor
  const name = MO.snapshotName(d);
  assert.equal(name, 'project.ncproj.bak-20261209-134425');
  assert.match(name, /^project\.ncproj\.bak-\d{8}-\d{6}$/);
  // same Date -> same name (called twice)
  assert.equal(MO.snapshotName(d), name);
  // boundaries: midnight, year/month rollover, single digits zero-padded
  assert.equal(MO.snapshotName(new Date(2026, 0, 1, 0, 0, 0)), 'project.ncproj.bak-20260101-000000');
  assert.equal(MO.snapshotName(new Date(2025, 8, 5, 7, 8, 9)), 'project.ncproj.bak-20250905-070809');
});

test('snapshotName rejects junk Dates', () => {
  for (const junk of [null, undefined, '2026-01-01', 1700000000000, {}, new Date('junk'), NaN]) {
    assert.throws(() => MO.snapshotName(junk), /valid Date/i, `expected a throw for ${String(junk)}`);
  }
});

test('snapshotNameFor derives the name from the real project path', () => {
  const d = new Date(2026, 11, 9, 13, 44, 25);
  assert.equal(MO.snapshotNameFor('C:\\proj\\myshow.ncproj', d), 'myshow.ncproj.bak-20261209-134425');
  assert.equal(MO.snapshotNameFor('C:/proj/myshow.ncproj', d), 'myshow.ncproj.bak-20261209-134425');
  assert.equal(MO.snapshotNameFor('/home/x/project.ncproj', d), 'project.ncproj.bak-20261209-134425');
  // for a project literally named project.ncproj it equals snapshotName()
  assert.equal(MO.snapshotNameFor('C:/proj/project.ncproj', d), MO.snapshotName(d));
  assert.throws(() => MO.snapshotNameFor('C:/proj/', d), /project file path/i);
  assert.throws(() => MO.snapshotNameFor(null, d), /project file path/i);
});

// ---------- restorePlan + retention ----------

test('restorePlan orders newest-first (mtime desc, then name desc)', () => {
  const files = [
    { name: 'project.ncproj.bak-20260101-010101', sizeBytes: 10, mtimeMs: 100 },
    { name: 'project.ncproj.bak-20260101-010102', sizeBytes: 20, mtimeMs: 300 },
    { name: 'project.ncproj.bak-20260101-010103', sizeBytes: 30, mtimeMs: 200 },
  ];
  const plan = MO.restorePlan(files);
  assert.deepEqual(plan.map(s => s.name), [
    'project.ncproj.bak-20260101-010102', // mtime 300
    'project.ncproj.bak-20260101-010103', // mtime 200
    'project.ncproj.bak-20260101-010101', // mtime 100
  ]);
  // equal mtimes -> name desc (the embedded stamp makes lex order chronological)
  const tied = MO.restorePlan([
    { name: 'a.ncproj.bak-20260101-010101', mtimeMs: 5 },
    { name: 'a.ncproj.bak-20260101-020202', mtimeMs: 5 },
  ]);
  assert.deepEqual(tied.map(s => s.name), ['a.ncproj.bak-20260101-020202', 'a.ncproj.bak-20260101-010101']);
  // missing/null mtime sinks below every real mtime; null size/mtime fill in
  const mixed = MO.restorePlan([
    { name: 'old.ncproj.bak-20250101-010101' },
    { name: 'new.ncproj.bak-20260101-010101', mtimeMs: 0 }, // mtime 0 is valid, beats null
    { name: 'mid.ncproj.bak-20250601-010101', mtimeMs: 50 },
  ]);
  assert.deepEqual(mixed.map(s => s.name), ['mid.ncproj.bak-20250601-010101', 'new.ncproj.bak-20260101-010101', 'old.ncproj.bak-20250101-010101']);
  assert.equal(mixed[2].mtimeMs, null);
  assert.equal(mixed[0].sizeBytes, null);
});

test('restorePlan drops junk entries and tolerates non-arrays', () => {
  const plan = MO.restorePlan([null, 42, 'name', { name: '' }, { name: '   ' }, { name: 'ok.ncproj.bak-20260101-010101', sizeBytes: -1, mtimeMs: 'junk' }]);
  assert.equal(plan.length, 1);
  assert.equal(plan[0].name, 'ok.ncproj.bak-20260101-010101');
  assert.equal(plan[0].sizeBytes, null);
  assert.equal(plan[0].mtimeMs, null);
  assert.deepEqual(MO.restorePlan('nope'), []);
  assert.deepEqual(MO.restorePlan(undefined), []);
});

test('retentionPlan keeps the newest RETENTION_CAP (10) and flags the rest', () => {
  assert.equal(MO.RETENTION_CAP, 10);
  const files = Array.from({ length: 15 }, (_, i) => ({
    name: `p.ncproj.bak-20260101-0000${String(i).padStart(2, '0')}`,
    mtimeMs: i * 1000
  }));
  const plan = MO.retentionPlan(files);
  assert.equal(plan.keep.length, 10);
  assert.equal(plan.delete.length, 5);
  // keep = the 10 newest (restorePlan order), delete = the 5 oldest
  assert.equal(plan.keep[0].name, 'p.ncproj.bak-20260101-000014');
  assert.equal(plan.keep[9].name, 'p.ncproj.bak-20260101-000005');
  assert.deepEqual(plan.delete.map(s => s.name).sort(), [
    'p.ncproj.bak-20260101-000000', 'p.ncproj.bak-20260101-000001',
    'p.ncproj.bak-20260101-000002', 'p.ncproj.bak-20260101-000003',
    'p.ncproj.bak-20260101-000004',
  ]);
  // at or below the cap: nothing to delete
  assert.equal(MO.retentionPlan(files.slice(0, 10)).delete.length, 0);
  assert.equal(MO.retentionPlan([]).keep.length, 0);
  assert.equal(MO.retentionPlan([]).delete.length, 0);
});

// ---------- main.js CJS mirror (behavioral pin) ----------

test('main.js mirror of formatSnapshotStamp agrees with mediaorg.js on live vectors', () => {
  const main = fs.readFileSync(nodePath.join(ROOT, 'main.js'), 'utf8');
  const start = main.indexOf('// >>> snapshot stamp mirror (kept in sync: renderer/js/mediaorg.js) >>>');
  const end = main.indexOf('// <<< snapshot stamp mirror <<<');
  assert.ok(start >= 0 && end > start, 'main.js must carry the marked snapshot stamp mirror');
  const snippet = main.slice(start, end);
  // The mirror block is pure (no electron/fs references): execute it and
  // compare against the mediaorg.js export on live vectors.
  const mirror = new Function(`${snippet}\nreturn formatSnapshotStamp;`)();
  const vectors = [
    new Date(2026, 11, 9, 13, 44, 25),
    new Date(2026, 0, 1, 0, 0, 0),
    new Date(2025, 8, 5, 7, 8, 9),
    new Date(2030, 5, 15, 23, 59, 59),
    new Date(1999, 1, 28, 1, 2, 3),
  ];
  for (const d of vectors) {
    assert.equal(mirror(d), MO.formatSnapshotStamp(d), `mirror drift for ${d.toString()}`);
    assert.equal(mirror(d), MO.snapshotName(d).slice('project.ncproj.bak-'.length));
  }
});

// ---------- main.js handler + preload contract pins (static) ----------

test('main.js carries the Sprint 18A handlers with the documented confinement', () => {
  const main = fs.readFileSync(nodePath.join(ROOT, 'main.js'), 'utf8');
  for (const channel of ['media:diskusage', 'project:snapshots', 'project:snapshot', 'project:restoreSnapshot']) {
    assert.ok(main.includes(`handle('${channel}'`), `main.js must handle ${channel}`);
  }
  // absolute-project-path policy (house error shape, like media:silences)
  assert.ok(main.includes('requires an absolute project path'));
  // confinement: snapshot names are pattern-anchored to the project basename
  assert.ok(main.includes('is not a snapshot of this project'));
  assert.ok(main.includes('snapshot escapes the project directory'));
  // raw source text of the template-literal regex in main.js (double backslashes)
  assert.ok(main.includes('\\\\.bak-\\\\d{8}-\\\\d{6}(?:-\\\\d+)?$'), 'snapshot name pattern');
  // atomic .part+rename copy + retention cap mirror
  assert.ok(main.includes("destPath + '.part'"), 'atomic .part write');
  assert.ok(main.includes('SNAPSHOT_RETENTION_CAP = 10'), 'retention cap mirror');
  // pre-restore safety snapshot + restore result shape
  assert.ok(main.includes('safetySnapshot'), 'pre-restore safety snapshot');
  assert.ok(main.includes('restored: true'), 'restore result shape');
  // diskusage confinement: only project-referenced absolute paths are stat-ed
  assert.ok(main.includes('if (mp && path.isAbsolute(mp))'), 'diskusage path confinement');
});

test('preload.js exposes the Sprint 18A bridge methods', () => {
  const preload = fs.readFileSync(nodePath.join(ROOT, 'preload.js'), 'utf8');
  assert.ok(preload.includes("diskUsage: (projectPath) => ipcRenderer.invoke('media:diskusage'"), 'preload diskUsage()');
  assert.ok(preload.includes("snapshots: (projectPath) => ipcRenderer.invoke('project:snapshots'"), 'preload snapshots()');
  assert.ok(preload.includes("snapshot: (projectPath) => ipcRenderer.invoke('project:snapshot'"), 'preload snapshot()');
  assert.ok(preload.includes("restoreSnapshot: (projectPath, snapshotName) => ipcRenderer.invoke('project:restoreSnapshot'"), 'preload restoreSnapshot()');
});

// ============================================================================
// Sprint 18B (task-42) GUI helpers - the pure block appended to mediaorg.js
// ============================================================================

// ---------- formatBytes ----------

test('formatBytes renders human byte strings and degrades junk to —', () => {
  assert.equal(MO.formatBytes(0), '0 B');
  assert.equal(MO.formatBytes(512), '512 B');
  assert.equal(MO.formatBytes(1023), '1023 B');
  assert.equal(MO.formatBytes(1024), '1 KB');       // trailing .0 trimmed
  assert.equal(MO.formatBytes(1536), '1.5 KB');
  assert.equal(MO.formatBytes(10 * 1024 * 1024), '10 MB');
  assert.equal(MO.formatBytes(1536 * 1024 * 1024), '1.5 GB'); // trailing zeros trimmed
  assert.equal(MO.formatBytes(5 * 1024 ** 4), '5 TB'); // clamps at TB
  // numeric strings coerce (the IPC hands raw numbers, but be tolerant)
  assert.equal(MO.formatBytes('2048'), '2 KB');
  for (const junk of [null, undefined, 'big', -1, NaN, Infinity, {}, []]) {
    assert.equal(MO.formatBytes(junk), '—', `expected — for ${String(junk)}`);
  }
  assert.equal(MO.formatBytes(-0), '0 B'); // -0 is finite and >= 0
});

// ---------- diskSizesFromFiles ----------

test('diskSizesFromFiles maps media:diskusage files to the sizesByName shape', () => {
  const files = [
    { name: 'a.mp4', path: 'C:/m/a.mp4', sizeBytes: 100 },
    { name: 'b.mp4', path: 'C:/m/b.mp4', sizeBytes: null },  // missing marker
    { name: 'c.mp4', path: 'C:/m/c.mp4', sizeBytes: 300 },
  ];
  const sizes = MO.diskSizesFromFiles(files);
  assert.deepEqual(sizes, { 'a.mp4': 100, 'b.mp4': null, 'c.mp4': 300 });
  // the null marker feeds diskReportRows' missing count exactly like absence
  const r = MO.diskReportRows(
    [med('a', 'a.mp4'), med('b', 'b.mp4'), med('c', 'c.mp4')],
    sizes, []
  );
  assert.equal(r.missingBytes, 1);
  assert.equal(r.rows[1].sizeBytes, null);
});

test('diskSizesFromFiles: first finite size wins, junk is skipped, missing upgrades', () => {
  // two entries sharing a name (main.js dedupes by PATH): first finite wins
  const sizes = MO.diskSizesFromFiles([
    { name: 'dup.mp4', sizeBytes: 10 },
    { name: 'dup.mp4', sizeBytes: 99 },
  ]);
  assert.deepEqual(sizes, { 'dup.mp4': 10 });
  // a finite size found later upgrades an earlier missing marker
  const sizes2 = MO.diskSizesFromFiles([
    { name: 'x.mp4', sizeBytes: null },
    { name: 'x.mp4', sizeBytes: 55 },
  ]);
  assert.deepEqual(sizes2, { 'x.mp4': 55 });
  // junk entries, empty names, junk sizes
  const sizes3 = MO.diskSizesFromFiles([
    null, 42, 'name', { name: '', sizeBytes: 5 }, { name: 'ok.mp4', sizeBytes: 'big' },
    { name: 'neg.mp4', sizeBytes: -3 },
  ]);
  assert.deepEqual(sizes3, { 'ok.mp4': null, 'neg.mp4': null });
  // junk input -> {}
  assert.deepEqual(MO.diskSizesFromFiles('nope'), {});
  assert.deepEqual(MO.diskSizesFromFiles(undefined), {});
});

// ---------- parseSnapshotStamp ----------

test('parseSnapshotStamp decodes the embedded stamp back to a local Date', () => {
  const d = MO.parseSnapshotStamp('myshow.ncproj.bak-20261209-134425');
  assert.ok(d instanceof Date);
  assert.equal(d.getFullYear(), 2026);
  assert.equal(d.getMonth(), 11); // 0-based: December
  assert.equal(d.getDate(), 9);
  assert.equal(d.getHours(), 13);
  assert.equal(d.getMinutes(), 44);
  assert.equal(d.getSeconds(), 25);
  // the literal project base name works too, and round-trips with snapshotName
  const lit = MO.parseSnapshotStamp(MO.snapshotName(new Date(2026, 11, 9, 13, 44, 25)));
  assert.equal(lit.getTime(), new Date(2026, 11, 9, 13, 44, 25).getTime());
  // same-second collision suffixes are accepted (the stamp core still parses)
  const suffix = MO.parseSnapshotStamp('p.ncproj.bak-20260101-010101-2');
  assert.ok(suffix instanceof Date);
  assert.equal(suffix.getHours(), 1);
  // midnight boundary
  const mid = MO.parseSnapshotStamp('p.ncproj.bak-20260101-000000');
  assert.equal(mid.getHours(), 0);
});

test('parseSnapshotStamp returns null for junk instead of throwing', () => {
  for (const junk of [
    null, undefined, 42, {}, 'plain.ncproj', 'p.bak-', 'p.bak-2026-01-01',
    'p.ncproj.bak-20261301-010101',   // month 13 would roll over
    'p.ncproj.bak-20260230-010101',   // Feb 30 rolls over
    'p.ncproj.bak-20260101-250101',   // hour 25 rolls over
    'prefix.p.ncproj.bak-20260101-010101.txt', // stamp not anchored at the end
  ]) {
    assert.equal(MO.parseSnapshotStamp(junk), null, `expected null for ${String(junk)}`);
  }
  // read-side helper: never throws even on exotic input
  assert.doesNotThrow(() => MO.parseSnapshotStamp(Object.create(null)));
});

// ---------- suggestBroll ----------

const brollList = () => [
  med('v1', 'best.mp4', { rating: 5, tags: ['drone'] }),
  med('v2', 'ok.mp4', { rating: 3 }),
  med('v3', 'weak.mp4', { rating: 2 }),            // below the default floor
  med('v4', 'unrated.mp4'),                         // unrated: never matches
  med('img1', 'photo.png', { kind: 'image', rating: 4 }),
  med('a1', 'music.mp3', { kind: 'audio', rating: 5 }), // audio: not B-roll
];

test('suggestBroll defaults: video+image, rating >= 3, smartAlbumQuery order, cap 5', () => {
  const picks = MO.suggestBroll(brollList());
  assert.deepEqual(picks.map(m => m.id), ['v1', 'img1', 'v2']); // rating desc: 5,4,3
  // limit caps the list
  assert.deepEqual(MO.suggestBroll(brollList(), { limit: 2 }).map(m => m.id), ['v1', 'img1']);
  // junk limit falls back to 5
  assert.equal(MO.suggestBroll(brollList(), { limit: -3 }).length, 3);
});

test('suggestBroll excludes the gap media and honours ratingMin/kinds overrides', () => {
  // excluding the top pick shifts the list
  const picks = MO.suggestBroll(brollList(), { excludeMediaIds: ['v1', 'v2'] });
  assert.deepEqual(picks.map(m => m.id), ['img1']);
  // junk ids are ignored
  assert.equal(MO.suggestBroll(brollList(), { excludeMediaIds: [null, 42, ''] }).length, 3);
  // ratingMin 0 means "any RATED media" - unrated still never matches,
  // audio still never matches (default kinds), v3 (2 stars) now qualifies
  const anyRated = MO.suggestBroll(brollList(), { ratingMin: 0 });
  assert.deepEqual(anyRated.map(m => m.id), ['v1', 'img1', 'v2', 'v3']);
  // kinds override: video only drops the photo
  assert.deepEqual(MO.suggestBroll(brollList(), { kinds: ['video'] }).map(m => m.id), ['v1', 'v2']);
  // an explicit junk ratingMin falls back to the default 3
  assert.deepEqual(MO.suggestBroll(brollList(), { ratingMin: 'abc' }).map(m => m.id), ['v1', 'img1', 'v2']);
});

test('suggestBroll is junk-tolerant and never mutates its inputs', () => {
  const list = brollList();
  const frozen = list.map(m => m.id);
  assert.deepEqual(MO.suggestBroll('nope'), []);
  assert.deepEqual(MO.suggestBroll(list, 'nope').map(m => m.id), ['v1', 'img1', 'v2']);
  assert.deepEqual(MO.suggestBroll([null, 42, med('v9', 'z.mp4', { rating: 4 })]).map(m => m.id), ['v9']);
  assert.deepEqual(list.map(m => m.id), frozen, 'input order preserved');
});

// ---------- shortShotIntervals ----------

test('shortShotIntervals keeps shots <= maxSec (sceneCandidates complement)', async () => {
  // a 30s media with scene changes at 10, 12, 25 -> shots [0,10) 10s,
  // [10,12) 2s, [12,25) 13s, [25,30) 5s; with maxSec 4 only [10,12) is short
  const scenes = [{ time: 10 }, { time: 12 }, { time: 25 }];
  const shorts = MO.shortShotIntervals(scenes, { mediaDuration: 30, maxSec: 4 });
  assert.deepEqual(shorts, [{ from: 10, to: 12, duration: 2 }]);
  // the default maxSec is 4
  assert.deepEqual(
    MO.shortShotIntervals(scenes, { mediaDuration: 30 }).length,
    MO.shortShotIntervals(scenes, { mediaDuration: 30, maxSec: 4 }).length
  );
  // inclusive boundary: a shot exactly maxSec long counts as short
  // (scenes at 0.5/4.5 -> shots [0,0.5)=0.5s, [0.5,4.5)=4s, [4.5,10)=5.5s)
  const exact = MO.shortShotIntervals([{ time: 0.5 }, { time: 4.5 }], { mediaDuration: 10, maxSec: 4 });
  assert.deepEqual(exact, [
    { from: 0, to: 0.5, duration: 0.5 },
    { from: 0.5, to: 4.5, duration: 4 },
  ]);
  // complements sceneCandidates: long + short together cover every shot
  const { sceneCandidates } = await import(CORE + 'scenes.js');
  const longs = sceneCandidates(scenes, { minGapSec: 4, mediaDuration: 30 });
  const all = [...shorts, ...longs].sort((a, b) => a.from - b.from);
  assert.deepEqual(all.map(s => s.duration), [10, 2, 13, 5]);
});

test('shortShotIntervals: no scenes, unknown end, junk entries', () => {
  // no scenes + known short mediaDuration -> the whole file is one short shot
  assert.deepEqual(
    MO.shortShotIntervals([], { mediaDuration: 3, maxSec: 4 }),
    [{ from: 0, to: 3, duration: 3 }]
  );
  // no scenes + long mediaDuration -> nothing
  assert.deepEqual(MO.shortShotIntervals([], { mediaDuration: 30, maxSec: 4 }), []);
  // no scenes + NO mediaDuration -> nothing (the range cannot be sized)
  assert.deepEqual(MO.shortShotIntervals([], { maxSec: 4 }), []);
  // junk scenes dropped, negatives dropped, times sorted:
  // valid times [2, 20] -> shots [0,2)=2s short, [2,20)=18s long, [20,22)=2s short
  const r = MO.shortShotIntervals(
    [{ time: 'junk' }, null, { time: -5 }, { time: 20 }, { time: 2 }],
    { mediaDuration: 22, maxSec: 3 }
  );
  assert.deepEqual(r, [
    { from: 0, to: 2, duration: 2 },
    { from: 20, to: 22, duration: 2 },
  ]);
  // junk input shapes
  assert.deepEqual(MO.shortShotIntervals('nope', { maxSec: 4 }), []);
  // junk opts: maxSec falls back to 4; the end stays unknown, so the
  // post-last range is skipped but the pre-first shot [0,1) still sizes
  assert.deepEqual(MO.shortShotIntervals([{ time: 1 }], 'nope'), [{ from: 0, to: 1, duration: 1 }]);
});

// =====================================================================
// Sprint 27 (task-59) - project health report math. The 🩺 GUI (app.js)
// renders projectHealthReport() verbatim, so the decisions are pinned here:
// per-section thresholds, the fixed section order, junk tolerance,
// determinism, purity (frozen inputs never throw - strict mode makes any
// attempted mutation fail loudly) and the timeline.js LOD mirror pin (the
// marked-block slice pattern the main.js snapshot-stamp mirror uses above).
// =====================================================================

const HT = MO.HEALTH_THRESHOLDS;

// A 4-media library: a/b/c/d all 1000 bytes; clips reference v1..v3 (v4 is
// an orphan) unless a test says otherwise.
function healthFixture(opts = {}) {
  const clips = opts.clips || [
    { id: 'c1', mediaId: 'v1' }, { id: 'c2', mediaId: 'v2' }, { id: 'c3', mediaId: 'v3' }
  ];
  return {
    name: 'health',
    media: [
      { id: 'v1', name: 'a.mp4' }, { id: 'v2', name: 'b.mp4' },
      { id: 'v3', name: 'c.mp4' }, { id: 'v4', name: 'd.mp4' }
    ],
    tracks: [{ id: 't1', kind: 'video', clips }]
  };
}
// sizes for a fully-present library of 4 x 1000 bytes
const HEALTH_SIZES = { 'a.mp4': 1000, 'b.mp4': 1000, 'c.mp4': 1000, 'd.mp4': 1000 };
const HEALTH_IDS = ['media', 'proxy', 'transcript', 'timeline', 'save'];
const healthSection = (report, id) => report.sections.find(s => s.id === id);

test('S27: projectHealthReport returns the five sections in a fixed order', () => {
  const r = MO.projectHealthReport(healthFixture(), {
    mediaSizes: HEALTH_SIZES, proxyCoverage: { proxied: 2, total: 4 },
    clipCount: 10, wordCount: 500, projectBytes: 50000
  });
  assert.deepEqual(r.sections.map(s => s.id), HEALTH_IDS);
  for (const s of r.sections) {
    assert.ok(['ok', 'warn', 'fail'].includes(s.status), `${s.id} status ${s.status}`);
    assert.equal(typeof s.status, 'string');
  }
  assert.ok(Array.isArray(r.warnings));
});

test('S27: a healthy project reads all-ok with structured values', () => {
  // every media present AND referenced (no orphan): all four clips used
  const p = healthFixture({ clips: [
    { id: 'c1', mediaId: 'v1' }, { id: 'c2', mediaId: 'v2' },
    { id: 'c3', mediaId: 'v3' }, { id: 'c4', mediaId: 'v4' }
  ] });
  const r = MO.projectHealthReport(p, {
    mediaSizes: HEALTH_SIZES, proxyCoverage: { proxied: 2, total: 4 },
    clipCount: 10, wordCount: 500, projectBytes: 50000
  });
  assert.deepEqual(r.sections.map(s => s.status), ['ok', 'ok', 'ok', 'ok', 'ok']);
  assert.deepEqual(r.warnings, []);
  const media = healthSection(r, 'media');
  assert.deepEqual(media.value, { totalBytes: 4000, orphanBytes: 0, missingCount: 0, mediaCount: 4 });
  assert.equal(media.detail, undefined);
  assert.deepEqual(healthSection(r, 'proxy').value, { proxied: 2, total: 4 });
  assert.deepEqual(healthSection(r, 'transcript').value, { wordCount: 500 });
  assert.deepEqual(healthSection(r, 'timeline').value, { clipCount: 10, tier: 0 });
  assert.deepEqual(healthSection(r, 'save').value, { projectBytes: 50000 });
});

test('S27: media footprint - missing warns, orphan share >5% warns, structural shares fail', () => {
  // one missing file -> warn (missing is always actionable)
  const sizes = { ...HEALTH_SIZES };
  delete sizes['d.mp4'];
  let r = MO.projectHealthReport(healthFixture(), { mediaSizes: sizes });
  let media = healthSection(r, 'media');
  assert.equal(media.status, 'warn');
  assert.equal(media.value.missingCount, 1);
  assert.ok(r.warnings.some(w => w.includes('1 media file missing')), JSON.stringify(r.warnings));
  // plural
  const sizes2 = { 'a.mp4': 1000 };
  r = MO.projectHealthReport(healthFixture(), { mediaSizes: sizes2 });
  media = healthSection(r, 'media');
  assert.equal(media.value.missingCount, 3);
  assert.ok(r.warnings.some(w => w.includes('3 media files missing')));
  // orphan 25% of known bytes (3 x 1000 orphan of 4000) -> warn, no fail
  r = MO.projectHealthReport(healthFixture(), { mediaSizes: HEALTH_SIZES });
  media = healthSection(r, 'media');
  assert.equal(media.status, 'warn'); // v4 orphan: 1000/4000 = 25% > 5%
  assert.equal(media.value.orphanBytes, 1000);
  assert.ok(r.warnings.some(w => w.includes('25.0%')));
  // boundary: exactly 5% orphan share does NOT warn (strictly greater) -
  // the orphan is the 500-byte file, 500/10000 = 5.0%
  const even = {
    media: [{ id: 'x1', name: 'big.mp4' }, { id: 'x2', name: 'small.mp4' }],
    tracks: [{ id: 't', kind: 'video', clips: [{ id: 'c', mediaId: 'x1' }] }]
  };
  const evenSizes = { 'big.mp4': 9500, 'small.mp4': 500 };
  r = MO.projectHealthReport(even, { mediaSizes: evenSizes });
  assert.equal(healthSection(r, 'media').status, 'ok'); // 500/10000 = 5.0%, not > 5%
  assert.equal(healthSection(r, 'media').value.orphanBytes, 500);
  const evenSizes2 = { 'big.mp4': 9499, 'small.mp4': 501 };
  r = MO.projectHealthReport(even, { mediaSizes: evenSizes2 });
  assert.equal(healthSection(r, 'media').status, 'warn'); // 501/10000 > 5%
  // fail: half the library orphaned
  r = MO.projectHealthReport(healthFixture({ clips: [{ id: 'c', mediaId: 'v1' }] }), { mediaSizes: HEALTH_SIZES });
  media = healthSection(r, 'media');
  assert.equal(media.status, 'fail'); // 3000/4000 = 75% orphan
  assert.ok(r.warnings.some(w => w.includes('structural')));
  // fail: half the media rows missing
  r = MO.projectHealthReport(healthFixture(), { mediaSizes: { 'a.mp4': 1000, 'b.mp4': 1000 } });
  media = healthSection(r, 'media');
  assert.equal(media.status, 'fail'); // 2 of 4 rows missing = 50%
});

test('S27: proxy coverage warns only on a sizeable library below 50%', () => {
  // 9/20 = 45% < 50% with total >= PROXY_MIN_TOTAL (20) -> warn
  let r = MO.projectHealthReport(healthFixture(), { proxyCoverage: { proxied: 9, total: 20 } });
  assert.equal(healthSection(r, 'proxy').status, 'warn');
  assert.ok(r.warnings.some(w => w.includes('9/20')));
  // exactly 50% -> ok
  r = MO.projectHealthReport(healthFixture(), { proxyCoverage: { proxied: 10, total: 20 } });
  assert.equal(healthSection(r, 'proxy').status, 'ok');
  // small library (total < 20): lazy warm-up is normal -> ok at 0%
  r = MO.projectHealthReport(healthFixture(), { proxyCoverage: { proxied: 0, total: 19 } });
  assert.equal(healthSection(r, 'proxy').status, 'ok');
  // no video media -> ok + the documented detail
  r = MO.projectHealthReport(healthFixture(), { proxyCoverage: { proxied: 0, total: 0 } });
  const proxy = healthSection(r, 'proxy');
  assert.equal(proxy.status, 'ok');
  assert.deepEqual(proxy.value, { proxied: 0, total: 0 });
  assert.equal(proxy.detail, 'no video media to proxy');
  // proxied clamps into [0, total]: a junk-high count can never exceed the library
  r = MO.projectHealthReport(healthFixture(), { proxyCoverage: { proxied: 99, total: 4 } });
  assert.deepEqual(healthSection(r, 'proxy').value, { proxied: 4, total: 4 });
  // junk proxied reads as zero coverage
  r = MO.projectHealthReport(healthFixture(), { proxyCoverage: { proxied: 'x', total: 20 } });
  assert.deepEqual(healthSection(r, 'proxy').value, { proxied: 0, total: 20 });
});

test('S27: transcript scale - >= 10k words is the documented info note (status stays ok)', () => {
  // the pinned enum stays 'ok'|'warn'|'fail': the brief's "info" level rides
  // in detail, never in warnings (scale alone is not actionable)
  let r = MO.projectHealthReport(healthFixture(), { wordCount: HT.TRANSCRIPT_INFO_WORDS });
  let tr = healthSection(r, 'transcript');
  assert.equal(tr.status, 'ok');
  assert.deepEqual(tr.value, { wordCount: 10000 });
  assert.ok(tr.detail && tr.detail.includes('virtualized'), String(tr.detail));
  assert.deepEqual(r.warnings, []); // info never lands in warnings
  // one word below the note threshold: no detail
  r = MO.projectHealthReport(healthFixture(), { wordCount: HT.TRANSCRIPT_INFO_WORDS - 1 });
  tr = healthSection(r, 'transcript');
  assert.equal(tr.status, 'ok');
  assert.equal(tr.detail, undefined);
  // zero words is a measurement, not a gap
  r = MO.projectHealthReport(healthFixture(), { wordCount: 0 });
  assert.deepEqual(healthSection(r, 'transcript').value, { wordCount: 0 });
});

test('S27: timeline load mirrors the LOD 400/1500 thresholds (tier expectation)', () => {
  const base = healthFixture();
  const at = (n) => MO.projectHealthReport(base, { clipCount: n });
  assert.deepEqual(healthSection(at(399), 'timeline').value, { clipCount: 399, tier: 0 });
  assert.equal(healthSection(at(399), 'timeline').status, 'ok');
  const t400 = healthSection(at(400), 'timeline');
  assert.deepEqual(t400.value, { clipCount: 400, tier: 1 });
  assert.equal(t400.status, 'ok'); // density tier 1 is automatic behavior, not a fault
  assert.ok(t400.detail && t400.detail.includes('tier 1'), String(t400.detail));
  assert.deepEqual(healthSection(at(1499), 'timeline').value, { clipCount: 1499, tier: 1 });
  const t1500 = healthSection(at(1500), 'timeline');
  assert.deepEqual(t1500.value, { clipCount: 1500, tier: 2 });
  assert.equal(t1500.status, 'warn'); // >= 1500 clips: tier 2 is BY DESIGN but worth flagging
  assert.ok(t1500.detail && t1500.detail.includes('tier 2'), String(t1500.detail));
  // clipCount falls back to the project track scan when not passed
  const derived = MO.projectHealthReport(base, {});
  assert.deepEqual(healthSection(derived, 'timeline').value, { clipCount: 3, tier: 0 });
  // junk clipCount warns, then derives from the tracks
  const junk = MO.projectHealthReport(base, { clipCount: 'abc' });
  assert.ok(junk.warnings.some(w => w.includes('clipCount')));
  assert.deepEqual(healthSection(junk, 'timeline').value, { clipCount: 3, tier: 0 });
});

test('S27: timeline thresholds are pinned to the timeline.js LOD block (mirror pin)', () => {
  // the marked LOD block is pure (timeline.js's own hermetic-test contract):
  // slice it out, evaluate it, and pin the mirror the same way the main.js
  // snapshot-stamp mirror is pinned above. timeline.js is READ-ONLY for this
  // task - the pin catches drift if the LOD thresholds ever move.
  const src = fs.readFileSync(nodePath.join(ROOT, 'renderer', 'js', 'timeline.js'), 'utf8');
  const start = src.indexOf('// >>> LOD pure helpers (Sprint 15C / task-35) >>>');
  const end = src.indexOf('// <<< LOD pure helpers <<<');
  assert.ok(start >= 0 && end > start, 'timeline.js must carry the marked LOD block');
  const snippet = src.slice(start, end);
  const LOD = new Function(`${snippet}\nreturn LOD;`)();
  assert.equal(HT.TIMELINE_TIER1_COUNT, LOD.DENSE_TIER1_COUNT, 'tier-1 mirror drift');
  assert.equal(HT.TIMELINE_TIER2_COUNT, LOD.DENSE_TIER2_COUNT, 'tier-2 mirror drift');
  assert.equal(HT.TIMELINE_TIER1_COUNT, 400);
  assert.equal(HT.TIMELINE_TIER2_COUNT, 1500);
});

test('S27: save size - 5 MB warns, 25 MB fails', () => {
  const MB = 1024 * 1024;
  const at = (bytes) => MO.projectHealthReport(healthFixture(), { projectBytes: bytes });
  assert.equal(healthSection(at(4 * MB), 'save').status, 'ok');
  const warn = healthSection(at(5 * MB), 'save'); // inclusive boundary
  assert.equal(warn.status, 'warn');
  assert.deepEqual(warn.value, { projectBytes: 5 * MB });
  assert.equal(healthSection(at(24 * MB), 'save').status, 'warn');
  assert.equal(healthSection(at(25 * MB), 'save').status, 'fail'); // inclusive boundary
  // negative/junk projectBytes -> not measured + a warning
  const junk = MO.projectHealthReport(healthFixture(), { projectBytes: -5 });
  const save = healthSection(junk, 'save');
  assert.equal(save.status, 'ok');
  assert.equal(save.value, null);
  assert.ok(junk.warnings.some(w => w.includes('projectBytes')));
});

test('S27: unmeasured areas read as ok sections with documented details', () => {
  // the caller's "no scan" state (unsaved project / failed scan): mediaSizes
  // absent reads as not measured SILENTLY (no warning - it is a known state)
  const r = MO.projectHealthReport(healthFixture(), {});
  assert.deepEqual(r.sections.map(s => s.status), ['ok', 'ok', 'ok', 'ok', 'ok']);
  // timeline is the exception: clipCount ALWAYS derives from the project
  // tracks (the documented fallback), so it is measured even with no opts
  assert.deepEqual(r.sections.map(s => s.value), [null, null, null, { clipCount: 3, tier: 0 }, null]);
  assert.equal(healthSection(r, 'media').detail, 'not measured - no disk scan data');
  assert.equal(healthSection(r, 'proxy').detail, 'not measured - no proxy data');
  assert.equal(healthSection(r, 'transcript').detail, 'not measured - no word count');
  assert.equal(healthSection(r, 'save').detail, 'not measured - no project size');
  assert.deepEqual(r.warnings, []);
  // junk mediaSizes warns AND reads as not measured (a scanned {} is honest
  // data - every row then reads as missing - while junk is a caller bug)
  const junk = MO.projectHealthReport(healthFixture(), { mediaSizes: 'x' });
  assert.equal(healthSection(junk, 'media').value, null);
  assert.ok(junk.warnings.some(w => w.includes('mediaSizes')));
  // a scanned empty library: everything is missing (the honest reading)
  const empty = MO.projectHealthReport(healthFixture(), { mediaSizes: {} });
  const media = healthSection(empty, 'media');
  assert.equal(media.status, 'fail'); // 4 of 4 rows missing = 100%
  assert.equal(media.value.missingCount, 4);
  assert.equal(media.value.totalBytes, 0);
});

test('S27: projectHealthReport is junk-tolerant, deterministic and pure', () => {
  // junk project/opts: every section still reports, nothing throws
  const r0 = MO.projectHealthReport(null, null);
  assert.deepEqual(r0.sections.map(s => s.id), HEALTH_IDS);
  assert.ok(r0.warnings.some(w => w.includes('project is not an object')));
  const r1 = MO.projectHealthReport('nope', { mediaSizes: 5, proxyCoverage: 'x', clipCount: null, wordCount: [], projectBytes: {} });
  assert.deepEqual(r1.sections.map(s => s.id), HEALTH_IDS);
  assert.ok(r1.warnings.length >= 4, `expected warnings for junk opts, got ${r1.warnings.length}`);
  // junk wordCount reads as not measured (not zero)
  const junkWc = MO.projectHealthReport(healthFixture(), { wordCount: 'big' });
  assert.equal(healthSection(junkWc, 'transcript').value, null);
  assert.ok(junkWc.warnings.some(w => w.includes('wordCount')));
  // determinism: identical inputs -> deep-equal reports (twice, from the same
  // input object - the function must not consume or cache it)
  const p = healthFixture();
  const opts = { mediaSizes: HEALTH_SIZES, proxyCoverage: { proxied: 1, total: 4 }, clipCount: 1200, wordCount: 12000, projectBytes: 6 * 1024 * 1024 };
  const a = MO.projectHealthReport(p, opts);
  const b = MO.projectHealthReport(p, opts);
  assert.deepEqual(a, b);
  assert.equal(a.sections.length, 5);
  // purity: the inputs are never mutated (strict-mode frozen inputs make any
  // attempted mutation throw; the deep-equal pins the values regardless)
  const frozenMedia = Object.freeze(p.media.map(m => Object.freeze(m)));
  const frozenClips = Object.freeze(p.tracks[0].clips.map(c => Object.freeze(c)));
  const frozen = Object.freeze({ ...p, media: frozenMedia, tracks: Object.freeze([Object.freeze({ ...p.tracks[0], clips: frozenClips })]) });
  const frozenOpts = Object.freeze({ ...opts, proxyCoverage: Object.freeze({ ...opts.proxyCoverage }) });
  const before = JSON.stringify({ p, opts });
  const r = MO.projectHealthReport(frozen, frozenOpts);
  assert.equal(JSON.stringify({ p, opts }), before, 'input objects mutated');
  assert.deepEqual(r, a, 'frozen-equivalent input must yield the same report');
  // numeric strings coerce (the house Number() pattern), arrays/booleans do not
  const coerced = MO.projectHealthReport(healthFixture(), { wordCount: '500', projectBytes: '50000', clipCount: '10' });
  assert.deepEqual(healthSection(coerced, 'transcript').value, { wordCount: 500 });
  assert.deepEqual(healthSection(coerced, 'save').value, { projectBytes: 50000 });
  assert.deepEqual(healthSection(coerced, 'timeline').value, { clipCount: 10, tier: 0 });
});

// ============================================================================
// Sprint 50 (task-88) media-bin grouping - APPENDED. groupMedia() and the
// color helpers are pure, so they are tested directly like the rest of the
// module. The pins enforce the documented contracts: the pinned mode enum,
// the kind group order, tag membership (multi-tag + untagged bucket), the
// deterministic palette colors, junk tolerance, determinism and purity.
// ============================================================================

const groupKeys = (r) => r.groups.map(g => g.key);

test('S50: MEDIA_GROUP_MODES pins the enum; none/junk modes degrade to the flat list', () => {
  assert.deepEqual([...MO.MEDIA_GROUP_MODES], ['none', 'kind', 'tag']);
  const flat = MO.groupMedia([med('a', 'a.mp4')], 'none');
  assert.equal(flat.groups.length, 1);
  assert.equal(flat.groups[0].key, null); // the GUI renders no header for it
  assert.equal(flat.groups[0].color, null);
  assert.deepEqual(flat.groups[0].media.map(m => m.id), ['a']);
  assert.deepEqual(flat.warnings, []);
  // an unknown mode warns and degrades to the flat list (a hand-edited
  // ui-prefs file can never break the panel)
  const junk = MO.groupMedia([med('a', 'a.mp4')], 'rating');
  assert.deepEqual(groupKeys(junk), [null]);
  assert.ok(junk.warnings.some(w => w.includes('not a known group mode')));
  // undefined/null mode: the GUI default state - flat, silently
  const quiet = MO.groupMedia([med('a', 'a.mp4')], undefined);
  assert.deepEqual(groupKeys(quiet), [null]);
  assert.deepEqual(quiet.warnings, []);
});

test('S50: kind groups follow the fixed video/image/audio order, unknown kinds and the empty bucket last', () => {
  const list = [
    med('v1', 'v1.mp4', { kind: 'video' }),
    med('i1', 'i1.png', { kind: 'image' }),
    med('a1', 'a1.mp3', { kind: 'audio' }),
    med('x1', 'x1.bin', { kind: 'gif' }),   // unknown kind
    med('j1', 'junk', { kind: '' }),        // empty/unknown-kind bucket
  ];
  const r = MO.groupMedia(list, 'kind');
  // known kinds first in the FIXED order (only the ones present), then the
  // other non-empty kinds ascending, the '' bucket LAST
  assert.deepEqual(groupKeys(r), ['video', 'image', 'audio', 'gif', '']);
  assert.deepEqual(r.groups.map(g => g.media.length), [1, 1, 1, 1, 1]);
  // the curated kind colors ride the groups
  const colorOf = (key) => r.groups.find(g => g.key === key).color;
  assert.equal(colorOf('video'), MO.MEDIA_GROUP_KIND_COLORS.video);
  assert.equal(colorOf('image'), MO.MEDIA_GROUP_KIND_COLORS.image);
  assert.equal(colorOf('audio'), MO.MEDIA_GROUP_KIND_COLORS.audio);
  // unknown + empty buckets take deterministic palette slots
  assert.ok(MO.MEDIA_GROUP_PALETTE.includes(colorOf('gif')));
  assert.ok(MO.MEDIA_GROUP_PALETTE.includes(colorOf('')));
  // kind normalization: case-insensitive ('VIDEO' merges into 'video')
  const mixed = MO.groupMedia([med('v', 'v.mp4', { kind: 'VIDEO' }), med('v2', 'v2.mp4')], 'kind');
  assert.deepEqual(groupKeys(mixed), ['video']);
  assert.equal(mixed.groups[0].media.length, 2);
});

test('S50: tag groups - multi-tag membership, per-media dedupe, untagged bucket, alphabetical order', () => {
  const list = [
    med('a', 'a.mp4', { tags: ['beach', 'drone'] }),
    med('b', 'b.mp4', { tags: ['Beach'] }),          // case-insensitive merge
    med('c', 'c.mp4', { tags: ['drone', 'drone'] }), // dedupe WITHIN one media
    med('d', 'd.mp4'),                               // no tags -> '' bucket
    med('e', 'e.mp4', { tags: ['', '   '] }),        // tags that normalize empty -> '' bucket
  ];
  const r = MO.groupMedia(list, 'tag');
  // non-empty keys alphabetical, the '' (untagged) bucket LAST
  assert.deepEqual(groupKeys(r), ['beach', 'drone', '']);
  const g = (key) => r.groups.find(x => x.key === key);
  assert.deepEqual(g('beach').media.map(m => m.id), ['a', 'b']);
  // a multi-tag clip appears in EVERY matching group (documented membership)
  assert.deepEqual(g('drone').media.map(m => m.id), ['a', 'c']);
  assert.deepEqual(g('').media.map(m => m.id), ['d', 'e']);
  // tag groups carry stable palette colors (no curated map)
  for (const grp of r.groups) assert.ok(MO.MEDIA_GROUP_PALETTE.includes(grp.color));
  // a library with no usable tags at all: one '' bucket, nothing else
  const none = MO.groupMedia([med('d', 'd.mp4')], 'tag');
  assert.deepEqual(groupKeys(none), ['']);
});

test('S50: colors are deterministic and palette-bound', () => {
  assert.ok(Array.isArray(MO.MEDIA_GROUP_PALETTE));
  assert.equal(MO.MEDIA_GROUP_PALETTE.length, 12);
  for (const key of ['beach', 'drone', 'video', '', 'zzz', '🎬🎬']) {
    assert.equal(MO.mediaGroupColor(key), MO.mediaGroupColor(key), 'unstable color for ' + key);
    assert.ok(MO.MEDIA_GROUP_PALETTE.includes(MO.mediaGroupColor(key)), 'off-palette for ' + key);
  }
  // junk keys hash deterministically too (null reads as the '' key)
  assert.equal(MO.mediaGroupColor(null), MO.mediaGroupColor(''));
  // the curated kind colors are palette members too
  for (const c of Object.values(MO.MEDIA_GROUP_KIND_COLORS)) {
    assert.ok(MO.MEDIA_GROUP_PALETTE.includes(c));
  }
});

test('S50: groupMedia is junk-tolerant, deterministic and pure', () => {
  // a non-array mediaList warns and yields NO groups (the repair register)
  const bad = MO.groupMedia('nope', 'kind');
  assert.deepEqual(bad.groups, []);
  assert.ok(bad.warnings.some(w => w.includes('not an array')));
  // non-object entries are skipped with one summary warning (the
  // smartAlbumQuery register)
  const r = MO.groupMedia([med('a', 'a.mp4'), null, 42, 'x'], 'kind');
  assert.ok(r.warnings.some(w => w.includes('skipped 3')));
  // determinism: identical inputs -> deep-equal output (twice)
  const list = [
    med('a', 'a.mp4', { tags: ['b', 'a'] }),
    med('b', 'b.mp4', { kind: 'audio' }),
  ];
  assert.deepEqual(MO.groupMedia(list, 'tag'), MO.groupMedia(list, 'tag'));
  assert.deepEqual(MO.groupMedia(list, 'kind'), MO.groupMedia(list, 'kind'));
  // purity: the inputs are never mutated (strict-mode frozen inputs make any
  // attempted mutation throw; the deep-equal pins the values regardless)
  const frozen = Object.freeze(list.map(m => Object.freeze(m)));
  const before = JSON.stringify(list);
  MO.groupMedia(frozen, 'tag');
  MO.groupMedia(frozen, 'kind');
  assert.equal(JSON.stringify(list), before, 'input objects mutated');
});