// tests/creator.test.mjs - creator-focused features: presets, beat detection,
// montage planning, markers, brand/mix settings, reframing and ripple edits.
import test from 'node:test';
import assert from 'node:assert/strict';
import { core, media, clip, track, project } from './helpers.mjs';

const presets = await core('presets');
const beat = await core('beat');
const montage = await core('montage');
const store = await core('store');
const util = await core('util');

// ---------- presets ----------
test('presets cover the vertical, square and widescreen formats creators post', () => {
  const ids = presets.PROJECT_PRESETS.map(p => p.id);
  for (const id of ['youtube', 'shorts', 'square', 'portrait']) assert.ok(ids.includes(id), id);
  for (const p of presets.PROJECT_PRESETS) {
    assert.ok(p.width > 1 && p.height > 1);
    assert.match(p.aspect, /^\d+:\d+$/);
    assert.ok(p.label && p.blurb && p.emoji);
  }
  assert.equal(presets.aspectLabel(1080, 1920), '9:16');
  assert.equal(presets.aspectLabel(1920, 1080), '16:9');
  assert.equal(presets.aspectLabel(1080, 1350), '4:5');
});

test('presetIdFor recognises known sizes and reports custom ones', () => {
  assert.equal(presets.presetIdFor(1920, 1080), 'youtube');
  assert.equal(presets.presetIdFor(1080, 1920), 'shorts');
  assert.equal(presets.presetIdFor(1000, 1000), 'square');
  assert.equal(presets.presetIdFor(1234, 567), 'custom');
});

test('every caption style is a usable patch and every card style has colours', () => {
  assert.ok(presets.CAPTION_STYLES.length >= 4);
  for (const st of presets.CAPTION_STYLES) {
    assert.ok(st.id && st.label);
    assert.ok(st.patch && typeof st.patch === 'object');
    assert.ok(Array.isArray(st.swatch) && st.swatch.length >= 1);
  }
  for (const st of presets.CARD_STYLES) {
    assert.match(st.from, /^#[0-9a-f]{6}$/i);
    assert.match(st.to, /^#[0-9a-f]{6}$/i);
  }
  assert.ok(presets.CARD_TEMPLATES.length >= 2);
  assert.ok(presets.EXPORT_TARGETS.some(t => t.width < t.height), 'a vertical export target exists');
  assert.ok(presets.safeZonesFor(1080, 1920).length >= 1);
});

// ---------- beat detection ----------
function clickTrack(bpm, seconds, sampleRate = 16000) {
  const samples = new Float32Array(Math.round(seconds * sampleRate));
  const period = 60 / bpm;
  for (let t = 0; t < seconds; t += period) {
    const start = Math.round(t * sampleRate);
    // short decaying noise burst = percussive onset
    for (let i = 0; i < Math.round(0.02 * sampleRate) && start + i < samples.length; i++) {
      samples[start + i] = (Math.random() * 2 - 1) * Math.exp(-i / (0.004 * sampleRate));
    }
  }
  return { samples, sampleRate };
}

test('detectBeats finds the tempo of a steady click track', () => {
  const { samples, sampleRate } = clickTrack(120, 8);
  const res = beat.detectBeats(samples, sampleRate);
  assert.equal(res.ok, true);
  assert.ok(res.bpm > 100 && res.bpm < 140, `bpm ${res.bpm}`);
  assert.ok(res.beats.length >= 8, `beats ${res.beats.length}`);
  // beat times must be ordered and inside the clip
  for (let i = 1; i < res.beats.length; i++) assert.ok(res.beats[i] > res.beats[i - 1]);
  assert.ok(res.beats[res.beats.length - 1] <= 8.5);
});

test('detectBeats falls back to a steady grid on silence and explains why', () => {
  const res = beat.detectBeats(new Float32Array(16000 * 3), 16000);
  assert.equal(res.ok, false);
  assert.ok(typeof res.reason === 'string' && res.reason.length > 0);
  assert.deepEqual(res.onsets, []);
  assert.ok(res.beats.length > 1, 'montage still gets a usable grid');
  for (let i = 1; i < res.beats.length; i++) assert.ok(res.beats[i] > res.beats[i - 1]);
});

test('beat helpers work on plain time arrays', () => {
  const times = [0.5, 1.0, 1.5, 2.0, 2.5];
  assert.equal(beat.nearestBeat(1.24, times), 1.0);
  assert.equal(beat.nearestBeat(1.3, times), 1.5);
  assert.deepEqual(beat.beatsInRange(times, 0.9, 2.1), [1.0, 1.5, 2.0]);
  assert.equal(beat.estimateBpm([0, 0.5, 1.0, 1.5, 2.0, 2.5]), 120);
  assert.equal(beat.estimateBpm([]), 0);
  assert.equal(beat.peaks(new Float32Array([0, 1, -0.5, 0.25]), 2).length, 2);
});

// ---------- montage ----------
test('planMontage without a target length is one pass over the items', () => {
  const items = [
    { mediaId: 'a', kind: 'video', duration: 10 },
    { mediaId: 'b', kind: 'video', duration: 10 },
    { mediaId: 'c', kind: 'image', duration: 5 }
  ];
  const plan = montage.planMontage({ items, shotSeconds: 2 });
  assert.equal(plan.shots, 3);
  assert.equal(plan.total, 5.3, 'two 0.35s transition overlaps shorten the timeline');
  assert.deepEqual(plan.clips.map(c => c.mediaId), ['a', 'b', 'c']);
  assert.equal(plan.clips[0].start, 0);
  assert.equal(plan.clips[1].start, 1.65, 'transition overlap shortens the step');
});

test('planMontage fills a music bed and stays beat-aligned', () => {
  const beats = [];
  for (let t = 0.5; t < 12; t += 0.5) beats.push(Math.round(t * 1000) / 1000);
  const items = [{ mediaId: 'a', kind: 'video', duration: 10 }];
  const plan = montage.planMontage({ items, shotSeconds: 1.2, beats, beatSync: true, duration: 8 });
  assert.equal(plan.beatSynced, true);
  assert.ok(plan.shots >= 4 && plan.shots <= 20, `shots ${plan.shots}`);
  assert.ok(plan.total > 6 && plan.total <= 8.6, `total ${plan.total}`);
  const beatSet = new Set(beats);
  // every cut after the first must land exactly on a beat
  for (const c of plan.clips.slice(1)) {
    assert.ok(beatSet.has(c.start), `start ${c.start} is not a beat`);
  }
});

test('planMontage clamps very short and very long shots', () => {
  const items = [{ mediaId: 'a', kind: 'video', duration: 4 }];
  const shortPlan = montage.planMontage({ items, shotSeconds: 0.01 });
  assert.ok(shortPlan.clips[0].duration >= montage.MIN_SHOT - 1e-9);
  const longPlan = montage.planMontage({ items, shotSeconds: 99 });
  assert.ok(longPlan.clips[0].duration <= 12 + 1e-9);
  assert.equal(montage.shotLengthForBpm(120), 1);
  assert.equal(montage.shotLengthForBpm(0), 2);
});

test('planMontage returns an empty plan for empty input', () => {
  const plan = montage.planMontage({ items: [] });
  assert.deepEqual(plan.clips, []);
  assert.equal(plan.total, 0);
  assert.equal(plan.shots, 0);
});

// ---------- store: creator settings ----------
function seed() {
  store.newProject();
  const p = store.state.project;
  const m1 = media('m1', 'a.mp4', 'video', 10);
  const m2 = media('m2', 'b.mp4', 'video', 10);
  const img = media('m3', 'logo.png', 'image', 5);
  p.media.push(m1, m2, img);
  return { p, m1, m2, img };
}

test('newProject honours a preset and seeds creator settings', () => {
  store.newProject('shorts');
  const p = store.state.project;
  assert.equal(p.width, 1080);
  assert.equal(p.height, 1920);
  assert.equal(p.preset, 'shorts');
  assert.deepEqual(p.markers, []);
  assert.equal(typeof p.brand, 'object');
  assert.equal(typeof p.mix, 'object');
  assert.ok(Array.isArray(p.subtitles) && p.subtitles.length === 0, 'subtitle cues seeded empty');
  assert.equal(p.subtitleStyle.style, 'classic');
  store.newProject();
});

test('switching format rescales titles, captions and brand margin', () => {
  const { p, m1 } = seed();
  const trackId = p.tracks[0].id;
  store.addClipToTrack(trackId, 'm1', 0);
  const c = p.tracks[0].clips[0];
  store.setClipProp(c.id, 'title', { on: true, text: 'hi', x: 960, y: 540, size: 96 });
  store.setSubtitleStyle({ size: 60, bottom: 90 });
  store.setBrand({ on: true, mediaId: 'm3', margin: 48 });
  assert.ok(store.setProjectPreset('shorts'));
  const title = p.tracks[0].clips[0].title;
  assert.equal(title.x, 540, 'x scaled by 1080/1920');
  assert.equal(title.y, 960, 'y scaled by 1920/1080');
  assert.equal(title.size, 54, 'font scaled by the smaller ratio');
  assert.equal(p.subtitleStyle.size, 34);
  assert.equal(p.subtitleStyle.bottom, 160);
  assert.equal(p.brand.margin, 27);
  store.newProject();
});

test('markers can be added, renamed, removed and cleared', () => {
  seed();
  const a = store.addMarker(1.25, 'hook');
  const b = store.addMarker(3.5);
  assert.equal(store.state.project.markers.length, 2);
  assert.equal(a.time, 1.25);
  assert.ok(store.updateMarker(b.id, { label: 'drop' }));
  assert.equal(store.state.project.markers.find(m => m.id === b.id).label, 'drop');
  assert.ok(store.removeMarker(a.id));
  assert.equal(store.state.project.markers.length, 1);
  assert.ok(store.clearMarkers());
  assert.equal(store.state.project.markers.length, 0);
  assert.equal(store.removeMarker('nope'), false);
  store.newProject();
});

test('brand and mix reject bad input but accept valid patches', () => {
  seed();
  assert.equal(store.setBrand(null), false);
  assert.ok(store.setBrand({ on: true, mediaId: 'm3', corner: 'tr', scale: 0.2, margin: 24, opacity: 0.8 }));
  assert.equal(store.state.project.brand.corner, 'tr');
  assert.equal(store.state.project.brand.scale, 0.2);
  assert.equal(store.setMix(null), false);
  assert.ok(store.setMix({ ducking: true, loudnorm: true, musicVolume: 0.35 }));
  assert.equal(store.state.project.mix.ducking, true);
  assert.equal(store.state.project.mix.musicVolume, 0.35);
  store.newProject();
});

test('clip fit modes are validated and cached beat data is stored', () => {
  const { p, m1 } = seed();
  const trackId = p.tracks[0].id;
  store.addClipToTrack(trackId, 'm1', 0);
  const c = p.tracks[0].clips[0];
  assert.ok(store.setClipFit(c.id, 'blur'));
  assert.equal(p.tracks[0].clips[0].fit, 'blur');
  assert.equal(store.setClipFit(c.id, 'nonsense'), false);
  store.setBeats({ bpm: 120, beats: [0.5, 1, 1.5, 2], onsets: [0.5, 1, 1.5, 2], duration: 4 }, 'm1');
  assert.equal(store.state.project.beats.bpm, 120);
  assert.equal(store.state.project.beats.times.length, 4);
  assert.equal(store.state.project.beats.mediaId, 'm1');
  store.newProject();
});

test('rippleDelete closes the hole and closeGap pulls clips together', () => {
  const { p, m1, m2 } = seed();
  const trackId = p.tracks[0].id;
  const a = store.addClipToTrack(trackId, 'm1', 0);
  const b = store.addClipToTrack(trackId, 'm2', 12);
  assert.ok(a && b);
  assert.ok(store.rippleDelete(a.id));
  const after = store.clipsSorted(p.tracks[0]);
  assert.equal(after.length, 1);
  assert.equal(after[0].start, 0, 'the following clip slides to the cut point');
  // make a gap again and close it
  const c = store.addClipToTrack(trackId, 'm2', 40);
  assert.ok(c);
  const moved = store.closeGap(trackId, 10);
  assert.ok(moved > 0);
  const starts = store.clipsSorted(p.tracks[0]).map(x => x.start);
  for (let i = 1; i < starts.length; i++) assert.ok(starts[i] - starts[i - 1] < 100);
  store.newProject();
});

test('applyMontage fills a new track and insertCard drops a still at the playhead', () => {
  const { p, img } = seed();
  const plan = montage.planMontage({
    items: [{ mediaId: 'm1', kind: 'video', duration: 10 }, { mediaId: 'm2', kind: 'video', duration: 10 }],
    shotSeconds: 2
  });
  const track = store.addTrack('video');
  const created = store.applyMontage(track.id, plan);
  assert.ok(Array.isArray(created) && created.length === plan.clips.length);
  assert.equal(store.clipsSorted(store.getTrack(track.id)).length, plan.clips.length);
  store.setPlayhead(30);
  const card = store.insertCard(img.id, 30, 3, { fadeIn: 0.2, fadeOut: 0.2 });
  assert.ok(card);
  assert.equal(card.mediaId, img.id);
  assert.equal(card.duration, 3);
  store.newProject();
});

test('caption styles and cue splitting keep the subtitle list valid', () => {
  seed();
  store.importSubtitleCues([
    { start: 0, end: 4, text: 'this is a very long caption line that should be split in two halves' },
    { start: 5, end: 6, text: 'short one' }
  ]);
  assert.equal(store.state.project.subtitles.length, 2);
  const candy = presets.CAPTION_STYLES.find(s => s.id === 'candy');
  assert.ok(store.applyCaptionStyle(candy.patch, candy.id));
  assert.equal(store.state.project.subtitleStyle.style, candy.id);
  const split = store.replaceSubtitleCues([
    { start: 0, end: 2, text: 'this is a very long caption' },
    { start: 2, end: 4, text: 'line that should be split' }
  ]);
  assert.ok(split);
  assert.equal(store.state.project.subtitles.length, 2);
  assert.equal(store.state.project.subtitles[1].start, 2);
  store.newProject();
});

test('validate accepts a creator project with markers, brand and mix', () => {
  const p = project(
    [track('v1', 'video', [clip('c1', 'm1', 0, 4)])],
    [media('m1', 'a.mp4', 'video', 10), media('m2', 'logo.png', 'image', 5)],
    {
      markers: [{ id: 'k1', time: 1, label: 'hook' }],
      brand: { on: true, mediaId: 'm2', corner: 'br', scale: 0.2, margin: 40, opacity: 0.9 },
      mix: { ducking: true, loudnorm: true, musicVolume: 0.4, voiceVolume: 1 },
      preset: 'youtube'
    }
  );
  const res = store.validateProject({ format: 'novacut-project', version: 2, project: p });
  assert.equal(res.valid, true, JSON.stringify(res.errors));
});

test('util helpers used by the creator UI stay pure', () => {
  assert.equal(util.fmtTC(65, 30), '00:01:05:00');
  assert.equal(util.fmtDur(65), '01:05');
  assert.equal(util.normalizeColor('#ABC'), '#AABBCC');
  assert.ok(util.FIT_IDS.includes('blur'));
  assert.ok(util.TITLE_ANIM_IDS.includes('pop'));
  assert.ok(util.TRANSITION_LIST.length > 5);
  assert.equal(typeof util.TRANSITION_NAMES[util.TRANSITION_LIST[0]], 'string');
  // apostrophes become typographic quotes and % is escaped for drawtext
  assert.equal(util.escapeDrawtext("it's 100%"), 'it\u2019s 100\\%');
});
