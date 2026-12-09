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