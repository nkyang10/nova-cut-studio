// tests/creator.test.mjs - creator-focused features: presets, beat detection,
// montage planning, markers, brand/mix settings, reframing and ripple edits.
import test from 'node:test';
import assert from 'node:assert/strict';
import { core, media, clip, track, project, settings } from './helpers.mjs';

const presets = await core('presets');
const beat = await core('beat');
const montage = await core('montage');
const store = await core('store');
const util = await core('util');
const subs = await core('subtitles');
const exp = await core('exporter');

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

test('switching format rescales titles, captions, brand margin and pixel geometry', () => {
  const { p, m1 } = seed();
  const trackId = p.tracks[0].id;
  store.addClipToTrack(trackId, 'm1', 0);
  const c = p.tracks[0].clips[0];
  store.setClipProp(c.id, 'title', {
    on: true, text: 'hi', x: 960, y: 540, size: 96,
    effects: { shadow: { on: true, x: 8, y: -6 }, stroke: { on: true, width: 6 }, background: { on: true, radius: 40 } }
  });
  store.setClipProp(c.id, 'transform.x', 160);
  store.setClipProp(c.id, 'transform.y', 90);
  store.setClipProp(c.id, 'keyframes', [
    { t: 0, prop: 'x', value: -160 },
    { t: 2, prop: 'x', value: 160 },
    { t: 0, prop: 'y', value: -90 },
    { t: 2, prop: 'y', value: 90 }
  ]);
  store.setSubtitleStyle({ size: 60, bottom: 90 });
  store.setBrand({ on: true, mediaId: 'm3', margin: 48 });
  assert.ok(store.setProjectPreset('shorts'));
  const clip = p.tracks[0].clips[0];
  const title = clip.title;
  assert.equal(title.x, 540, 'x scaled by 1080/1920');
  assert.equal(title.y, 960, 'y scaled by 1920/1080');
  assert.equal(title.size, 54, 'font scaled by the smaller ratio');
  assert.equal(title.effects.shadow.x, 5, 'shadow x follows the text scale');
  assert.equal(title.effects.shadow.y, -3, 'shadow y follows the text scale');
  assert.equal(title.effects.stroke.width, 3, 'stroke width follows the text scale');
  assert.equal(title.effects.background.radius, 23, 'rounded-bg radius follows the text scale');
  assert.equal(clip.transform.x, 90, 'static pan x scales');
  assert.equal(clip.transform.y, 160, 'static pan y scales');
  assert.deepEqual(clip.keyframes.map(k => [k.prop, k.value]), [
    ['x', -90], ['y', -160], ['x', 90], ['y', 160]
  ], 'keyframed pan values keep their relative motion path');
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

// ---------- Caption Pro: keyword emphasis ----------
test('emphasis markup parses into runs and serializes back', () => {
  const src = 'This is a *huge* deal for *creators*';
  const runs = subs.parseEmphasis(src);
  assert.equal(runs.map(r => r.text).join(''), src.replace(/\*/g, ''));
  assert.deepEqual(runs.filter(r => r.emphasized).map(r => r.text), ['huge', 'creators']);
  assert.equal(subs.serializeEmphasis(runs), src, 'round-trip');
  // phrases work too, and the markup survives a new line in the same cue
  const phrase = '*content creators* rock';
  assert.deepEqual(subs.parseEmphasis(phrase).filter(r => r.emphasized).map(r => r.text), ['content creators']);
  assert.equal(subs.serializeEmphasis(subs.parseEmphasis(phrase)), phrase);
  const multi = 'a *b*\nline two *ok*';
  assert.deepEqual(subs.parseEmphasis(multi).filter(r => r.emphasized).map(r => r.text), ['b', 'ok']);
  assert.equal(subs.serializeEmphasis(subs.parseEmphasis(multi)), multi);
  // punctuation next to the markup is fine
  assert.deepEqual(subs.parseEmphasis('say *no!* now').filter(r => r.emphasized).map(r => r.text), ['no!']);
  assert.equal(subs.hasEmphasis(src), true);
  assert.equal(subs.hasEmphasis('plain text'), false);
  assert.equal(subs.stripEmphasis(src), 'This is a huge deal for creators');
});

test('unbalanced or malformed emphasis markup renders literally', () => {
  const literal = ['2*3*4', 'unclosed *word', 'a * b * c', '*', '**', '***', 'a *b*c* d', ''];
  for (const src of literal) {
    const runs = subs.parseEmphasis(src);
    assert.ok(!runs.some(r => r.emphasized), `must not emphasize: ${JSON.stringify(src)}`);
    assert.equal(subs.serializeEmphasis(runs), src, `round-trip: ${JSON.stringify(src)}`);
    assert.equal(subs.hasEmphasis(src), false, src);
  }
  // literal stray asterisks survive stripping (they are real characters)
  assert.equal(subs.stripEmphasis('2*3*4'), '2*3*4');
  // parsing is total: weird inputs never throw and always give usable runs
  for (const v of [null, undefined, 42, {}, [], '*', '***']) {
    const runs = subs.parseEmphasis(v);
    assert.ok(Array.isArray(runs), JSON.stringify(v));
    assert.equal(typeof subs.serializeEmphasis(runs), 'string');
  }
  assert.equal(subs.serializeEmphasis(null), '');
  assert.equal(subs.serializeEmphasis([{ text: 'x', emphasized: true }, null, 7]), '*x*');
});

test('emoji pass through emphasis parsing and wrapping untouched', () => {
  const src = 'wow *so emoji* 🔥👩‍👩‍👧✨';
  const runs = subs.parseEmphasis(src);
  assert.equal(subs.serializeEmphasis(runs), src, 'round-trip keeps emoji');
  assert.deepEqual(runs.filter(r => r.emphasized).map(r => r.text), ['so emoji']);
  assert.ok(runs[runs.length - 1].text.includes('🔥'));
  assert.ok(runs[runs.length - 1].text.includes('👩‍👩‍👧'), 'ZWJ sequence stays one word');
  assert.equal(subs.stripEmphasis(src), 'wow so emoji 🔥👩‍👩‍👧✨');
  // wrapping counts code points and never crashes on emoji words
  const lines = subs.wrapSubRuns(runs, 10);
  assert.ok(Array.isArray(lines) && lines.length >= 1);
  const tokens = lines.flat();
  assert.equal(tokens.map(t => t.text).join(' '), 'wow so emoji 🔥👩‍👩‍👧✨');
  assert.deepEqual(tokens.filter(t => t.emphasized).map(t => t.text), ['so', 'emoji']);
  const l2 = subs.wrapSubRuns(subs.parseEmphasis('a 👩‍👩‍👧 b *c*'), 6);
  assert.ok(Array.isArray(l2) && l2.length >= 1);
  for (const line of l2) for (const tk of line) assert.equal(typeof tk.text, 'string');
});

test('SRT / VTT / ASS import keeps emphasis markup in cue text', () => {
  const srt = '1\n00:00:01,000 --> 00:00:03,000\nThis is a *huge* deal\n';
  const srtCues = subs.parseSubtitles(srt, '.srt');
  assert.equal(srtCues.length, 1);
  assert.equal(srtCues[0].text, 'This is a *huge* deal');
  const vtt = 'WEBVTT\n\n00:00:01.000 --> 00:00:02.500\nfor *creators* ✨\n';
  const vttCues = subs.parseSubtitles(vtt, '.vtt');
  assert.equal(vttCues.length, 1);
  assert.equal(vttCues[0].text, 'for *creators* ✨');
  const ass = [
    '[Script Info]',
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
    'Dialogue: 0,0:00:01.00,0:00:03.00,Default,,0,0,0,,a *bold* claim {\\i1}x{/i}'
  ].join('\n');
  const assCues = subs.parseSubtitles(ass, '.ass');
  assert.equal(assCues.length, 1);
  // override tags are stripped but the asterisk markup survives the import
  assert.equal(assCues[0].text, 'a *bold* claim x');
});

test('punchy caption style exists and every style carries a highlight color', () => {
  const punchy = presets.captionStyle('punchy');
  assert.ok(punchy, 'captionStyle("punchy") resolves');
  assert.equal(punchy.id, 'punchy');
  assert.ok(presets.CAPTION_STYLE_IDS.includes('punchy'), 'validate accepts the style id');
  assert.equal(punchy.patch.animation, 'pop');
  assert.equal(punchy.patch.uppercase, true);
  assert.equal(punchy.patch.bold, true);
  assert.match(punchy.patch.highlightColor, /^#[0-9a-f]{6}$/i);
  assert.ok(Array.isArray(punchy.swatch) && punchy.swatch.length >= 1);
  for (const st of presets.CAPTION_STYLES) {
    assert.match(st.patch.highlightColor || '', /^#[0-9a-f]{6}$/i, `style ${st.id} highlightColor`);
  }
});

test('marked cues burn in through the ASS temp file, plain cues keep drawtext', () => {
  const p = project(
    [track('vt', 'video', [clip('c', 'm1', 0, 4)])],
    [media('m1', 'clip1.mp4', 'video', 10)],
    {
      subtitles: [
        { id: 'sm', start: 0, end: 2, text: 'a *huge* deal' },
        { id: 'sp', start: 2, end: 4, text: 'plain cue' }
      ]
    }
  );
  // collectTexts: the marked cue leaves a drawtext textfile behind and joins
  // the ASS document; the plain cue is untouched.
  const texts = exp.collectTexts(p);
  assert.ok(texts.some(t => t.id === 's:sp'), 'plain cue keeps its textfile entry');
  assert.ok(!texts.some(t => t.id === 's:sm'), 'marked cue gets no drawtext textfile');
  const assEntry = texts.find(t => t.id === exp.ASS_TEXT_ID);
  assert.ok(assEntry, 'an ASS document entry is collected');
  assert.match(assEntry.text, /\[Script Info\]/);
  assert.match(assEntry.text, /Dialogue: 0,0:00:00\.00,0:00:02\.00/, 'event timing from the cue');
  assert.match(assEntry.text, /\{\\c&H[0-9A-F]{8}&\}/, 'per-word colour override tags');
  assert.ok(!assEntry.text.includes('*huge*'), 'markup asterisks never reach the ASS text');
  assert.ok(assEntry.text.includes('huge'), 'the emphasized word itself is present');

  const r = exp.buildExportArgs(p, settings(), 'out.mp4', {
    textFiles: { 's:sp': 'C:\\tmp\\s_sp.txt', [exp.ASS_TEXT_ID]: 'C:\\tmp\\ass_cues.txt' },
    warnings: []
  });
  const g = r.filterScript;
  assert.match(g, /ass='C\\:\/tmp\/ass_cues\.txt'/, 'ASS file consumed via the ass filter');
  assert.match(g, /textfile='C\\:\/tmp\/s_sp\.txt'/, 'plain cue still uses its textfile');
  assert.equal((g.match(/drawtext=/g) || []).length, 1, 'only the plain cue gets a drawtext');
  assert.ok(!g.includes('s_sm'), 'the marked cue must not appear as a drawtext textfile');
});

test('marked cues degrade to plain drawtext with a warning when no ASS file exists', () => {
  const p = project(
    [track('vt', 'video', [clip('c', 'm1', 0, 4)])],
    [media('m1', 'clip1.mp4', 'video', 10)],
    { subtitles: [{ id: 'sm', start: 0, end: 2, text: 'a *huge* deal' }] }
  );
  const r = exp.buildExportArgs(p, settings(), 'out.mp4', { warnings: [] });
  const g = r.filterScript;
  assert.ok(!g.includes('ass='), 'no ass filter without a text file');
  assert.equal((g.match(/drawtext=/g) || []).length, 1, 'the marked cue is still drawn');
  assert.ok(r.warnings.some(w => /emphasis/i.test(w)), 'warns about the missing ASS file');
  assert.ok(!g.includes('*huge*'), 'stripped text leaks no markup into the graph');
});

test('the ASS builder sanitizes override-tag characters and mirrors the style', () => {
  const p = project(
    [track('vt', 'video', [clip('c', 'm1', 0, 2)])],
    [media('m1', 'clip1.mp4', 'video', 10)],
    {
      subtitles: [{ id: 's1', start: 0.5, end: 2.25, text: 'a *b{\\pos(0,0)}c* d' }],
      subtitleStyle: { on: true, size: 40, color: '#ffffff', bottom: 80, outline: true, bold: true, highlightColor: '#FF5C93' }
    }
  );
  const doc = exp.buildAssSubtitleFile(p, 1920, 1080);
  assert.ok(doc, 'a document is generated for the marked cue');
  assert.ok(!/\{\\pos/.test(doc), 'user braces cannot inject override tags');
  assert.ok(doc.includes('pos(0,0)'), 'the word text itself survives');
  assert.match(doc, /Dialogue: 0,0:00:00\.50,0:00:02\.25/, 'centisecond event timing');
  assert.match(doc, /NovaCap,Arial,40,/, 'style line mirrors size');
  assert.match(doc, /,-1,0,0,0,/, 'bold style flag');
  assert.match(doc, /Style: NovaCap,Arial,40,[^\r\n]*,2,115,115,80,1\r/, 'alignment 2 with the bottom margin');
  // no marked cues -> nothing to burn
  const plain = project(
    [track('vt', 'video', [clip('c', 'm1', 0, 2)])],
    [media('m1', 'clip1.mp4', 'video', 10)],
    { subtitles: [{ id: 's1', start: 0, end: 2, text: 'nothing marked' }] }
  );
  assert.equal(exp.buildAssSubtitleFile(plain, 1920, 1080), null);
  // style off -> nothing to burn
  const off = project(
    [track('vt', 'video', [clip('c', 'm1', 0, 2)])],
    [media('m1', 'clip1.mp4', 'video', 10)],
    { subtitles: [{ id: 's1', start: 0, end: 2, text: 'a *marked* cue' }], subtitleStyle: { on: false } }
  );
  assert.equal(exp.buildAssSubtitleFile(off, 1920, 1080), null);
  assert.ok(!exp.collectTexts(off).some(t => t.id === exp.ASS_TEXT_ID));
});

// ---------- Caption Pro: punchy auto-split + SRT/VTT export ----------
test('splitCuePunchy breaks cues into short punchy phrases within the limits', () => {
  const src = 'this is a very long caption line that should be split in two halves';
  const frags = subs.splitCuePunchy(src);
  assert.ok(frags.length >= 2, `expected a split, got ${JSON.stringify(frags)}`);
  for (const f of frags) {
    assert.ok(f.length > 0 && f.trim() === f, `clean fragment: ${JSON.stringify(f)}`);
    assert.ok(f.split(/\s+/).length <= 5, `≤5 words: ${JSON.stringify(f)}`);
    assert.ok([...f].length <= 32, `≤32 chars: ${JSON.stringify(f)}`);
  }
  // nothing is lost or invented (whitespace-insensitive)
  assert.equal(frags.join(' ').replace(/\s+/g, ''), src.replace(/\s+/g, ''));
  // custom limits are honoured
  const tight = subs.splitCuePunchy(src, { maxWords: 3, maxChars: 24 });
  assert.ok(tight.length >= frags.length);
  for (const f of tight) {
    assert.ok(f.split(/\s+/).length <= 3, `≤3 words: ${JSON.stringify(f)}`);
    assert.ok([...f].length <= 24, `≤24 chars: ${JSON.stringify(f)}`);
  }
});

test('splitCuePunchy prefers punctuation and conjunction boundaries', () => {
  // a sentence end closes a fragment even well inside the limits
  assert.deepEqual(
    subs.splitCuePunchy('Hello there. Great to see you again.'),
    ['Hello there.', 'Great to see you again.']
  );
  // commas split clauses; the conjunction opens the last phrase
  assert.deepEqual(
    subs.splitCuePunchy('I packed my bags, caught the early train, and waved goodbye'),
    ['I packed my bags,', 'caught the early train,', 'and waved goodbye']
  );
  // "and" opens a new fragment instead of trailing the previous one off
  assert.deepEqual(
    subs.splitCuePunchy('we worked really hard and we played all day'),
    ['we worked really hard', 'and we played all day']
  );
  // a lone stub like "Mr." never splits off on its own period
  assert.deepEqual(
    subs.splitCuePunchy('Mr. Smith went home early yesterday morning'),
    ['Mr. Smith went home early', 'yesterday morning']
  );
});

test('splitCuePunchy never splits inside *emphasis* markup', () => {
  const src = 'this is a *huge* deal that keeps on giving and giving';
  const frags = subs.splitCuePunchy(src);
  assert.ok(frags.length >= 2);
  // exactly one fragment carries the emphasized span, markup intact
  const holders = frags.filter(f => subs.hasEmphasis(f));
  assert.equal(holders.length, 1, JSON.stringify(frags));
  assert.ok(holders[0].includes('*huge*'));
  // every fragment round-trips through the markup parser untouched
  for (const f of frags) assert.equal(subs.serializeEmphasis(subs.parseEmphasis(f)), f);
  assert.equal(frags.join(' ').replace(/\s+/g, ''), src.replace(/\s+/g, ''));
  // a marked phrase longer than the limits stays whole in one fragment
  const long = subs.splitCuePunchy('*content creators rock the world* and beyond');
  assert.deepEqual(long, ['*content creators rock the world*', 'and beyond']);
});

test('splitCuePunchy keeps unbalanced markup literal and never crashes', () => {
  const literal = 'unclosed *word and more words here to make it long enough to split';
  const frags = subs.splitCuePunchy(literal);
  assert.ok(frags.length >= 2);
  for (const f of frags) {
    assert.equal(subs.hasEmphasis(f), false, `literal markup must not emphasize: ${JSON.stringify(f)}`);
    assert.equal(subs.serializeEmphasis(subs.parseEmphasis(f)), f);
  }
  assert.equal(frags.join(' ').replace(/\s+/g, ''), literal.replace(/\s+/g, ''));
  // empty / whitespace-only / nullish input yields no fragments
  assert.deepEqual(subs.splitCuePunchy(''), []);
  assert.deepEqual(subs.splitCuePunchy('   \n\t '), []);
  assert.deepEqual(subs.splitCuePunchy(null), []);
  assert.deepEqual(subs.splitCuePunchy(undefined), []);
  // parsing is total on weird values: always an array of non-empty strings
  for (const v of [42, {}, [], '*', '***', '2*3*4', '\n\n\n', '*a']) {
    const out = subs.splitCuePunchy(v);
    assert.ok(Array.isArray(out), JSON.stringify(v));
    for (const f of out) assert.ok(typeof f === 'string' && f.trim().length > 0, JSON.stringify(f));
  }
  // determinism: same input, same fragments, same order
  const src = 'a *b* c d e f g h i j k l m n o p. q! r';
  assert.deepEqual(subs.splitCuePunchy(src), subs.splitCuePunchy(src));
});

test('cuesToSrt and cuesToVtt emit exact standard formats', () => {
  const fx = [
    { id: 'a', start: 1, end: 3.5, text: 'This is a *huge* deal' },
    { id: 'b', start: 0, end: 0.75, text: 'Hello there' }
  ];
  assert.equal(subs.cuesToSrt(fx), [
    '1',
    '00:00:00,000 --> 00:00:00,750',
    'Hello there',
    '',
    '2',
    '00:00:01,000 --> 00:00:03,500',
    'This is a *huge* deal',
    ''
  ].join('\n'));
  assert.equal(subs.cuesToVtt(fx), [
    'WEBVTT',
    '',
    '00:00:00.000 --> 00:00:00.750',
    'Hello there',
    '',
    '00:00:01.000 --> 00:00:03.500',
    'This is a *huge* deal',
    ''
  ].join('\n'));
});

test('caption export sorts cues, clamps times and skips empties', () => {
  const messy = [
    { id: 'a', start: 4, end: 5, text: 'third' },
    { id: 'b', start: -2, end: -1, text: 'negative' },
    { id: 'c', start: 2, end: 2, text: '   ' }, // whitespace-only → skipped
    { id: 'd', start: 4, end: 6, text: 'tie keeps order' },
    { id: 'e', start: 1, end: 2, text: 'first' }
  ];
  const srt = subs.cuesToSrt(messy);
  const times = srt.split('\n').filter(l => l.includes('-->'));
  assert.deepEqual(times, [
    '00:00:00,000 --> 00:00:00,050', // negative start clamps to 0, end follows
    '00:00:01,000 --> 00:00:02,000',
    '00:00:04,000 --> 00:00:05,000', // stable sort: input order kept on ties
    '00:00:04,000 --> 00:00:06,000'
  ]);
  assert.equal((srt.match(/^\d+$/gm) || []).length, 4, 'numbering stays consecutive');
  // inverted times still produce end > start
  assert.match(subs.cuesToSrt([{ id: 'x', start: 3, end: 1, text: 'inverted' }]), /00:00:03,000 --> 00:00:03,050/);
  // empty lists: SRT is empty, VTT keeps its header
  assert.equal(subs.cuesToSrt([]), '');
  assert.equal(subs.cuesToVtt([]), 'WEBVTT\n\n');
  assert.equal(subs.cuesToSrt(null), '');
  assert.equal(subs.cuesToVtt(undefined), 'WEBVTT\n\n');
});

test('caption export preserves emphasis markup and strips control chars', () => {
  const cues = [
    { id: 'a', start: 0, end: 2, text: 'a *huge* deal for *creators* ✨' },
    { id: 'b', start: 2, end: 4, text: 'bad\x00chars\u0007here' }
  ];
  const srt = subs.cuesToSrt(cues);
  assert.ok(srt.includes('a *huge* deal for *creators* ✨'), 'markup verbatim');
  assert.ok(!/[\x00-\x08\x0B-\x1F\x7F]/.test(srt), 'no control chars leak out');
  assert.ok(srt.includes('badcharshere'), 'control chars stripped');
  const vtt = subs.cuesToVtt(cues);
  assert.ok(vtt.startsWith('WEBVTT'));
  assert.ok(vtt.includes('*huge*'));
  assert.ok(!/[\x00-\x08\x0B-\x1F\x7F]/.test(vtt));
  // explicit newlines stay inside the cue
  const multi = subs.cuesToSrt([{ id: 'm', start: 0, end: 2, text: 'line one\nline two' }]);
  assert.ok(multi.includes('line one\nline two'), 'newlines survive');
});

// ---------------------------------------------------------------------------
// Sprint 19A (task-43): CJK caption awareness. hasCjk() is the shared
// detector; the ASS burn-in path swaps the Style Fontname to the verified
// CJK family (presets.CJK_FONT_FAMILY = Microsoft YaHei - present on the
// reference Windows machine and resolvable by libass's DirectWrite provider)
// ONLY when a burned event carries CJK, so non-CJK documents stay
// byte-identical to the Sprint 2 golden above.
// ---------------------------------------------------------------------------

test('hasCjk detects CJK code points and tolerates junk', () => {
  assert.equal(subs.hasCjk('中文视频剪辑'), true, 'simplified han');
  assert.equal(subs.hasCjk('繁體中文'), true, 'traditional han');
  assert.equal(subs.hasCjk('ひらがなカタカナ'), true, 'kana');
  assert.equal(subs.hasCjk('한국어'), true, 'hangul');
  assert.equal(subs.hasCjk('你好。'), true, 'CJK punctuation with han');
  assert.equal(subs.hasCjk('，'), true, 'fullwidth punctuation alone');
  assert.equal(subs.hasCjk('hello 世界'), true, 'mixed scripts');
  assert.equal(subs.hasCjk('hello world'), false);
  assert.equal(subs.hasCjk('café naïve'), false, 'latin accents are not CJK');
  assert.equal(subs.hasCjk('Привет'), false, 'cyrillic is not CJK');
  assert.equal(subs.hasCjk(''), false);
  assert.equal(subs.hasCjk(null), false);
  assert.equal(subs.hasCjk(undefined), false);
  assert.equal(subs.hasCjk(42), false);
});

test('CJK emphasis cue burns with the CJK font family in the ASS style', () => {
  const p = project(
    [track('vt', 'video', [clip('c', 'm1', 0, 4)])],
    [media('m1', 'clip1.mp4', 'video', 10)],
    { subtitles: [{ id: 's1', start: 0, end: 2, text: '这是一个 *很大的* 交易' }] }
  );
  const doc = exp.buildAssSubtitleFile(p, 1920, 1080);
  assert.ok(doc, 'CJK emphasis cue must burn');
  assert.match(doc, new RegExp(`Style: NovaCap,${presets.CJK_FONT_FAMILY.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')},`),
    'NovaCap style must carry the CJK family');
  assert.ok(!/Style: NovaCap,Arial,/.test(doc), 'no Arial style line may survive a CJK burn');
  assert.ok(doc.includes('很大的'), 'the CJK text itself is preserved');
});

test('CJK karaoke cue swaps the NovaKar style; Latin events keep Arial', () => {
  const p = project(
    [track('vt', 'video', [clip('c', 'm1', 0, 6)])],
    [media('m1', 'clip1.mp4', 'video', 10)],
    { subtitles: [
      { id: 's1', start: 0, end: 2, text: '中文 karaoke', words: [
        { word: '中文', start: 0, end: 1 },
        { word: 'karaoke', start: 1, end: 2 }
      ] },
      { id: 's2', start: 2, end: 4, text: 'a *latin* cue' }
    ] }
  );
  const doc = exp.buildAssSubtitleFile(p, 1920, 1080);
  assert.ok(doc);
  // karaoke event carries CJK -> NovaKar swaps; the Latin emphasis event ->
  // NovaCap stays Arial (per-style detection, no cross-contamination)
  assert.match(doc, new RegExp(`Style: NovaKar,${presets.CJK_FONT_FAMILY.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')},`));
  assert.match(doc, /Style: NovaCap,Arial,/);
});

test('non-CJK ASS documents stay byte-identical (Sprint 2 golden)', () => {
  // Pinned golden: the exact Sprint 2 document for the standard fixture.
  // Any drift (font swap, style fields, event text) fails this test.
  const GOLDEN = '[Script Info]\r\n; Generated by NovaCut Studio - keyword-emphasis caption burn-in\r\nScriptType: v4.00+\r\nPlayResX: 1920\r\nPlayResY: 1080\r\nWrapStyle: 0\r\nScaledBorderAndShadow: yes\r\n\r\n[V4+ Styles]\r\nFormat: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding\r\nStyle: NovaCap,Arial,48,&H00FFFFFF,&H000000FF,&H66000000,&H19C78FFF,0,0,0,0,100,100,0,0,1,2,0,2,115,115,60,1\r\n\r\n[Events]\r\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\r\nDialogue: 0,0:00:00.00,0:00:02.00,NovaCap,,0,0,0,,{\\fad(500,500)}a {\\c&H00935CFF&}huge {\\c&H00FFFFFF&}deal\r\n';
  const p = project(
    [track('vt', 'video', [clip('c', 'm1', 0, 4)])],
    [media('m1', 'clip1.mp4', 'video', 10)],
    { subtitles: [
      { id: 'sm', start: 0, end: 2, text: 'a *huge* deal' },
      { id: 'sp', start: 2, end: 4, text: 'plain cue' }
    ] }
  );
  assert.equal(exp.buildAssSubtitleFile(p, 1920, 1080), GOLDEN);
  // Latin-only karaoke also stays on Arial
  const p2 = project(
    [track('vt', 'video', [clip('c', 'm1', 0, 2)])],
    [media('m1', 'clip1.mp4', 'video', 10)],
    { subtitles: [{ id: 'k', start: 0, end: 2, text: 'karaoke', words: [{ word: 'hello', start: 0, end: 1 }] }] }
  );
  const doc2 = exp.buildAssSubtitleFile(p2, 1920, 1080);
  assert.match(doc2, /Style: NovaKar,Arial,/);
  assert.ok(!doc2.includes(presets.CJK_FONT_FAMILY));
});

test('the CJK font family constant is the empirically verified face', () => {
  // Microsoft YaHei: installed as C:\Windows\Fonts\msyh.ttc on the reference
  // machine (registry-verified) and resolved by name through libass's
  // DirectWrite font provider (render-probe verified). Keep this pinned so a
  // future stack change is a deliberate edit, not a silent drift.
  assert.equal(presets.CJK_FONT_FAMILY, 'Microsoft YaHei');
});

// ---------------------------------------------------------------------------
// Sprint 30A (task-61): CJK-aware line breaking (breakCjkLine + kinsoku),
// the per-platform export profile registry and the CJK font fallback stack.
// All breaking helpers are PURE + DETERMINISTIC; Latin-only input must keep
// the historical wrapSubText word-wrap semantics exactly.
// ---------------------------------------------------------------------------

test('breakCjkLine splits CJK text at the limit and keeps every character', () => {
  const src = '这是一个非常长的中文句子需要换行处理才能放进短视频里';
  const lines = subs.breakCjkLine(src, 8);
  assert.ok(lines.length >= 3, `expected a split, got ${JSON.stringify(lines)}`);
  assert.equal(lines.join(''), src, 'no character lost or invented');
  // pure CJK: every atom is a single character, so every line respects the limit
  for (const l of lines) assert.ok([...l].length <= 8, `line too long: ${l}`);
  // explicit newlines force segment breaks (segments wrap independently)
  const multi = subs.breakCjkLine('第一行\n第二行内容', 4);
  assert.equal(multi[0], '第一行');
  assert.deepEqual(multi, ['第一行', '第二行内', '容'], JSON.stringify(multi));
  assert.equal(multi.join(''), '第一行第二行内容');
});

test('breakCjkLine never splits a Latin word mid-word', () => {
  const src = '这是一个很长的中文句子 with a very long english tail';
  const lines = subs.breakCjkLine(src, 10);
  const latinWords = new Set(src.match(/[A-Za-z]+/g) || []);
  for (const l of lines) {
    for (const w of l.match(/[A-Za-z]+/g) || []) {
      assert.ok(latinWords.has(w), `Latin word split across lines: ${w} in ${JSON.stringify(lines)}`);
    }
  }
  // a word longer than the limit stays whole on its own line (overflow beats a tear)
  const atomic = subs.breakCjkLine('short supercalifragilisticexpialidocious tail', 10);
  assert.ok(atomic.includes('supercalifragilisticexpialidocious'), JSON.stringify(atomic));
  assert.ok(atomic.includes('tail'));
});

test('kinsoku violations are zero on a mixed EN+zh corpus', () => {
  const corpus = [
    '他说：「你好，世界！」然后离开了房间。',
    '这是一个很长的中文句子，里面还有 English words，and more。',
    '「别走！」她喊道，「我还有话要说呢！」',
    'Hello，世界！This is a mixed line，with punctuation。and more text.',
    '（注意：）括号和引号都要检查「开始」和「结束」的位置。',
    '数据表明：百分之五十的用户会在三秒内滑走，所以开头很重要！'
  ];
  for (const src of corpus) {
    for (const max of [4, 6, 8, 10, 12, 16, 21]) {
      const lines = subs.breakCjkLine(src, max);
      assert.ok(lines.length >= 1);
      for (const l of lines) {
        const first = [...l][0];
        const last = [...l].pop();
        assert.ok(first != null && !subs.KINSOKU_NO_START.includes(first),
          `line starts with closing punctuation (${max}): ${JSON.stringify(l)}`);
        assert.ok(last != null && !subs.KINSOKU_NO_END.includes(last),
          `line ends with opening punctuation (${max}): ${JSON.stringify(l)}`);
      }
      // content preservation (whitespace-insensitive): the breaker moves and
      // drops gaps but never loses or invents text
      assert.equal(lines.join('').replace(/\s+/g, ''), src.replace(/\s+/g, ''), `${max}: ${src}`);
    }
  }
});

test('breakCjkLine preserves *emphasis* markup and whitespace runs sensibly', () => {
  const src = '他 说 ：「你好 ，世界！」然后 离开 。 and some *English* words here';
  for (const max of [4, 8, 12, 42]) {
    const lines = subs.breakCjkLine(src, max);
    assert.equal(lines.join('').replace(/\s+/g, ''), src.replace(/\s+/g, ''), `max ${max}`);
  }
  // a marked span that fits stays intact with its asterisks
  assert.ok(subs.breakCjkLine('他 *很大* 方', 4).some(l => l.includes('*很大*')));
  // determinism: same input -> identical lines, same order
  const a = subs.breakCjkLine(src, 9);
  const b = subs.breakCjkLine(src, 9);
  assert.deepEqual(a, b);
});

test('breakCjkLine leaves pure-Latin wrapping identical to wrapSubText', () => {
  const cases = [
    ['the quick brown fox jumps over the lazy dog', 12],
    ['the quick brown fox jumps over the lazy dog', 20],
    ['short', 4],
    ['a b', 4],
    ['hello world', 5],
    ['supercalifragilisticexpialidocious on its own', 10],
    ['x', 42]
  ];
  for (const [src, max] of cases) {
    assert.deepEqual(subs.breakCjkLine(src, max), subs.wrapSubText(src, max).split('\n'), src);
  }
  // Latin punctuation is deliberately NOT kinsoku-handled (scope decision):
  // a line may still end with e.g. an em dash exactly as wrapSubText leaves it
  assert.deepEqual(
    subs.breakCjkLine('wait — really?', 6),
    subs.wrapSubText('wait — really?', 6).split('\n')
  );
});

test('breakCjkLine is total on junk input', () => {
  for (const v of [null, undefined, 42, {}, [], '', '   ', '*', '。。。。', 3.7, '\n\n']) {
    const out = subs.breakCjkLine(v, 8);
    assert.ok(Array.isArray(out), JSON.stringify(v));
    for (const l of out) assert.equal(typeof l, 'string');
  }
  assert.deepEqual(subs.breakCjkLine('', 8), []);
  // an invalid maxChars falls back to the default (42, floor 4) like wrapSubRuns
  // (CJK atoms: a 50-char Latin "word" would atomically overflow instead)
  assert.ok(subs.breakCjkLine('可'.repeat(50), 0).every(l => [...l].length <= 42));
});

test('SUBTITLE_PROFILES registry shape + profileById fallback', () => {
  const y = subs.SUBTITLE_PROFILES.youtubeSrt;
  const r = subs.SUBTITLE_PROFILES.reelsBurned;
  const g = subs.SUBTITLE_PROFILES.genericSrt;
  assert.ok(y && r && g);
  assert.equal(y.format, 'srt');
  assert.equal(r.format, 'ass');
  assert.equal(r.burnIn, true, 'the reels profile burns in');
  assert.equal(g.format, 'srt');
  // research-calibrated windows (documented in the registry notes)
  assert.ok(y.maxLineChars >= 32 && y.maxLineChars <= 42, `youtube latin ${y.maxLineChars}`);
  assert.ok(y.cjkMaxLineChars >= 16 && y.cjkMaxLineChars <= 21, `youtube cjk ${y.cjkMaxLineChars}`);
  assert.ok(r.maxLineChars < y.maxLineChars, 'reels lines are shorter than youtube');
  assert.ok(r.cjkMaxLineChars < y.cjkMaxLineChars, 'reels CJK lines are shorter');
  for (const p of Object.values(subs.SUBTITLE_PROFILES)) {
    assert.ok(p.id && p.name && typeof p.notes === 'string' && p.notes.length > 20, p.id);
    assert.ok(p.maxLineChars > 0 && p.cjkMaxLineChars > 0);
  }
  assert.deepEqual(subs.SUBTITLE_PROFILE_IDS, Object.keys(subs.SUBTITLE_PROFILES));
  // lookup: known ids resolve; blank -> genericSrt silently; unknown -> warning + genericSrt
  assert.equal(subs.profileById('youtubeSrt'), y);
  assert.equal(subs.profileById(' reelsBurned '), r, 'ids are trimmed');
  const warns = [];
  assert.equal(subs.profileById('nope', warns), g);
  assert.ok(warns.length >= 1, 'unknown profile must warn');
  assert.equal(subs.profileById(null), g);
  assert.equal(subs.profileById(''), g);
  assert.equal(subs.profileById(42), g);
});

test('profileMaxLineChars picks the per-script limit', () => {
  const y = subs.SUBTITLE_PROFILES.youtubeSrt;
  assert.equal(subs.profileMaxLineChars(y, 'hello world'), y.maxLineChars);
  assert.equal(subs.profileMaxLineChars(y, '你好世界'), y.cjkMaxLineChars);
  assert.equal(subs.profileMaxLineChars(y, 'hello 世界'), y.cjkMaxLineChars, 'any CJK code point flips the limit');
  assert.equal(subs.profileMaxLineChars(null, '你好'), subs.SUBTITLE_PROFILES.genericSrt.cjkMaxLineChars);
});

test('cuesToSrtProfiled keeps the standard SRT shape and wraps per profile', () => {
  const cues = [
    { id: 'a', start: 0, end: 2, text: '这是为了测试配置文件而写的一段比较长的中文句子内容' },
    { id: 'b', start: 2, end: 4, text: 'short latin cue' }
  ];
  const srt = subs.cuesToSrtProfiled(cues, 'youtubeSrt');
  assert.ok(srt.startsWith('1\n00:00:00,000 --> 00:00:02,000\n'), 'standard SRT head + numbering');
  assert.ok(srt.includes('short latin cue'), 'a short Latin cue passes through');
  for (const l of srt.split('\n')) {
    if (!l || /^\d+$/.test(l) || l.includes('-->')) continue;
    if (subs.hasCjk(l)) assert.ok([...l].length <= 20, `over the youtube CJK limit: ${l}`);
  }
  // the legacy generator is untouched (byte-identical goldens above)
  assert.notEqual(srt, subs.cuesToSrt(cues), 'the profiled generator re-wraps; cuesToSrt does not');
});

test('CJK_FONT_FALLBACK is the pinned stack and starts at the verified face', () => {
  // NO bundling (license cost parked): the stack documents the system faces
  // in preference order; entry 0 is the empirically verified ASS face.
  assert.deepEqual(subs.CJK_FONT_FALLBACK, ['Microsoft YaHei', 'Noto Sans CJK SC', 'SimSun', 'sans-serif']);
  assert.equal(subs.CJK_FONT_FALLBACK[0], presets.CJK_FONT_FAMILY,
    'first entry = the family exporter.js burns CJK events with');
});

// ============================================================================
// Sprint 41 (task-80 item 4): PROFILED VTT - cuesToVttProfiled mirrors
// cuesToSrtProfiled (same sanitizing/sorting/clamping + breakCjkLine wrapping
// at the profile per-script limit) with the VTT block shape (no index, '.'
// separator, WEBVTT header). The plain generators stay golden-pinned above.
// ============================================================================

test('cuesToVttProfiled keeps the standard VTT shape and wraps per profile', () => {
  const cues = [
    { id: 'a', start: 0, end: 2, text: '这是为了测试配置文件而写的一段比较长的中文句子内容' },
    { id: 'b', start: 2, end: 4, text: 'short latin cue' }
  ];
  const vtt = subs.cuesToVttProfiled(cues, 'youtubeSrt');
  assert.ok(vtt.startsWith('WEBVTT\n\n'), 'the VTT header rides');
  assert.ok(vtt.includes('00:00:00.000 --> 00:00:02.000\n'), 'dot-separated times, NO cue index');
  assert.ok(!/^1$/m.test(vtt), 'VTT blocks carry no numbering');
  assert.ok(vtt.includes('short latin cue'), 'a short Latin cue passes through');
  for (const l of vtt.split('\n')) {
    if (!l || l.includes('-->') || l === 'WEBVTT') continue;
    if (subs.hasCjk(l)) assert.ok([...l].length <= 20, `over the youtube CJK limit: ${l}`);
  }
  // the legacy generator is untouched (byte-identical goldens above)
  assert.notEqual(vtt, subs.cuesToVtt(cues), 'the profiled generator re-wraps; cuesToVtt does not');
});

test('cuesToVttProfiled: fitting cues are byte-identical to the plain generator', () => {
  // every profile's limit >= the shortest fitting line: no wrap -> the VTT
  // shape (header + dot times + no index) must match cuesToVtt exactly
  const cues = [
    { id: 'a', start: 1.5, end: 3, text: 'fits fine' },
    { id: 'b', start: 3, end: 5.25, text: '也放得下' }
  ];
  for (const id of subs.SUBTITLE_PROFILE_IDS) {
    assert.equal(subs.cuesToVttProfiled(cues, id), subs.cuesToVtt(cues), id);
  }
});

test('cuesToVttProfiled: warnings channel + empty/junk contracts', () => {
  // unknown profile id -> genericSrt + a warning (the cuesToSrtProfiled parity)
  const warns = [];
  const vtt = subs.cuesToVttProfiled([{ start: 0, end: 2, text: 'hi' }], 'definitely-not-a-profile', warns);
  assert.ok(warns.length >= 1, 'unknown profile must warn');
  assert.equal(vtt, subs.cuesToVttProfiled([{ start: 0, end: 2, text: 'hi' }], 'genericSrt'),
    'the fallback profile produces the generic output');
  // empty contracts: the VTT twin returns the HEADER (not the SRT twin's '')
  assert.equal(subs.cuesToVttProfiled([], 'youtubeSrt'), 'WEBVTT\n\n');
  assert.equal(subs.cuesToVttProfiled(null, 'youtubeSrt'), 'WEBVTT\n\n');
  assert.equal(subs.cuesToVttProfiled(undefined, 'youtubeSrt'), 'WEBVTT\n\n');
  // whitespace-only cues are skipped (the shared sanitize contract)
  assert.equal(subs.cuesToVttProfiled([{ start: 0, end: 2, text: '   ' }], 'youtubeSrt'), 'WEBVTT\n\n');
  // blank profile id -> the silent genericSrt default (no warning)
  const quiet = [];
  subs.cuesToVttProfiled([{ start: 0, end: 2, text: 'x' }], '', quiet);
  assert.deepEqual(quiet, []);
});

test('cuesToVttProfiled round-trips through parseSubtitles (text modulo breaks + exact times)', () => {
  // the S30-B SRT round-trip contract extended to the profiled VTT: the code-
  // point sequence survives (whitespace-insensitive), times ride exactly
  const wraps = [
    { start: 0, end: 2.5, text: 'Short latin line' },
    { start: 2.5, end: 5, text: '欢迎收看 NovaCut Studio 的字幕教程' },
    { start: 5, end: 9, text: 'A bilingual line 双语字幕断行示例，「禁则」与 CJK 规则都会生效。Hello world.' }
  ];
  const norm = (s) => s.replace(/\s+/g, '');
  for (const id of subs.SUBTITLE_PROFILE_IDS) {
    const vtt = subs.cuesToVttProfiled(wraps, id, []);
    const back = subs.parseSubtitles(vtt, '.vtt');
    assert.equal(back.length, wraps.length, id);
    for (let i = 0; i < wraps.length; i++) {
      assert.equal(norm(back[i].text), norm(wraps[i].text), `${id}: cue ${i} lost/duplicated code points`);
      assert.equal(back[i].start, wraps[i].start, `${id}: cue ${i} start drifted`);
      assert.equal(back[i].end, wraps[i].end, `${id}: cue ${i} end drifted`);
    }
    // the feature is active: the CJK + bilingual cues genuinely wrapped
    assert.ok(back[1].text.includes('\n'), `${id}: the zh cue must wrap`);
    assert.ok(back[2].text.includes('\n'), `${id}: the bilingual cue must wrap`);
    assert.ok(!back[0].text.includes('\n'), `${id}: the fitting latin cue must not wrap`);
  }
});

test('cuesToVttProfiled: *emphasis* markup round-trips + sorting/clamping parity', () => {
  // trailing emphasis: the breaker's markup re-wrap keeps the span intact
  // (the CJK gap-drop rule is pinned in the S30A breaking tests above; the
  // VTT twin shares that engine, so the markup contract is identical)
  const cues = [
    { start: 5, end: 7, text: 'deal *huge*' },
    { start: 1, end: 3, text: 'first cue' }
  ];
  const vtt = subs.cuesToVttProfiled(cues, 'genericSrt');
  assert.ok(vtt.includes('*huge*'), 'emphasis markup rides verbatim');
  // sorted by start (the shared contract): the start-1 cue comes first
  const first = vtt.split('\n\n')[1];
  assert.ok(first.startsWith('00:00:01.000 --> 00:00:03.000'), 'cues sort by start');
  // inverted window clamps like the plain generators (end > start, >= 0.05s)
  assert.match(subs.cuesToVttProfiled([{ start: 3, end: 1, text: 'inverted' }], 'genericSrt'),
    /00:00:03\.000 --> 00:00:03\.050/);
  // determinism
  assert.equal(subs.cuesToVttProfiled(cues, 'youtubeSrt'), subs.cuesToVttProfiled(cues, 'youtubeSrt'));
});
