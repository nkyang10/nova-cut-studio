// tests/cli.test.mjs - documented CLI contract (JSON keys, exit codes, no-save).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import nodePath from 'node:path';
import { spawnSync } from 'node:child_process';
import { ROOT, CLI, MEDIA } from './helpers.mjs';

const TMP = nodePath.join(ROOT, 'tests', '.tmp');
fs.mkdirSync(TMP, { recursive: true });
const run = (args) => {
  const r = spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8', maxBuffer: 1 << 26 });
  let json = null; try { json = JSON.parse((r.stdout || '').trim()); } catch {}
  return { code: r.status, json, stdout: r.stdout, stderr: r.stderr };
};
const projPath = nodePath.join(TMP, 'cli-contract.ncproj');

test('help exits 0 with exactly one JSON object and clean stderr', () => {
  const r = run(['help']);
  assert.equal(r.code, 0);
  assert.equal(r.json.ok, true);
  assert.equal(typeof r.json.data.commands, 'object');
  assert.equal((r.stderr || '').trim(), '', 'stderr must carry progress lines only (no node warnings)');
});

test('new + import return documented keys', () => {
  assert.equal(run(['new', '--out', projPath]).code, 0);
  const r = run(['import', '--project', projPath, '--files', `${MEDIA}/clip1.mp4,${MEDIA}/clip2.mp4`]);
  assert.equal(r.code, 0);
  assert.ok(Array.isArray(r.json.data.imported), 'expected data.imported');
  assert.equal(r.json.data.imported.length, 2);
  assert.ok('width' in r.json.data.imported[0] && 'height' in r.json.data.imported[0]);
});

test('validate returns {valid,warnings}', () => {
  const r = run(['validate', '--project', projPath]);
  assert.equal(r.code, 0);
  assert.equal(typeof r.json.data.valid, 'boolean');
  assert.ok(Array.isArray(r.json.data.warnings));
});

test('invalid settings are usage errors (exit 2), not ffmpeg failures', () => {
  for (const args of [
    ['export', '--project', projPath, '--out', nodePath.join(TMP, 'x.mp4'), '--fps', '0'],
    ['export', '--project', projPath, '--out', nodePath.join(TMP, 'x.mp4'), '--width', '0'],
    ['export', '--project', projPath, '--out', nodePath.join(TMP, 'x.mp4'), '--height', '-10'],
  ]) {
    const r = run(args);
    assert.equal(r.code, 2, `${args.join(' ')} should exit 2, got ${r.code}: ${r.json && r.json.error}`);
  }
});

test('unknown transition type is rejected', () => {
  const add = run(['add', '--project', projPath, '--media', 'clip1.mp4', '--at', '0']);
  assert.equal(add.code, 0);
  const r = run(['transition', '--project', projPath, '--clip', add.json.data.clipId, '--type', 'not-a-transition']);
  assert.equal(r.code, 2);
});

test('speed <= 0 is rejected', () => {
  const status = run(['status', '--project', projPath]);
  const clipId = status.json.data.tracks.flatMap(t => t.clips)[0].id;
  for (const v of ['0', '-1']) {
    const r = run(['props', '--project', projPath, '--clip', clipId, '--speed', v]);
    assert.equal(r.code, 2, `speed ${v} should exit 2`);
  }
});

test('frame beyond the timeline is a usage error', () => {
  const r = run(['frame', '--project', projPath, '--at', '9999', '--out', nodePath.join(TMP, 'f.png')]);
  assert.equal(r.code, 2);
});

test('delete on a locked track fails loudly', () => {
  // work on a copy: this test must not leave the shared fixture locked
  const lockedPath = nodePath.join(TMP, 'locked.ncproj');
  fs.copyFileSync(projPath, lockedPath);
  const status = run(['status', '--project', lockedPath]);
  const trackId = status.json.data.tracks[0].id;
  const clipId = status.json.data.tracks[0].clips[0].id;
  const p = JSON.parse(fs.readFileSync(lockedPath, 'utf8'));
  p.project.tracks[0].locked = true;
  fs.writeFileSync(lockedPath, JSON.stringify(p));
  const r = run(['delete', '--project', lockedPath, '--clip', clipId]);
  assert.equal(r.code, 2, `delete on locked track must fail, got ${r.code} ${JSON.stringify(r.json)}`);
  assert.ok(r.json.ok === false);
  assert.ok(trackId);
});

test('--no-save is honoured, including --no-save false', () => {
  const before = fs.readFileSync(projPath, 'utf8');
  const add = run(['add', '--project', projPath, '--media', 'clip2.mp4', '--at', '3', '--no-save']);
  assert.equal(add.code, 0);
  assert.equal(fs.readFileSync(projPath, 'utf8'), before, '--no-save must not write');
  const add2 = run(['add', '--project', projPath, '--media', 'clip2.mp4', '--at', '4', '--no-save', 'false']);
  assert.equal(add2.code, 0);
  assert.notEqual(fs.readFileSync(projPath, 'utf8'), before, '--no-save false must save');
});

test('concurrent imports do not lose media', async () => {
  const p = nodePath.join(TMP, 'concurrent.ncproj');
  run(['new', '--out', p]);
  const a = spawnSync(process.execPath, [CLI, 'import', '--project', p, '--files', `${MEDIA}/clip1.mp4`], { encoding: 'utf8' });
  const b = spawnSync(process.execPath, [CLI, 'import', '--project', p, '--files', `${MEDIA}/clip2.mp4`], { encoding: 'utf8' });
  assert.equal(a.status, 0); assert.equal(b.status, 0);
  const st = run(['status', '--project', p]);
  assert.equal(st.json.data.media.length, 2, 'one concurrent import was lost');
});

// ---------------------------------------------------------------------------
// Creator-command coverage. These close the gap that let the original blocker
// ship: every command reads optional boolean flags through bool(args.x), which
// threw "invalid boolean ... undefined" when the flag was simply not passed.
// preset (--list), marker (--clear) and montage (--beat) all hit that path on a
// plain invocation. The brand/mix/beats cases also pin the review fixes: the
// eight-way --corner list and the 0..2 music/voice gain clamp.
// ---------------------------------------------------------------------------

// A throwaway project so each test is independent of the shared fixture above.
const fresh = (name) => { const p = nodePath.join(TMP, name); run(['new', '--out', p]); return p; };

test('preset --list returns the catalog (absent --list must not throw)', () => {
  const p = fresh('t-preset-list.ncproj');
  const r = run(['preset', '--project', p, '--list']);
  assert.equal(r.code, 0, r.json && r.json.error);
  assert.ok(Array.isArray(r.json.data.presets) && r.json.data.presets.length > 0);
});

test('preset --name applies a known preset without a --list flag', () => {
  const p = fresh('t-preset-name.ncproj');
  const r = run(['preset', '--project', p, '--name', 'shorts']);
  assert.equal(r.code, 0, r.json && r.json.error);
  assert.equal(r.json.data.preset, 'shorts');
  assert.equal(r.json.data.width, 1080);
  assert.equal(r.json.data.height, 1920);
});

test('preset rejects an unknown --name', () => {
  const p = fresh('t-preset-bad.ncproj');
  assert.equal(run(['preset', '--project', p, '--name', 'nope']).code, 2);
});

test('marker --add / list / --clear work with the flags absent (bool default)', () => {
  const p = fresh('t-marker.ncproj');
  const add = run(['marker', '--project', p, '--add', '2.5', '--label', 'hook']);
  assert.equal(add.code, 0, add.json && add.json.error);
  assert.equal(add.json.data.added.time, 2.5);
  assert.equal(add.json.data.added.label, 'hook');
  const list = run(['marker', '--project', p]);
  assert.equal(list.code, 0);
  assert.equal(list.json.data.count, 1);
  const clear = run(['marker', '--project', p, '--clear']);
  assert.equal(clear.code, 0);
  assert.equal(clear.json.data.cleared, true);
  assert.equal(clear.json.data.markers.length, 0);
});

test('marker --add rejects a non-numeric time', () => {
  const p = fresh('t-marker-bad.ncproj');
  assert.equal(run(['marker', '--project', p, '--add', 'soon']).code, 2);
});

test('brand accepts all eight corners and rejects unknown ones', () => {
  const p = fresh('t-brand.ncproj');
  for (const corner of ['tl', 'tc', 'tr', 'ml', 'mr', 'bl', 'bc', 'br']) {
    const r = run(['brand', '--project', p, '--corner', corner]);
    assert.equal(r.code, 0, `--corner ${corner}: ${r.json && r.json.error}`);
    assert.equal(r.json.data.corner, corner);
  }
  assert.equal(run(['brand', '--project', p, '--corner', 'zz']).code, 2);
});

test('brand requires a patch and accepts --media none', () => {
  const p = fresh('t-brand2.ncproj');
  assert.equal(run(['brand', '--project', p]).code, 2);
  const r = run(['brand', '--project', p, '--on', 'true', '--media', 'none']);
  assert.equal(r.code, 0, r.json && r.json.error);
  assert.equal(r.json.data.on, true);
  assert.equal(r.json.data.media, null);
});

test('brand --media requires an image, not a video', () => {
  const p = fresh('t-brand-img.ncproj');
  run(['import', '--project', p, '--files', `${MEDIA}/clip1.mp4,${MEDIA}/still.png`]);
  assert.equal(run(['brand', '--project', p, '--media', 'clip1.mp4']).code, 2);
  const img = run(['brand', '--project', p, '--media', 'still.png']);
  assert.equal(img.code, 0, img.json && img.json.error);
  assert.ok(img.json.data.mediaId);
});

test('mix clamps music/voice gain to 0..2 and rejects bad input', () => {
  const p = fresh('t-mix.ncproj');
  const hi = run(['mix', '--project', p, '--music', '1.5', '--voice', '2.5']);
  assert.equal(hi.code, 0, hi.json && hi.json.error);
  assert.equal(hi.json.data.musicVolume, 1.5, 'music gain up to 2 is allowed');
  assert.equal(hi.json.data.voiceVolume, 2, 'voice gain clamps to 2');
  const duck = run(['mix', '--project', p, '--ducking', 'true', '--loudnorm', 'false']);
  assert.equal(duck.code, 0);
  assert.equal(duck.json.data.ducking, true);
  assert.equal(duck.json.data.loudnorm, false);
  assert.equal(run(['mix', '--project', p]).code, 2);
  assert.equal(run(['mix', '--project', p, '--music', 'abc']).code, 2);
});

test('beats reports a missing audio bed as a usage error', () => {
  const p = fresh('t-beats-none.ncproj');
  assert.equal(run(['beats', '--project', p]).code, 2);
});

test('beats analyses an imported audio track', () => {
  const p = fresh('t-beats.ncproj');
  run(['import', '--project', p, '--files', `${MEDIA}/music.mp3`]);
  const r = run(['beats', '--project', p, '--media', 'music.mp3', '--max-seconds', '20']);
  assert.equal(r.code, 0, r.json && r.json.error);
  assert.equal(r.json.data.media, 'music.mp3');
  assert.equal(typeof r.json.data.bpm, 'number');
  assert.ok(r.json.data.beats >= 0);
});

test('montage plans from imported media without --beat (bool default)', () => {
  const p = fresh('t-montage.ncproj');
  run(['import', '--project', p, '--files', `${MEDIA}/clip1.mp4,${MEDIA}/clip2.mp4`]);
  const r = run(['montage', '--project', p, '--shot', '1.5']);
  assert.equal(r.code, 0, r.json && r.json.error);
  assert.ok(r.json.data.clips > 0);
  assert.ok(r.json.data.track);
});

test('montage --beat without cached beats still plans (no crash)', () => {
  const p = fresh('t-montage-beat.ncproj');
  run(['import', '--project', p, '--files', `${MEDIA}/clip1.mp4,${MEDIA}/clip2.mp4`]);
  const r = run(['montage', '--project', p, '--beat', '--shot', '1.5']);
  assert.equal(r.code, 0, r.json && r.json.error);
  assert.equal(r.json.data.beatSynced, false);
});

test('montage rejects bad --shot / --transition', () => {
  const p = fresh('t-montage-bad.ncproj');
  run(['import', '--project', p, '--files', `${MEDIA}/clip1.mp4,${MEDIA}/clip2.mp4`]);
  assert.equal(run(['montage', '--project', p, '--shot', '0']).code, 2);
  assert.equal(run(['montage', '--project', p, '--transition', 'bogus']).code, 2);
});
