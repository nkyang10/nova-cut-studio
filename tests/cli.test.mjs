// tests/cli.test.mjs - documented CLI contract (JSON keys, exit codes, no-save).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import nodePath from 'node:path';
import { spawnSync } from 'node:child_process';
import { ROOT, CLI, MEDIA, FFMPEG, FFPROBE, core } from './helpers.mjs';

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

test('frame validates --quality like export (junk is exit 2, never silently ignored)', () => {
  const r = run(['frame', '--project', projPath, '--at', '0.1', '--out', nodePath.join(TMP, 'fq.png'), '--quality', 'junk']);
  assert.equal(r.code, 2);
  assert.match(r.json.error, /invalid --quality "junk"/);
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

test('montage reuses an existing music bed instead of duplicating it (D3)', () => {
  const p = fresh('t-montage-music.ncproj');
  run(['import', '--project', p, '--files', `${MEDIA}/clip1.mp4,${MEDIA}/clip2.mp4,${MEDIA}/music.mp3`]);
  run(['add', '--project', p, '--media', 'music.mp3', '--at', '0', '--track', 'audio']);
  const r = run(['montage', '--project', p, '--shot', '1.5', '--music', 'music.mp3']);
  assert.equal(r.code, 0, r.json && r.json.error);
  assert.equal(r.json.data.music.reused, true);
  const disk = JSON.parse(fs.readFileSync(p, 'utf8'));
  const proj = disk.project || disk;
  const beds = (proj.tracks || []).filter(t => t.kind === 'audio')
    .flatMap(t => t.clips || [])
    .filter(c => (proj.media || []).find(m => m.id === c.mediaId && m.name === 'music.mp3'));
  assert.equal(beds.length, 1, 'exactly one music bed after montage');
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

// ---------------------------------------------------------------------------
// Automation recipes (recipe) - Sprint 16, task-20.
// A recipe is a declarative .ncrecipe JSON workflow replayed through the SAME
// command handlers the individual CLI commands use. Fixtures are synthetic
// projects written directly (no ffprobe): preset/props/mix/subtitle-style/
// brand/trim/split steps never touch media files, so everything below stays
// ffmpeg-free except the explicit autocut exit-3 case. Determinism: recipes
// that create no entities (uid-free) must end byte-identical on two copies.
// ---------------------------------------------------------------------------

const recipeClip = (id, mediaId, start, duration) => ({
  id, mediaId, start, inPoint: 0, duration, speed: 1, volume: 1, opacity: 1, muted: false,
  transform: { x: 0, y: 0, scale: 1, rotation: 0 }, fadeIn: 0, fadeOut: 0,
  title: { on: false, text: '', x: 960, y: 540, size: 64, color: '#ffffff' }, transition: null
});

// Synthetic project: 2 video clips + 1 audio clip with known ids (13s timeline).
const recipeFixture = (name) => {
  const p = nodePath.join(TMP, name);
  const proj = {
    format: 'novacut-project', version: 2,
    project: {
      name: 'recipe-fixture', width: 1920, height: 1080, fps: 30, preset: 'youtube',
      tracks: [
        { id: 'track_v1', kind: 'video', name: 'Video 1', height: 64, muted: false, locked: false, visible: true,
          clips: [recipeClip('clip_a', 'media_a', 0, 6), recipeClip('clip_b', 'media_a', 8, 5)] },
        { id: 'track_a1', kind: 'audio', name: 'Music', role: 'music', height: 48, muted: false, locked: false, visible: true,
          clips: [recipeClip('clip_snd', 'media_snd', 0, 12)] }
      ],
      media: [
        { id: 'media_a', path: `${MEDIA}/clip1.mp4`, name: 'clip1.mp4', kind: 'video', duration: 30, width: 1920, height: 1080, fps: 30, hasVideo: true, hasAudio: true, thumbUrl: null },
        { id: 'media_snd', path: `${MEDIA}/music.mp3`, name: 'music.mp3', kind: 'audio', duration: 30, hasVideo: false, hasAudio: true, thumbUrl: null }
      ],
      subtitles: [],
      subtitleStyle: { on: true, size: 48, color: '#ffffff', bottom: 60, outline: true, bg: false, bgColor: '#FF8FC7', bgOpacity: 0.9, animation: 'fade', uppercase: false, style: 'classic' },
      markers: [],
      brand: { on: false, mediaId: null, corner: 'br', margin: 48, scale: 0.16, opacity: 0.9 },
      mix: { ducking: false, loudnorm: false, musicVolume: 1, voiceVolume: 1, noiseRemove: false, voicePreset: null },
      beats: null
    }
  };
  fs.writeFileSync(p, JSON.stringify(proj, null, 2));
  return p;
};

const writeRecipe = (name, recipe) => {
  const p = nodePath.join(TMP, name);
  fs.writeFileSync(p, typeof recipe === 'string' ? recipe : JSON.stringify(recipe));
  return p;
};

// uid-free pack: every step is deterministic, so two identical copies of a
// project must end byte-identical after a run.
const recipeDetPack = () => writeRecipe('t-recipe-det-pack.ncrecipe', {
  format: 'novacut-recipe', version: 1, name: 'determinism pack',
  steps: [
    { op: 'preset', args: { name: 'shorts' } },
    { op: 'props', args: { scope: 'all', fit: 'blur' } },
    { op: 'props', args: { clip: 'clip_a', volume: 0.8 } },
    { op: 'mix', args: { ducking: true, loudnorm: true, 'noise-remove': true } },
    { op: 'subtitle-style', args: { style: 'punchy', uppercase: true } },
    { op: 'brand', args: { corner: 'br', scale: 0.2, opacity: 0.8, margin: 40 } }
  ]
});

test('help lists recipe and documents its modes', () => {
  const r = run(['help']);
  assert.equal(r.code, 0);
  const cmds = r.json.data.commands;
  assert.ok(Array.isArray(cmds) && cmds.includes('recipe'), 'help must list recipe');
  const blob = JSON.stringify(r.json.data);
  for (const flag of ['--check', '--run', '--dry-run', 'ncrecipe']) {
    assert.ok(blob.includes(flag), `help must mention ${flag}`);
  }
});

test('recipe --list returns the four built-in packs and the schema doc', () => {
  const r = run(['recipe', '--list']);
  assert.equal(r.code, 0, r.json && r.json.error);
  assert.equal(r.json.data.recipes.length, 4, 'exactly four built-ins');
  const ids = r.json.data.recipes.map(x => x.id).sort();
  assert.deepEqual(ids, ['caption-punchy-pack', 'clean-audio-pack', 'shorts-repurpose-pack', 'vertical-reframe-pack']);
  for (const rec of r.json.data.recipes) {
    assert.equal(typeof rec.name, 'string');
    assert.equal(typeof rec.description, 'string');
    assert.ok(rec.steps >= 1);
    assert.ok(Array.isArray(rec.ops) && rec.ops.length === rec.steps);
  }
  assert.equal(r.json.data.schema.format, 'novacut-recipe');
  assert.equal(r.json.data.schema.version, 1);
  const ops = r.json.data.schema.ops.map(o => o.op);
  for (const op of ['preset', 'import', 'add', 'split', 'trim', 'move', 'props', 'transition', 'delete',
    'subtitle-add', 'subtitle-import', 'subtitle-style', 'marker', 'brand', 'mix', 'autocut',
    'template-insert', 'scenes-info']) {
    assert.ok(ops.includes(op), `schema must document ${op}`);
  }
});

test('built-in recipes self-validate and use only id-free ops', async () => {
  const lib = await core('recipes');
  for (const [id, rec] of Object.entries(lib.BUILTIN_RECIPES)) {
    const v = lib.validateRecipe(rec);
    assert.equal(v.valid, true, `${id}: ${v.errors.join('; ')}`);
  }
  const s = lib.recipeSummary(lib.BUILTIN_RECIPES['vertical-reframe-pack']);
  assert.equal(s.steps, 2);
  assert.deepEqual(s.ops, ['preset', 'props']);
});

test('recipe --check accepts a valid recipe (exit 0) and rejects invalid ones (exit 2)', () => {
  const good = writeRecipe('t-recipe-good.ncrecipe', {
    format: 'novacut-recipe', version: 1, name: 'check pack',
    steps: [{ op: 'mix', args: { ducking: true } }]
  });
  const ok = run(['recipe', '--check', good]);
  assert.equal(ok.code, 0, ok.json && ok.json.error);
  assert.equal(ok.json.data.valid, true);
  assert.deepEqual(ok.json.data.errors, []);
  assert.ok(Array.isArray(ok.json.data.warnings));

  // warnings channel: unknown top-level/step keys warn but stay valid
  const junky = writeRecipe('t-recipe-junky.ncrecipe', {
    format: 'novacut-recipe', version: 1, name: 'junky', extraTop: 1,
    steps: [{ op: 'mix', args: { ducking: true }, extraStep: 2 }]
  });
  const rj = run(['recipe', '--check', junky]);
  assert.equal(rj.code, 0, rj.json && rj.json.error);
  assert.ok(rj.json.data.warnings.length >= 2, 'unknown keys must warn');

  // unknown op -> exit 2, errors listed on the error response
  const badOp = writeRecipe('t-recipe-badop.ncrecipe', {
    format: 'novacut-recipe', version: 1, name: 'x', steps: [{ op: 'nope', args: {} }]
  });
  const r1 = run(['recipe', '--check', badOp]);
  assert.equal(r1.code, 2);
  assert.equal(r1.json.ok, false);
  assert.ok(r1.json.warnings.some(w => /unknown op/i.test(w)), 'validation errors must be listed');

  // wrong format / version / missing name
  const r2 = run(['recipe', '--check', writeRecipe('t-recipe-wrong.ncrecipe',
    '{"format":"other","version":2,"steps":[]}')]);
  assert.equal(r2.code, 2);
  assert.ok(r2.json.warnings.some(w => /format/.test(w)));
  assert.ok(r2.json.warnings.some(w => /version/.test(w)));
  assert.ok(r2.json.warnings.some(w => /name/.test(w)));

  // __proto__ injection anywhere is refused (strict), no prototype pollution
  const evil = writeRecipe('t-recipe-evil.ncrecipe',
    '{"format":"novacut-recipe","version":1,"name":"evil","steps":[{"op":"mix","args":{"__proto__":{"polluted":true}}}]}');
  const r3 = run(['recipe', '--check', evil]);
  assert.equal(r3.code, 2);
  assert.ok(r3.json.warnings.some(w => /__proto__|forbidden/i.test(w)));
  assert.equal(Object.prototype.polluted, undefined, 'no prototype pollution');

  // missing file / broken JSON / bare --check flag
  assert.equal(run(['recipe', '--check', nodePath.join(TMP, 'no-such-recipe.ncrecipe')]).code, 2);
  assert.equal(run(['recipe', '--check', writeRecipe('t-recipe-badjson.ncrecipe', '{not json')]).code, 2);
  assert.equal(run(['recipe', '--check']).code, 2);
});

test('recipe --run executes steps through the command handlers and auto-saves', () => {
  const p = recipeFixture('t-recipe-run.ncproj');
  const rec = writeRecipe('t-recipe-run.ncrecipe', {
    format: 'novacut-recipe', version: 1, name: 'run pack',
    steps: [
      { op: 'preset', args: { name: 'shorts' } },
      { op: 'props', args: { scope: 'all', fit: 'blur' } },
      { op: 'props', args: { clip: 'clip_a', volume: 0.8 } },
      { op: 'trim', args: { clip: 'clip_b', start: 8, end: 12 } },
      { op: 'mix', args: { ducking: true, loudnorm: true, 'noise-remove': true } },
      { op: 'subtitle-style', args: { style: 'punchy', uppercase: true } },
      { op: 'brand', args: { corner: 'br', scale: 0.2, opacity: 0.8, margin: 40 } },
      { op: 'split', args: { clip: 'clip_a', at: 3 } },
      { op: 'marker', args: { add: 2.5, label: 'hook' } },
      { op: 'subtitle-add', args: { start: 1, end: 3, text: 'hello recipes' } },
      { op: 'template-insert', args: { anything: 1 } }
    ]
  });
  const r = run(['recipe', '--run', rec, '--project', p]);
  assert.equal(r.code, 0, r.json && r.json.error);
  const d = r.json.data;
  assert.equal(d.recipe, 'run pack');
  assert.equal(d.steps, 11);
  assert.equal(d.results.length, 11);
  assert.ok(d.results.every(x => x.ok === true), JSON.stringify(d.results));
  assert.equal(d.saved, true);
  assert.equal(d.dryRun, false);
  assert.equal(d.durationBefore, 13, 'clip_b ended at 13s');
  assert.equal(d.durationAfter, 12, 'the trim step shortened the timeline');
  assert.ok(d.warnings.some(w => /template-insert/.test(w)), 'noop op must warn');
  const saved = JSON.parse(fs.readFileSync(p, 'utf8'));
  assert.equal(saved.project.width, 1080);
  assert.equal(saved.project.height, 1920);
  assert.equal(saved.project.preset, 'shorts');
  const video = saved.project.tracks.find(t => t.id === 'track_v1');
  assert.equal(video.clips.length, 3, 'split clip_a -> 2 fragments + clip_b');
  assert.ok(video.clips.every(c => c.fit === 'blur'), 'scope:all fit applies to every clip');
  assert.equal(video.clips.find(c => c.id === 'clip_b').duration, 4, 'trim step');
  assert.equal(video.clips.find(c => c.start === 0).volume, 0.8, 'explicit-clip props step');
  assert.equal(saved.project.tracks.find(t => t.id === 'track_a1').clips[0].fit, 'blur', 'audio-track clips too');
  assert.equal(saved.project.mix.ducking, true);
  assert.equal(saved.project.mix.loudnorm, true);
  assert.equal(saved.project.mix.noiseRemove, true);
  assert.equal(saved.project.subtitleStyle.style, 'punchy');
  assert.equal(saved.project.subtitleStyle.uppercase, true);
  assert.equal(saved.project.brand.corner, 'br');
  assert.equal(saved.project.brand.scale, 0.2);
  assert.equal(saved.project.markers.length, 1);
  assert.equal(saved.project.markers[0].label, 'hook');
  assert.equal(saved.project.subtitles.length, 1);
  assert.equal(saved.project.subtitles[0].text, 'hello recipes');
});

test('recipe --run is deterministic: two identical copies end byte-identical', () => {
  const det = recipeDetPack();
  const a = recipeFixture('t-recipe-det-a.ncproj');
  const b = recipeFixture('t-recipe-det-b.ncproj');
  const ra = run(['recipe', '--run', det, '--project', a]);
  const rb = run(['recipe', '--run', det, '--project', b]);
  assert.equal(ra.code, 0, ra.json && ra.json.error);
  assert.equal(rb.code, 0, rb.json && rb.json.error);
  assert.equal(fs.readFileSync(a, 'utf8'), fs.readFileSync(b, 'utf8'), 'double-run equality');
});

test('recipe --run --dry-run / --no-save never write the project but still report results', () => {
  const det = recipeDetPack();
  const p = recipeFixture('t-recipe-dry.ncproj');
  const before = fs.readFileSync(p, 'utf8');
  const dry = run(['recipe', '--run', det, '--project', p, '--dry-run']);
  assert.equal(dry.code, 0, dry.json && dry.json.error);
  assert.equal(dry.json.data.dryRun, true);
  assert.equal(dry.json.data.saved, false);
  assert.equal(dry.json.data.results.length, 6);
  assert.ok(dry.json.data.results.every(x => x.ok === true));
  assert.equal(fs.readFileSync(p, 'utf8'), before, '--dry-run must not write');
  const ns = run(['recipe', '--run', det, '--project', p, '--no-save']);
  assert.equal(ns.code, 0, ns.json && ns.json.error);
  assert.equal(ns.json.data.saved, false);
  assert.equal(fs.readFileSync(p, 'utf8'), before, '--no-save must not write');
});

test('recipe --run failure modes are usage errors (exit 2)', () => {
  const p = recipeFixture('t-recipe-bad.ncproj');
  const before = fs.readFileSync(p, 'utf8');
  const rec = writeRecipe('t-recipe-bad-ops.ncrecipe', {
    format: 'novacut-recipe', version: 1, name: 'x',
    steps: [{ op: 'mix', args: { ducking: true } }]
  });
  // missing --project
  assert.equal(run(['recipe', '--run', rec]).code, 2, 'missing --project must exit 2');
  // unknown op validates before anything runs
  const badOp = writeRecipe('t-recipe-bad-op.ncrecipe', {
    format: 'novacut-recipe', version: 1, name: 'x', steps: [{ op: 'teleport', args: {} }]
  });
  const r1 = run(['recipe', '--run', badOp, '--project', p]);
  assert.equal(r1.code, 2);
  assert.match(r1.json.error, /unknown op/);
  // step failure: the FIRST step fails -> nothing is written
  const ghost = writeRecipe('t-recipe-ghost.ncrecipe', {
    format: 'novacut-recipe', version: 1, name: 'ghost',
    steps: [{ op: 'split', args: { clip: 'no-such-clip', at: 1 } }]
  });
  const r2 = run(['recipe', '--run', ghost, '--project', p]);
  assert.equal(r2.code, 2);
  assert.match(r2.json.error, /failed at step 1\/1 "split"/);
  assert.match(r2.json.error, /clip not found/);
  assert.equal(fs.readFileSync(p, 'utf8'), before, 'a failed first step must not write');
  // missing recipe file / bare recipe / unknown flag
  assert.equal(run(['recipe', '--run', nodePath.join(TMP, 'ghost.ncrecipe'), '--project', p]).code, 2);
  assert.equal(run(['recipe', '--project', p]).code, 2);
  assert.equal(run(['recipe', '--list', '--nope', '1']).code, 2);
});

test('recipe autocut step surfaces ffmpeg failures as exit 3', () => {
  const p = recipeFixture('t-recipe-autocut.ncproj');
  const rec = writeRecipe('t-recipe-autocut.ncrecipe', {
    format: 'novacut-recipe', version: 1, name: 'ac', steps: [{ op: 'autocut', args: {} }]
  });
  const r = spawnSync(process.execPath, [CLI, 'recipe', '--run', rec, '--project', p], {
    encoding: 'utf8',
    env: { ...process.env, NOVACUT_FFMPEG: nodePath.join(TMP, 'no-such-ffmpeg.exe') }
  });
  let json = null; try { json = JSON.parse((r.stdout || '').trim()); } catch {}
  assert.equal(r.status, 3, `autocut ffmpeg failure must exit 3, got ${r.status}: ${r.stdout}`);
  assert.equal(json.ok, false);
  assert.match(json.error, /failed at step 1\/1 "autocut"/);
});

test('props scope:"all" honors a track filter and skips locked tracks with a warning', () => {
  const p = recipeFixture('t-recipe-scope.ncproj');
  // lock the audio track: its clip must stay untouched, with a warning
  const proj = JSON.parse(fs.readFileSync(p, 'utf8'));
  proj.project.tracks.find(t => t.id === 'track_a1').locked = true;
  fs.writeFileSync(p, JSON.stringify(proj));
  const rec = writeRecipe('t-recipe-scope.ncrecipe', {
    format: 'novacut-recipe', version: 1, name: 'scope',
    steps: [{ op: 'props', args: { scope: 'all', fit: 'cover' } }]
  });
  const r = run(['recipe', '--run', rec, '--project', p]);
  assert.equal(r.code, 0, r.json && r.json.error);
  const data = r.json.data.results[0].data;
  assert.equal(data.applied, 2, 'only the two video clips');
  assert.ok(r.json.data.warnings.some(w => /locked/i.test(w)), 'locked track must warn');
  const saved = JSON.parse(fs.readFileSync(p, 'utf8'));
  const video = saved.project.tracks.find(t => t.id === 'track_v1');
  assert.ok(video.clips.every(c => c.fit === 'cover'));
  assert.equal(saved.project.tracks.find(t => t.id === 'track_a1').clips[0].fit, 'contain', 'locked track clip untouched');
});

test('recipe subtitle-import step imports cues from an srt file', () => {
  const p = recipeFixture('t-recipe-srt.ncproj');
  const rec = writeRecipe('t-recipe-srt.ncrecipe', {
    format: 'novacut-recipe', version: 1, name: 'srt',
    steps: [{ op: 'subtitle-import', args: { file: `${MEDIA}/sample.srt` } }]
  });
  const r = run(['recipe', '--run', rec, '--project', p]);
  assert.equal(r.code, 0, r.json && r.json.error);
  assert.equal(r.json.data.results[0].op, 'subtitle-import');
  const saved = JSON.parse(fs.readFileSync(p, 'utf8'));
  assert.ok(saved.project.subtitles.length >= 1, 'the srt import must add cues');
});

test('built-in packs run on any project without ffmpeg or clip ids', async () => {
  const lib = await core('recipes');
  const env = {
    ...process.env,
    NOVACUT_FFMPEG: nodePath.join(TMP, 'no-such-ffmpeg.exe'),
    NOVACUT_FFPROBE: nodePath.join(TMP, 'no-such-ffprobe.exe')
  };
  for (const [id, rec] of Object.entries(lib.BUILTIN_RECIPES)) {
    const p = recipeFixture(`t-recipe-builtin-${id}.ncproj`);
    const file = writeRecipe(`t-recipe-builtin-${id}.ncrecipe`, rec);
    const r = spawnSync(process.execPath, [CLI, 'recipe', '--run', file, '--project', p], { encoding: 'utf8', env });
    let json = null; try { json = JSON.parse((r.stdout || '').trim()); } catch {}
    assert.equal(r.status, 0, `${id} must not need ffmpeg, got ${r.status}: ${r.stdout} ${r.stderr}`);
    assert.equal(json.ok, true);
    assert.equal(json.data.results.length, rec.steps.length);
    assert.ok(json.data.results.every(x => x.ok === true));
    const saved = JSON.parse(fs.readFileSync(p, 'utf8'));
    if (id === 'vertical-reframe-pack') {
      assert.equal(saved.project.width, 1080);
      assert.equal(saved.project.height, 1920);
      assert.ok(saved.project.tracks.flatMap(t => t.clips).every(c => c.fit === 'blur'));
    }
    if (id === 'caption-punchy-pack') {
      assert.equal(saved.project.subtitleStyle.style, 'punchy');
      assert.equal(saved.project.subtitleStyle.uppercase, true);
    }
    if (id === 'clean-audio-pack') {
      assert.equal(saved.project.mix.ducking, true);
      assert.equal(saved.project.mix.loudnorm, true);
      assert.equal(saved.project.mix.noiseRemove, true);
    }
  }
  // an EMPTY (brand-new) project must also run every pack (zero clips -> warning)
  const empty = fresh('t-recipe-empty.ncproj');
  for (const [id, rec] of Object.entries(lib.BUILTIN_RECIPES)) {
    const file = writeRecipe(`t-recipe-empty-${id}.ncrecipe`, rec);
    const r = spawnSync(process.execPath, [CLI, 'recipe', '--run', file, '--project', empty], { encoding: 'utf8', env });
    let json = null; try { json = JSON.parse((r.stdout || '').trim()); } catch {}
    assert.equal(r.status, 0, `${id} on an empty project must exit 0, got ${r.status}: ${r.stdout}`);
    assert.equal(json.ok, true);
  }
});

// ---------------------------------------------------------------------------
// Sprint 10 (Color Studio, task-23): pack LUTs travel the text temp-file
// channel, but ffmpeg's lut3d picks its parser from the FILE EXTENSION
// (.cube/.dat/.3dl/.m3d/.csp only - a .txt path dies with "Unrecognized
// '.txt' file type", verified on the bundled 6.1.1). prepareTextFiles must
// therefore write lut: ids as .cube files. A one-frame CLI render with an
// active pack LUT pins the whole chain (collectTexts -> prepareTextFiles ->
// lut3d=file=) end to end through the public command seam; before the
// extension fix this exact command failed.
// ---------------------------------------------------------------------------
test('frame render with an active pack LUT succeeds (lut temp files keep .cube)', {
  skip: !fs.existsSync(FFMPEG) ? 'bundled ffmpeg not available' : false
}, () => {
  const p = fresh('cli-lut-frame.ncproj');
  const imp = run(['import', '--project', p, '--files', `${MEDIA}/clip1.mp4`]);
  assert.equal(imp.code, 0);
  const add = run(['add', '--project', p, '--media', 'clip1.mp4', '--at', '0']);
  assert.equal(add.code, 0);
  assert.ok(add.json.data.clipId);
  // the props command has no color flags yet - set the grade on the fixture
  const clipId = add.json.data.clipId;
  const proj = JSON.parse(fs.readFileSync(p, 'utf8'));
  proj.project.tracks.find(t => t.clips.some(c => c.id === clipId)).clips
    .find(c => c.id === clipId).color = {
    on: true, exposure: 0.2, contrast: 0, saturation: 0, temperature: 0.3, lut: 'teal-orange'
  };
  fs.writeFileSync(p, JSON.stringify(proj));
  const out = nodePath.join(TMP, 'cli-lut-frame.png');
  if (fs.existsSync(out)) fs.unlinkSync(out);
  const r = run(['frame', '--project', p, '--at', '0.5', '--out', out, '--width', '160', '--height', '90']);
  assert.equal(r.code, 0, `frame render with pack LUT failed: ${JSON.stringify(r.json)} ${(r.stderr || '').slice(-400)}`);
  assert.ok(fs.existsSync(out), 'frame PNG must exist');
});

// ---------------------------------------------------------------------------
// transcript-import - Sprint 11B, task-27. Hermetic: a synthetic project
// written directly (no ffprobe) + a whisper-style JSON temp file. The words
// layer is asserted through the saved project JSON (subtitle-list does not
// expose it) plus the documented data contract { imported, cues, warnings }.
// ---------------------------------------------------------------------------

const transcriptFixture = (name) => {
  const p = nodePath.join(TMP, name);
  const proj = {
    format: 'novacut-project', version: 2,
    project: {
      name: 'transcript-fixture', width: 1920, height: 1080, fps: 30, preset: 'youtube',
      tracks: [
        { id: 'track_v1', kind: 'video', name: 'Video 1', height: 64, muted: false, locked: false, visible: true, clips: [] },
        { id: 'track_a1', kind: 'audio', name: 'Voice', role: 'voice', height: 48, muted: false, locked: false, visible: true, clips: [] }
      ],
      media: [],
      subtitles: [
        { id: 'cue_1', start: 0, end: 2, text: 'hello bright world' },
        { id: 'cue_2', start: 2, end: 4.5, text: 'second cue here' },
        { id: 'cue_3', start: 4.5, end: 7, text: '' }
      ],
      subtitleStyle: { on: true, size: 48, color: '#ffffff', bottom: 60, outline: true, bg: false, bgColor: '#FF8FC7', bgOpacity: 0.9, animation: 'fade', uppercase: false, style: 'classic' },
      markers: [],
      brand: { on: false, mediaId: null, corner: 'br', margin: 48, scale: 0.16, opacity: 0.9 },
      mix: { ducking: false, loudnorm: false, musicVolume: 1, voiceVolume: 1, noiseRemove: false, voicePreset: null },
      beats: null
    }
  };
  fs.writeFileSync(p, JSON.stringify(proj, null, 2));
  return p;
};

const wordsJson = (name, words) => {
  const p = nodePath.join(TMP, name);
  fs.writeFileSync(p, JSON.stringify({ words }));
  return p;
};

const transcriptWords = [
  { word: 'hello', start: 0.0, end: 0.5 },
  { word: 'bright', start: 0.6, end: 1.1 },
  { word: 'world', start: 1.2, end: 1.9 },
  { word: 'second', start: 2.1, end: 2.6 },
  { word: 'cue', start: 2.7, end: 3.2 },
  { word: 'here', start: 3.3, end: 4.4 }
];

test('transcript-import attaches word timings to cues in order', () => {
  const p = transcriptFixture('t-transcript-main.ncproj');
  const f = wordsJson('t-transcript-main.json', transcriptWords);
  const r = run(['transcript-import', '--project', p, '--file', f]);
  assert.equal(r.code, 0, r.json && r.json.error);
  assert.deepEqual(r.json.data.warnings, []);
  assert.equal(r.json.data.imported, 2); // cue_3 is empty: no tokens to match
  assert.equal(r.json.data.cues, 3);
  const saved = JSON.parse(fs.readFileSync(p, 'utf8'));
  const byId = Object.fromEntries(saved.project.subtitles.map(c => [c.id, c]));
  assert.deepEqual(byId.cue_1.words, [
    { word: 'hello', start: 0, end: 0.5 },
    { word: 'bright', start: 0.6, end: 1.1 },
    { word: 'world', start: 1.2, end: 1.9 }
  ]);
  assert.deepEqual(byId.cue_2.words, [
    { word: 'second', start: 2.1, end: 2.6 },
    { word: 'cue', start: 2.7, end: 3.2 },
    { word: 'here', start: 3.3, end: 4.4 }
  ]);
  assert.ok(!('words' in byId.cue_3), 'the empty cue must stay wordless');
});

test('transcript-import --no-save leaves the project byte-identical', () => {
  const p = transcriptFixture('t-transcript-nosave.ncproj');
  const f = wordsJson('t-transcript-nosave.json', transcriptWords);
  const before = fs.readFileSync(p, 'utf8');
  const r = run(['transcript-import', '--project', p, '--file', f, '--no-save']);
  assert.equal(r.code, 0, r.json && r.json.error);
  assert.equal(r.json.data.imported, 2);
  assert.equal(fs.readFileSync(p, 'utf8'), before, '--no-save must not write');
});

test('transcript-import rejects junk word-timing files (exit 2)', () => {
  const p = transcriptFixture('t-transcript-junk.ncproj');
  const cases = [
    ['t-transcript-junk1.json', 'this is not json'],
    ['t-transcript-junk2.json', '{"words": []}'],
    ['t-transcript-junk3.json', '{"nope": true}']
  ];
  for (const [name, content] of cases) {
    const f = nodePath.join(TMP, name);
    fs.writeFileSync(f, content);
    const r = run(['transcript-import', '--project', p, '--file', f]);
    assert.equal(r.code, 2, `${name} must exit 2, got ${r.code}`);
    assert.equal(r.json.ok, false);
    assert.ok(/word timings/i.test(r.json.error || ''), `error must explain the shape: ${r.json && r.json.error}`);
  }
  // and the project was never touched
  const saved = JSON.parse(fs.readFileSync(p, 'utf8'));
  assert.ok(saved.project.subtitles.every(c => !('words' in c)));
});

test('transcript-import usage errors are exit 2', () => {
  const p = transcriptFixture('t-transcript-usage.ncproj');
  const f = wordsJson('t-transcript-usage.json', transcriptWords);
  const missingFile = run(['transcript-import', '--project', p, '--file', nodePath.join(TMP, 'does-not-exist.json')]);
  assert.equal(missingFile.code, 2);
  const missingProject = run(['transcript-import', '--file', f]);
  assert.equal(missingProject.code, 2);
  const missingFileArg = run(['transcript-import', '--project', p]);
  assert.equal(missingFileArg.code, 2);
  const badMatch = run(['transcript-import', '--project', p, '--file', f, '--match', 'fuzzy']);
  assert.equal(badMatch.code, 2);
});

test('transcript-import reports unmatched words as warnings', () => {
  const p = transcriptFixture('t-transcript-partial.ncproj');
  // only cue_1's words are in the file; 'extra' matches no caption text
  const f = wordsJson('t-transcript-partial.json', [
    { word: 'hello', start: 0, end: 0.5 },
    { word: 'bright', start: 0.6, end: 1.1 },
    { word: 'world', start: 1.2, end: 1.9 },
    { word: 'extra', start: 5, end: 5.5 }
  ]);
  const r = run(['transcript-import', '--project', p, '--file', f]);
  assert.equal(r.code, 0, r.json && r.json.error);
  assert.equal(r.json.data.imported, 1);
  assert.equal(r.json.data.cues, 3);
  assert.ok(r.json.data.warnings.some(w => /3 caption words/i.test(w)), JSON.stringify(r.json.data.warnings));
  assert.ok(r.json.data.warnings.some(w => /1 file word/i.test(w)), JSON.stringify(r.json.data.warnings));
  const saved = JSON.parse(fs.readFileSync(p, 'utf8'));
  const byId = Object.fromEntries(saved.project.subtitles.map(c => [c.id, c]));
  assert.ok(Array.isArray(byId.cue_1.words) && byId.cue_1.words.length === 3);
  assert.ok(!('words' in byId.cue_2), 'a cue with no match keeps no timings');
});

test('transcript-import on a cue-less project reports zero with a warning', () => {
  const p = fresh('t-transcript-empty.ncproj'); // brand-new project: zero cues
  const f = wordsJson('t-transcript-empty.json', transcriptWords);
  const r = run(['transcript-import', '--project', p, '--file', f]);
  assert.equal(r.code, 0, r.json && r.json.error);
  assert.equal(r.json.data.imported, 0);
  assert.equal(r.json.data.cues, 0);
  assert.ok(r.json.data.warnings.length > 0);
});

test('help lists transcript-import and documents its contract', () => {
  const r = run(['help']);
  assert.equal(r.code, 0);
  const cmds = r.json.data.commands;
  assert.ok(Array.isArray(cmds) && cmds.includes('transcript-import'), 'help must list transcript-import');
  const blob = JSON.stringify(r.json.data);
  assert.ok(blob.includes('transcript-import --project'), 'help must carry an example');
  assert.ok(blob.includes('--match'), 'help must document --match');
});

// ---------------------------------------------------------------------------
// transcript-search - Sprint 37A (task-72), Spoken-Word Footage Search (N22:
// Resolve IntelliSearch / Reelback / ClipCatalog). Hermetic: a synthetic
// project written directly (timed cue.words + estimated cues + an unindexed
// media), searched through the public command seam. READ-ONLY contract: the
// project file must stay byte-identical. data { query, hits, warnings,
// indexedMedia, unindexedMedia }; exit-2 shapes standard.
// ---------------------------------------------------------------------------

const searchFixture = (name) => {
  const p = nodePath.join(TMP, name);
  const clipShape = (id, mediaId, start, duration) => ({
    id, mediaId, start, inPoint: 0, duration, speed: 1, volume: 1, opacity: 1, muted: false,
    transform: { x: 0, y: 0, scale: 1, rotation: 0 }, fadeIn: 0, fadeOut: 0,
    title: { on: false, text: '', x: 960, y: 540, size: 64, color: '#ffffff' }, transition: null
  });
  const mediaShape = (id, file, name, kind, extra = {}) => ({
    id, path: `${MEDIA}/${file}`, name, kind, duration: kind === 'audio' ? 30 : 10,
    width: kind === 'audio' ? 0 : 1920, height: kind === 'audio' ? 0 : 1080,
    fps: kind === 'audio' ? 0 : 30, hasVideo: kind !== 'audio', hasAudio: kind !== 'image', thumbUrl: null, ...extra
  });
  const proj = {
    format: 'novacut-project', version: 2,
    project: {
      name: 'search-fixture', width: 1920, height: 1080, fps: 30, preset: 'youtube',
      tracks: [
        { id: 'track_v1', kind: 'video', name: 'Video 1', height: 64, muted: false, locked: false, visible: true, clips: [clipShape('clip_1', 'med_a', 0, 4), clipShape('clip_2', 'med_b', 4, 4)] },
        { id: 'track_a1', kind: 'audio', name: 'Voice', role: 'voice', height: 48, muted: false, locked: false, visible: true, clips: [] }
      ],
      media: [
        mediaShape('med_a', 'clip1.mp4', 'interview.mp4', 'video', { tags: ['interview'], keywords: ['talk'] }),
        mediaShape('med_b', 'clip2.mp4', 'beach.mp4', 'video', { tags: ['beach'], keywords: ['sunset'] }),
        mediaShape('med_c', 'music.mp3', 'music.mp3', 'audio') // no clips -> no cues -> unindexed
      ],
      subtitles: [
        { id: 'cue_1', start: 0, end: 2, text: 'hello bright world', words: [
          { word: 'hello', start: 0, end: 0.5 }, { word: 'bright', start: 0.6, end: 1.1 }, { word: 'world', start: 1.2, end: 1.9 }
        ] },
        { id: 'cue_2', start: 2, end: 4, text: 'second cue here' },
        { id: 'cue_3', start: 4, end: 6, text: 'beach sunset vibes' }
      ],
      subtitleStyle: { on: true, size: 48, color: '#ffffff', bottom: 60, outline: true, bg: false, bgColor: '#FF8FC7', bgOpacity: 0.9, animation: 'fade', uppercase: false, style: 'classic' },
      markers: [],
      brand: { on: false, mediaId: null, corner: 'br', margin: 48, scale: 0.16, opacity: 0.9 },
      mix: { ducking: false, loudnorm: false, musicVolume: 1, voiceVolume: 1, noiseRemove: false, voicePreset: null },
      beats: null
    }
  };
  fs.writeFileSync(p, JSON.stringify(proj, null, 2));
  return p;
};

test('transcript-search returns ranked hits with the documented data shape', () => {
  const p = searchFixture('t-search-main.ncproj');
  const before = fs.readFileSync(p, 'utf8');
  const r = run(['transcript-search', '--project', p, '--query', 'bright']);
  assert.equal(r.code, 0, r.json && r.json.error);
  const d = r.json.data;
  assert.equal(d.query, 'bright');
  assert.equal(d.hits.length, 1);
  assert.deepEqual(d.hits[0], {
    mediaId: 'med_a', clipId: 'clip_1', time: 0.6,
    text: 'hello bright world', context: 'hello *bright* world', score: 2
  });
  assert.deepEqual(d.warnings, []);
  assert.deepEqual(d.indexedMedia, [{ id: 'med_a', name: 'interview.mp4' }, { id: 'med_b', name: 'beach.mp4' }]);
  assert.deepEqual(d.unindexedMedia, [{ id: 'med_c', name: 'music.mp3' }]);
  // READ-ONLY: the project file must stay byte-identical
  assert.equal(fs.readFileSync(p, 'utf8'), before, 'transcript-search must never write');
});

test('transcript-search --media filters by id, name or file name; unknown media is exit 2', () => {
  const p = searchFixture('t-search-media.ncproj');
  // by name
  const byName = run(['transcript-search', '--project', p, '--query', 'beach', '--media', 'beach.mp4']);
  assert.equal(byName.code, 0, byName.json && byName.json.error);
  assert.equal(byName.json.data.hits.length, 1);
  assert.equal(byName.json.data.hits[0].mediaId, 'med_b');
  // by id
  const byId = run(['transcript-search', '--project', p, '--query', 'hello', '--media', 'med_a']);
  assert.equal(byId.code, 0);
  assert.ok(byId.json.data.hits.every(h => h.mediaId === 'med_a'));
  // by file basename (the path name)
  const byFile = run(['transcript-search', '--project', p, '--query', 'sunset', '--media', 'clip2.mp4']);
  assert.equal(byFile.code, 0);
  assert.equal(byFile.json.data.hits.length, 1);
  // filtering to a media WITHOUT cues: no hits + guidance warning (still exit 0)
  const unindexed = run(['transcript-search', '--project', p, '--query', 'music', '--media', 'med_c']);
  assert.equal(unindexed.code, 0);
  assert.equal(unindexed.json.data.hits.length, 0);
  assert.ok(unindexed.json.data.warnings.some(w => /no indexed cues/.test(w)), JSON.stringify(unindexed.json.data.warnings));
  // unknown media is a usage error
  const unknown = run(['transcript-search', '--project', p, '--query', 'x', '--media', 'nope.mp4']);
  assert.equal(unknown.code, 2);
  assert.ok(/media not found/.test(unknown.json.error || ''), unknown.json && unknown.json.error);
});

test('transcript-search --limit caps the hits; junk limits are exit 2', () => {
  const p = searchFixture('t-search-limit.ncproj');
  // 'e' matches hello/second/cue/here/beach/sunset/vibes -> several cue hits
  const all = run(['transcript-search', '--project', p, '--query', 'e']);
  assert.equal(all.code, 0);
  assert.ok(all.json.data.hits.length >= 2, 'fixture must produce several hits');
  const capped = run(['transcript-search', '--project', p, '--query', 'e', '--limit', '2']);
  assert.equal(capped.code, 0);
  assert.equal(capped.json.data.hits.length, 2);
  for (const bad of ['abc', '0', '-1', '1.5', '']) {
    const r = run(['transcript-search', '--project', p, '--query', 'e', '--limit', bad]);
    assert.equal(r.code, 2, `--limit ${bad} must exit 2, got ${r.code}`);
  }
});

test('transcript-search --whole-word restricts matches to whole words', () => {
  const p = searchFixture('t-search-ww.ncproj');
  // 'brigh' matches 'bright' by substring only
  const sub = run(['transcript-search', '--project', p, '--query', 'brigh']);
  assert.equal(sub.code, 0);
  assert.equal(sub.json.data.hits.length, 1);
  const ww = run(['transcript-search', '--project', p, '--query', 'brigh', '--whole-word']);
  assert.equal(ww.code, 0);
  assert.equal(ww.json.data.hits.length, 0);
  // 'bright' is a whole word: still hits under --whole-word
  const whole = run(['transcript-search', '--project', p, '--query', 'bright', '--whole-word']);
  assert.equal(whole.code, 0);
  assert.equal(whole.json.data.hits.length, 1);
  // an unparseable flag value is a usage error (house bool policy)
  const bad = run(['transcript-search', '--project', p, '--query', 'bright', '--whole-word', 'maybe']);
  assert.equal(bad.code, 2);
});

test('transcript-search usage errors are exit 2 (missing project/query, unknown project)', () => {
  const p = searchFixture('t-search-usage.ncproj');
  const missingProject = run(['transcript-search', '--query', 'x']);
  assert.equal(missingProject.code, 2);
  const missingQuery = run(['transcript-search', '--project', p]);
  assert.equal(missingQuery.code, 2);
  const unknownProject = run(['transcript-search', '--project', nodePath.join(TMP, 't-search-does-not-exist.ncproj'), '--query', 'x']);
  assert.equal(unknownProject.code, 2);
  assert.ok(/project file not found/.test(unknownProject.json.error || ''));
});

test('transcript-search junk queries stay exit 0 with warnings (engine junk-safe)', () => {
  const p = searchFixture('t-search-junk.ncproj');
  const r = run(['transcript-search', '--project', p, '--query', '***']);
  assert.equal(r.code, 0);
  assert.deepEqual(r.json.data.hits, []);
  assert.ok(r.json.data.warnings.length > 0);
});

test('help lists transcript-search and documents its contract', () => {
  const r = run(['help']);
  assert.equal(r.code, 0);
  const cmds = r.json.data.commands;
  assert.ok(Array.isArray(cmds) && cmds.includes('transcript-search'), 'help must list transcript-search');
  const blob = JSON.stringify(r.json.data);
  assert.ok(blob.includes('transcript-search --project'), 'help must carry an example');
  assert.ok(blob.includes('--whole-word'), 'help must document --whole-word');
  assert.ok(blob.includes('unindexedMedia'), 'help must document the data shape');
});

// ---------------------------------------------------------------------------
// Voice Kit tts command - Sprint 12B, task-29. Headless twin of the GUI's
// 🗣 Narrate button: Windows SAPI via powershell.exe (engine + script builders
// from renderer/js/ttspipeline.js, text rules from renderer/js/tts.js). Flag
// validation is strict (exit 2, the sfx convention); over-cap TEXT truncates
// with a warning (the engine contract); powershell/ffmpeg failures are exit 3
// and never leave a partial wav behind. The real-machine tests skip (with a
// log) when powershell.exe / System.Speech is absent.
// ---------------------------------------------------------------------------

const probeDuration = (p) => {
  const r = spawnSync(FFPROBE, ['-v', 'quiet', '-show_entries', 'format=duration', '-of', 'csv=p=0', p], { encoding: 'utf8' });
  return Number(String(r.stdout || '').trim());
};

test('help lists tts and documents its contract', () => {
  const r = run(['help']);
  assert.equal(r.code, 0);
  const cmds = r.json.data.commands;
  assert.ok(Array.isArray(cmds) && cmds.includes('tts'), 'help must list tts');
  const blob = JSON.stringify(r.json.data);
  assert.ok(blob.includes('tts --text'), 'help must carry a tts example');
  for (const flag of ['--voice', '--rate', '--pitch', '--out']) {
    assert.ok(blob.includes(flag), `help must mention ${flag}`);
  }
});

test('tts validation failures are usage errors (exit 2)', () => {
  const out = nodePath.join(TMP, 'tts-cli-bad.wav');
  try { fs.unlinkSync(out); } catch { /* fresh */ }
  // no flags at all / missing --text / missing --out
  assert.equal(run(['tts']).code, 2);
  assert.equal(run(['tts', '--text', 'hello world']).code, 2);
  assert.equal(run(['tts', '--out', out]).code, 2);
  // empty text is a missing value (need() contract)
  assert.equal(run(['tts', '--text', '', '--out', out]).code, 2);
  // non-wav output
  assert.equal(run(['tts', '--text', 'hello', '--out', nodePath.join(TMP, 'tts-cli-bad.mp3')]).code, 2);
  // rate/pitch must be integers within -10..10
  for (const v of ['11', '-11', '100', 'fast', '2.5', '1e1', '0x5', '']) {
    assert.equal(run(['tts', '--text', 'hello', '--out', out, '--rate', v]).code, 2, `--rate ${v} should exit 2`);
    assert.equal(run(['tts', '--text', 'hello', '--out', out, '--pitch', v]).code, 2, `--pitch ${v} should exit 2`);
  }
  // bare flags without a value
  assert.equal(run(['tts', '--text', 'hello', '--out', out, '--rate']).code, 2);
  assert.equal(run(['tts', '--text', 'hello', '--out', out, '--pitch']).code, 2);
  assert.equal(run(['tts', '--text', 'hello', '--out', out, '--voice']).code, 2);
  // valid extremes pass validation (they may then synthesise for real; the
  // usage contract is only about the exit-2 shapes above)
  assert.ok(!fs.existsSync(out), 'no rejected call may synthesise a file');
});

test('tts synthesises a real wav with Windows SAPI (tolerant)', { timeout: 180000 }, (t) => {
  if (process.platform !== 'win32') { t.skip('System.Speech is Windows-only'); return; }
  const out = nodePath.join(TMP, 'tts-cli-narration.wav');
  try { fs.unlinkSync(out); } catch { /* fresh */ }
  try {
    const r = run(['tts', '--text', "It's a real CLI narration test.", '--out', out, '--rate', '2']);
    const err = (r.json && r.json.error) || '';
    if (r.code !== 0) {
      if (/System\.Speech|Could not load file or assembly|powershell/i.test(err + String(r.stderr || ''))) {
        t.skip('System.Speech/powershell unavailable on this machine: ' + String(err).slice(-200));
        return;
      }
      assert.fail('tts exit ' + r.code + ': ' + String(err).slice(-400));
    }
    const d = r.json.data;
    assert.equal(d.out, out);
    assert.equal(d.voice, null, 'no --voice given -> requested voice is null');
    assert.equal(d.fellBack, false);
    assert.equal(d.rate, 2);
    assert.equal(d.pitch, 0);
    assert.ok(Array.isArray(d.warnings));
    assert.ok(d.warnings.length === 0, 'clean run must carry no warnings: ' + JSON.stringify(d.warnings));
    assert.ok(fs.existsSync(out), 'the wav must exist');
    assert.ok(fs.statSync(out).size > 1024, 'the wav must carry audio data');
    const fd = fs.openSync(out, 'r');
    let head;
    try { head = Buffer.alloc(12); fs.readSync(fd, head, 0, 12, 0); } finally { fs.closeSync(fd); }
    assert.equal(head.toString('ascii', 0, 4), 'RIFF');
    assert.equal(head.toString('ascii', 8, 12), 'WAVE');
    console.log('[cli tts] real synthesis OK: ' + fs.statSync(out).size + ' bytes, used voice: ' + d.usedVoice);
  } finally {
    try { fs.unlinkSync(out); } catch { /* already gone */ }
  }
});

test('tts --pitch 5 keeps duration through the ffmpeg post-pass (tolerant)', { timeout: 240000 }, (t) => {
  if (process.platform !== 'win32') { t.skip('System.Speech is Windows-only'); return; }
  const text = 'Duration preservation check for the pitch post-pass.';
  const a = nodePath.join(TMP, 'tts-cli-dur0.wav');
  const b = nodePath.join(TMP, 'tts-cli-dur5.wav');
  try { fs.unlinkSync(a); } catch { /* fresh */ }
  try { fs.unlinkSync(b); } catch { /* fresh */ }
  try {
    const r0 = run(['tts', '--text', text, '--out', a]);
    const r5 = run(['tts', '--text', text, '--out', b, '--pitch', '5']);
    const err = (r5.json && r5.json.error) || '';
    if (r0.code !== 0 || r5.code !== 0) {
      const blob = String(err) + String((r0.json && r0.json.error) || '') + String(r0.stderr || '') + String(r5.stderr || '');
      if (/System\.Speech|Could not load file or assembly|powershell/i.test(blob)) {
        t.skip('System.Speech/powershell unavailable on this machine');
        return;
      }
      assert.fail('tts pitch run failed: ' + String(err).slice(-400));
    }
    assert.equal(r5.json.data.pitch, 5);
    assert.ok(Array.isArray(r5.json.data.warnings) && r5.json.data.warnings.length === 0,
      'a readable WAV header must never skip the pitch pass: ' + JSON.stringify(r5.json.data.warnings));
    assert.ok(!fs.existsSync(b + '.part'), 'the .part temp file must be renamed away');
    const d0 = probeDuration(a), d5 = probeDuration(b);
    assert.ok(Number.isFinite(d0) && d0 > 0.5, 'unpitched wav duration: ' + d0);
    assert.ok(Number.isFinite(d5) && d5 > 0.5, 'pitched wav duration: ' + d5);
    // asetrate -> aresample -> atempo keeps the ORIGINAL duration: allow a
    // generous 15% band (atempo rounding + encoder frame granularity)
    assert.ok(Math.abs(d5 - d0) / d0 < 0.15, `pitch pass changed duration: ${d0} -> ${d5}`);
    console.log('[cli tts] pitch post-pass OK: ' + d0 + 's -> ' + d5 + 's');
  } finally {
    try { fs.unlinkSync(a); } catch { /* already gone */ }
    try { fs.unlinkSync(b); } catch { /* already gone */ }
  }
});

test('tts reports an unavailable voice as a fallback warning (tolerant)', { timeout: 180000 }, (t) => {
  if (process.platform !== 'win32') { t.skip('System.Speech is Windows-only'); return; }
  const out = nodePath.join(TMP, 'tts-cli-fallback.wav');
  try { fs.unlinkSync(out); } catch { /* fresh */ }
  try {
    const r = run(['tts', '--text', 'Fallback check.', '--out', out, '--voice', 'Definitely Not Installed']);
    const err = (r.json && r.json.error) || '';
    if (r.code !== 0) {
      if (/System\.Speech|Could not load file or assembly|powershell/i.test(err + String(r.stderr || ''))) {
        t.skip('System.Speech/powershell unavailable on this machine');
        return;
      }
      assert.fail('tts exit ' + r.code + ': ' + String(err).slice(-400));
    }
    const d = r.json.data;
    assert.equal(d.voice, 'Definitely Not Installed');
    assert.equal(d.fellBack, true);
    assert.ok(d.warnings.some(w => /not available/i.test(w)), JSON.stringify(d.warnings));
    assert.ok(fs.existsSync(out) && fs.statSync(out).size > 1024);
  } finally {
    try { fs.unlinkSync(out); } catch { /* already gone */ }
  }
});

// ---------------------------------------------------------------------------
// Encoder selection on the export surface (Sprint 15B, task-32).
//
// HERMETIC STUB STRATEGY: Node >= 20.12 refuses to spawn .bat/.cmd files
// without a shell (CVE-2024-27980 hardening - spawn returns EINVAL), so a
// batch-file stub cannot work here. Instead the CLI is spawned with a
// --require preload hook that patches child_process.spawn BEFORE cli.mjs's
// ESM graph instantiates: builtin ESM wrappers snapshot the CJS exports at
// first ESM import, and the preload runs earlier than any ESM module, so both
// cli.mjs's static `import { spawn }` and encoders.js's lazy dynamic import
// see the patched spawn. NOVACUT_FFMPEG keeps pointing at a nonexistent
// binary (this file's existing stubbing pattern): the patched spawn never
// touches it. Every ffmpeg invocation - the `-encoders` probe and the encode
// runs - is intercepted, so NO real ffmpeg encode ever runs.
// ---------------------------------------------------------------------------

const S15_STUB = nodePath.join(TMP, 's15-ffmpeg-stub.cjs');
// Default `ffmpeg -encoders` fixture: a realistic Windows-essentials-shaped
// list (NVENC/QSV/AMF compiled in, libx264 software, one audio encoder to
// exercise the V-flag filter). Individual tests override it via
// NC_TEST_ENCODERS (e.g. a build without NVENC).
const S15_ENCODERS_DEFAULT = [
  'ffmpeg version 6.1.1-essentials_build-www.gyan.dev Copyright (c) 2000-2023 the FFmpeg developers',
  'Encoders:',
  '  V.... = Video',
  '  A.... = Audio',
  '  ------',
  '  V....D libx264              libx264 H.264 / AVC / MPEG-4 AVC (codec h264)',
  '  V....D h264_nvenc           NVIDIA NVENC H.264 encoder (codec h264)',
  '  V....D h264_amf             AMD AMF H.264 Encoder (codec h264)',
  '  V..... h264_qsv             H.264 Intel Quick Sync (codec h264)',
  '  A..... aac                  AAC (Advanced Audio Coding)'
].join('\n');
fs.writeFileSync(S15_STUB, [
  "'use strict';",
  "// S15-B test stub: patches child_process.spawn before cli.mjs loads (via --require).",
  "const cp = require('child_process');",
  "const fs = require('fs');",
  "const { EventEmitter } = require('events');",
  "const encodersText = process.env.NC_TEST_ENCODERS || '';",
  "const hwFail = process.env.NC_TEST_HW_FAIL === '1';",
  "const delayMs = Number(process.env.NC_TEST_DELAY_MS || 0);",
  "function stubChild(stdoutText, exitCode) {",
  "  const child = new EventEmitter();",
  "  child.stdout = new EventEmitter();",
  "  child.stderr = new EventEmitter();",
  "  child.kill = () => {};",
  "  const finish = () => {",
  "    if (stdoutText) child.stdout.emit('data', Buffer.from(stdoutText));",
  "    child.emit('close', exitCode);",
  "  };",
  "  if (delayMs > 0) setTimeout(finish, delayMs); else setImmediate(finish);",
  "  return child;",
  "}",
  "cp.spawn = function (bin, argv) {",
  "  const a = Array.isArray(argv) ? argv : [];",
  "  if (a.includes('-encoders')) return stubChild(encodersText, 0);",
  "  // encode run: the last argv token is the output path (cli runFfmpeg shape).",
  "  const outPath = a.length ? a[a.length - 1] : '';",
  "  const encIdx = a.indexOf('-c:v');",
  "  const encName = encIdx >= 0 && encIdx + 1 < a.length ? a[encIdx + 1] : '';",
  "  const failHw = hwFail && encName !== '' && encName !== 'libx264';",
  "  const failSw = process.env.NC_TEST_FAIL_SW === '1' && encName === 'libx264';",
  "  if (failHw || failSw) {",
  "    const child = new EventEmitter();",
  "    child.stdout = new EventEmitter();",
  "    child.stderr = new EventEmitter();",
  "    child.kill = () => {};",
  "    setImmediate(() => {",
  "      child.stderr.emit('data', Buffer.from('Error initializing encoder'));",
  "      child.emit('close', 1);",
  "    });",
  "    return child;",
  "  }",
  "  try { if (outPath) fs.writeFileSync(outPath, Buffer.alloc(1024, 0x6e)); } catch (e) { /* CLI reports the missing output */ }",
  "  return stubChild('', 0);",
  "};"
].join('\n'));
// Synthetic project for the encoder tests: one 6s video clip (180 frames at
// 30fps keeps the benchmark fps arithmetic simple). buildExportArgs only
// reads the project structure - no ffprobe, no media file access.
const s15Fixture = (name) => {
  const p = nodePath.join(TMP, name);
  const proj = {
    format: 'novacut-project', version: 2,
    project: {
      name: 's15-encoder-fixture', width: 1920, height: 1080, fps: 30, preset: 'youtube',
      tracks: [
        { id: 'track_v1', kind: 'video', name: 'Video 1', height: 64, muted: false, locked: false, visible: true,
          clips: [{ id: 'clip_a', mediaId: 'media_a', start: 0, inPoint: 0, duration: 6, speed: 1, volume: 1, opacity: 1, muted: false,
            transform: { x: 0, y: 0, scale: 1, rotation: 0 }, fadeIn: 0, fadeOut: 0,
            title: { on: false, text: '', x: 960, y: 540, size: 64, color: '#ffffff' }, transition: null }] }
      ],
      media: [
        { id: 'media_a', path: `${MEDIA}/clip1.mp4`, name: 'clip1.mp4', kind: 'video', duration: 30, width: 1920, height: 1080, fps: 30, hasVideo: true, hasAudio: true, thumbUrl: null }
      ],
      subtitles: [],
      subtitleStyle: { on: true, size: 48, color: '#ffffff', bottom: 60, outline: true, bg: false, bgColor: '#FF8FC7', opacity: 1, animation: 'none', uppercase: false, style: 'classic' },
      markers: [],
      brand: { on: false, mediaId: null, corner: 'br', margin: 48, scale: 0.16, opacity: 0.9 },
      mix: { ducking: false, loudnorm: false, musicVolume: 1, voiceVolume: 1, noiseRemove: false, voicePreset: null },
      beats: null
    }
  };
  fs.writeFileSync(p, JSON.stringify(proj, null, 2));
  return p;
};
const runStub = (args, envExtra = {}, delayMs = 0) => {
  const env = {
    ...process.env,
    // this file's existing stubbing pattern: binaries that do not exist. The
    // --require hook replaces child_process.spawn, so nothing touches them.
    NOVACUT_FFMPEG: nodePath.join(TMP, 'no-such-ffmpeg.exe'),
    NOVACUT_FFPROBE: nodePath.join(TMP, 'no-such-ffprobe.exe'),
    NC_TEST_DELAY_MS: String(delayMs),
    // default probe fixture; envExtra can override (e.g. a build without NVENC)
    NC_TEST_ENCODERS: S15_ENCODERS_DEFAULT,
    ...envExtra
  };
  const r = spawnSync(process.execPath, ['--require', S15_STUB, CLI, ...args], { encoding: 'utf8', maxBuffer: 1 << 26, env });
  let json = null; try { json = JSON.parse((r.stdout || '').trim()); } catch {}
  return { code: r.status, json, stdout: r.stdout, stderr: r.stderr };
};

test('export --encoder rejects unknown ids with the standard exit-2 error shape', () => {
  const p = s15Fixture('t-enc-validation.ncproj');
  const out = nodePath.join(TMP, 'enc-validation.mp4');
  // unknown id
  const r = runStub(['export', '--project', p, '--out', out, '--encoder', 'vp9']);
  assert.equal(r.code, 2, `vp9 must exit 2, got ${r.code}: ${r.stdout}`);
  assert.equal(r.json.ok, false);
  assert.equal(r.json.command, 'export');
  assert.ok(/unknown encoder "vp9"/.test(r.json.error), r.json.error);
  assert.ok(Array.isArray(r.json.warnings));
  // Sprint 15D (task-38): libx265/svt-av1 are cataloged now - the S15-B
  // "not in the encoder catalog yet" exit-2 path is gone. The default stub
  // fixture does not list them, so both take the compiled-in fallback to
  // libx264 with the standard warning (the full acceptance matrix lives in
  // the S15-D tests at the end of this file).
  const r2 = runStub(['export', '--project', p, '--out', out, '--encoder', 'libx265']);
  assert.equal(r2.code, 0, `libx265 must be accepted now, got ${r2.code}: ${r2.stdout}`);
  assert.ok(!r2.json.error, r2.json.error);
  assert.equal(r2.json.data.encoder, 'libx264');
  assert.ok(r2.json.data.warnings.some(w => /libx265 is not compiled into the bundled ffmpeg - falling back to libx264/.test(w)),
    JSON.stringify(r2.json.data.warnings));
  const r3 = runStub(['export', '--project', p, '--out', out, '--encoder', 'svt-av1']);
  assert.equal(r3.code, 0, r3.stdout);
  assert.equal(r3.json.data.encoder, 'libx264', 'svt-av1 -> libsvtav1 -> not compiled in -> libx264');
  // bare flag without a value
  const r4 = runStub(['export', '--project', p, '--out', out, '--encoder']);
  assert.equal(r4.code, 2);
  assert.ok(/requires a value/.test(r4.json.error), r4.json.error);
  // flag errors fire before the project is even loaded
  const r5 = runStub(['export', '--out', out, '--encoder', 'vp9']);
  assert.equal(r5.code, 2);
});

test('export --encoder-preset validates per encoder family', () => {
  const p = s15Fixture('t-enc-preset.ncproj');
  const out = nodePath.join(TMP, 'enc-preset.mp4');
  const cases = [
    // [encoder, preset, expected exit code]
    ['nvenc', 'p5', 0],            // NVENC_PRESETS ladder
    ['nvenc', 'p9', 2],
    ['nvenc', 'veryfast', 2],      // not an NVENC preset
    ['qsv', 'veryslow', 0],        // QSV_PRESETS ladder
    ['qsv', 'p7', 2],
    ['h264_amf', 'quality', 0],    // AMF_QUALITIES enum
    ['h264_amf', 'medium', 2],
    ['libx264', 'veryslow', 0],    // standard x264 ladder
    ['libx264', 'p5', 2],
    ['h264_vaapi', 'fast', 2]      // no preset knob in the encoderArgs shape
  ];
  for (const [enc, preset, want] of cases) {
    const r = runStub(['export', '--project', p, '--out', out, '--encoder', enc, '--encoder-preset', preset],
      enc === 'h264_vaapi' ? { NC_TEST_ENCODERS: S15_ENCODERS_DEFAULT + '\n  V....D h264_vaapi           H.264/AVC (VAAPI) (codec h264)' } : {});
    assert.equal(r.code, want, `--encoder ${enc} --encoder-preset ${preset}: want ${want}, got ${r.code}: ${r.stdout} ${r.stderr}`);
    if (want === 2) {
      assert.ok(r.json.ok === false && typeof r.json.error === 'string', 'exit-2 shape');
      assert.ok(/--encoder-preset|not declared|invalid/.test(r.json.error), r.json.error);
    } else {
      assert.equal(r.json.ok, true, r.json.error);
      assert.equal(r.json.data.encoder, enc === 'nvenc' ? 'h264_nvenc' : enc === 'qsv' ? 'h264_qsv' : enc,
        'the concrete encoder id must be reported');
    }
  }
  // preset without --encoder implies auto (resolves to NVENC on the fixture):
  // veryfast is not an NVENC preset -> exit 2; p5 is -> exit 0.
  const rAuto = runStub(['export', '--project', p, '--out', out, '--encoder-preset', 'veryslow']);
  assert.equal(rAuto.code, 2);
  assert.ok(/h264_nvenc/.test(rAuto.json.error), rAuto.json.error);
  const rAutoOk = runStub(['export', '--project', p, '--out', out, '--encoder-preset', 'p5']);
  assert.equal(rAutoOk.code, 0, rAutoOk.stdout);
  // bare --encoder-preset without a value
  const rBare = runStub(['export', '--project', p, '--out', out, '--encoder-preset']);
  assert.equal(rBare.code, 2);
});

test('export --benchmark reports the documented shape (stubbed encode)', () => {
  const p = s15Fixture('t-enc-benchmark.ncproj');
  const out = nodePath.join(TMP, 'enc-benchmark.mp4');
  // --encoder auto resolves to the top-ranked HW encoder in the fixture (NVENC),
  // so the benchmark also exercises the auto path + the speedup estimate.
  const r = runStub(['export', '--project', p, '--out', out, '--encoder', 'auto', '--benchmark'], {}, 40);
  assert.equal(r.code, 0, r.stdout + r.stderr);
  const d = r.json.data;
  assert.ok(d.benchmark, 'data.benchmark must exist with --benchmark');
  assert.deepEqual(Object.keys(d.benchmark).sort(),
    ['elapsedMs', 'encoder', 'fps', 'sizeBytes', 'speedupVsSoftware'],
    'benchmark keys are the documented contract');
  assert.equal(d.benchmark.encoder, 'h264_nvenc', 'auto must resolve to the top-ranked HW encoder');
  assert.equal(d.encoder, 'h264_nvenc', 'data.encoder reports the concrete id, never "auto"');
  assert.ok(Number.isFinite(d.benchmark.elapsedMs) && d.benchmark.elapsedMs >= 35,
    `elapsedMs must reflect the stubbed 40ms delay, got ${d.benchmark.elapsedMs}`);
  // 6s timeline x 30fps = 180 frames over ~0.04s+ of wall time
  assert.ok(Number.isFinite(d.benchmark.fps) && d.benchmark.fps > 0, `fps must be positive, got ${d.benchmark.fps}`);
  assert.equal(d.benchmark.sizeBytes, 1024, 'sizeBytes is the stub output file size');
  assert.equal(d.benchmark.speedupVsSoftware, 3, 'NVENC estimate from the ranking notes');
  // without --encoder the export keeps its legacy default (no probe, x264) and
  // without --benchmark there is no benchmark key
  const r2 = runStub(['export', '--project', p, '--out', out]);
  assert.equal(r2.code, 0, r2.stdout);
  assert.equal(r2.json.data.benchmark, undefined);
  assert.equal(r2.json.data.encoder, 'libx264', 'no --encoder keeps the software default');
});

test('export falls back with a warning when the picked HW encoder is unavailable', () => {
  const p = s15Fixture('t-enc-unavailable.ncproj');
  const out = nodePath.join(TMP, 'enc-unavailable.mp4');
  // a build WITHOUT NVENC (AMF + QSV + libx264 only)
  const noNvenc = [
    'Encoders:',
    '  ------',
    '  V....D libx264              libx264 H.264 / AVC (codec h264)',
    '  V....D h264_amf             AMD AMF H.264 Encoder (codec h264)',
    '  V..... h264_qsv             H.264 Intel Quick Sync (codec h264)',
    '  A..... aac                  AAC (Advanced Audio Coding)'
  ].join('\n');
  const r = runStub(['export', '--project', p, '--out', out, '--encoder', 'nvenc'], { NC_TEST_ENCODERS: noNvenc });
  assert.equal(r.code, 0, `the fallback export must succeed, got ${r.code}: ${r.stdout} ${r.stderr}`);
  assert.equal(r.json.data.encoder, 'libx264');
  assert.ok(r.json.data.warnings.some(w => /h264_nvenc is not compiled into the bundled ffmpeg - falling back to libx264/.test(w)),
    JSON.stringify(r.json.data.warnings));
  // the export still runs with the software encoder (no benchmark needed)
  // a preset meant for the missing family is dropped, with its own warning
  const r2 = runStub(['export', '--project', p, '--out', out, '--encoder', 'nvenc', '--encoder-preset', 'p5'], { NC_TEST_ENCODERS: noNvenc });
  assert.equal(r2.code, 0, r2.stdout + r2.stderr);
  assert.equal(r2.json.data.encoder, 'libx264');
  assert.ok(r2.json.data.warnings.some(w => /dropped for the libx264 fallback run/.test(w)),
    JSON.stringify(r2.json.data.warnings));
  // auto with NO hardware encoders at all: plain software pick, no fallback warning
  const swOnly = 'Encoders:\n  ------\n  V....D libx264              libx264 H.264 (codec h264)\n  A..... aac                  AAC (codec aac)\n';
  const r3 = runStub(['export', '--project', p, '--out', out, '--encoder', 'auto'], { NC_TEST_ENCODERS: swOnly });
  assert.equal(r3.code, 0, r3.stdout + r3.stderr);
  assert.equal(r3.json.data.encoder, 'libx264');
  assert.ok(!r3.json.data.warnings.some(w => /falling back|failed at runtime/.test(w)),
    'auto picking software is not a fallback event: ' + JSON.stringify(r3.json.data.warnings));
});

test('export runtime-falls-back to libx264 when a HW encoder fails mid-run', () => {
  // S15 machine reality: QSV/NVENC can be compiled in yet device-less at
  // runtime - the software fallback must never break the export.
  const p = s15Fixture('t-enc-runtime-fallback.ncproj');
  const out = nodePath.join(TMP, 'enc-runtime-fallback.mp4');
  const r = runStub(['export', '--project', p, '--out', out, '--encoder', 'nvenc', '--benchmark'],
    { NC_TEST_HW_FAIL: '1' }, 10);
  assert.equal(r.code, 0, `runtime fallback must keep the export alive, got ${r.code}: ${r.stdout} ${r.stderr}`);
  assert.equal(r.json.data.encoder, 'libx264');
  assert.ok(r.json.data.warnings.some(w => /encoder h264_nvenc failed at runtime \(exit 1\).*retried with libx264/.test(w)),
    JSON.stringify(r.json.data.warnings));
  // the benchmark reports what ACTUALLY encoded (software => speedup 1)
  assert.equal(r.json.data.benchmark.encoder, 'libx264');
  assert.equal(r.json.data.benchmark.speedupVsSoftware, 1);
  // an explicit libx264 run that fails must NOT retry (it is already software)
  const r2 = runStub(['export', '--project', p, '--out', out, '--encoder', 'libx264'], { NC_TEST_FAIL_SW: '1' });
  assert.equal(r2.code, 3, 'a software encoder failure is a real external failure');
  assert.ok(/ffmpeg export failed/.test(r2.json.error), r2.json.error);
  assert.ok(!/after the hardware-encoder fallback/.test(r2.json.error), r2.json.error);
});

test('export --encoder is MP4/MOV-only: webm warns and ignores it', () => {
  const p = s15Fixture('t-enc-webm.ncproj');
  const out = nodePath.join(TMP, 'enc-webm.webm');
  const r = runStub(['export', '--project', p, '--out', out, '--format', 'webm', '--encoder', 'nvenc', '--encoder-preset', 'p5']);
  assert.equal(r.code, 0, r.stdout + r.stderr);
  assert.ok(r.json.data.warnings.some(w => /apply to MP4\/MOV only - ignored for --format webm/.test(w)),
    JSON.stringify(r.json.data.warnings));
  assert.equal(r.json.data.encoder, 'libx264', 'no encoder selection rides in settings for webm');
});

// ---------------------------------------------------------------------------
// feedback-import - Sprint 17A, task-36. Hermetic: a synthetic project with a
// 5s timeline (one media entry + one clip, no ffprobe) + a novacut-review JSON
// temp file. Comments land as 💬 markers - the project model's only pin-like
// store until S17-B ships a richer comment store - asserted through the saved
// project JSON plus the documented data contract
// { imported, comments, warnings, markersAdded }.
// ---------------------------------------------------------------------------

const feedbackFixture = (name) => {
  const p = nodePath.join(TMP, name);
  const proj = {
    format: 'novacut-project', version: 2,
    project: {
      name: 'feedback-fixture', width: 1920, height: 1080, fps: 30, preset: 'youtube',
      tracks: [
        {
          id: 'track_v1', kind: 'video', name: 'Video 1', height: 64, muted: false, locked: false, visible: true,
          clips: [{
            id: 'clip_1', mediaId: 'media_1', start: 0, inPoint: 0, duration: 5, speed: 1,
            volume: 1, opacity: 1, muted: false,
            transform: { x: 0, y: 0, scale: 1, rotation: 0 }, fadeIn: 0, fadeOut: 0,
            title: { on: false, text: '', x: 960, y: 540, size: 64, color: '#ffffff' }, transition: null
          }]
        }
      ],
      media: [{
        id: 'media_1', path: `${MEDIA}/clip1.mp4`, name: 'clip1.mp4', kind: 'video', duration: 10,
        width: 1920, height: 1080, fps: 30, hasVideo: true, hasAudio: true, thumbUrl: null
      }],
      subtitles: [],
      subtitleStyle: { on: true, size: 48, color: '#ffffff', bottom: 60, outline: true, bg: false, bgColor: '#FF8FC7', bgOpacity: 0.9, animation: 'fade', uppercase: false, style: 'classic' },
      markers: [],
      brand: { on: false, mediaId: null, corner: 'br', margin: 48, scale: 0.16, opacity: 0.9 },
      mix: { ducking: false, loudnorm: false, musicVolume: 1, voiceVolume: 1, noiseRemove: false, voicePreset: null },
      beats: null
    }
  };
  fs.writeFileSync(p, JSON.stringify(proj, null, 2));
  return p;
};

const reviewJson = (name, doc) => {
  const p = nodePath.join(TMP, name);
  fs.writeFileSync(p, typeof doc === 'string' ? doc : JSON.stringify(doc));
  return p;
};

test('feedback-import attaches comments as 💬 markers and saves', () => {
  const p = feedbackFixture('t-feedback-main.ncproj');
  const f = reviewJson('t-feedback-main.json', {
    format: 'novacut-review', version: 1, project: 'feedback-fixture',
    comments: [
      { time: 2.5, author: 'Bob', text: 'trim this' },
      { time: 1, author: 'Alice', label: 'hook', text: 'punchier intro' }
    ],
    annotations: []
  });
  const before = fs.readFileSync(p, 'utf8');
  const r = run(['feedback-import', '--project', p, '--file', f]);
  assert.equal(r.code, 0, r.json && r.json.error);
  assert.equal(r.json.data.imported, 2);
  assert.equal(r.json.data.comments, 2);
  assert.equal(r.json.data.markersAdded, 2);
  assert.deepEqual(r.json.data.warnings, []);
  assert.notEqual(fs.readFileSync(p, 'utf8'), before, 'the project must be saved');
  const saved = JSON.parse(fs.readFileSync(p, 'utf8'));
  const labels = saved.project.markers.map(m => m.label);
  assert.ok(labels.includes('💬 Alice · hook: punchier intro'), JSON.stringify(labels));
  assert.ok(labels.includes('💬 Bob: trim this'), JSON.stringify(labels));
  // markers are sorted by time even though the file listed Bob first
  assert.deepEqual(saved.project.markers.map(m => m.time), [1, 2.5]);
});

test('feedback-import --dry-run reports without writing (--no-save too)', () => {
  const p = feedbackFixture('t-feedback-dry.ncproj');
  const f = reviewJson('t-feedback-dry.json', {
    format: 'novacut-review', version: 1,
    comments: [{ time: 1, author: 'A', text: 'x' }]
  });
  const before = fs.readFileSync(p, 'utf8');
  const r = run(['feedback-import', '--project', p, '--file', f, '--dry-run']);
  assert.equal(r.code, 0, r.json && r.json.error);
  assert.equal(r.json.data.markersAdded, 1);
  assert.equal(fs.readFileSync(p, 'utf8'), before, '--dry-run must not write');
  const r2 = run(['feedback-import', '--project', p, '--file', f, '--no-save']);
  assert.equal(r2.code, 0, r2.json && r2.json.error);
  assert.equal(fs.readFileSync(p, 'utf8'), before, '--no-save must not write either');
  // and a normal run after the dry runs does write
  const r3 = run(['feedback-import', '--project', p, '--file', f]);
  assert.equal(r3.code, 0, r3.json && r3.json.error);
  assert.notEqual(fs.readFileSync(p, 'utf8'), before);
});

test('feedback-import clamps comments beyond the timeline and warns', () => {
  const p = feedbackFixture('t-feedback-clamp.ncproj');
  const f = reviewJson('t-feedback-clamp.json', {
    format: 'novacut-review', version: 1,
    comments: [{ time: 99, author: 'Late', text: 'way past the end' }]
  });
  const r = run(['feedback-import', '--project', p, '--file', f]);
  assert.equal(r.code, 0, r.json && r.json.error);
  assert.equal(r.json.data.markersAdded, 1);
  assert.ok(r.json.data.warnings.some(w => /clamp/i.test(w)), JSON.stringify(r.json.data.warnings));
  const saved = JSON.parse(fs.readFileSync(p, 'utf8'));
  assert.equal(saved.project.markers.length, 1);
  assert.equal(saved.project.markers[0].time, 5); // clamped to the 5s timeline
});

test('feedback-import warns when the review names a different project', () => {
  const p = feedbackFixture('t-feedback-mismatch.ncproj');
  const f = reviewJson('t-feedback-mismatch.json', {
    format: 'novacut-review', version: 1, project: 'Some Other Cut',
    comments: [{ time: 1, author: 'A', text: 'x' }]
  });
  const r = run(['feedback-import', '--project', p, '--file', f]);
  assert.equal(r.code, 0, r.json && r.json.error);
  assert.ok(r.json.data.warnings.some(w => /Some Other Cut/.test(w)), JSON.stringify(r.json.data.warnings));
});

test('feedback-import rejects bad review documents and usage errors (exit 2)', () => {
  const p = feedbackFixture('t-feedback-bad.ncproj');
  const cases = [
    ['t-feedback-bad1.json', 'this is not json'],
    ['t-feedback-bad2.json', JSON.stringify({ format: 'nope', version: 1, comments: [] })],
    ['t-feedback-bad3.json', JSON.stringify({ format: 'novacut-review', version: 9, comments: [] })],
    ['t-feedback-bad4.json', '{"format":"novacut-review","version":1,"comments":[],"__proto__":{"polluted":true}}']
  ];
  for (const [name, content] of cases) {
    const f = nodePath.join(TMP, name);
    fs.writeFileSync(f, content);
    const r = run(['feedback-import', '--project', p, '--file', f]);
    assert.equal(r.code, 2, `${name} must exit 2, got ${r.code}`);
    assert.equal(r.json.ok, false);
    assert.ok(/review/i.test(r.json.error || ''), `error must explain: ${r.json && r.json.error}`);
  }
  const missingFile = run(['feedback-import', '--project', p, '--file', nodePath.join(TMP, 'does-not-exist.json')]);
  assert.equal(missingFile.code, 2);
  const missingProject = run(['feedback-import', '--file', nodePath.join(TMP, 't-feedback-bad1.json')]);
  assert.equal(missingProject.code, 2);
  const missingFileArg = run(['feedback-import', '--project', p]);
  assert.equal(missingFileArg.code, 2);
  // the project was never touched by any failed run
  const saved = JSON.parse(fs.readFileSync(p, 'utf8'));
  assert.equal(saved.project.markers.length, 0);
});

test('feedback-import on a comment-less review imports zero with a warning', () => {
  const p = feedbackFixture('t-feedback-empty.ncproj');
  const f = reviewJson('t-feedback-empty.json', { format: 'novacut-review', version: 1 });
  const r = run(['feedback-import', '--project', p, '--file', f]);
  assert.equal(r.code, 0, r.json && r.json.error);
  assert.equal(r.json.data.imported, 0);
  assert.equal(r.json.data.markersAdded, 0);
  assert.ok(r.json.data.warnings.length > 0);
});

test('help lists feedback-import and documents its contract', () => {
  const r = run(['help']);
  assert.equal(r.code, 0);
  const cmds = r.json.data.commands;
  assert.ok(Array.isArray(cmds) && cmds.includes('feedback-import'), 'help must list feedback-import');
  const blob = JSON.stringify(r.json.data);
  assert.ok(blob.includes('feedback-import --project'), 'help must carry an example');
  assert.ok(blob.includes('novacut-review'), 'help must document the review format');
  assert.ok(blob.includes('markersAdded'), 'help must document the data shape');
});

// ---------------------------------------------------------------------------
// Sprint 15D (task-38): HEVC/AV1 encoder catalog on the CLI surface.
// Hermetic stub strategy + fixtures as the S15-B section above: the --require
// spawn hook intercepts every ffmpeg invocation, so no real encode runs.
// ---------------------------------------------------------------------------

// `ffmpeg -encoders` fixture with the S15-D families compiled in. Machine
// reality (bundled 6.1.1-essentials): libx265/hevc_nvenc/av1_nvenc/hevc_qsv/
// av1_qsv are compiled in, libsvtav1 is NOT (no --enable-libsvtav1) - the
// fixture adds libsvtav1 anyway to exercise the happy path; the not-compiled-
// in path runs against the S15-B default fixture (which lacks all S15-D ids).
const S15D_ENCODERS = [
  'Encoders:',
  '  ------',
  '  V....D libx264              libx264 H.264 / AVC (codec h264)',
  '  V....D libx265              libx265 H.265 / HEVC (codec hevc)',
  '  V....D libsvtav1            SVT-AV1(Scalable Video Technology for AV1) encoder (codec av1)',
  '  V....D h264_nvenc           NVIDIA NVENC H.264 encoder (codec h264)',
  '  V....D hevc_nvenc           NVIDIA NVENC hevc encoder (codec hevc)',
  '  V....D av1_nvenc            NVIDIA NVENC av1 encoder (codec av1)',
  '  V..... hevc_qsv             HEVC (Intel Quick Sync Video acceleration) (codec hevc)',
  '  V..... av1_qsv              AV1 (Intel Quick Sync Video acceleration) (codec av1)',
  '  A..... aac                  AAC (Advanced Audio Coding)'
].join('\n');

test('S15-D: --encoder accepts the new catalog ids (alias resolution)', () => {
  const p = s15Fixture('t-s15d-accept.ncproj');
  const out = nodePath.join(TMP, 's15d-accept.mp4');
  // [alias as typed, concrete encoders.js id it must resolve to]
  const cases = [
    ['libx265', 'libx265'], ['x265', 'libx265'], ['hevc', 'libx265'],
    ['libsvtav1', 'libsvtav1'], ['svt-av1', 'libsvtav1'], ['svtav1', 'libsvtav1'], ['av1', 'libsvtav1'],
    ['hevc_nvenc', 'hevc_nvenc'], ['hevc-nvenc', 'hevc_nvenc'],
    ['av1_nvenc', 'av1_nvenc'], ['av1-nvenc', 'av1_nvenc'],
    ['hevc_qsv', 'hevc_qsv'], ['hevc-qsv', 'hevc_qsv'],
    ['av1_qsv', 'av1_qsv'], ['av1-qsv', 'av1_qsv']
  ];
  for (const [alias, want] of cases) {
    const r = runStub(['export', '--project', p, '--out', out, '--encoder', alias],
      { NC_TEST_ENCODERS: S15D_ENCODERS });
    assert.equal(r.code, 0, `--encoder ${alias} must succeed, got ${r.code}: ${r.stdout} ${r.stderr}`);
    assert.equal(r.json.ok, true, r.json.error);
    assert.equal(r.json.data.encoder, want, `alias "${alias}" must resolve to ${want}`);
    assert.ok(!r.json.data.warnings.some(w => /falling back|failed at runtime/.test(w)),
      `alias ${alias} must not trigger a fallback on a complete fixture: ${JSON.stringify(r.json.data.warnings)}`);
  }
});

test('S15-D: --encoder-preset ladders per new family', () => {
  const p = s15Fixture('t-s15d-presets.ncproj');
  const out = nodePath.join(TMP, 's15d-presets.mp4');
  // valid ladder entries per family (exit 0, concrete id reported)
  const valid = [
    ['libx265', 'veryfast'], ['libx265', 'fast'], ['libx265', 'placebo'],
    ['libsvtav1', '8'], ['libsvtav1', '0'], ['libsvtav1', '13'],
    ['hevc_nvenc', 'p5'], ['av1_nvenc', 'p7'],
    ['hevc_qsv', 'veryslow'], ['av1_qsv', 'medium']
  ];
  for (const [enc, preset] of valid) {
    const r = runStub(['export', '--project', p, '--out', out, '--encoder', enc, '--encoder-preset', preset],
      { NC_TEST_ENCODERS: S15D_ENCODERS });
    assert.equal(r.code, 0, `--encoder ${enc} --encoder-preset ${preset}: ${r.stdout} ${r.stderr}`);
    assert.equal(r.json.data.encoder, enc, 'the concrete encoder id must be reported');
  }
  // invalid entries per family (exit 2, standard shape)
  const invalid = [
    ['libx265', 'p5'],          // not an x265 preset
    ['libx265', 'ultrafast'],   // outside the curated veryfast..placebo ladder
    ['libsvtav1', 'p5'],        // svt presets are numeric 0..13
    ['libsvtav1', '14'],        // beyond the ladder
    ['libsvtav1', '-1'],        // SVT-AV1 debug preset is not user-facing here
    ['hevc_nvenc', 'veryfast'], // NVENC families take p1..p7 only
    ['av1_qsv', 'p7']
  ];
  for (const [enc, preset] of invalid) {
    const r = runStub(['export', '--project', p, '--out', out, '--encoder', enc, '--encoder-preset', preset],
      { NC_TEST_ENCODERS: S15D_ENCODERS });
    assert.equal(r.code, 2, `--encoder ${enc} --encoder-preset ${preset} must exit 2, got ${r.code}: ${r.stdout}`);
    assert.ok(r.json.ok === false && typeof r.json.error === 'string');
    assert.ok(/invalid --encoder-preset/.test(r.json.error), r.json.error);
  }
});

test('S15-D: software ids not compiled in fall back with the standard warning', () => {
  // default stub fixture: no libx265/libsvtav1 (machine reality for the
  // bundled essentials build) -> compiled-in check -> libx264 fallback.
  const p = s15Fixture('t-s15d-sw-fallback.ncproj');
  const out = nodePath.join(TMP, 's15d-sw-fallback.mp4');
  const r = runStub(['export', '--project', p, '--out', out, '--encoder', 'libx265']);
  assert.equal(r.code, 0, r.stdout + r.stderr);
  assert.equal(r.json.data.encoder, 'libx264');
  assert.ok(r.json.data.warnings.some(w => /libx265 is not compiled into the bundled ffmpeg - falling back to libx264/.test(w)),
    JSON.stringify(r.json.data.warnings));
  // av1 alias -> libsvtav1; a preset meant for the missing family drops with
  // its own warning (shape unchanged from S15-B).
  const r2 = runStub(['export', '--project', p, '--out', out, '--encoder', 'av1', '--encoder-preset', '8']);
  assert.equal(r2.code, 0, r2.stdout + r2.stderr);
  assert.equal(r2.json.data.encoder, 'libx264');
  assert.ok(r2.json.data.warnings.some(w => /libsvtav1 is not compiled into the bundled ffmpeg - falling back to libx264/.test(w)),
    JSON.stringify(r2.json.data.warnings));
  assert.ok(r2.json.data.warnings.some(w => /--encoder-preset "8" belongs to libsvtav1; dropped for the libx264 fallback run/.test(w)),
    JSON.stringify(r2.json.data.warnings));
});

test('S15-D: runtime fallback + benchmark for the new HW families', () => {
  const p = s15Fixture('t-s15d-runtime.ncproj');
  const out = nodePath.join(TMP, 's15d-runtime.mp4');
  // hevc_nvenc compiled in but failing at runtime -> libx264 retry, warning
  // shape byte-identical to the S15-B hardware fallback message.
  const r = runStub(['export', '--project', p, '--out', out, '--encoder', 'hevc_nvenc', '--benchmark'],
    { NC_TEST_ENCODERS: S15D_ENCODERS, NC_TEST_HW_FAIL: '1' }, 10);
  assert.equal(r.code, 0, `runtime fallback must keep the export alive, got ${r.code}: ${r.stdout} ${r.stderr}`);
  assert.equal(r.json.data.encoder, 'libx264');
  assert.ok(r.json.data.warnings.some(w => /encoder hevc_nvenc failed at runtime \(exit 1\).*retried with libx264/.test(w)),
    JSON.stringify(r.json.data.warnings));
  assert.equal(r.json.data.benchmark.encoder, 'libx264');
  assert.equal(r.json.data.benchmark.speedupVsSoftware, 1);
  // av1_qsv (device-less QSV on this machine class) falls back the same way
  const r2 = runStub(['export', '--project', p, '--out', out, '--encoder', 'av1_qsv'],
    { NC_TEST_ENCODERS: S15D_ENCODERS, NC_TEST_HW_FAIL: '1' });
  assert.equal(r2.code, 0, r2.stdout + r2.stderr);
  assert.equal(r2.json.data.encoder, 'libx264');
  assert.ok(r2.json.data.warnings.some(w => /encoder av1_qsv failed at runtime \(exit 1\).*retried with libx264/.test(w)),
    JSON.stringify(r2.json.data.warnings));
  // healthy run: the benchmark reports the concrete id; the S15-D families
  // have no speedup estimate on file -> 1 (documented CLI contract).
  const r3 = runStub(['export', '--project', p, '--out', out, '--encoder', 'hevc_nvenc', '--benchmark'],
    { NC_TEST_ENCODERS: S15D_ENCODERS });
  assert.equal(r3.code, 0, r3.stdout + r3.stderr);
  assert.equal(r3.json.data.benchmark.encoder, 'hevc_nvenc');
  assert.equal(r3.json.data.benchmark.speedupVsSoftware, 1);
});

test('S15-D: unknown ids still exit 2 with the standard shape', () => {
  const p = s15Fixture('t-s15d-unknown.ncproj');
  const out = nodePath.join(TMP, 's15d-unknown.mp4');
  // 'libsvt-av1' took the S15-B "not catalogued" message before S15-D; it is
  // not an alias now, so it lands on the generic unknown-encoder error.
  // (S15-D note: 'hevc_amf' used to sit in this list - the S15-D catalog
  // deliberately stopped short of the AMF HEVC/AV1 variants. Sprint 26A
  // (task-55) adds them to the catalog, so it moved to the acceptance tests
  // below; the unknown-shape contract itself is unchanged.)
  for (const id of ['libsvt-av1', 'vp9', 'x265x', 'amf', 'aom-av1x']) {
    const r = runStub(['export', '--project', p, '--out', out, '--encoder', id],
      { NC_TEST_ENCODERS: S15D_ENCODERS });
    assert.equal(r.code, 2, `${id} must exit 2, got ${r.code}: ${r.stdout}`);
    assert.equal(r.json.ok, false);
    assert.ok(/unknown encoder/.test(r.json.error), r.json.error);
    assert.ok(/\|auto/.test(r.json.error), r.json.error);
    assert.ok(!/not in the encoder catalog/.test(r.json.error), 'the S15-B message must be gone');
  }
});

test('S15-D: new families are MP4/MOV-only like the H.264 ones', () => {
  const p = s15Fixture('t-s15d-webm.ncproj');
  const out = nodePath.join(TMP, 's15d-webm.webm');
  const r = runStub(['export', '--project', p, '--out', out, '--format', 'webm', '--encoder', 'av1'],
    { NC_TEST_ENCODERS: S15D_ENCODERS });
  assert.equal(r.code, 0, r.stdout + r.stderr);
  assert.ok(r.json.data.warnings.some(w => /apply to MP4\/MOV only - ignored for --format webm/.test(w)),
    JSON.stringify(r.json.data.warnings));
  assert.equal(r.json.data.encoder, 'libx264', 'no encoder selection rides in settings for webm');
});

test('S15-D: help documents the expanded catalog', () => {
  const r = run(['help']);
  assert.equal(r.code, 0);
  const blob = JSON.stringify(r.json.data);
  assert.ok(blob.includes('Sprint 15D adds the HEVC/AV1 catalog'), 'help must document the S15-D families');
  assert.ok(blob.includes('libsvtav1') && blob.includes('hevc_nvenc') && blob.includes('av1_qsv'),
    'help must carry the new ids');
  assert.ok(!blob.includes('not in the encoders.js catalog yet'), 'the S15-B exit-2 note must be gone');
});

// ---------------------------------------------------------------------------
// Sprint 26A (task-55): AMF HEVC/AV1 + libaom-av1 on the CLI surface.
// Hermetic stub strategy + fixtures as the S15-D section above: the --require
// spawn hook intercepts every ffmpeg invocation, so no real encode runs.
// Machine reality (bundled 6.1.1-essentials, verified empirically): hevc_amf
// and av1_amf are compiled in (av1_amf additionally FAILS AT RUNTIME on
// pre-RDNA2 GPUs - this dev machine; the hardware-id runtime fallback covers
// it) and libaom-av1 IS compiled in (unlike libsvtav1). The not-compiled-in
// path runs against the S15-B default fixture (which lacks all S26-A ids).
// ---------------------------------------------------------------------------

const S26A_ENCODERS = [
  'Encoders:',
  '  ------',
  '  V....D libx264              libx264 H.264 / AVC (codec h264)',
  '  V....D hevc_amf             AMD AMF HEVC encoder (codec hevc)',
  '  V....D av1_amf              AMD AMF AV1 encoder (codec av1)',
  '  V....D libaom-av1           libaom AV1 (codec av1)',
  '  A..... aac                  AAC (Advanced Audio Coding)'
].join('\n');

test('S26-A: --encoder accepts the new catalog ids (alias resolution)', () => {
  const p = s15Fixture('t-s26a-accept.ncproj');
  const out = nodePath.join(TMP, 's26a-accept.mp4');
  // [alias as typed, concrete encoders.js id it must resolve to]
  const cases = [
    ['hevc_amf', 'hevc_amf'], ['hevc-amf', 'hevc_amf'], ['amf-hevc', 'hevc_amf'],
    ['av1_amf', 'av1_amf'], ['av1-amf', 'av1_amf'],
    ['libaom-av1', 'libaom-av1'], ['aom-av1', 'libaom-av1'], ['aom', 'libaom-av1']
  ];
  for (const [alias, want] of cases) {
    const r = runStub(['export', '--project', p, '--out', out, '--encoder', alias],
      { NC_TEST_ENCODERS: S26A_ENCODERS });
    assert.equal(r.code, 0, `--encoder ${alias} must succeed, got ${r.code}: ${r.stdout} ${r.stderr}`);
    assert.equal(r.json.ok, true, r.json.error);
    assert.equal(r.json.data.encoder, want, `alias "${alias}" must resolve to ${want}`);
    assert.ok(!r.json.data.warnings.some(w => /falling back|failed at runtime/.test(w)),
      `alias ${alias} must not trigger a fallback on a complete fixture: ${JSON.stringify(r.json.data.warnings)}`);
  }
  // 'av1' alone keeps the frozen S15-D mapping to libsvtav1 (not av1_amf)
  const rAv1 = runStub(['export', '--project', p, '--out', out, '--encoder', 'av1'],
    { NC_TEST_ENCODERS: S26A_ENCODERS });
  assert.equal(rAv1.code, 0, rAv1.stdout);
  assert.equal(rAv1.json.data.encoder, 'libx264', "'av1' still means libsvtav1 -> not compiled in -> libx264");
});

test('S26-A: --encoder-preset ladders per new family', () => {
  const p = s15Fixture('t-s26a-presets.ncproj');
  const out = nodePath.join(TMP, 's26a-presets.mp4');
  // valid ladder entries per family (exit 0, concrete id reported)
  const valid = [
    ['hevc_amf', 'speed'], ['hevc_amf', 'quality'],
    ['av1_amf', 'balanced'], ['av1_amf', 'speed'],
    ['libaom-av1', '8'], ['libaom-av1', '0'], ['libaom-av1', '4']
  ];
  for (const [enc, preset] of valid) {
    const r = runStub(['export', '--project', p, '--out', out, '--encoder', enc, '--encoder-preset', preset],
      { NC_TEST_ENCODERS: S26A_ENCODERS });
    assert.equal(r.code, 0, `--encoder ${enc} --encoder-preset ${preset}: ${r.stdout} ${r.stderr}`);
    assert.equal(r.json.data.encoder, enc, 'the concrete encoder id must be reported');
  }
  // invalid entries per family (exit 2, standard shape)
  const invalid = [
    ['hevc_amf', 'p5'],          // AMF families take the named enum only
    ['hevc_amf', 'veryslow'],
    ['av1_amf', 'fast'],
    ['libaom-av1', 'p5'],        // libaom presets are numeric 8..0
    ['libaom-av1', '9'],         // beyond the ladder
    ['libaom-av1', '-1'],        // below the ladder
    ['libaom-av1', 'placebo']
  ];
  for (const [enc, preset] of invalid) {
    const r = runStub(['export', '--project', p, '--out', out, '--encoder', enc, '--encoder-preset', preset],
      { NC_TEST_ENCODERS: S26A_ENCODERS });
    assert.equal(r.code, 2, `--encoder ${enc} --encoder-preset ${preset} must exit 2, got ${r.code}: ${r.stdout}`);
    assert.ok(r.json.ok === false && typeof r.json.error === 'string');
    assert.ok(/invalid --encoder-preset/.test(r.json.error), r.json.error);
  }
});

test('S26-A: libaom-av1 not compiled in falls back with the standard warning', () => {
  // default stub fixture: no libaom-av1 (builds without it are the norm for
  // other installs - the S15-D note that this machine DOES have it compiled
  // in does not change the fallback contract) -> compiled-in check -> libx264.
  const p = s15Fixture('t-s26a-fallback.ncproj');
  const out = nodePath.join(TMP, 's26a-fallback.mp4');
  const r = runStub(['export', '--project', p, '--out', out, '--encoder', 'aom']);
  assert.equal(r.code, 0, r.stdout + r.stderr);
  assert.equal(r.json.data.encoder, 'libx264');
  assert.ok(r.json.data.warnings.some(w => /libaom-av1 is not compiled into the bundled ffmpeg - falling back to libx264/.test(w)),
    JSON.stringify(r.json.data.warnings));
  // an aom preset meant for the missing family drops with its own warning
  // (shape unchanged from S15-B/S15-D).
  const r2 = runStub(['export', '--project', p, '--out', out, '--encoder', 'aom-av1', '--encoder-preset', '4']);
  assert.equal(r2.code, 0, r2.stdout + r2.stderr);
  assert.equal(r2.json.data.encoder, 'libx264');
  assert.ok(r2.json.data.warnings.some(w => /libaom-av1 is not compiled into the bundled ffmpeg - falling back to libx264/.test(w)),
    JSON.stringify(r2.json.data.warnings));
  assert.ok(r2.json.data.warnings.some(w => /--encoder-preset "4" belongs to libaom-av1; dropped for the libx264 fallback run/.test(w)),
    JSON.stringify(r2.json.data.warnings));
});

test('S26-A: runtime fallback for the AMF HEVC/AV1 hardware ids', () => {
  const p = s15Fixture('t-s26a-runtime.ncproj');
  const out = nodePath.join(TMP, 's26a-runtime.mp4');
  // hevc_amf compiled in but failing at runtime -> libx264 retry, warning
  // shape byte-identical to the S15-B hardware fallback message.
  const r = runStub(['export', '--project', p, '--out', out, '--encoder', 'hevc_amf', '--benchmark'],
    { NC_TEST_ENCODERS: S26A_ENCODERS, NC_TEST_HW_FAIL: '1' }, 10);
  assert.equal(r.code, 0, `runtime fallback must keep the export alive, got ${r.code}: ${r.stdout} ${r.stderr}`);
  assert.equal(r.json.data.encoder, 'libx264');
  assert.ok(r.json.data.warnings.some(w => /encoder hevc_amf failed at runtime \(exit 1\).*retried with libx264/.test(w)),
    JSON.stringify(r.json.data.warnings));
  assert.equal(r.json.data.benchmark.encoder, 'libx264');
  assert.equal(r.json.data.benchmark.speedupVsSoftware, 1);
  // av1_amf: the real-machine failure mode (pre-RDNA2 GPUs reject
  // AMFVideoEncoderHW_AV1 at CreateComponent) rides the same hardware-id
  // runtime fallback.
  const r2 = runStub(['export', '--project', p, '--out', out, '--encoder', 'av1-amf'],
    { NC_TEST_ENCODERS: S26A_ENCODERS, NC_TEST_HW_FAIL: '1' });
  assert.equal(r2.code, 0, r2.stdout + r2.stderr);
  assert.equal(r2.json.data.encoder, 'libx264');
  assert.ok(r2.json.data.warnings.some(w => /encoder av1_amf failed at runtime \(exit 1\).*retried with libx264/.test(w)),
    JSON.stringify(r2.json.data.warnings));
  // healthy run: the benchmark reports the concrete id; the S26-A families
  // have no speedup estimate on file -> 1 (documented CLI contract).
  const r3 = runStub(['export', '--project', p, '--out', out, '--encoder', 'hevc_amf', '--benchmark'],
    { NC_TEST_ENCODERS: S26A_ENCODERS });
  assert.equal(r3.code, 0, r3.stdout + r3.stderr);
  assert.equal(r3.json.data.benchmark.encoder, 'hevc_amf');
  assert.equal(r3.json.data.benchmark.speedupVsSoftware, 1);
});

test('S26-A: unknown ids still exit 2 with the standard shape', () => {
  const p = s15Fixture('t-s26a-unknown.ncproj');
  const out = nodePath.join(TMP, 's26a-unknown.mp4');
  // near-miss forms are NOT aliases: bare 'amf' (the H.264 AMF sibling stays
  // the un-suffixed 'h264_amf' id), typo suffixes, and the S15-B-era shapes.
  for (const id of ['amf', 'aom-av1x', 'hevc_amf2', 'av1_amfx', 'libaom', 'vp9']) {
    const r = runStub(['export', '--project', p, '--out', out, '--encoder', id],
      { NC_TEST_ENCODERS: S26A_ENCODERS });
    assert.equal(r.code, 2, `${id} must exit 2, got ${r.code}: ${r.stdout}`);
    assert.equal(r.json.ok, false);
    assert.ok(/unknown encoder/.test(r.json.error), r.json.error);
    assert.ok(/\|auto/.test(r.json.error), r.json.error);
  }
});

test('S26-A: new families are MP4/MOV-only like the H.264 ones', () => {
  const p = s15Fixture('t-s26a-webm.ncproj');
  const out = nodePath.join(TMP, 's26a-webm.webm');
  const r = runStub(['export', '--project', p, '--out', out, '--format', 'webm', '--encoder', 'hevc_amf', '--encoder-preset', 'quality'],
    { NC_TEST_ENCODERS: S26A_ENCODERS });
  assert.equal(r.code, 0, r.stdout + r.stderr);
  assert.ok(r.json.data.warnings.some(w => /apply to MP4\/MOV only - ignored for --format webm/.test(w)),
    JSON.stringify(r.json.data.warnings));
  assert.equal(r.json.data.encoder, 'libx264', 'no encoder selection rides in settings for webm');
});

test('S26-A: help documents the expanded catalog', () => {
  const r = run(['help']);
  assert.equal(r.code, 0);
  const blob = JSON.stringify(r.json.data);
  assert.ok(blob.includes('Sprint 26A adds hevc_amf|amf-hevc|hevc-amf'), 'help must document the S26-A families');
  assert.ok(blob.includes('libaom-av1|aom-av1|aom'), 'help must carry the libaom aliases');
  assert.ok(blob.includes('libaom-av1 8..0'), 'help must list the libaom ladder');
});

// ---------------------------------------------------------------------------
// Follow-up A (task-40): feedback-import comment-attachment upgrade. Same
// hermetic fixtures as the S17-A section above (feedbackFixture / reviewJson /
// run). The command now attaches full-fidelity project.comments entries
// ALONGSIDE the untouched 💬 marker writes: dedupe via commentDedupeKey
// (r3 time + author + text) against the existing store AND within the batch,
// annotations persisted via attachAnnotationsToComments (pinId -> exact time
// -> nearest within 2s), legacy-absent comments seeded only on an actual
// write. data gains { commentsAdded, commentsSkipped }.
// ---------------------------------------------------------------------------

test('Follow-up A: valid review attaches full comments AND the 💬 markers, saved in one write', () => {
  const p = feedbackFixture('t-fb-comments-main.ncproj');
  const f = reviewJson('t-fb-comments-main.json', {
    format: 'novacut-review', version: 1, project: 'feedback-fixture',
    comments: [
      { id: 'pin_bob', time: 2.5, author: 'Bob', text: 'trim this' },
      { id: 'pin_alice', time: 1, author: 'Alice', label: 'hook', text: 'punchier intro' }
    ],
    annotations: []
  });
  const before = fs.readFileSync(p, 'utf8');
  const r = run(['feedback-import', '--project', p, '--file', f]);
  assert.equal(r.code, 0, r.json && r.json.error);
  // documented data contract: the S17-A keys stay, the new pair rides along
  assert.equal(r.json.data.imported, 2);
  assert.equal(r.json.data.comments, 2);
  assert.equal(r.json.data.markersAdded, 2, 'marker writes must stay exactly as-is');
  assert.equal(r.json.data.commentsAdded, 2);
  assert.equal(r.json.data.commentsSkipped, 0);
  assert.deepEqual(r.json.data.warnings, []);
  assert.notEqual(fs.readFileSync(p, 'utf8'), before, 'the project must be saved');
  const saved = JSON.parse(fs.readFileSync(p, 'utf8'));
  // comments: seeded, sorted by (time, author, text), canonical key order,
  // doc ids preserved, no empty annotations key
  assert.ok(Array.isArray(saved.project.comments), 'the legacy-absent array must be seeded on write');
  assert.equal(saved.project.comments.length, 2);
  assert.deepEqual(saved.project.comments.map(c => c.time), [1, 2.5]);
  const alice = saved.project.comments.find(c => c.author === 'Alice');
  const bob = saved.project.comments.find(c => c.author === 'Bob');
  assert.equal(alice.id, 'pin_alice', 'doc comment ids survive when they do not collide');
  assert.equal(bob.id, 'pin_bob');
  assert.equal(alice.label, 'hook');
  assert.deepEqual(Object.keys(alice), ['id', 'time', 'author', 'label', 'text'],
    'canonical key order {id, time, author, label, text, annotations?}');
  assert.ok(!('annotations' in alice), 'empty annotation lists stay absent');
  // markers: the S17A ride-along is untouched (jump-compat)
  const labels = saved.project.markers.map(m => m.label);
  assert.ok(labels.includes('💬 Alice · hook: punchier intro'), JSON.stringify(labels));
  assert.ok(labels.includes('💬 Bob: trim this'), JSON.stringify(labels));
  assert.deepEqual(saved.project.markers.map(m => m.time), [1, 2.5]);
});

test('Follow-up A: re-importing the same review file dedupes comments (markers still ride)', () => {
  const p = feedbackFixture('t-fb-comments-dedupe.ncproj');
  const f = reviewJson('t-fb-comments-dedupe.json', {
    format: 'novacut-review', version: 1,
    comments: [
      { time: 1, author: 'A', text: 'first' },
      { time: 2, author: 'B', text: 'second' },
      { time: 3, author: 'A', text: 'third' }
    ]
  });
  const r1 = run(['feedback-import', '--project', p, '--file', f]);
  assert.equal(r1.code, 0, r1.json && r1.json.error);
  assert.equal(r1.json.data.commentsAdded, 3);
  assert.equal(r1.json.data.commentsSkipped, 0);
  const r2 = run(['feedback-import', '--project', p, '--file', f]);
  assert.equal(r2.code, 0, r2.json && r2.json.error);
  assert.equal(r2.json.data.commentsAdded, 0, 're-import must not duplicate comments');
  assert.equal(r2.json.data.commentsSkipped, 3, 'skipped entries are counted, not silently dropped');
  assert.ok(r2.json.data.warnings.filter(w => /duplicate comment/.test(w)).length === 3,
    JSON.stringify(r2.json.data.warnings));
  const saved = JSON.parse(fs.readFileSync(p, 'utf8'));
  assert.equal(saved.project.comments.length, 3, 'the comment store must not grow');
  // markers keep their S17A behavior (additive ride-along, no dedupe there)
  assert.equal(saved.project.markers.length, 6, 'marker writes stay exactly as-is');
});

test('Follow-up A: annotations persist on matching comments (pinId / exact time / nearest)', () => {
  const p = feedbackFixture('t-fb-comments-ann.ncproj');
  const f = reviewJson('t-fb-comments-ann.json', {
    format: 'novacut-review', version: 1,
    comments: [
      { id: 'c1', time: 1, author: 'A', text: 'one' },
      { time: 3, author: 'B', text: 'two' }
    ],
    annotations: [
      { pinId: 'c1', time: 9, ops: [{ kind: 'rect', x: 0.1, y: 0.1, w: 0.2, h: 0.2 }] }, // pinId wins over time
      { time: 3, ops: [{ kind: 'text', x: 0.2, y: 0.2, text: 'fix me' }] },               // exact r3 time
      { time: 4.5, ops: [{ kind: 'arrow', x1: 0.1, y1: 0.1, x2: 0.3, y2: 0.3 }] },        // nearest within 2s -> B
      { time: 40, ops: [{ kind: 'rect', x: 0, y: 0, w: 0.1, h: 0.1 }] }                   // orphan (>2s from all)
    ]
  });
  const r = run(['feedback-import', '--project', p, '--file', f]);
  assert.equal(r.code, 0, r.json && r.json.error);
  assert.equal(r.json.data.commentsAdded, 2);
  assert.equal(r.json.data.commentsSkipped, 0);
  assert.ok(r.json.data.warnings.some(w => /annotation 3: matches no comment.*orphaned/.test(w)),
    'orphans are counted + warned, never fatal: ' + JSON.stringify(r.json.data.warnings));
  const saved = JSON.parse(fs.readFileSync(p, 'utf8'));
  const c1 = saved.project.comments.find(c => c.id === 'c1');
  const b = saved.project.comments.find(c => c.author === 'B');
  assert.equal(c1.annotations.length, 1);
  assert.equal(c1.annotations[0].kind, 'rect');
  // two annotations matched to one comment merge (ops are independent geometry)
  assert.deepEqual(b.annotations.map(o => o.kind), ['text', 'arrow']);
  assert.equal(b.text, 'two', 'full 500-char-cap text survives (marker labels truncate)');
});

test('Follow-up A: legacy project seeds comments only when a comment actually lands', () => {
  const p = feedbackFixture('t-fb-comments-legacy.ncproj');
  assert.ok(!('comments' in JSON.parse(fs.readFileSync(p, 'utf8')).project),
    'the fixture must be a legacy project without the comments key');
  const f = reviewJson('t-fb-comments-legacy.json', {
    format: 'novacut-review', version: 1,
    comments: [{ time: 1, author: 'A', text: 'x' }]
  });
  // --no-save: the in-memory batch lands, the file (and its absent key) must not
  const r1 = run(['feedback-import', '--project', p, '--file', f, '--no-save']);
  assert.equal(r1.code, 0, r1.json && r1.json.error);
  assert.equal(r1.json.data.commentsAdded, 1);
  assert.ok(!('comments' in JSON.parse(fs.readFileSync(p, 'utf8')).project),
    'a --no-save run must not seed the legacy-absent array');
  // an empty batch never seeds either
  const p2 = feedbackFixture('t-fb-comments-legacy2.ncproj');
  const f2 = reviewJson('t-fb-comments-legacy2.json', { format: 'novacut-review', version: 1 });
  const r2 = run(['feedback-import', '--project', p2, '--file', f2]);
  assert.equal(r2.code, 0, r2.json && r2.json.error);
  assert.equal(r2.json.data.commentsAdded, 0);
  assert.equal(r2.json.data.commentsSkipped, 0);
  assert.ok(!('comments' in JSON.parse(fs.readFileSync(p2, 'utf8')).project),
    'an empty batch must not seed project.comments (absent stays absent)');
  // the real run seeds correctly
  const r3 = run(['feedback-import', '--project', p, '--file', f]);
  assert.equal(r3.code, 0, r3.json && r3.json.error);
  assert.equal(r3.json.data.commentsAdded, 1);
  const saved = JSON.parse(fs.readFileSync(p, 'utf8'));
  assert.ok(Array.isArray(saved.project.comments));
  assert.equal(saved.project.comments.length, 1);
  assert.equal(saved.project.comments[0].author, 'A');
});

test('Follow-up A: junk review docs keep the exit-2 behavior and leave the project untouched', () => {
  const p = feedbackFixture('t-fb-comments-junk.ncproj');
  const cases = [
    ['t-fb-comments-junk1.json', 'this is not json'],
    ['t-fb-comments-junk2.json', JSON.stringify({ format: 'nope', version: 1, comments: [] })],
    ['t-fb-comments-junk3.json', '{"format":"novacut-review","version":1,"comments":[],"__proto__":{"polluted":true}}']
  ];
  for (const [name, content] of cases) {
    const f = nodePath.join(TMP, name);
    fs.writeFileSync(f, content);
    const r = run(['feedback-import', '--project', p, '--file', f]);
    assert.equal(r.code, 2, `${name} must exit 2, got ${r.code}`);
    assert.equal(r.json.ok, false);
    assert.ok(/review/i.test(r.json.error || ''), `error must explain: ${r.json && r.json.error}`);
  }
  const saved = JSON.parse(fs.readFileSync(p, 'utf8'));
  assert.ok(!('comments' in saved.project), 'a failed import must not touch or seed the project');
  assert.equal(saved.project.markers.length, 0);
});

test('Follow-up A: help documents the comment-attachment contract', () => {
  const r = run(['help']);
  assert.equal(r.code, 0);
  const blob = JSON.stringify(r.json.data);
  assert.ok(blob.includes('commentsAdded') && blob.includes('commentsSkipped'),
    'help must document the new data keys');
  assert.ok(blob.includes('project.comments'), 'help must mention the comment store');
  assert.ok(blob.includes('markersAdded'), 'the S17A data keys must stay documented');
});

// ---------------------------------------------------------------------------
// transcript-clean (Transcript Editing engine, Sprint 21A). Hermetic: the
// synthetic project carries word-timed caption cues with en/zh fillers, so no
// ffmpeg is ever spawned. Expected geometry (defaults: pad 0.05, minGap 0.15,
// minClip 0.35):
//   'um'     [0.1, 0.5]  -> region [0.05, 0.55]; clip_a [0,6]: head fragment
//                           0.05 < 0.35 -> cut extends to [0, 0.55] -> clip_a
//                           becomes { start 0, inPoint 0.55, duration 5.45 }
//   'you know' [6.1, 6.6] -> region [6.05, 6.65]; clip_b [6,12] inPoint 10:
//                           head fragment 0.05 < 0.35 -> cut [6, 6.65] ->
//                           ripple shifts clip_b to start 5.45, kept fragment
//                           { inPoint 10.65, duration 5.35 }
// ---------------------------------------------------------------------------

const transcriptCleanFixture = (name) => {
  const p = nodePath.join(TMP, name);
  const clip = (id, start, inPoint, duration) => ({
    id, mediaId: 'media_1', start, inPoint, duration, speed: 1,
    volume: 1, opacity: 1, muted: false,
    transform: { x: 0, y: 0, scale: 1, rotation: 0 }, fadeIn: 0, fadeOut: 0,
    title: { on: false, text: '', x: 960, y: 540, size: 64, color: '#ffffff' }, transition: null
  });
  const proj = {
    format: 'novacut-project', version: 2,
    project: {
      name: 'transcript-fixture', width: 1920, height: 1080, fps: 30, preset: 'youtube',
      tracks: [{
        id: 'track_v1', kind: 'video', name: 'Video 1', height: 64, muted: false, locked: false, visible: true,
        clips: [clip('clip_a', 0, 0, 6), clip('clip_b', 6, 10, 6)]
      }],
      media: [{
        id: 'media_1', path: `${MEDIA}/clip1.mp4`, name: 'clip1.mp4', kind: 'video', duration: 30,
        width: 1920, height: 1080, fps: 30, hasVideo: true, hasAudio: true, thumbUrl: null
      }],
      subtitles: [
        { id: 'cue_1', start: 0, end: 3, text: 'um so today we talk about editing', words: [
          { word: 'um', start: 0.1, end: 0.5 },
          { word: 'so', start: 0.6, end: 0.8 },
          { word: 'today', start: 0.9, end: 1.2 },
          { word: 'we', start: 1.3, end: 1.5 },
          { word: 'talk', start: 1.6, end: 1.9 },
          { word: 'about', start: 2.0, end: 2.3 },
          { word: 'editing', start: 2.4, end: 2.9 }
        ] },
        { id: 'cue_2', start: 6, end: 9, text: 'you know it is quite long', words: [
          { word: 'you', start: 6.1, end: 6.3 },
          { word: 'know', start: 6.3, end: 6.6 },
          { word: 'it', start: 6.8, end: 7.0 },
          { word: 'is', start: 7.1, end: 7.3 },
          { word: 'quite', start: 7.4, end: 7.7 },
          { word: 'long', start: 7.8, end: 8.4 }
        ] }
      ],
      subtitleStyle: { on: true, size: 48, color: '#ffffff', bottom: 60, outline: true, bg: false, bgColor: '#FF8FC7', bgOpacity: 0.9, animation: 'fade', uppercase: false, style: 'classic' },
      markers: [],
      brand: { on: false, mediaId: null, corner: 'br', margin: 48, scale: 0.16, opacity: 0.9 },
      mix: { ducking: false, loudnorm: false, musicVolume: 1, voiceVolume: 1, noiseRemove: false, voicePreset: null },
      beats: null
    }
  };
  fs.writeFileSync(p, JSON.stringify(proj, null, 2));
  return p;
};

const clipGeometry = (p) => JSON.parse(fs.readFileSync(p, 'utf8')).project.tracks[0].clips
  .map(c => ({ id: c.id, start: c.start, inPoint: c.inPoint, duration: c.duration }));

test('help lists transcript-clean', () => {
  const r = run(['help']);
  assert.equal(r.code, 0);
  assert.ok(Array.isArray(r.json.data.commands) && r.json.data.commands.includes('transcript-clean'),
    'help must list transcript-clean');
});

test('transcript-clean applies the filler cuts and saves', () => {
  const p = transcriptCleanFixture('t-tc-apply.ncproj');
  const r = run(['transcript-clean', '--project', p]);
  assert.equal(r.code, 0, r.json && r.json.error);
  assert.equal(r.json.data.dryRun, false);
  assert.equal(r.json.data.cutCount, 2);
  assert.equal(r.json.data.removedSec, 1.2);
  // model summary + detection results
  assert.deepEqual(r.json.data.words, { wordCount: 13, cueCount: 2, clipCount: 2, fillerCount: 2 });
  assert.deepEqual(r.json.data.fillers, [
    { from: 0, to: 0, filler: 'um', start: 0.1, end: 0.5, confidence: 1 },
    { from: 7, to: 8, filler: 'you know', start: 6.1, end: 6.6, confidence: 1 }
  ]);
  assert.ok(Array.isArray(r.json.data.warnings));
  // the saved project carries the cut geometry (min-fragment merges + ripple)
  assert.deepEqual(clipGeometry(p), [
    { id: 'clip_a', start: 0, inPoint: 0.55, duration: 5.45 },
    { id: 'clip_b', start: 5.45, inPoint: 10.65, duration: 5.35 }
  ]);
});

test('transcript-clean --dry-run plans without writing a single byte', () => {
  const p = transcriptCleanFixture('t-tc-dry.ncproj');
  const before = fs.readFileSync(p, 'utf8');
  const r = run(['transcript-clean', '--project', p, '--dry-run']);
  assert.equal(r.code, 0, r.json && r.json.error);
  assert.equal(r.json.data.dryRun, true);
  assert.equal(r.json.data.cutCount, 2);
  assert.equal(fs.readFileSync(p, 'utf8'), before, '--dry-run must not write');
});

test('transcript-clean --fillers selects language lists (zh finds nothing here)', () => {
  const p = transcriptCleanFixture('t-tc-zh.ncproj');
  const r = run(['transcript-clean', '--project', p, '--fillers', 'zh']);
  assert.equal(r.code, 0, r.json && r.json.error);
  assert.equal(r.json.data.cutCount, 0);
  assert.equal(r.json.data.removedSec, 0);
  assert.deepEqual(r.json.data.fillers, []);
  assert.deepEqual(clipGeometry(p), [
    { id: 'clip_a', start: 0, inPoint: 0, duration: 6 },
    { id: 'clip_b', start: 6, inPoint: 10, duration: 6 }
  ], 'a zero-cut run must leave the geometry alone');
});

test('transcript-clean accepts a csv list of literal fillers', () => {
  const p = transcriptCleanFixture('t-tc-csv.ncproj');
  const r = run(['transcript-clean', '--project', p, '--fillers', 'um, you know']);
  assert.equal(r.code, 0, r.json && r.json.error);
  assert.equal(r.json.data.cutCount, 2);
  assert.equal(r.json.data.removedSec, 1.2);
});

test('transcript-clean rejects bad fillers / bad numbers / missing project (exit 2)', () => {
  const p = transcriptCleanFixture('t-tc-bad.ncproj');
  const before = fs.readFileSync(p, 'utf8');
  const cases = [
    ['transcript-clean', '--project', p, '--fillers', ''],
    ['transcript-clean', '--project', p, '--fillers'],
    ['transcript-clean', '--project', p, '--min-pause', '-1'],
    ['transcript-clean', '--project', p, '--min-pause', 'loud'],
    ['transcript-clean', '--project', p, '--pad', '-0.5'],
    ['transcript-clean', '--project', nodePath.join(TMP, 't-tc-nope.ncproj')]
  ];
  for (const args of cases) {
    const r = run(args);
    assert.equal(r.code, 2, `${args.join(' ')} must exit 2, got ${r.code}: ${r.json && r.json.error}`);
    assert.equal(r.json.ok, false);
  }
  assert.equal(fs.readFileSync(p, 'utf8'), before, 'failed runs must not touch the project');
});

test('transcript-clean on a project without cues is a usage error (exit 2)', () => {
  const p = fresh('t-tc-nocues.ncproj');
  const r = run(['transcript-clean', '--project', p]);
  assert.equal(r.code, 2);
  assert.ok(/transcript words|subtitle cues/i.test(r.json.error || ''), `error must explain: ${r.json && r.json.error}`);
});

test('transcript-clean --no-save plans without writing', () => {
  const p = transcriptCleanFixture('t-tc-nosave.ncproj');
  const before = fs.readFileSync(p, 'utf8');
  const r = run(['transcript-clean', '--project', p, '--no-save']);
  assert.equal(r.code, 0, r.json && r.json.error);
  assert.equal(r.json.data.cutCount, 2);
  assert.equal(fs.readFileSync(p, 'utf8'), before, '--no-save must not write');
});

// ---------------------------------------------------------------------------
// Repurposing Pipeline 2.0 flags on `shorts` - Sprint 24A, task-51.
// Engine: renderer/js/shortspipeline.js (buildShortExportPlan/planShortsBatch).
// --materialize mirrors the GUI createShortTracks semantics (app.js): one new
// video track per short named after its suggested title, clips contiguous from
// 0, source props copied, duration clamped to the remaining media source, and
// the S24 reframe fit applied per clip (blur by default: the fixture project is
// 1920x1080, the pipeline target is 1080x1920). --export-queue emits job specs
// only - rendering stays GUI-side. Fixture: shortsFixture (clip1+clip2+hook
// marker), planning flags tuned like the Sprint 7 tests above.
// ---------------------------------------------------------------------------

const shortsPipelineFixture = (name) => shortsFixture(name);
const SH_PLAN_ARGS = ['--count', '1', '--target-sec', '8', '--min-sec', '4', '--max-sec', '20'];

test('help documents the Sprint 24A shorts flags', () => {
  const r = run(['help']);
  assert.equal(r.code, 0);
  const blob = JSON.stringify(r.json.data);
  for (const flag of ['--materialize', '--export-queue', '--fit']) {
    assert.ok(blob.includes(flag), `help must mention ${flag}`);
  }
});

test('shorts --materialize applies reframe tracks and saves', () => {
  const p = shortsPipelineFixture('t-shorts-materialize.ncproj');
  const before = fs.readFileSync(p, 'utf8');
  const r = run(['shorts', '--project', p, ...SH_PLAN_ARGS, '--materialize']);
  assert.equal(r.code, 0, r.json && r.json.error);
  assert.equal(r.json.data.dryRun, false);
  assert.equal(r.json.data.materialized.applied, true);
  assert.equal(r.json.data.materialized.tracks, 1);
  assert.ok(r.json.data.materialized.clips >= 1);
  assert.deepEqual(r.json.data.materialized.names, ['hook']);
  assert.notEqual(fs.readFileSync(p, 'utf8'), before, '--materialize must save');

  const saved = JSON.parse(fs.readFileSync(p, 'utf8')).project;
  const track = saved.tracks.find(t => t.name === 'hook');
  assert.ok(track, 'the short track must exist, named after the suggested title');
  assert.equal(track.kind, 'video');
  assert.ok(track.clips.length >= 1);
  // GUI semantics: first clip at 0, subsequent clips contiguous
  let cursor = 0;
  for (const c of track.clips) {
    assert.ok(Math.abs(c.start - cursor) < 1e-3, `clip start ${c.start} must equal cursor ${cursor}`);
    assert.ok(c.duration > 0);
    assert.ok(Number.isFinite(c.inPoint) && c.inPoint >= 0);
    // S24 reframe: 1920x1080 project -> 1080x1920 target differs -> blur fit
    assert.equal(c.fit, 'blur', 'the reframe fit must be applied to materialized clips');
    cursor += c.duration;
  }
  // the source edit is untouched: the original tracks keep their clips
  const original = saved.tracks.filter(t => t.name !== 'hook');
  assert.equal(original.reduce((n, t) => n + t.clips.length, 0), 2, 'source tracks must not be modified');
});

test('shorts --materialize --fit cover applies the cover reframe', () => {
  const p = shortsPipelineFixture('t-shorts-materialize-cover.ncproj');
  const r = run(['shorts', '--project', p, ...SH_PLAN_ARGS, '--materialize', '--fit', 'cover']);
  assert.equal(r.code, 0, r.json && r.json.error);
  const saved = JSON.parse(fs.readFileSync(p, 'utf8')).project;
  const track = saved.tracks.find(t => t.name === 'hook');
  assert.ok(track);
  for (const c of track.clips) assert.equal(c.fit, 'cover');
});

test('shorts --materialize --dry-run is byte-identical and previews counts', () => {
  const p = shortsPipelineFixture('t-shorts-materialize-dry.ncproj');
  const before = fs.readFileSync(p, 'utf8');
  const r = run(['shorts', '--project', p, ...SH_PLAN_ARGS, '--materialize', '--dry-run']);
  assert.equal(r.code, 0, r.json && r.json.error);
  assert.equal(r.json.data.dryRun, true);
  assert.equal(r.json.data.materialized.applied, false);
  assert.equal(r.json.data.materialized.tracks, 1);
  assert.ok(r.json.data.materialized.clips >= 1);
  assert.equal(fs.readFileSync(p, 'utf8'), before, '--dry-run must not write');
});

test('shorts --materialize --no-save applies in memory without writing', () => {
  const p = shortsPipelineFixture('t-shorts-materialize-nosave.ncproj');
  const before = fs.readFileSync(p, 'utf8');
  const r = run(['shorts', '--project', p, ...SH_PLAN_ARGS, '--materialize', '--no-save']);
  assert.equal(r.code, 0, r.json && r.json.error);
  assert.equal(r.json.data.materialized.applied, true);
  assert.equal(fs.readFileSync(p, 'utf8'), before, '--no-save must not write');
});

test('shorts --export-queue emits job specs without writing the project', () => {
  const p = shortsPipelineFixture('t-shorts-queue.ncproj');
  const before = fs.readFileSync(p, 'utf8');
  const r = run(['shorts', '--project', p, ...SH_PLAN_ARGS, '--export-queue']);
  assert.equal(r.code, 0, r.json && r.json.error);
  assert.ok(Array.isArray(r.json.data.jobs), 'data.jobs must be an array');
  assert.equal(r.json.data.jobs.length, 1);
  const j = r.json.data.jobs[0];
  assert.equal(j.order, 0);
  assert.equal(j.targetName, 'hook');
  assert.equal(j.suggestedTitle, 'hook');
  assert.equal(j.captionStyle, 'punchy');
  assert.deepEqual(j.exportSpec, { targetName: 'hook', width: 1080, height: 1920, fps: 30, codec: 'auto' });
  assert.ok(Array.isArray(j.clips) && j.clips.length >= 1);
  for (const c of j.clips) {
    assert.ok(Number.isFinite(c.start) && Number.isFinite(c.duration) && c.duration > 0);
    assert.ok(Number.isFinite(c.inPoint) && c.inPoint >= 0);
    assert.equal(c.fit, 'blur');
  }
  assert.equal(fs.readFileSync(p, 'utf8'), before, '--export-queue alone must not write the project');
});

test('shorts --materialize --export-queue combined', () => {
  const p = shortsPipelineFixture('t-shorts-combined.ncproj');
  const r = run(['shorts', '--project', p, ...SH_PLAN_ARGS, '--materialize', '--export-queue']);
  assert.equal(r.code, 0, r.json && r.json.error);
  assert.equal(r.json.data.materialized.applied, true);
  assert.ok(Array.isArray(r.json.data.jobs) && r.json.data.jobs.length === 1);
  assert.equal(r.json.data.jobs[0].targetName, 'hook');
  const saved = JSON.parse(fs.readFileSync(p, 'utf8')).project;
  assert.ok(saved.tracks.some(t => t.name === 'hook'), 'the track must still be saved');
});

test('shorts Sprint 24A usage errors exit 2 without writing', () => {
  const p = shortsPipelineFixture('t-shorts-s24-bad.ncproj');
  const before = fs.readFileSync(p, 'utf8');
  for (const args of [
    [...SH_PLAN_ARGS, '--fit', 'stretch'],   // not a reframe id
    [...SH_PLAN_ARGS, '--fit', 'contain'],   // not a reframe id
    [...SH_PLAN_ARGS, '--materialize', '--nope', '1'] // unknown flag (strict command)
  ]) {
    const r = run(['shorts', '--project', p, ...args]);
    assert.equal(r.code, 2, `${args.join(' ')} should exit 2, got ${r.code}: ${r.json && r.json.error}`);
    assert.equal(r.json.ok, false);
  }
  // missing project file with --materialize (mutating path) is also exit 2
  const missing = run(['shorts', '--project', nodePath.join(TMP, 't-shorts-nope.ncproj'), '--materialize']);
  assert.equal(missing.code, 2);
  assert.equal(fs.readFileSync(p, 'utf8'), before, 'rejected shorts calls must not write anything');
});

// ---------------------------------------------------------------------------
// Cover plan command (covers) - Sprint 14A engine, headless surface added in
// Sprint 25 (task-54). Pure + deterministic (renderer/js/covers.js): no
// --project, nothing is ever written (covers are deliverables, not project
// state - the sfx/tts convention). Strict flags (shorts/sfx/tts convention):
// template/size/palette/variant(s) are validated; text flags ride the
// engine's cap-and-warn repair policy.
// ---------------------------------------------------------------------------

test('help lists covers and documents its flags', () => {
  const r = run(['help']);
  assert.equal(r.code, 0);
  const cmds = r.json.data.commands;
  assert.ok(Array.isArray(cmds) && cmds.includes('covers'), 'help must list covers');
  const blob = JSON.stringify(r.json.data);
  for (const flag of ['--template', '--size', '--headline', '--palette', '--variant', '--variants']) {
    assert.ok(blob.includes(flag), `help must mention ${flag}`);
  }
});

test('covers builds a deterministic plan without touching any project', () => {
  const args = ['covers', '--template', 'bold-banner', '--size', 'youtube', '--headline', '10 Tips Tonight', '--palette', 'candy'];
  const r1 = run(args);
  assert.equal(r1.code, 0, r1.json && r1.json.error);
  assert.equal(r1.json.data.mode, 'plan');
  const plan = r1.json.data.plan;
  assert.equal(plan.template, 'bold-banner');
  assert.equal(plan.size.id, 'youtube');
  assert.ok(Array.isArray(plan.blocks) && plan.blocks.length >= 2);
  assert.ok(plan.blocks.some(b => b.kind === 'text' && /10 Tips/.test(b.text || '')), 'the headline rides in a text block');
  assert.ok(plan.zone && plan.zone.w > 0 && plan.zone.h > 0, 'the safe zone rides along');
  assert.ok(Array.isArray(plan.warnings));
  assert.equal(r1.json.data.fileName, '10-tips-tonight-cover-youtube');
  // determinism: same flags -> deep-equal plan (no Math.random, no Date)
  const r2 = run(args);
  assert.equal(r2.code, 0);
  assert.deepEqual(r2.json.data.plan, plan);
});

test('covers --variants emits the deterministic A/B set', () => {
  const r = run(['covers', '--headline', '10 Tips Tonight', '--variants', '3']);
  assert.equal(r.code, 0, r.json && r.json.error);
  assert.equal(r.json.data.mode, 'variants');
  assert.equal(r.json.data.count, 3);
  const v = r.json.data.variants;
  assert.deepEqual(v.map(x => x.name), ['Cover A', 'Cover B', 'Cover C']);
  assert.deepEqual(v.map(x => x.fileName), [
    '10-tips-tonight-cover-youtube-a', '10-tips-tonight-cover-youtube-b', '10-tips-tonight-cover-youtube-c'
  ]);
  // buildVariantSet policy: odd indices uppercase the headline + rotate palette
  assert.equal(v[1].plan.headline, '10 TIPS TONIGHT');
  assert.notDeepEqual(v[0].plan.blocks, v[1].plan.blocks);
});

test('covers text flags ride the engine repair policy (warnings, never throws)', () => {
  // a missing headline is repaired with the template default + a warning
  const r = run(['covers', '--template', 'bold-banner']);
  assert.equal(r.code, 0, r.json && r.json.error);
  assert.ok(r.json.data.warnings.some(w => /headline/i.test(w)), 'the default-headline warning must ride in data.warnings');
  // over-cap headline: the engine caps it (MAX_HEADLINE_CHARS = 60)
  const r2 = run(['covers', '--headline', 'x'.repeat(120)]);
  assert.equal(r2.code, 0, r2.json && r2.json.error);
  assert.ok([...r2.json.data.plan.headline].length <= 60);
});

test('covers strict validation failures are usage errors (exit 2)', () => {
  const cases = [
    ['--template', 'nope'],          // unknown template
    ['--size', 'tiktok'],            // unknown size
    ['--palette', 'neon'],           // unknown palette id
    ['--palette', '{not json'],      // broken palette JSON
    ['--variants', '0'],             // below 1
    ['--variants', '6'],             // above 5
    ['--variants', 'abc'],           // not a number
    ['--variant', '-1'],             // negative index
    ['--variant', '1.5'],            // not whole
    ['--nope', '1'],                 // unknown flag (strict command)
    ['--project', 'x.ncproj']        // covers is project-free
  ];
  for (const args of cases) {
    const r = run(['covers', ...args]);
    assert.equal(r.code, 2, `${args.join(' ')} must exit 2, got ${r.code}: ${r.json && r.json.error}`);
    assert.equal(r.json.ok, false);
  }
});

test('covers template-specific options (big-number numeral, split-compare labels)', () => {
  const r = run(['covers', '--template', 'big-number', '--number', '10+', '--caption', 'ways']);
  assert.equal(r.code, 0, r.json && r.json.error);
  assert.equal(r.json.data.plan.template, 'big-number');
  assert.ok(r.json.data.plan.blocks.some(b => b.kind === 'text' && /10/.test(b.text || '')), 'the numeral rides in a text block');
  const r2 = run(['covers', '--template', 'split-compare', '--before', 'Before', '--after', 'After']);
  assert.equal(r2.code, 0, r2.json && r2.json.error);
  const texts = r2.json.data.plan.blocks.filter(b => b.kind === 'text').map(b => b.text || '');
  assert.ok(texts.some(t => /before/i.test(t)), 'the before label must ride in a text block');
  assert.ok(texts.some(t => /after/i.test(t)), 'the after label must ride in a text block');
});

// ---------------------------------------------------------------------------
// Sprint 29A (Auto Cut Review Flow): autocut --presets / --list.
// Fixtures are generated WAVs (hermetic generation, real bundled ffmpeg for
// detection - exactly like the S1-B autocut tests above). A parameterized
// tone/silence/tone writer lets the preset calibration be observed: a 0.6s
// silence is above the talkinghead (0.35s) and vlog/default (0.5s) minimums
// but BELOW the podcast minimum (0.8s).
// ---------------------------------------------------------------------------

const writeToneSilenceWavCustom = (path, silenceSec) => {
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
  tone(1.0); silence(silenceSec); tone(1.0);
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

// A project with one generated tone/silence/tone WAV added at 0.
const autocutPresetFixture = (name, silenceSec) => {
  const p = fresh(name);
  const wav = nodePath.join(TMP, `${name}-fixture.wav`);
  writeToneSilenceWavCustom(wav, silenceSec);
  const imp = run(['import', '--project', p, '--files', wav]);
  assert.equal(imp.code, 0, imp.json && imp.json.error);
  const base = nodePath.basename(wav);
  const add = run(['add', '--project', p, '--media', base, '--at', '0']);
  assert.equal(add.code, 0, add.json && add.json.error);
  return { p, base, clipId: add.json.data.clipId };
};

test('autocut --presets rejects unknown and valueless presets (exit 2)', () => {
  const p = fresh('t-autocut-presets-bad.ncproj');
  const unknown = run(['autocut', '--project', p, '--presets', 'nope', '--dry-run']);
  assert.equal(unknown.code, 2, `unknown preset must exit 2, got ${unknown.code}`);
  assert.match(unknown.json.error, /talkinghead\|vlog\|podcast/);
  const valueless = run(['autocut', '--project', p, '--presets']);
  assert.equal(valueless.code, 2, 'a valueless --presets must exit 2');
  assert.match(valueless.json.error, /missing value for --presets/);
});

test('autocut --presets calibrates detection per video type', () => {
  // 0.6s silence: >= talkinghead 0.35 and vlog/default 0.5, < podcast 0.8
  const { p } = autocutPresetFixture('t-autocut-presets-cal.ncproj', 0.6);
  const base = run(['autocut', '--project', p, '--dry-run']);
  assert.equal(base.code, 0, base.json && base.json.error);
  assert.ok(base.json.data.cuts >= 1, 'the default minimum (0.5s) must catch a 0.6s silence');
  const vlog = run(['autocut', '--project', p, '--presets', 'vlog', '--dry-run']);
  assert.equal(vlog.code, 0, vlog.json && vlog.json.error);
  assert.ok(vlog.json.data.cuts >= 1, 'vlog = the engine defaults');
  const th = run(['autocut', '--project', p, '--presets', 'talkinghead', '--dry-run']);
  assert.equal(th.code, 0, th.json && th.json.error);
  assert.ok(th.json.data.cuts >= 1, 'talkinghead (0.35s) must catch a 0.6s silence');
  const pod = run(['autocut', '--project', p, '--presets', 'podcast', '--dry-run']);
  assert.equal(pod.code, 0, pod.json && pod.json.error);
  assert.equal(pod.json.data.cuts, 0, 'podcast (0.8s minimum) must NOT cut a 0.6s silence');
  // case-insensitive id
  const upper = run(['autocut', '--project', p, '--presets', 'PODCAST', '--dry-run']);
  assert.equal(upper.code, 0, upper.json && upper.json.error);
  assert.equal(upper.json.data.cuts, 0);
});

test('autocut --presets is overridden by explicit flags (flag > preset > default)', () => {
  const { p } = autocutPresetFixture('t-autocut-presets-flag.ncproj', 0.6);
  // podcast alone would not cut; --min-silence 0.3 wins over the preset's 0.8
  const r = run(['autocut', '--project', p, '--presets', 'podcast', '--min-silence', '0.3', '--dry-run']);
  assert.equal(r.code, 0, r.json && r.json.error);
  assert.ok(r.json.data.cuts >= 1, 'the explicit --min-silence must override the preset');
});

test('autocut --list previews the review list without applying or saving', () => {
  const { p, clipId } = autocutPresetFixture('t-autocut-list.ncproj', 1.2);
  const before = fs.readFileSync(p, 'utf8');
  const r = run(['autocut', '--project', p, '--list']);
  assert.equal(r.code, 0, r.json && r.json.error);
  assert.equal(r.json.data.list, true);
  assert.equal(r.json.data.dryRun, true, '--list must report dryRun (nothing applied)');
  assert.ok(Array.isArray(r.json.data.items), 'data.items must be an array');
  assert.ok(r.json.data.items.length >= 1, 'the 1.2s silence should be a review item');
  const item = r.json.data.items[0];
  assert.equal(typeof item.id, 'string');
  assert.match(item.id, /^cut-/);
  assert.equal(item.clipId, clipId);
  assert.ok(Number.isFinite(item.inPoint) && item.inPoint >= 1.0 && item.inPoint <= 1.2, `item.inPoint near the silence start, got ${item.inPoint}`);
  assert.ok(Number.isFinite(item.duration) && item.duration > 0);
  assert.ok(Number.isFinite(item.start) && Number.isFinite(item.end) && item.end > item.start);
  assert.ok(Number.isFinite(item.removedSec) && item.removedSec > 0);
  assert.equal(item.accepted, true, 'the initial review state accepts everything');
  assert.equal(fs.readFileSync(p, 'utf8'), before, '--list must not write the project');
  // nothing was applied: the clip is still whole
  const status = run(['status', '--project', p]);
  assert.equal(status.code, 0);
  const track = status.json.data.tracks.find(t => t.clips.some(c => c.id === clipId));
  assert.ok(track && track.clips.length === 1, '--list must not split the clip');
  // determinism: two consecutive --list runs are byte-identical
  const r2 = run(['autocut', '--project', p, '--list']);
  assert.equal(r2.code, 0);
  assert.equal(r2.stdout, r.stdout, '--list output must be deterministic');
});

test('autocut --list on an empty project is a usage error (exit 2)', () => {
  const p = fresh('t-autocut-list-empty.ncproj');
  const r = run(['autocut', '--project', p, '--list']);
  assert.equal(r.code, 2, 'autocut --list with no clips must exit 2');
});

test('autocut respects protected pauses (CLI passes media.protectedPauses into the plan)', () => {
  const { p, base } = autocutPresetFixture('t-autocut-protected.ncproj', 1.2);
  // mark the silence region (≈[1.0, 2.2]) as protected on the media entry
  const proj = JSON.parse(fs.readFileSync(p, 'utf8'));
  const media = proj.project.media.find(m => m.name === base);
  assert.ok(media, 'the fixture media must exist');
  media.protectedPauses = [{ id: 'pp1', start: 0.9, end: 2.3 }];
  fs.writeFileSync(p, JSON.stringify(proj));
  const before = fs.readFileSync(p, 'utf8');
  const r = run(['autocut', '--project', p, '--dry-run']);
  assert.equal(r.code, 0, r.json && r.json.error);
  assert.equal(r.json.data.cuts, 0, 'the silence overlaps the protected pause and must be skipped');
  assert.ok(
    r.json.data.warnings.some(w => /protected pause/.test(w)),
    'the skip must carry a warning naming the protected pause'
  );
  assert.equal(fs.readFileSync(p, 'utf8'), before, '--dry-run must not write');
  // --list agrees: an empty review list, no save
  const list = run(['autocut', '--project', p, '--list']);
  assert.equal(list.code, 0, list.json && list.json.error);
  assert.equal(list.json.data.items.length, 0);
  assert.equal(fs.readFileSync(p, 'utf8'), before, '--list must not write');
});

test('help documents the Sprint 29A autocut flags', () => {
  const r = run(['help']);
  assert.equal(r.code, 0);
  const notes = (r.json.data.notes || []).join('\n');
  assert.match(notes, /--presets talkinghead\|vlog\|podcast/);
  assert.match(notes, /--list/);
  assert.ok(
    (r.json.data.examples || []).some(e => /autocut.*--presets/.test(e)),
    'an autocut --presets example must ride in help'
  );
});

// =====================================================================
// Sprint 34 (task-70) - chapters + audio-for-asr. The chapters tests are
// plain hermetic runs (the command never touches ffmpeg); the ASR tests use
// this file's documented stub strategy: a --require preload that patches
// child_process.spawn before cli.mjs loads + nonexistent NOVACUT_FFMPEG /
// NOVACUT_FFPROBE binaries, so no real ffmpeg ever runs.
// =====================================================================

// Fixture: one video clip, a voice-role track with two media (one audio, one
// video), a music track, and configurable project extras (markers, tracks...).
const s34Project = (name, projectExtra = {}) => {
  const p = nodePath.join(TMP, name);
  const clipShape = (id, mediaId) => ({
    id, mediaId, start: 0, inPoint: 0, duration: 6, speed: 1, volume: 1, opacity: 1, muted: false,
    transform: { x: 0, y: 0, scale: 1, rotation: 0 }, fadeIn: 0, fadeOut: 0,
    title: { on: false, text: '', x: 960, y: 540, size: 64, color: '#ffffff' }, transition: null
  });
  const proj = {
    format: 'novacut-project', version: 2,
    project: {
      name: 's34-fixture', width: 1920, height: 1080, fps: 30, preset: 'youtube',
      tracks: [
        { id: 'track_v1', kind: 'video', name: 'Video 1', height: 64, muted: false, locked: false, visible: true, clips: [clipShape('clip_a', 'media_a')] },
        { id: 'track_voice', kind: 'audio', name: 'Voice', role: 'voice', height: 48, muted: false, locked: false, visible: true,
          clips: [clipShape('clip_v1', 'media_b'), clipShape('clip_v2', 'media_c')] },
        { id: 'track_music', kind: 'audio', name: 'Music', role: 'music', height: 48, muted: false, locked: false, visible: true, clips: [] }
      ],
      media: [
        { id: 'media_a', path: `${MEDIA}/clip1.mp4`, name: 'clip1.mp4', kind: 'video', duration: 30, width: 1920, height: 1080, fps: 30, hasVideo: true, hasAudio: true, thumbUrl: null },
        { id: 'media_b', path: `${MEDIA}/music.mp3`, name: 'music.mp3', kind: 'audio', duration: 12, width: 0, height: 0, fps: 30, hasVideo: false, hasAudio: true, thumbUrl: null },
        { id: 'media_c', path: `${MEDIA}/clip2.mp4`, name: 'clip2.mp4', kind: 'video', duration: 20, width: 1920, height: 1080, fps: 30, hasVideo: true, hasAudio: true, thumbUrl: null }
      ],
      subtitles: [],
      subtitleStyle: { on: true, size: 48, color: '#ffffff', bottom: 60, outline: true, bg: false, bgColor: '#FF8FC7', opacity: 1, animation: 'none', uppercase: false, style: 'classic' },
      markers: [],
      brand: { on: false, mediaId: null, corner: 'br', margin: 48, scale: 0.16, opacity: 0.9 },
      mix: { ducking: false, loudnorm: false, musicVolume: 1, voiceVolume: 1, noiseRemove: false, voicePreset: null },
      beats: null,
      ...projectExtra
    }
  };
  fs.writeFileSync(p, JSON.stringify(proj, null, 2));
  return p;
};

// ---------- chapters ----------
test('chapters turns markers into timecoded chapters + a description skeleton (data-only)', () => {
  const p = s34Project('s34-chapters.ncproj', {
    markers: [
      { id: 'm2', time: 75, label: 'the middle bit' },
      { id: 'm1', time: 0, label: 'intro' },
      { id: 'm3', time: 3725, label: '' }
    ]
  });
  const r = run(['chapters', '--project', p]);
  assert.equal(r.code, 0, r.json && r.json.error);
  const d = r.json.data;
  assert.equal(d.format, 'md');
  // sorted, timecoded; the blank label falls back to the post-sort index
  assert.deepEqual(d.chapters, [
    { time: '0:00', title: 'intro' },
    { time: '1:15', title: 'the middle bit' },
    { time: '1:02:05', title: 'Chapter 3' }
  ]);
  assert.ok(d.description.includes('# s34-fixture'), 'the project name is the title');
  assert.ok(d.description.includes('## Chapters') && d.description.includes('0:00 intro'));
  assert.ok(d.description.includes('@your-handle') && d.description.includes('your-link-here'), 'placeholders ride');
  assert.deepEqual(d.warnings, []);
  assert.equal(d.out, undefined, 'data-only without --out');
  // no 🤝 marker -> no sponsor slot
  assert.ok(!d.description.includes('## Sponsor'));
});

test('chapters --out writes the skeleton; --format txt / --handle / --tags ride along', () => {
  const p = s34Project('s34-chapters-out.ncproj', {
    markers: [
      { id: 'm1', time: 5, label: 'intro' },
      { id: 'm2', time: 40, label: '🤝 Sponsor · @nova' }
    ]
  });
  const out = nodePath.join(TMP, 's34-description.md');
  const r = run(['chapters', '--project', p, '--out', out, '--format', 'txt', '--handle', 'novacut', '--tags', 'tips, vlog']);
  assert.equal(r.code, 0, r.json && r.json.error);
  const d = r.json.data;
  assert.equal(d.format, 'txt');
  assert.equal(d.out, nodePath.resolve(out));
  assert.ok(fs.existsSync(out), '--out must write the file');
  const text = fs.readFileSync(out, 'utf8');
  assert.equal(text, d.description, 'the written file is exactly the skeleton');
  assert.ok(!text.includes('#'), 'txt drops the markdown hashes');
  assert.ok(text.includes('CHAPTERS'));
  assert.ok(text.includes('- @novacut'), 'the handle replaces the placeholder');
  assert.ok(text.includes('Tags: tips, vlog'));
  // the 🤝 marker opens the sponsor slot AND rides the chapter list
  assert.ok(text.includes('SPONSOR') || text.includes('Sponsor'), 'sponsor slot present');
  assert.ok(text.includes('@nova'), 'the sponsor handle weaves into the slot');
  assert.ok(d.chapters.some(c => c.title.includes('🤝')), 'the sponsor marker is also a chapter');
  // an extension that does not match --format warns but still writes
  const out2 = nodePath.join(TMP, 's34-description.txt');
  const r2 = run(['chapters', '--project', p, '--out', out2, '--format', 'md']);
  assert.equal(r2.code, 0);
  assert.ok(r2.json.data.warnings.some(w => /extension/.test(w)), 'mismatched extension warns');
});

test('chapters rejects junk --format (exit 2), warns on no markers, and is read-only', () => {
  const p = s34Project('s34-chapters-junk.ncproj', { markers: [{ id: 'm1', time: 2, label: 'x' }] });
  const bad = run(['chapters', '--project', p, '--format', 'html']);
  assert.equal(bad.code, 2);
  assert.equal(bad.json.ok, false);
  assert.match(bad.json.error, /md\|txt/);
  assert.ok(Array.isArray(bad.json.warnings));
  // no markers -> the chapters block warns but the skeleton still builds
  const empty = s34Project('s34-chapters-empty.ncproj', { markers: [] });
  const r = run(['chapters', '--project', empty]);
  assert.equal(r.code, 0);
  assert.deepEqual(r.json.data.chapters, []);
  assert.ok(r.json.data.warnings.some(w => /no usable markers/.test(w)));
  assert.ok(r.json.data.description.includes('No chapters yet'));
  // READ-ONLY: the project file never changes
  const before = fs.readFileSync(p, 'utf8');
  run(['chapters', '--project', p, '--out', nodePath.join(TMP, 's34-ro.md')]);
  assert.equal(fs.readFileSync(p, 'utf8'), before, 'chapters must never write the project');
  // missing project -> standard exit 2
  const missing = run(['chapters', '--project', nodePath.join(TMP, 'no-such-project.ncproj')]);
  assert.equal(missing.code, 2);
});

// ---------- audio-for-asr (hermetic stub) ----------
const S34_STUB = nodePath.join(TMP, 's34-ffmpeg-stub.cjs');
fs.writeFileSync(S34_STUB, [
  "'use strict';",
  "// S34 test stub: patches child_process.spawn before cli.mjs loads (via --require).",
  "const cp = require('child_process');",
  "const fs = require('fs');",
  "const { EventEmitter } = require('events');",
  "function stubChild(exitCode, stderrText) {",
  "  const c = new EventEmitter();",
  "  c.stdout = new EventEmitter();",
  "  c.stderr = new EventEmitter();",
  "  c.kill = () => {};",
  "  setImmediate(() => {",
  "    if (stderrText) c.stderr.emit('data', Buffer.from(stderrText));",
  "    c.emit('close', exitCode);",
  "  });",
  "  return c;",
  "}",
  "cp.spawn = function (bin, argv) {",
  "  const a = Array.isArray(argv) ? argv : [];",
  "  // the ASR render is the only ffmpeg call audio-for-asr makes (-ar 48000)",
  "  if (process.env.NC_TEST_ASR_FAIL === '1' && a.includes('48000')) {",
  "    return stubChild(1, 'Error while opening input file');",
  "  }",
  "  // success: the last argv token is the output path (cli runFfmpeg shape)",
  "  const outPath = a.length ? a[a.length - 1] : '';",
  "  try { if (outPath) fs.writeFileSync(outPath, Buffer.alloc(2048, 0x77)); } catch (e) { /* the CLI reports the missing output */ }",
  "  return stubChild(0, '');",
  "};"
].join('\n'));
const runStub34 = (args, envExtra = {}) => {
  const env = {
    ...process.env,
    // this file's existing stubbing pattern: binaries that do not exist. The
    // --require hook replaces child_process.spawn, so nothing touches them.
    NOVACUT_FFMPEG: nodePath.join(TMP, 'no-such-ffmpeg.exe'),
    NOVACUT_FFPROBE: nodePath.join(TMP, 'no-such-ffprobe.exe'),
    ...envExtra
  };
  const r = spawnSync(process.execPath, ['--require', S34_STUB, CLI, ...args], { encoding: 'utf8', maxBuffer: 1 << 26, env });
  let json = null; try { json = JSON.parse((r.stdout || '').trim()); } catch {}
  return { code: r.status, json, stdout: r.stdout, stderr: r.stderr };
};

test('audio-for-asr renders a single media to the exact --out path', () => {
  const p = s34Project('s34-asr-single.ncproj');
  const out = nodePath.join(TMP, 's34-asr-single.wav');
  const r = runStub34(['audio-for-asr', '--project', p, '--media', 'clip1.mp4', '--out', out]);
  assert.equal(r.code, 0, r.json && r.json.error);
  const d = r.json.data;
  assert.equal(d.out, out, 'a single media writes exactly to --out');
  assert.equal(d.sampleRate, 48000);
  assert.equal(d.channels, 1);
  assert.equal(d.media.length, 1);
  assert.equal(d.media[0].name, 'clip1.mp4');
  assert.equal(d.media[0].out, out);
  assert.deepEqual(d.warnings, []);
  assert.ok(fs.existsSync(out), 'the stub wrote the wav');
});

test('audio-for-asr --media all selects voice-track media; several render -N wavs', () => {
  const p = s34Project('s34-asr-all.ncproj');
  const out = nodePath.join(TMP, 's34-asr-all.wav');
  const r = runStub34(['audio-for-asr', '--project', p, '--media', 'all', '--out', out]);
  assert.equal(r.code, 0, r.json && r.json.error);
  const d = r.json.data;
  // the voice-role track carries media_b (music.mp3) + media_c (clip2.mp4);
  // the video-track media (clip1.mp4) is NOT selected, and track order/clip
  // order decides the -N suffixes
  assert.ok(Array.isArray(d.out), 'several media -> one out per media');
  assert.equal(d.out.length, 2);
  assert.equal(d.out[0], nodePath.join(TMP, 's34-asr-all-1.wav'));
  assert.equal(d.out[1], nodePath.join(TMP, 's34-asr-all-2.wav'));
  assert.deepEqual(d.media.map(m => m.name), ['music.mp3', 'clip2.mp4']);
  for (const f of d.out) assert.ok(fs.existsSync(f), `the stub wrote ${f}`);
  // media by id works the same as by name
  const byId = runStub34(['audio-for-asr', '--project', p, '--media', 'media_b', '--out', nodePath.join(TMP, 's34-asr-id.wav')]);
  assert.equal(byId.code, 0, byId.json && byId.json.error);
  assert.equal(byId.json.data.media[0].name, 'music.mp3');
});

test('audio-for-asr usage problems are standard exit-2 errors', () => {
  const p = s34Project('s34-asr-usage.ncproj');
  const out = nodePath.join(TMP, 's34-asr-usage.wav');
  // missing --media / --out
  assert.equal(runStub34(['audio-for-asr', '--project', p, '--out', out]).code, 2);
  assert.equal(runStub34(['audio-for-asr', '--project', p, '--media', 'clip1.mp4']).code, 2);
  // --out must be a .wav (the sfx convention)
  const badExt = runStub34(['audio-for-asr', '--project', p, '--media', 'clip1.mp4', '--out', nodePath.join(TMP, 'x.mp3')]);
  assert.equal(badExt.code, 2);
  assert.match(badExt.json.error, /\.wav/);
  // unknown media reference
  const unknown = runStub34(['audio-for-asr', '--project', p, '--media', 'nope.mp4', '--out', out]);
  assert.equal(unknown.code, 2);
  assert.match(unknown.json.error, /media not found/);
  // --media all with no voice-track media
  const noVoice = s34Project('s34-asr-novoice.ncproj', {
    tracks: [
      { id: 'track_v1', kind: 'video', name: 'Video 1', height: 64, muted: false, locked: false, visible: true, clips: [] },
      { id: 'track_music', kind: 'audio', name: 'Music', role: 'music', height: 48, muted: false, locked: false, visible: true, clips: [] }
    ]
  });
  const nv = runStub34(['audio-for-asr', '--project', noVoice, '--media', 'all', '--out', out]);
  assert.equal(nv.code, 2);
  assert.match(nv.json.error, /no voice-track media/);
  // selected media with no audio stream at all
  const imgOnly = s34Project('s34-asr-image.ncproj', {
    media: [
      { id: 'media_img', path: `${MEDIA}/still.png`, name: 'still.png', kind: 'image', duration: 5, width: 1920, height: 1080, fps: 30, hasVideo: false, hasAudio: false, thumbUrl: null }
    ],
    tracks: [
      { id: 'track_voice', kind: 'audio', name: 'Voice', role: 'voice', height: 48, muted: false, locked: false, visible: true,
        clips: [{ id: 'clip_i', mediaId: 'media_img', start: 0, inPoint: 0, duration: 5, speed: 1, volume: 1, opacity: 1, muted: false,
          transform: { x: 0, y: 0, scale: 1, rotation: 0 }, fadeIn: 0, fadeOut: 0,
          title: { on: false, text: '', x: 960, y: 540, size: 64, color: '#ffffff' }, transition: null }] }
    ]
  });
  const io = runStub34(['audio-for-asr', '--project', imgOnly, '--media', 'all', '--out', out]);
  assert.equal(io.code, 2);
  assert.match(io.json.error, /no audio/);
  // media file missing on disk is a usage error, not an ffmpeg failure
  const ghost = s34Project('s34-asr-ghost.ncproj', {
    media: [
      { id: 'media_ghost', path: nodePath.join(TMP, 'ghost-file.mp4'), name: 'ghost.mp4', kind: 'video', duration: 10, width: 1920, height: 1080, fps: 30, hasVideo: true, hasAudio: true, thumbUrl: null }
    ]
  });
  const gh = runStub34(['audio-for-asr', '--project', ghost, '--media', 'ghost.mp4', '--out', out]);
  assert.equal(gh.code, 2);
  assert.match(gh.json.error, /not found on disk/);
  // missing project
  assert.equal(runStub34(['audio-for-asr', '--project', nodePath.join(TMP, 'nope.ncproj'), '--media', 'all', '--out', out]).code, 2);
});

test('audio-for-asr skips silent/image media with a warning; ffmpeg failure is exit 3', () => {
  // voice track = one image (skipped with a warning) + one real audio media
  const mixed = s34Project('s34-asr-mixed.ncproj', {
    media: [
      { id: 'media_img', path: `${MEDIA}/still.png`, name: 'still.png', kind: 'image', duration: 5, width: 1920, height: 1080, fps: 30, hasVideo: false, hasAudio: false, thumbUrl: null },
      { id: 'media_b', path: `${MEDIA}/music.mp3`, name: 'music.mp3', kind: 'audio', duration: 12, width: 0, height: 0, fps: 30, hasVideo: false, hasAudio: true, thumbUrl: null }
    ],
    tracks: [
      { id: 'track_voice', kind: 'audio', name: 'Voice', role: 'voice', height: 48, muted: false, locked: false, visible: true,
        clips: [
          { id: 'clip_i', mediaId: 'media_img', start: 0, inPoint: 0, duration: 5, speed: 1, volume: 1, opacity: 1, muted: false,
            transform: { x: 0, y: 0, scale: 1, rotation: 0 }, fadeIn: 0, fadeOut: 0,
            title: { on: false, text: '', x: 960, y: 540, size: 64, color: '#ffffff' }, transition: null },
          { id: 'clip_v1', mediaId: 'media_b', start: 5, inPoint: 0, duration: 6, speed: 1, volume: 1, opacity: 1, muted: false,
            transform: { x: 0, y: 0, scale: 1, rotation: 0 }, fadeIn: 0, fadeOut: 0,
            title: { on: false, text: '', x: 960, y: 540, size: 64, color: '#ffffff' }, transition: null }
        ] }
    ]
  });
  const out = nodePath.join(TMP, 's34-asr-mixed.wav');
  const r = runStub34(['audio-for-asr', '--project', mixed, '--media', 'all', '--out', out]);
  assert.equal(r.code, 0, r.json && r.json.error);
  assert.equal(r.json.data.out, out, 'one usable media -> the exact --out path');
  assert.ok(r.json.data.warnings.some(w => /still\.png/.test(w) && /skipped/.test(w)), 'the image is skipped with a warning');
  // ffmpeg failure: the standard exit-3 shape with the stderr tail
  const p = s34Project('s34-asr-fail.ncproj');
  const fail = runStub34(
    ['audio-for-asr', '--project', p, '--media', 'clip1.mp4', '--out', nodePath.join(TMP, 's34-asr-fail.wav')],
    { NC_TEST_ASR_FAIL: '1' }
  );
  assert.equal(fail.code, 3, `ffmpeg failure must exit 3, got ${fail.code}: ${fail.stdout}`);
  assert.equal(fail.json.ok, false);
  assert.equal(fail.json.command, 'audio-for-asr');
  assert.match(fail.json.error, /ffmpeg ASR audio export failed/);
  assert.ok(Array.isArray(fail.json.warnings));
});

test('help documents the Sprint 34 commands', () => {
  const r = run(['help']);
  assert.equal(r.code, 0);
  assert.ok(r.json.data.commands.includes('chapters'), 'help lists chapters');
  assert.ok(r.json.data.commands.includes('audio-for-asr'), 'help lists audio-for-asr');
  const notes = (r.json.data.notes || []).join('\n');
  assert.match(notes, /chapters --project P/);
  assert.match(notes, /audio-for-asr --project P/);
  assert.ok(
    (r.json.data.examples || []).some(e => /audio-for-asr/.test(e)),
    'an audio-for-asr example must ride in help'
  );
});

// ---------------------------------------------------------------------------
// Sprint 93-C (task-158): the CLI library surface (library) + the preset
// interchange surface (bundle) - the action plane of the MCP deepening.
// HERMETIC + FFmpeg-free: the library/bundle commands are pure Node + file
// I/O. Fixtures are synthetic projects written directly (no ffprobe - the
// recipe fixture precedent) + temp library dirs seeded through the engines'
// OWN serializers (so the files are exactly what the GUI writes). The only
// op-replay surfaces (chains/recipes) are exercised on the ffmpeg-free
// built-in packs. Every test asserts the JSON {ok,command,data} contract and
// the 0/2/3 exit-code stance.
// ---------------------------------------------------------------------------

// A synthetic project with two video clips + one caption cue (13s timeline,
// known ids). color/title/style apply never touch media files, so no ffprobe
// and no real media are needed.
const s93cProject = (name) => {
  const p = nodePath.join(TMP, name);
  const clip = (id, start, duration) => ({
    id, mediaId: 'media_a', start, inPoint: 0, duration, speed: 1, volume: 1, opacity: 1, muted: false,
    transform: { x: 0, y: 0, scale: 1, rotation: 0 }, fadeIn: 0, fadeOut: 0,
    title: { on: false, text: '', x: 960, y: 540, size: 64, color: '#ffffff' }, transition: null
  });
  const proj = {
    format: 'novacut-project', version: 2,
    project: {
      name: 's93c-fixture', width: 1920, height: 1080, fps: 30, preset: 'youtube',
      tracks: [
        { id: 'track_v1', kind: 'video', name: 'Video 1', height: 64, muted: false, locked: false, visible: true,
          clips: [clip('clip_a', 0, 6), clip('clip_b', 8, 5)] }
      ],
      media: [
        { id: 'media_a', path: `${MEDIA}/clip1.mp4`, name: 'clip1.mp4', kind: 'video', duration: 30, width: 1920, height: 1080, fps: 30, hasVideo: true, hasAudio: true, thumbUrl: null }
      ],
      subtitles: [{ id: 'cue_1', start: 0, end: 2, text: 'hello world' }],
      subtitleStyle: { on: true, size: 48, color: '#ffffff', bottom: 60, outline: true, bg: false, bgColor: '#FF8FC7', bgOpacity: 0.9, animation: 'fade', uppercase: false, style: 'classic' },
      markers: [],
      brand: { on: false, mediaId: null, corner: 'br', margin: 48, scale: 0.16, opacity: 0.9 },
      mix: { ducking: false, loudnorm: false, musicVolume: 1, voiceVolume: 1, noiseRemove: false, voicePreset: null },
      beats: null
    }
  };
  fs.writeFileSync(p, JSON.stringify(proj, null, 2));
  return p;
};

const s93cLibDir = (name) => {
  const d = nodePath.join(TMP, name);
  // a stale dir from an earlier run must not leak into this one (the fixture
  // dirs are fixed names under tests/.tmp; start from a clean slate)
  fs.rmSync(d, { recursive: true, force: true });
  fs.mkdirSync(d, { recursive: true });
  return d;
};

const readProj = (p) => JSON.parse(fs.readFileSync(p, 'utf8'));
const clipOf = (p, id) => readProj(p).project.tracks.flatMap(t => t.clips).find(c => c.id === id);

// Seed a library dir through the engines' OWN serializers (the files are then
// exactly what the GUI's <userData> would hold). Returns the dir.
const seedLibDir = async (name, { looks = [], luts = [], textTemplates = [], textPresets = [], gradeRecipes = [], chains = {} } = {}) => {
  const dir = s93cLibDir(name);
  if (looks.length) {
    const m = await core('looks');
    fs.writeFileSync(nodePath.join(dir, 'looks.json'), m.serializeLookLibrary(looks));
  }
  if (luts.length) {
    const m = await core('lutmanager');
    fs.writeFileSync(nodePath.join(dir, 'luts.json'), m.serializeLutLibrary(luts));
  }
  if (textTemplates.length) {
    const m = await core('texttemplates');
    fs.writeFileSync(nodePath.join(dir, 'text-templates.json'), m.serializeTextTemplateLibrary(textTemplates));
  }
  if (textPresets.length) {
    const m = await core('textpresets');
    fs.writeFileSync(nodePath.join(dir, 'text-presets.json'), m.serializeTextPresetLibrary(textPresets));
  }
  if (gradeRecipes.length) {
    fs.writeFileSync(nodePath.join(dir, 'grade-recipes.json'),
      JSON.stringify({ format: 'novacut-grade-recipes', version: 1, recipes: gradeRecipes }));
  }
  if (Object.keys(chains).length) {
    const m = await core('chain');
    fs.writeFileSync(nodePath.join(dir, 'chains.json'), m.serializeChainLibrary(chains));
  }
  return dir;
};

// ---- library: mode/engine/flag validation (usage errors, exit 2) ----

test('library without a mode, with an unknown engine, or with an unknown flag is exit 2', () => {
  const noMode = run(['library']);
  assert.equal(noMode.code, 2);
  assert.equal(noMode.json.ok, false);
  assert.match(noMode.json.error, /--list or --apply/);
  const badEngine = run(['library', '--list', '--engine', 'nope']);
  assert.equal(badEngine.code, 2);
  assert.match(badEngine.json.error, /unknown library engine/);
  const noEngine = run(['library', '--list']);
  assert.equal(noEngine.code, 2);
  assert.match(noEngine.json.error, /--engine/);
  const badFlag = run(['library', '--list', '--engine', 'looks', '--bogus', '1']);
  assert.equal(badFlag.code, 2);
  assert.match(badFlag.json.error, /unknown flag/);
});

test('library --list reports a missing library dir/file loudly (never guesses, never a phantom empty)', () => {
  const missingDir = nodePath.join(TMP, 's93c-no-such-dir');
  const noDir = run(['library', '--list', '--engine', 'looks', '--library-dir', missingDir]);
  assert.equal(noDir.code, 2);
  assert.match(noDir.json.error, /library directory not found/);
  const dir = s93cLibDir('s93c-empty-lib');
  const noFile = run(['library', '--list', '--engine', 'looks', '--library-dir', dir]);
  assert.equal(noFile.code, 2);
  assert.match(noFile.json.error, /library file not found/);
});

test('library --list reads a seeded file engine + reports engine-owned catalogs', async () => {
  const dir = await seedLibDir('s93c-list-lib', {
    looks: [{ id: 'teal-pop', name: 'Teal Pop', category: 'cinematic', patch: { exposure: 0.1 } }]
  });
  const looks = run(['library', '--list', '--engine', 'looks', '--library-dir', dir]);
  assert.equal(looks.code, 0, looks.json && looks.json.error);
  assert.equal(looks.json.ok, true);
  assert.equal(looks.json.command, 'library');
  assert.equal(looks.json.data.engine, 'looks');
  assert.equal(looks.json.data.source, 'library-file');
  assert.equal(looks.json.data.count, 1);
  assert.equal(looks.json.data.entries[0].id, 'teal-pop');
  // engine-owned catalogs: no file, source engine-catalog
  const presets = run(['library', '--list', '--engine', 'presets']);
  assert.equal(presets.code, 0);
  assert.equal(presets.json.data.source, 'engine-catalog');
  assert.ok(presets.json.data.entries.some(e => e.id === 'punchy'));
  const templates = run(['library', '--list', '--engine', 'templates']);
  assert.equal(templates.code, 0);
  assert.equal(templates.json.data.source, 'engine-catalog');
  assert.ok(templates.json.data.entries.some(e => e.id === 'intro'));
  const recipes = run(['library', '--list', '--engine', 'recipes']);
  assert.equal(recipes.code, 0);
  assert.ok(recipes.json.data.entries.some(e => e.id === 'clean-audio-pack'));
});

test('library --list refuses a corrupt library file (all-or-nothing, never half-loads)', async () => {
  const dir = s93cLibDir('s93c-corrupt-lib');
  fs.writeFileSync(nodePath.join(dir, 'looks.json'), '{ not valid json');
  const r = run(['library', '--list', '--engine', 'looks', '--library-dir', dir]);
  assert.equal(r.code, 2);
  assert.match(r.json.error, /library file .* is invalid|not valid JSON/);
});

// ---- library --apply: the per-engine support matrix ----

test('library --apply looks patches clip.color through the engine (all clips, mutateProject save)', async () => {
  const dir = await seedLibDir('s93c-apply-looks-lib', {
    looks: [{ id: 'teal-pop', name: 'Teal Pop', category: 'cinematic', patch: { exposure: 0.1, saturation: 0.05 } }]
  });
  const p = s93cProject('s93c-apply-looks.ncproj');
  const r = run(['library', '--apply', '--project', p, '--engine', 'looks', '--entry', 'teal-pop', '--library-dir', dir]);
  assert.equal(r.code, 0, r.json && r.json.error);
  assert.equal(r.json.data.engine, 'looks');
  assert.equal(r.json.data.applied.clips, 2, 'both clips on the unlocked track were patched');
  const a = clipOf(p, 'clip_a');
  assert.equal(a.color.on, true, 'applying a look forces grading on');
  assert.equal(a.color.exposure, 0.1);
  assert.equal(a.color.saturation, 0.05);
});

test('library --apply --dry-run previews without writing; --targets restricts the clips', async () => {
  const dir = await seedLibDir('s93c-apply-dry-lib', {
    looks: [{ id: 'teal-pop', name: 'Teal Pop', category: 'cinematic', patch: { exposure: 0.2 } }]
  });
  const p = s93cProject('s93c-apply-dry.ncproj');
  const before = fs.readFileSync(p, 'utf8');
  const dry = run(['library', '--apply', '--project', p, '--engine', 'looks', '--entry', 'teal-pop', '--library-dir', dir, '--dry-run']);
  assert.equal(dry.code, 0);
  assert.equal(dry.json.data.dryRun, true);
  assert.equal(dry.json.data.wouldApply.clips, 2);
  assert.equal(fs.readFileSync(p, 'utf8'), before, '--dry-run must not write');
  // explicit targets: only clip_a
  const one = run(['library', '--apply', '--project', p, '--engine', 'looks', '--entry', 'teal-pop', '--library-dir', dir, '--targets', 'clip_a']);
  assert.equal(one.code, 0);
  assert.equal(one.json.data.applied.clips, 1);
  assert.equal(clipOf(p, 'clip_a').color.exposure, 0.2);
  assert.equal(clipOf(p, 'clip_b').color, undefined, 'clip_b was not a target');
  // an unknown target clip is a usage error
  const bad = run(['library', '--apply', '--project', p, '--engine', 'looks', '--entry', 'teal-pop', '--library-dir', dir, '--targets', 'nope']);
  assert.equal(bad.code, 2);
  assert.match(bad.json.error, /clip not found/);
});

test('library --apply luts/textTemplates/gradeRecipes ride their engines', async () => {
  const dir = await seedLibDir('s93c-apply-multi-lib', {
    luts: [{ id: 'teal-orange', name: 'Teal & Orange (saved)', kind: 'pack', path: '' }],
    textTemplates: [{ id: 'hook-bold', name: 'Hook Bold', category: 'titleCard', patch: { size: 72, uppercase: true } }],
    gradeRecipes: [{ id: 'warm-patch', name: 'Warm Patch', recipe: { version: 1, kind: 'patch', patch: { temperature: 0.2, exposure: 0.05 } } }]
  });
  const pl = s93cProject('s93c-apply-luts.ncproj');
  const lut = run(['library', '--apply', '--project', pl, '--engine', 'luts', '--entry', 'teal-orange', '--library-dir', dir]);
  assert.equal(lut.code, 0, lut.json && lut.json.error);
  assert.equal(clipOf(pl, 'clip_a').color.lut, 'teal-orange');
  const pt = s93cProject('s93c-apply-tt.ncproj');
  const tt = run(['library', '--apply', '--project', pt, '--engine', 'textTemplates', '--entry', 'hook-bold', '--library-dir', dir]);
  assert.equal(tt.code, 0, tt.json && tt.json.error);
  assert.equal(clipOf(pt, 'clip_a').title.size, 72);
  assert.equal(clipOf(pt, 'clip_a').title.uppercase, true);
  const pg = s93cProject('s93c-apply-gr.ncproj');
  const gr = run(['library', '--apply', '--project', pg, '--engine', 'gradeRecipes', '--entry', 'warm-patch', '--library-dir', dir]);
  assert.equal(gr.code, 0, gr.json && gr.json.error);
  assert.equal(clipOf(pg, 'clip_a').color.temperature, 0.2);
  assert.equal(clipOf(pg, 'clip_a').color.exposure, 0.05);
});

test('library --apply textPresets mirrors the GUI target split (title-side clips + cue stylePatch)', async () => {
  const dir = await seedLibDir('s93c-apply-tp-lib', {
    textPresets: [{ id: 'tp-bold', name: 'TP Bold', title: { size: 80, uppercase: true }, subtitleStyle: { size: 52, uppercase: true } }]
  });
  const p = s93cProject('s93c-apply-tp.ncproj');
  const r = run(['library', '--apply', '--project', p, '--engine', 'textPresets', '--entry', 'tp-bold', '--library-dir', dir]);
  assert.equal(r.code, 0, r.json && r.json.error);
  assert.equal(r.json.data.applied.clips, 1 + 1, 'two clips carry the title-side surfaces');
  // title-side: the preset's title patch merged over + on forced true
  assert.equal(clipOf(p, 'clip_a').title.uppercase, true);
  // subtitleStyle side: the cue descriptor carries the stylePatch
  const cue = readProj(p).project.subtitles.find(c => c.id === 'cue_1');
  assert.ok(cue.stylePatch, 'the cue received a stylePatch');
  assert.equal(cue.stylePatch.uppercase, true);
});

test('library --apply presets applies a caption style; recipes replays a built-in pack', async () => {
  const pp = s93cProject('s93c-apply-presets.ncproj');
  const st = run(['library', '--apply', '--project', pp, '--engine', 'presets', '--entry', 'punchy']);
  assert.equal(st.code, 0, st.json && st.json.error);
  assert.equal(readProj(pp).project.subtitleStyle.style, 'punchy');
  assert.equal(readProj(pp).project.subtitleStyle.uppercase, true);
  const pr = s93cProject('s93c-apply-recipes.ncproj');
  const rc = run(['library', '--apply', '--project', pr, '--engine', 'recipes', '--entry', 'clean-audio-pack']);
  assert.equal(rc.code, 0, rc.json && rc.json.error);
  assert.equal(rc.json.data.engine, 'recipes');
  assert.equal(readProj(pr).project.mix.noiseRemove, true, 'the built-in mix pack landed');
  assert.equal(readProj(pr).project.mix.ducking, true);
});

test('library --apply chains rides the op-replay path + refuses the unsupported-op boundary', async () => {
  const chainMod = await core('chain');
  const quick = chainMod.buildChain([{ presetId: 'shorts' }], { name: 'Quick 9:16' });
  const bad = chainMod.buildChain([{ recipeId: 'shorts-repurpose-pack' }], { name: 'Bad Pack' });
  const dir = await seedLibDir('s93c-apply-chains-lib', { chains: { 'quick-9-16': quick, 'bad-pack': bad } });
  const p = s93cProject('s93c-apply-chains.ncproj');
  const ok = run(['library', '--apply', '--project', p, '--engine', 'chains', '--entry', 'quick-9-16', '--library-dir', dir]);
  assert.equal(ok.code, 0, ok.json && ok.json.error);
  assert.equal(ok.json.data.engine, 'chains');
  assert.equal(readProj(p).project.preset, 'shorts', 'the chain preset step landed');
  // the GUI applier's CHAIN_UNSUPPORTED_OPS boundary refuses the whole chain
  const refuse = run(['library', '--apply', '--project', p, '--engine', 'chains', '--entry', 'bad-pack', '--library-dir', dir]);
  assert.equal(refuse.code, 2);
  assert.match(refuse.json.error, /shorts-materialize/);
  assert.match(refuse.json.error, /whole chain is refused/);
});

test('library --apply templates REFUSES with a precise reason (never fakes an apply)', () => {
  const p = s93cProject('s93c-apply-templates.ncproj');
  const before = fs.readFileSync(p, 'utf8');
  const r = run(['library', '--apply', '--project', p, '--engine', 'templates', '--entry', 'intro']);
  assert.equal(r.code, 2);
  assert.match(r.json.error, /engine-owned placement-plan references/);
  assert.match(r.json.error, /no headless project-apply semantics/);
  assert.equal(fs.readFileSync(p, 'utf8'), before, 'a refused apply writes nothing');
});

test('library --apply --no-save replays against a throwaway copy (recipes + chains)', async () => {
  const pr = s93cProject('s93c-lib-nosave-recipes.ncproj');
  const beforeR = fs.readFileSync(pr, 'utf8');
  const recipe = run(['library', '--apply', '--project', pr, '--engine', 'recipes', '--entry', 'clean-audio-pack', '--no-save']);
  assert.equal(recipe.code, 0, recipe.json && recipe.json.error);
  assert.equal(recipe.json.data.saved, false, 'the result states nothing was saved');
  assert.equal(recipe.json.data.dryRun, false, 'no-save is not reported as a dry run');
  assert.equal(fs.readFileSync(pr, 'utf8'), beforeR, 'the recipes replay never writes the project');

  const chainMod = await core('chain');
  const quick = chainMod.buildChain([{ presetId: 'shorts' }], { name: 'Quick 9:16' });
  const dir = await seedLibDir('s93c-lib-nosave-chains', { chains: { 'quick-9-16': quick } });
  const pc = s93cProject('s93c-lib-nosave-chains.ncproj');
  const beforeC = fs.readFileSync(pc, 'utf8');
  const chain = run(['library', '--apply', '--project', pc, '--engine', 'chains', '--entry', 'quick-9-16', '--library-dir', dir, '--no-save']);
  assert.equal(chain.code, 0, chain.json && chain.json.error);
  assert.equal(chain.json.data.saved, false);
  assert.equal(fs.readFileSync(pc, 'utf8'), beforeC, 'the chain replay never writes the project');
});

test('library --apply an unknown entry is exit 2 listing what is known', async () => {
  const dir = await seedLibDir('s93c-apply-unknown-lib', {
    looks: [{ id: 'teal-pop', name: 'Teal Pop', category: 'cinematic', patch: { exposure: 0.1 } }]
  });
  const p = s93cProject('s93c-apply-unknown.ncproj');
  const r = run(['library', '--apply', '--project', p, '--engine', 'looks', '--entry', 'no-such-look', '--library-dir', dir]);
  assert.equal(r.code, 2);
  assert.match(r.json.error, /library entry "no-such-look" not found/);
  assert.match(r.json.error, /teal-pop/);
});

// ---- bundle: export / import / round trip ----

test('bundle --export assembles libraries + reports the no-local-paths refusal', async () => {
  const dir = await seedLibDir('s93c-export-lib', {
    looks: [{ id: 'teal-pop', name: 'Teal Pop', category: 'cinematic', patch: { exposure: 0.1 } }],
    // a custom .cube with a machine-local path: valid as a library entry, but
    // the bundle's no-local-paths rule must refuse it WITH a reason.
    luts: [{ id: 'my-cube', name: 'My Cube', kind: 'custom', path: 'C:\\Users\\someone\\my.cube' }]
  });
  const out = nodePath.join(TMP, 's93c-export-bundle.json');
  const r = run(['bundle', '--export', '--library-dir', dir, '--out', out, '--creator', 'S93C Test']);
  assert.equal(r.code, 0, r.json && r.json.error);
  assert.equal(r.json.data.out, out);
  assert.ok(fs.existsSync(out), 'the bundle file was written');
  const bundle = JSON.parse(fs.readFileSync(out, 'utf8'));
  assert.equal(bundle.format, 'novacut-preset-bundle');
  assert.equal(bundle.version, 1);
  assert.equal(bundle.manifest.creator, 'S93C Test');
  assert.equal(bundle.manifest.app, 'NovaCut Studio');
  assert.ok(bundle.manifest.engines.includes('looks'));
  // the pack look is accepted; the local-path custom LUT is rejected with a reason
  assert.equal(r.json.data.report.accepted, 1);
  assert.equal(r.json.data.report.rejected.length, 1);
  assert.equal(r.json.data.report.rejected[0].engineId, 'luts');
  assert.match(r.json.data.report.rejected[0].reason, /local path|machine-local/i);
  // the serialized bundle text carries no absolute-path string
  assert.ok(!/C:\\\\Users/.test(fs.readFileSync(out, 'utf8')), 'no local path in the bundle bytes');
});

test('bundle --export refuses engine-owned catalogs + an empty dir', async () => {
  const dir = s93cLibDir('s93c-export-empty');
  const owned = run(['bundle', '--export', '--library-dir', dir, '--out', nodePath.join(TMP, 'x.json'), '--engines', 'templates']);
  assert.equal(owned.code, 2);
  assert.match(owned.json.error, /engine-owned catalog/);
  const empty = run(['bundle', '--export', '--library-dir', dir, '--out', nodePath.join(TMP, 'y.json')]);
  assert.equal(empty.code, 2);
  assert.match(empty.json.error, /nothing to export/);
});

test('bundle --import previews by default, lands with --apply, dedupes re-imports', async () => {
  const src = await seedLibDir('s93c-import-src', {
    looks: [{ id: 'teal-pop', name: 'Teal Pop', category: 'cinematic', patch: { exposure: 0.1 } }]
  });
  const bundlePath = nodePath.join(TMP, 's93c-import-bundle.json');
  assert.equal(run(['bundle', '--export', '--library-dir', src, '--out', bundlePath]).code, 0);
  // default = the REPORT (nothing written)
  const dest = s93cLibDir('s93c-import-dest');
  const preview = run(['bundle', '--import', '--in', bundlePath, '--library-dir', dest]);
  assert.equal(preview.code, 0);
  assert.equal(preview.json.data.dryRun, true);
  assert.equal(preview.json.data.report.ok, true);
  assert.equal(preview.json.data.report.accepted.length, 1);
  assert.equal(fs.existsSync(nodePath.join(dest, 'looks.json')), false, 'a preview writes nothing');
  // --apply lands the accepted entries
  const apply = run(['bundle', '--import', '--in', bundlePath, '--library-dir', dest, '--apply']);
  assert.equal(apply.code, 0, apply.json && apply.json.error);
  assert.equal(apply.json.data.dryRun, false);
  assert.ok(fs.existsSync(nodePath.join(dest, 'looks.json')), 'the library file landed');
  assert.equal(apply.json.data.landed.looks.added, 1);
  const landed = run(['library', '--list', '--engine', 'looks', '--library-dir', dest]);
  assert.equal(landed.json.data.entries[0].id, 'teal-pop');
  // re-import: the identity already exists -> skipped + reported, never overwritten
  const again = run(['bundle', '--import', '--in', bundlePath, '--library-dir', dest, '--apply']);
  assert.equal(again.code, 0);
  assert.equal(again.json.data.landed.looks.added, 0);
  assert.equal(again.json.data.landed.looks.skipped.length, 1);
  assert.match(again.json.data.landed.looks.skipped[0].reason, /already present/);
});

test('bundle --import reports engine-owned catalog entries under notLanded (never silent)', async () => {
  const src = await seedLibDir('s93c-notlanded-src', {
    looks: [{ id: 'teal-pop', name: 'Teal Pop', category: 'cinematic', patch: { exposure: 0.1 } }]
  });
  const bundlePath = nodePath.join(TMP, 's93c-notlanded-bundle.json');
  assert.equal(run(['bundle', '--export', '--library-dir', src, '--out', bundlePath]).code, 0);
  // hand-add an engine-owned catalog reference (templates) to the bundle, keeping
  // the manifest honest (engines + counts), then import with --apply.
  const bundle = JSON.parse(fs.readFileSync(bundlePath, 'utf8'));
  bundle.libraries.templates = { entries: [{ id: 'intro' }] };
  bundle.manifest.engines = ['looks', 'templates'];
  bundle.manifest.counts = { looks: 1, templates: 1 };
  fs.writeFileSync(bundlePath, JSON.stringify(bundle));
  const dest = s93cLibDir('s93c-notlanded-dest');
  const r = run(['bundle', '--import', '--in', bundlePath, '--library-dir', dest, '--apply']);
  assert.equal(r.code, 0, r.json && r.json.error);
  assert.equal(r.json.data.landed.looks.added, 1);
  assert.equal(r.json.data.notLanded.length, 1);
  assert.equal(r.json.data.notLanded[0].engineId, 'templates');
  assert.match(r.json.data.notLanded[0].reason, /engine-owned catalog/);
  assert.equal(fs.existsSync(nodePath.join(dest, 'templates.json')), false, 'no file is written for a catalog engine');
});

test('bundle --import structural breakage is exit 2 with every error listed', () => {
  const junk = nodePath.join(TMP, 's93c-junk-bundle.json');
  fs.writeFileSync(junk, '{ not json');
  const r = run(['bundle', '--import', '--in', junk]);
  assert.equal(r.code, 2);
  assert.match(r.json.error, /bundle .* is invalid/);
  const missing = run(['bundle', '--import', '--in', nodePath.join(TMP, 's93c-no-bundle.json')]);
  assert.equal(missing.code, 2);
  assert.match(missing.json.error, /bundle file not found/);
});

test('bundle round trip: export -> import into a fresh dir lands identical entries', async () => {
  const src = await seedLibDir('s93c-roundtrip-src', {
    looks: [
      { id: 'teal-pop', name: 'Teal Pop', category: 'cinematic', patch: { exposure: 0.1, saturation: 0.05 } },
      { id: 'warm', name: 'Warm', category: 'creative', patch: { temperature: 0.2 } }
    ],
    luts: [{ id: 'teal-orange', name: 'Teal & Orange (saved)', kind: 'pack', path: '' }]
  });
  const bundlePath = nodePath.join(TMP, 's93c-roundtrip-bundle.json');
  const ex = run(['bundle', '--export', '--library-dir', src, '--out', bundlePath]);
  assert.equal(ex.code, 0);
  assert.equal(ex.json.data.report.ok, true, 'a clean library exports with no rejections');
  const dest = s93cLibDir('s93c-roundtrip-dest');
  const im = run(['bundle', '--import', '--in', bundlePath, '--library-dir', dest, '--apply']);
  assert.equal(im.code, 0);
  // the round-tripped libraries deep-equal the source
  for (const engine of ['looks', 'luts']) {
    const a = run(['library', '--list', '--engine', engine, '--library-dir', src]);
    const b = run(['library', '--list', '--engine', engine, '--library-dir', dest]);
    assert.equal(a.code, 0); assert.equal(b.code, 0);
    assert.deepEqual(b.json.data.entries, a.json.data.entries, `${engine} round-tripped identically`);
  }
});

test('help lists library + bundle and documents the support matrix', () => {
  const r = run(['help']);
  assert.equal(r.code, 0);
  const cmds = r.json.data.commands;
  assert.ok(cmds.includes('library'), 'help lists library');
  assert.ok(cmds.includes('bundle'), 'help lists bundle');
  const notes = (r.json.data.notes || []).join('\n');
  assert.match(notes, /library \(Sprint 93-C\)/);
  assert.match(notes, /bundle \(Sprint 93-C\)/);
  assert.match(notes, /templates REFUSES/);
  assert.ok(
    (r.json.data.examples || []).some(e => /library --list/.test(e)),
    'a library example must ride in help'
  );
});

// ---------------------------------------------------------------------------
// Sprint 110-F (task-177): feedback-import STATUS persistence - the CLI
// mirror of the store silent-strip guard. A status-bearing review doc lands
// its comments WITH status (key LAST; the default 'open' and junk ride no
// key), the v1 4-key marker bridge stays untouched, and the documented data
// contract { imported, comments, warnings, markersAdded, commentsAdded,
// commentsSkipped } gains NO keys. Hermetic fixtures as the S17-A section
// (feedbackFixture / reviewJson / run). Two-arg tests only.
// ---------------------------------------------------------------------------

test('S110-F: feedback-import persists status-bearing comments (the silent-strip guard)', () => {
  const p = feedbackFixture('t-s110f-status.ncproj');
  const f = reviewJson('t-s110f-status.json', {
    format: 'novacut-review', version: 1, project: 'feedback-fixture',
    comments: [
      { id: 's1', time: 1, author: 'Alice', text: 'approved one', status: 'approved' },
      { id: 's2', time: 2, author: 'Bob', text: 'resolved two', status: 'resolved' },
      { id: 's3', time: 3, author: 'Carol', text: 'explicit open', status: 'open' },
      { id: 's4', time: 4, author: 'Dave', text: 'junk status', status: 'bogus' }
    ],
    annotations: []
  });
  const r = run(['feedback-import', '--project', p, '--file', f]);
  assert.equal(r.code, 0, r.json && r.json.error);
  // the documented data contract is UNCHANGED: no status-aware key was added
  assert.deepEqual(Object.keys(r.json.data).sort(),
    ['comments', 'commentsAdded', 'commentsSkipped', 'imported', 'markersAdded', 'warnings']);
  assert.equal(r.json.data.imported, 4);
  assert.equal(r.json.data.commentsAdded, 4);
  assert.equal(r.json.data.commentsSkipped, 0);
  assert.equal(r.json.data.markersAdded, 4, 'the marker bridge stays exactly as-is');
  // the parser already warns about the junk status (it rides parsed.warnings)
  assert.ok(r.json.data.warnings.some(w => /not a valid status/.test(w)),
    JSON.stringify(r.json.data.warnings));
  const saved = JSON.parse(fs.readFileSync(p, 'utf8'));
  const byId = Object.fromEntries(saved.project.comments.map(c => [c.id, c]));
  assert.equal(byId.s1.status, 'approved', 'an imported approved comment lands WITH status');
  assert.equal(byId.s2.status, 'resolved');
  assert.ok(!('status' in byId.s3), "the default 'open' rides no key");
  assert.ok(!('status' in byId.s4), 'junk status lands as the default (no key)');
  // canonical key order: status LAST; the status-less comment keeps the v1 shape
  assert.deepEqual(Object.keys(byId.s1), ['id', 'time', 'author', 'label', 'text', 'status']);
  assert.deepEqual(Object.keys(byId.s3), ['id', 'time', 'author', 'label', 'text'],
    'the status-less comment keeps the v1 key shape');
  // the v1 4-key marker ride-along is untouched (no status there)
  assert.equal(saved.project.markers.length, 4);
  assert.ok(saved.project.markers.every(m => !('status' in m)), 'markers never carry status');
});

test('S110-F: a status-bearing project survives a CLI save->load cycle (round-trip)', () => {
  const p = feedbackFixture('t-s110f-roundtrip.ncproj');
  const f = reviewJson('t-s110f-roundtrip.json', {
    format: 'novacut-review', version: 1,
    comments: [
      { id: 'r1', time: 1, author: 'A', text: 'approved', status: 'approved' },
      { id: 'r2', time: 2, author: 'B', text: 'resolved', status: 'resolved' }
    ]
  });
  const r1 = run(['feedback-import', '--project', p, '--file', f]);
  assert.equal(r1.code, 0, r1.json && r1.json.error);
  assert.equal(r1.json.data.commentsAdded, 2);
  // re-importing the same doc dedupes the comments (the markers ride again -
  // the existing no-dedupe marker behavior) but the load path must NOT strip
  // the statuses the first run persisted: mutateProject deserializes (the
  // validate.js load path keeps status) and saves once more.
  const r2 = run(['feedback-import', '--project', p, '--file', f]);
  assert.equal(r2.code, 0, r2.json && r2.json.error);
  assert.equal(r2.json.data.commentsAdded, 0, 'the dedupe still holds');
  assert.equal(r2.json.data.commentsSkipped, 2);
  const saved = JSON.parse(fs.readFileSync(p, 'utf8'));
  const byId = Object.fromEntries(saved.project.comments.map(c => [c.id, c]));
  assert.equal(byId.r1.status, 'approved', 'status survives the second load->save cycle');
  assert.equal(byId.r2.status, 'resolved');
  assert.deepEqual(Object.keys(byId.r1), ['id', 'time', 'author', 'label', 'text', 'status']);
});
