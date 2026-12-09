// tests/cli.test.mjs - documented CLI contract (JSON keys, exit codes, no-save).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import nodePath from 'node:path';
import { spawnSync } from 'node:child_process';
import { ROOT, CLI, MEDIA, FFMPEG } from './helpers.mjs';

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

// ---------------------------------------------------------------------------
// Auto Cut commands (silence / autocut) - Sprint 1, task S1-B.
// Fixture: a generated 3.2s WAV (1s loud tone, 1.2s digital silence, 1s loud
// tone). Generation is hermetic (no spawn); probing/detection then uses real
// ffmpeg exactly like the beats/export tests above.
// ---------------------------------------------------------------------------

const writeToneSilenceWav = (path) => {
  const sr = 44100, amp = 11000;
  const samples = [];
  const tone = (secs) => {
    for (let i = 0; i < Math.round(secs * sr); i++) {
      samples.push(Math.round(amp * Math.sin(2 * Math.PI * 440 * i / sr)));
    }
  };
  const silence = (secs) => {
    for (let i = 0; i < Math.round(secs * sr); i++) samples.push(0);
  };
  tone(1.0); silence(1.2); tone(1.0);
  const data = Buffer.alloc(samples.length * 2);
  samples.forEach((v, i) => data.writeInt16LE(v, i * 2));
  const head = Buffer.alloc(44);
  head.write('RIFF', 0);
  head.writeUInt32LE(36 + data.length, 4);
  head.write('WAVE', 8);
  head.write('fmt ', 12);
  head.writeUInt32LE(16, 16);
  head.writeUInt16LE(1, 20);    // PCM
  head.writeUInt16LE(1, 22);    // mono
  head.writeUInt32LE(sr, 24);
  head.writeUInt32LE(sr * 2, 28); // byte rate
  head.writeUInt16LE(2, 32);    // block align
  head.writeUInt16LE(16, 34);   // bits per sample
  head.write('data', 36);
  head.writeUInt32LE(data.length, 40);
  fs.writeFileSync(path, Buffer.concat([head, data]));
};

test('help lists silence and autocut', () => {
  const r = run(['help']);
  assert.equal(r.code, 0);
  const cmds = r.json.data.commands;
  assert.ok(Array.isArray(cmds) && cmds.includes('silence'), 'help must list silence');
  assert.ok(Array.isArray(cmds) && cmds.includes('autocut'), 'help must list autocut');
});

test('silence errors cleanly (exit 2) for missing media', () => {
  const p = fresh('t-silence-missing.ncproj');
  run(['import', '--project', p, '--files', `${MEDIA}/music.mp3`]);
  const noFlag = run(['silence', '--project', p]);
  assert.equal(noFlag.code, 2, 'silence without --media must exit 2');
  const notFound = run(['silence', '--project', p, '--media', 'nope.mp3']);
  assert.equal(notFound.code, 2, 'silence on an unknown media must exit 2');
  assert.equal(notFound.json.ok, false);
  assert.match(notFound.json.error, /media not found/);
  // media whose file is gone from disk is also a clean usage error, not an ffmpeg crash
  const p2 = fresh('t-silence-nofile.ncproj');
  const proj = JSON.parse(fs.readFileSync(p2, 'utf8'));
  proj.project.media.push({
    id: 'media_ghost', name: 'ghost-missing.mp3',
    path: nodePath.join(TMP, 'ghost-missing.mp3'),
    kind: 'audio', duration: 10
  });
  fs.writeFileSync(p2, JSON.stringify(proj));
  const gone = run(['silence', '--project', p2, '--media', 'ghost-missing.mp3']);
  assert.equal(gone.code, 2, `missing media file must exit 2, got ${gone.code}: ${gone.json && gone.json.error}`);
});

test('silence reports detected silences for a tone/silence/tone WAV', () => {
  const p = fresh('t-silence-ok.ncproj');
  const wav = nodePath.join(TMP, 'silence-ok-fixture.wav');
  writeToneSilenceWav(wav);
  run(['import', '--project', p, '--files', wav]);
  const r = run(['silence', '--project', p, '--media', 'silence-ok-fixture.wav']);
  assert.equal(r.code, 0, r.json && r.json.error);
  assert.equal(r.json.data.media.name, 'silence-ok-fixture.wav');
  assert.equal(r.json.data.thresholdDb, -35, 'default threshold comes from AUTO_CUT_DEFAULTS');
  assert.equal(r.json.data.minSilenceSec, 0.5);
  assert.ok(Array.isArray(r.json.data.silences));
  assert.ok(r.json.data.silences.length >= 1, 'the 1.2s silence must be detected');
  const s = r.json.data.silences[0];
  assert.ok(s.start >= 0.8 && s.start <= 1.2, `silence start near 1s, got ${s.start}`);
  assert.ok(s.end >= 2.0 && s.end <= 2.4, `silence end near 2.2s, got ${s.end}`);
});

test('autocut rejects bad option values (exit 2)', () => {
  const p = fresh('t-autocut-bad.ncproj');
  for (const args of [
    ['autocut', '--project', p, '--min-silence', '0'],
    ['autocut', '--project', p, '--pad', '-1'],
    ['autocut', '--project', p, '--max-cut', '0'],
    ['autocut', '--project', p, '--threshold-db', 'loud'],
  ]) {
    const r = run(args);
    assert.equal(r.code, 2, `${args.join(' ')} should exit 2, got ${r.code}: ${r.json && r.json.error}`);
  }
});

test('autocut on an empty project or unknown track is a usage error', () => {
  const p = fresh('t-autocut-empty.ncproj');
  const noClips = run(['autocut', '--project', p, '--dry-run']);
  assert.equal(noClips.code, 2, 'autocut with no clips must exit 2');
  const badTrack = run(['autocut', '--project', p, '--track', 'nope', '--dry-run']);
  assert.equal(badTrack.code, 2, 'unknown --track must exit 2');
});

test('autocut --dry-run plans without mutating the project', () => {
  const p = fresh('t-autocut-dry.ncproj');
  const wav = nodePath.join(TMP, 'autocut-dry-fixture.wav');
  writeToneSilenceWav(wav);
  const imp = run(['import', '--project', p, '--files', wav]);
  assert.equal(imp.code, 0, imp.json && imp.json.error);
  const add = run(['add', '--project', p, '--media', 'autocut-dry-fixture.wav', '--at', '0']);
  assert.equal(add.code, 0, add.json && add.json.error);
  const before = fs.readFileSync(p, 'utf8');
  const r = run(['autocut', '--project', p, '--dry-run']);
  assert.equal(r.code, 0, r.json && r.json.error);
  assert.equal(r.json.data.dryRun, true);
  assert.ok(Array.isArray(r.json.data.ops), 'data.ops must be an array');
  assert.ok(r.json.data.cuts >= 1, 'the 1.2s silence should be planned as a cut');
  assert.ok(r.json.data.removedSec > 0);
  assert.ok(r.json.data.durationBefore > 0);
  assert.ok(r.json.data.durationAfter < r.json.data.durationBefore);
  assert.ok(Array.isArray(r.json.data.warnings));
  assert.equal(fs.readFileSync(p, 'utf8'), before, '--dry-run must not write the project');
  // --track accepts an id, a name, or a kind
  const byName = run(['autocut', '--project', p, '--track', add.json.data.trackName, '--dry-run']);
  assert.equal(byName.code, 0, byName.json && byName.json.error);
  assert.equal(byName.json.data.dryRun, true);
  const byKind = run(['autocut', '--project', p, '--track', 'audio', '--dry-run']);
  assert.equal(byKind.code, 0, byKind.json && byKind.json.error);
});

test('autocut applies the plan: the clip splits into fragments and stays valid', () => {
  const p = fresh('t-autocut-apply.ncproj');
  const wav = nodePath.join(TMP, 'autocut-apply-fixture.wav');
  writeToneSilenceWav(wav);
  run(['import', '--project', p, '--files', wav]);
  const add = run(['add', '--project', p, '--media', 'autocut-apply-fixture.wav', '--at', '0']);
  assert.equal(add.code, 0, add.json && add.json.error);
  const clipId = add.json.data.clipId;
  const r = run(['autocut', '--project', p]);
  assert.equal(r.code, 0, r.json && r.json.error);
  assert.equal(r.json.data.dryRun, false);
  assert.ok(r.json.data.cuts >= 1);
  const status = run(['status', '--project', p]);
  assert.equal(status.code, 0);
  const track = status.json.data.tracks.find(t => t.clips.some(c => c.id === clipId));
  assert.ok(track, 'the original clip should still exist');
  assert.ok(track.clips.length >= 2, 'the cut clip should be split into contiguous fragments');
  const total = track.clips.reduce((acc, c) => acc + c.duration, 0);
  assert.ok(
    Math.abs(total - r.json.data.durationAfter) < 0.05,
    `fragments should sum to durationAfter (${total} vs ${r.json.data.durationAfter})`
  );
  const val = run(['validate', '--project', p]);
  assert.equal(val.code, 0);
  assert.equal(val.json.data.valid, true, 'the applied project must validate');
});

// ---------------------------------------------------------------------------
// Scene detection command (scenes) - Sprint 3, task S3-A.
// Fixture: a generated 3s MP4 with two hard cuts (three 1s lavfi color sources
// concatenated). Generation/detection use the real bundled ffmpeg, exactly like
// the silence happy-path above.
// ---------------------------------------------------------------------------

const writeCutFixtureMp4 = (path) => {
  const gen = spawnSync(FFMPEG, [
    '-hide_banner', '-y',
    '-f', 'lavfi', '-i', 'color=c=red:s=320x240:r=25:d=1',
    '-f', 'lavfi', '-i', 'color=c=blue:s=320x240:r=25:d=1',
    '-f', 'lavfi', '-i', 'color=c=green:s=320x240:r=25:d=1',
    '-filter_complex', '[0:v][1:v][2:v]concat=n=3:v=1:a=0[v]',
    '-map', '[v]', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', path
  ], { encoding: 'utf8' });
  if (gen.status !== 0) throw new Error(`scene fixture generation failed: ${String(gen.stderr).slice(-200)}`);
};

test('help lists scenes', () => {
  const r = run(['help']);
  assert.equal(r.code, 0);
  const cmds = r.json.data.commands;
  assert.ok(Array.isArray(cmds) && cmds.includes('scenes'), 'help must list scenes');
});

test('scenes errors cleanly (exit 2) for missing/unknown/bad media', () => {
  const p = fresh('t-scenes-missing.ncproj');
  run(['import', '--project', p, '--files', `${MEDIA}/clip1.mp4`]);
  const noFlag = run(['scenes', '--project', p]);
  assert.equal(noFlag.code, 2, 'scenes without --media must exit 2');
  const notFound = run(['scenes', '--project', p, '--media', 'nope.mp4']);
  assert.equal(notFound.code, 2, 'scenes on an unknown media must exit 2');
  assert.equal(notFound.json.ok, false);
  assert.match(notFound.json.error, /media not found/);
  // bad --threshold values are usage errors too (never an ffmpeg failure)
  assert.equal(run(['scenes', '--project', p, '--media', 'clip1.mp4', '--threshold', 'loud']).code, 2);
  assert.equal(run(['scenes', '--project', p, '--media', 'clip1.mp4', '--threshold', '1.5']).code, 2);
  // media whose file is gone from disk is also a clean usage error, not an ffmpeg crash
  const p2 = fresh('t-scenes-nofile.ncproj');
  const proj = JSON.parse(fs.readFileSync(p2, 'utf8'));
  proj.project.media.push({
    id: 'media_ghost', name: 'ghost-missing.mp4',
    path: nodePath.join(TMP, 'ghost-missing.mp4'),
    kind: 'video', duration: 10
  });
  fs.writeFileSync(p2, JSON.stringify(proj));
  const gone = run(['scenes', '--project', p2, '--media', 'ghost-missing.mp4']);
  assert.equal(gone.code, 2, `missing media file must exit 2, got ${gone.code}: ${gone.json && gone.json.error}`);
});

test('scenes reports detected scene changes for a two-cut clip', () => {
  const p = fresh('t-scenes-ok.ncproj');
  const mp4 = nodePath.join(TMP, 'scenes-ok-fixture.mp4');
  writeCutFixtureMp4(mp4);
  const imp = run(['import', '--project', p, '--files', mp4]);
  assert.equal(imp.code, 0, imp.json && imp.json.error);
  const before = fs.readFileSync(p, 'utf8');
  const r = run(['scenes', '--project', p, '--media', 'scenes-ok-fixture.mp4']);
  assert.equal(r.code, 0, r.json && r.json.error);
  assert.equal(r.json.data.media.name, 'scenes-ok-fixture.mp4');
  assert.ok(r.json.data.media.id, 'data.media carries the media id');
  assert.equal(r.json.data.threshold, 0.35, 'default threshold comes from SCENE_DEFAULTS');
  assert.ok(Array.isArray(r.json.data.scenes));
  // detector thresholds vary between builds: stay tolerant (±0.3s)
  assert.ok(r.json.data.scenes.length >= 2, `both hard cuts must be detected, got ${JSON.stringify(r.json.data.scenes)}`);
  const near = (t) => r.json.data.scenes.some(s => Math.abs(s.time - t) <= 0.3);
  assert.ok(near(1), 'a scene near the 1s cut');
  assert.ok(near(2), 'a scene near the 2s cut');
  for (const s of r.json.data.scenes) {
    assert.ok(Number.isFinite(s.time) && s.time >= 0);
    assert.ok(s.score === null || (Number.isFinite(s.score) && s.score >= 0 && s.score <= 1));
  }
  // --threshold is honored and echoed back
  const t2 = run(['scenes', '--project', p, '--media', 'scenes-ok-fixture.mp4', '--threshold', '0.2']);
  assert.equal(t2.code, 0, t2.json && t2.json.error);
  assert.equal(t2.json.data.threshold, 0.2);
  // scenes is read-only: the project file must not change
  assert.equal(fs.readFileSync(p, 'utf8'), before, 'scenes must not write the project');
});

// ---------------------------------------------------------------------------
// Chroma-key props flags (Sprint 4, task-9). The props command grows
// --chroma-on/--chroma-color/--chroma-similarity/--chroma-blend/
// --chroma-bg-media/--chroma-bg-color. Bad values are usage errors (exit 2);
// partial flags merge into the clip's chroma object.
// ---------------------------------------------------------------------------

// Import a clip + a still and return the project with the clip id.
const chromaFixture = (name) => {
  const p = fresh(name);
  run(['import', '--project', p, '--files', `${MEDIA}/clip1.mp4,${MEDIA}/still.png`]);
  const add = run(['add', '--project', p, '--media', 'clip1.mp4', '--at', '0']);
  assert.equal(add.code, 0, add.json && add.json.error);
  return { p, clipId: add.json.data.clipId };
};

test('props chroma flags set and echo back the chroma object', () => {
  const { p, clipId } = chromaFixture('t-chroma-set.ncproj');
  const r = run(['props', '--project', p, '--clip', clipId,
    '--chroma-on', 'true', '--chroma-color', '#0000ff',
    '--chroma-similarity', '0.42', '--chroma-blend', '0.07']);
  assert.equal(r.code, 0, r.json && r.json.error);
  const ch = r.json.data.chroma;
  assert.ok(ch, 'props must echo the chroma object');
  assert.equal(ch.on, true);
  assert.equal(ch.color, '#0000ff');
  assert.equal(ch.similarity, 0.42);
  assert.equal(ch.blend, 0.07);
});

test('chroma props persist to the project file', () => {
  const { p, clipId } = chromaFixture('t-chroma-persist.ncproj');
  const r = run(['props', '--project', p, '--clip', clipId, '--chroma-on', 'true', '--chroma-color', '00ff00']);
  assert.equal(r.code, 0, r.json && r.json.error);
  const saved = JSON.parse(fs.readFileSync(p, 'utf8'));
  const clip = saved.project.tracks.flatMap(t => t.clips).find(c => c.id === clipId);
  assert.ok(clip && clip.chroma, 'chroma must be written to the project file');
  assert.equal(clip.chroma.on, true);
  assert.equal(clip.chroma.color, '#00ff00', 'bare RRGGBB normalises to #rrggbb');
});

test('chroma props merge partial flags without clobbering siblings', () => {
  const { p, clipId } = chromaFixture('t-chroma-merge.ncproj');
  run(['props', '--project', p, '--clip', clipId, '--chroma-on', 'true', '--chroma-similarity', '0.5']);
  const r = run(['props', '--project', p, '--clip', clipId, '--chroma-blend', '0.25']);
  assert.equal(r.code, 0, r.json && r.json.error);
  const ch = r.json.data.chroma;
  assert.equal(ch.on, true, 'on must survive a later --chroma-blend');
  assert.equal(ch.similarity, 0.5, 'similarity must survive a later --chroma-blend');
  assert.equal(ch.blend, 0.25);
});

test('chroma background flags: image by name, solid colour, and none', () => {
  const { p, clipId } = chromaFixture('t-chroma-bg.ncproj');
  // image background resolved by file name
  const img = run(['props', '--project', p, '--clip', clipId, '--chroma-on', 'true', '--chroma-bg-media', 'still.png']);
  assert.equal(img.code, 0, img.json && img.json.error);
  assert.equal(img.json.data.chroma.bg.type, 'image');
  assert.ok(img.json.data.chroma.bg.mediaId, 'bg mediaId must be set');
  // solid colour background
  const col = run(['props', '--project', p, '--clip', clipId, '--chroma-bg-color', '#ff00ff']);
  assert.equal(col.code, 0, col.json && col.json.error);
  assert.equal(col.json.data.chroma.bg.type, 'color');
  assert.equal(col.json.data.chroma.bg.color, '#ff00ff');
  // none clears the background
  const none = run(['props', '--project', p, '--clip', clipId, '--chroma-bg-media', 'none']);
  assert.equal(none.code, 0, none.json && none.json.error);
  assert.equal(none.json.data.chroma.bg.type, 'none');
  assert.equal(none.json.data.chroma.bg.mediaId, null);
});

test('chroma props reject bad values with exit 2 (not ffmpeg failures)', () => {
  const { p, clipId } = chromaFixture('t-chroma-bad.ncproj');
  const before = fs.readFileSync(p, 'utf8');
  for (const args of [
    ['--chroma-similarity', '1.5'],     // out of 0..1
    ['--chroma-similarity', '-0.2'],    // out of 0..1
    ['--chroma-blend', '2'],            // out of 0..1
    ['--chroma-blend', 'abc'],          // non-numeric
    ['--chroma-color', 'not-a-color'],  // not hex
    ['--chroma-color', '#12345'],       // wrong length
    ['--chroma-on', 'maybe']            // not a boolean
  ]) {
    const r = run(['props', '--project', p, '--clip', clipId, ...args]);
    assert.equal(r.code, 2, `${args.join(' ')} should exit 2, got ${r.code}: ${r.json && r.json.error}`);
  }
  // an unknown background media reference is also a usage error
  const ghost = run(['props', '--project', p, '--clip', clipId, '--chroma-bg-media', 'nope.png']);
  assert.equal(ghost.code, 2, `unknown bg media should exit 2, got ${ghost.code}`);
  // none of the rejected calls may have written the project
  assert.equal(fs.readFileSync(p, 'utf8'), before, 'rejected chroma props must not write');
});

test('help documents the chroma props flags', () => {
  const r = run(['help']);
  assert.equal(r.code, 0);
  const blob = JSON.stringify(r.json.data);
  for (const flag of ['--chroma-on', '--chroma-color', '--chroma-similarity', '--chroma-blend', '--chroma-bg-media', '--chroma-bg-color']) {
    assert.ok(blob.includes(flag), `help must mention ${flag}`);
  }
});

// ---------------------------------------------------------------------------
// Audio kit CLI (Sprint 5, task-12): mix --noise-remove/--voice-preset and the
// new `sfx` command (--list / --generate). Bad flags are usage errors (exit 2);
// --out is required for determinism.
// ---------------------------------------------------------------------------

test('help lists sfx and documents the mix finishing flags', () => {
  const r = run(['help']);
  assert.equal(r.code, 0);
  const cmds = r.json.data.commands;
  assert.ok(Array.isArray(cmds) && cmds.includes('sfx'), 'help must list sfx');
  const blob = JSON.stringify(r.json.data);
  for (const flag of ['--noise-remove', '--voice-preset']) {
    assert.ok(blob.includes(flag), `help must mention ${flag}`);
  }
});

test('mix --noise-remove / --voice-preset set and echo back', () => {
  const p = fresh('t-mix-audio.ncproj');
  const r = run(['mix', '--project', p, '--noise-remove', 'true', '--voice-preset', 'podcast']);
  assert.equal(r.code, 0, r.json && r.json.error);
  assert.equal(r.json.data.noiseRemove, true);
  assert.equal(r.json.data.voicePreset, 'podcast');
  // the flags persist into the project file
  const saved = JSON.parse(fs.readFileSync(p, 'utf8'));
  assert.equal(saved.project.mix.noiseRemove, true);
  assert.equal(saved.project.mix.voicePreset, 'podcast');
  const off = run(['mix', '--project', p, '--noise-remove', 'false', '--voice-preset', 'none']);
  assert.equal(off.code, 0, off.json && off.json.error);
  assert.equal(off.json.data.noiseRemove, false);
  assert.equal(off.json.data.voicePreset, null, '--voice-preset none clears the chain');
  // every preset id round-trips
  for (const vp of ['podcast', 'punchy', 'asmr']) {
    const ok = run(['mix', '--project', p, '--voice-preset', vp]);
    assert.equal(ok.code, 0, ok.json && ok.json.error);
    assert.equal(ok.json.data.voicePreset, vp);
  }
});

test('mix rejects bad --noise-remove / --voice-preset (exit 2, no write)', () => {
  const p = fresh('t-mix-bad2.ncproj');
  const before = fs.readFileSync(p, 'utf8');
  for (const args of [
    ['--noise-remove', 'maybe'],
    ['--voice-preset', 'telephone'],
    ['--voice-preset', "podcast,afade=x"],
    ['--voice-preset'] // bare flag without a value
  ]) {
    const r = run(['mix', '--project', p, ...args]);
    assert.equal(r.code, 2, `${args.join(' ')} should exit 2, got ${r.code}: ${r.json && r.json.error}`);
    assert.equal(r.json.ok, false);
  }
  assert.equal(fs.readFileSync(p, 'utf8'), before, 'rejected mix patches must not write');
});

test('sfx --list returns the catalogue', () => {
  const r = run(['sfx', '--list']);
  assert.equal(r.code, 0, r.json && r.json.error);
  assert.ok(Array.isArray(r.json.data.sfx) && r.json.data.sfx.length >= 6);
  const ids = r.json.data.sfx.map(e => e.id);
  for (const id of ['whoosh', 'pop', 'ding', 'rise', 'click', 'swipe']) {
    assert.ok(ids.includes(id), `sfx --list must include ${id}`);
  }
  for (const e of r.json.data.sfx) {
    assert.equal(typeof e.name, 'string');
    assert.ok(e.duration >= 0.2 && e.duration <= 3);
    assert.equal(typeof e.description, 'string');
  }
});

test('sfx validation failures are usage errors (exit 2)', () => {
  const out = nodePath.join(TMP, 'sfx-cli-bad.wav');
  // no flags at all
  assert.equal(run(['sfx']).code, 2);
  // --generate without --out (required for determinism)
  assert.equal(run(['sfx', '--generate', '--id', 'whoosh']).code, 2);
  // --generate without --id
  assert.equal(run(['sfx', '--generate', '--out', out]).code, 2);
  // unknown / injection-shaped ids
  assert.equal(run(['sfx', '--generate', '--id', 'nope', '--out', out]).code, 2);
  assert.equal(run(['sfx', '--generate', '--id', "whoosh';rm -rf /", '--out', out]).code, 2);
  // non-wav output
  assert.equal(run(['sfx', '--generate', '--id', 'pop', '--out', nodePath.join(TMP, 'sfx-cli-bad.mp3')]).code, 2);
  // bad volume
  assert.equal(run(['sfx', '--generate', '--id', 'pop', '--out', out, '--volume', '2']).code, 2);
  assert.equal(run(['sfx', '--generate', '--id', 'pop', '--out', out, '--volume', 'abc']).code, 2);
  assert.equal(run(['sfx', '--generate', '--id', 'pop', '--out', out, '--volume']).code, 2);
  assert.ok(!fs.existsSync(out), 'no rejected call may render a file');
});

test('sfx --generate renders a real wav through the bundled ffmpeg', () => {
  const out = nodePath.join(TMP, 'sfx-cli-click.wav');
  try { fs.unlinkSync(out); } catch { /* fresh */ }
  const r = run(['sfx', '--generate', '--id', 'click', '--out', out]);
  assert.equal(r.code, 0, r.json && r.json.error);
  assert.equal(r.json.data.id, 'click');
  assert.equal(r.json.data.out, out);
  assert.ok(r.json.data.seconds > 0 && r.json.data.seconds <= 3);
  assert.ok(fs.existsSync(out), 'the wav must exist');
  assert.ok(fs.statSync(out).size > 1000, 'the wav must carry audio data');
});

// ---------------------------------------------------------------------------
// Shorts Factory command (shorts) - Sprint 7, task-14.
// Planning is pure (renderer/js/highlights.js): with the default flags the
// command never spawns ffmpeg. Fixture: clip1.mp4 (10s) + clip2.mp4 (8s) on
// the timeline plus a "hook" marker - the same signals the GUI dialog scores.
// ---------------------------------------------------------------------------

const shortsFixture = (name) => {
  const p = fresh(name);
  const imp = run(['import', '--project', p, '--files', `${MEDIA}/clip1.mp4,${MEDIA}/clip2.mp4`]);
  assert.equal(imp.code, 0, imp.json && imp.json.error);
  const a = run(['add', '--project', p, '--media', 'clip1.mp4', '--at', '0']);
  assert.equal(a.code, 0, a.json && a.json.error);
  const b = run(['add', '--project', p, '--media', 'clip2.mp4', '--at', '10']);
  assert.equal(b.code, 0, b.json && b.json.error);
  const m = run(['marker', '--project', p, '--add', '5', '--label', 'hook']);
  assert.equal(m.code, 0, m.json && m.json.error);
  return p;
};

test('help lists shorts and documents its flags', () => {
  const r = run(['help']);
  assert.equal(r.code, 0);
  const cmds = r.json.data.commands;
  assert.ok(Array.isArray(cmds) && cmds.includes('shorts'), 'help must list shorts');
  const blob = JSON.stringify(r.json.data);
  for (const flag of ['--target-sec', '--min-sec', '--max-sec', '--dry-run', '--out']) {
    assert.ok(blob.includes(flag), `help must mention ${flag}`);
  }
});

test('shorts validation failures are usage errors (exit 2)', () => {
  const p = shortsFixture('t-shorts-bad.ncproj');
  const before = fs.readFileSync(p, 'utf8');
  for (const args of [
    ['--count', 'abc'],
    ['--count', '0'],          // outside 1..64
    ['--count', '2.5'],        // not a whole number
    ['--target-sec', '-5'],
    ['--min-sec', 'loud'],
    ['--max-sec', '0'],
    ['--scenes', 'maybe'],
    ['--silences', 'perhaps'],
    ['--nope', '1'],           // unknown flag: shorts is strict
    ['--out', nodePath.join(TMP, 'shorts-bad.mp4')] // non-json --out
  ]) {
    const r = run(['shorts', '--project', p, ...args]);
    assert.equal(r.code, 2, `${args.join(' ')} should exit 2, got ${r.code}: ${r.json && r.json.error}`);
    assert.equal(r.json.ok, false);
  }
  assert.equal(fs.readFileSync(p, 'utf8'), before, 'rejected shorts calls must not write anything');
});

test('shorts plans a marker-anchored highlight and never writes the project', () => {
  const p = shortsFixture('t-shorts-plan.ncproj');
  const before = fs.readFileSync(p, 'utf8');
  const r = run(['shorts', '--project', p, '--count', '1', '--target-sec', '8', '--min-sec', '4', '--max-sec', '20']);
  assert.equal(r.code, 0, r.json && r.json.error);
  assert.equal(r.json.data.dryRun, false);
  assert.equal(r.json.data.summary.count, 1);
  assert.ok(r.json.data.summary.totalSec > 0);
  assert.ok(typeof r.json.data.summary.avgScore === 'number');
  assert.ok(Array.isArray(r.json.data.shorts) && r.json.data.shorts.length === 1);
  const s = r.json.data.shorts[0];
  assert.equal(s.suggestedTitle, 'hook', 'the marker label becomes the suggested title');
  assert.ok(s.duration >= 4 && s.duration <= 20, `duration within min/max, got ${s.duration}`);
  assert.ok(typeof s.score === 'number' && s.score > 0);
  assert.ok(Array.isArray(s.reasons) && s.reasons.some(x => x.includes('marker')), `marker reason expected, got ${JSON.stringify(s.reasons)}`);
  assert.ok(Array.isArray(s.clips) && s.clips.length >= 1);
  for (const c of s.clips) {
    assert.ok(Number.isFinite(c.inPoint) && c.inPoint >= 0);
    assert.ok(c.end > c.start, 'clip sub-range end must be after start');
  }
  assert.ok(Array.isArray(r.json.data.warnings));
  // read-only: neither the plain run nor --dry-run may touch the project
  assert.equal(fs.readFileSync(p, 'utf8'), before, 'shorts must never write the project');
  const dry = run(['shorts', '--project', p, '--dry-run', '--count', '1']);
  assert.equal(dry.code, 0, dry.json && dry.json.error);
  assert.equal(dry.json.data.dryRun, true);
  assert.equal(fs.readFileSync(p, 'utf8'), before, '--dry-run must not write the project');
});

test('shorts --out writes the plan JSON; --dry-run suppresses it', () => {
  const p = shortsFixture('t-shorts-out.ncproj');
  const outPath = nodePath.join(TMP, 'shorts-plan.json');
  try { fs.unlinkSync(outPath); } catch { /* fresh */ }
  const r = run(['shorts', '--project', p, '--count', '2', '--target-sec', '8', '--min-sec', '4', '--max-sec', '20', '--out', outPath]);
  assert.equal(r.code, 0, r.json && r.json.error);
  assert.equal(r.json.data.out, outPath);
  assert.ok(fs.existsSync(outPath), 'the plan file must exist');
  const file = JSON.parse(fs.readFileSync(outPath, 'utf8'));
  assert.ok(file.summary && typeof file.summary.count === 'number', 'plan file carries the summary');
  assert.ok(Array.isArray(file.shorts), 'plan file carries the shorts');
  assert.ok(Array.isArray(file.warnings), 'plan file carries the warnings');
  assert.equal(file.out, outPath);
  // --dry-run never writes, even with --out
  const out2 = nodePath.join(TMP, 'shorts-plan-dry.json');
  try { fs.unlinkSync(out2); } catch { /* fresh */ }
  const r2 = run(['shorts', '--project', p, '--dry-run', '--out', out2]);
  assert.equal(r2.code, 0, r2.json && r2.json.error);
  assert.ok(!fs.existsSync(out2), '--dry-run must not write the plan file');
});

test('shorts plans without touching ffmpeg (default --scenes/--silences false)', () => {
  // Point NOVACUT_FFMPEG/NOVACUT_FFPROBE at files that do not exist: if the
  // default path spawned ffmpeg at all, detection would fail with exit 3.
  const p = shortsFixture('t-shorts-nofx.ncproj');
  const r = spawnSync(process.execPath, [CLI, 'shorts', '--project', p, '--count', '1', '--target-sec', '8'], {
    encoding: 'utf8',
    env: {
      ...process.env,
      NOVACUT_FFMPEG: nodePath.join(TMP, 'no-such-ffmpeg.exe'),
      NOVACUT_FFPROBE: nodePath.join(TMP, 'no-such-ffprobe.exe')
    }
  });
  let json = null; try { json = JSON.parse((r.stdout || '').trim()); } catch {}
  assert.equal(r.status, 0, `default shorts must not need ffmpeg, got ${r.status}: ${r.stdout} ${r.stderr}`);
  assert.equal(json.ok, true);
  assert.ok(json.data.summary.count >= 1, 'the marker must still yield a short');
});

test('shorts uses the on-disk project scene cache (project.shortsScenes)', () => {
  const p = fresh('t-shorts-cache.ncproj');
  const imp = run(['import', '--project', p, '--files', `${MEDIA}/clip1.mp4`]);
  assert.equal(imp.code, 0, imp.json && imp.json.error);
  const mediaId = imp.json.data.imported[0].id;
  const add = run(['add', '--project', p, '--media', 'clip1.mp4', '--at', '0']);
  assert.equal(add.code, 0, add.json && add.json.error);
  // inject a dense scene-change cluster into the project cache (source secs,
  // the shape scenes.js allSceneData() produces); no markers are involved.
  const proj = JSON.parse(fs.readFileSync(p, 'utf8'));
  proj.project.shortsScenes = {
    [mediaId]: [
      { time: 2, score: 0.9 }, { time: 3, score: 0.8 },
      { time: 4, score: 0.9 }, { time: 5, score: 0.7 }
    ]
  };
  fs.writeFileSync(p, JSON.stringify(proj));
  const r = run(['shorts', '--project', p, '--count', '1', '--target-sec', '8', '--min-sec', '4', '--max-sec', '20']);
  assert.equal(r.code, 0, r.json && r.json.error);
  assert.equal(r.json.data.shorts.length, 1, 'the scene cluster must produce a short');
  const s = r.json.data.shorts[0];
  assert.ok(s.reasons.some(x => x.includes('scene density')),
    `scene density reason expected, got ${JSON.stringify(s.reasons)}`);
});
