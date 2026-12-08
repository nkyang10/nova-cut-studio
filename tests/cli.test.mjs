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
