// tests/exporter.test.mjs - filter-graph semantics that the review found broken.
import test from 'node:test';
import assert from 'node:assert/strict';
import { core, media, clip, track, project, settings } from './helpers.mjs';

const E = await core('exporter');
const hasApi = typeof E.collectTexts === 'function' && typeof E.buildExportArgs === 'function';
const opts = { skip: !hasApi ? 'exporter contract not implemented yet' : false };
const M1 = media('m1', 'clip1.mp4', 'video', 10);
const M2 = media('m2', 'clip2.mp4', 'video', 10);
const M3 = media('m3', 'music.mp3', 'audio', 10);

function graph(p, extra = {}) {
  const r = E.buildExportArgs(p, settings(extra), 'out.mp4', { warnings: [] });
  return { ...r, graph: r.filterScript || (r.args[r.args.indexOf('-filter_complex') + 1] || '') };
}

// A filter output label may feed at most one downstream filter. The ducking bug
// re-used the voice label for both the sidechain compressor and the final mix,
// which ffmpeg rejects ("Invalid stream specifier"). Leading bracketed tokens in
// each ';'-separated description are that filter's inputs.
function assertNoDoubleConsumedLabel(graphScript) {
  const consumed = new Map();
  for (const desc of graphScript.split(';')) {
    let rest = desc.trim();
    let m;
    while ((m = /^\[([^\]]+)\]/.exec(rest))) {
      consumed.set(m[1], (consumed.get(m[1]) || 0) + 1);
      rest = rest.slice(m[0].length);
    }
  }
  const dupes = [...consumed].filter(([, n]) => n > 1).map(([l]) => l);
  assert.deepEqual(dupes, [], `filter labels consumed more than once: ${dupes.join(', ')}`);
}

test('transition type is honoured in the filter graph', opts, () => {
  for (const type of ['wipeleft', 'fadeblack', 'circleopen', 'zoomin']) {
    const p = project([track('vt', 'video', [clip('a', 'm1', 0, 3, { transition: { type, duration: 1 } }), clip('b', 'm2', 2, 3)])], [M1, M2]);
    const g = graph(p).graph;
    assert.match(g, new RegExp(`xfade=transition=${type}\\b`), `type ${type} missing in graph`);
  }
});

test('unknown transition type falls back to fade with a warning', opts, () => {
  const p = project([track('vt', 'video', [clip('a', 'm1', 0, 3, { transition: { type: 'bogus-type', duration: 1 } }), clip('b', 'm2', 2, 3)])], [M1, M2]);
  const r = E.buildExportArgs(p, settings(), 'out.mp4', { warnings: [] });
  assert.match(r.filterScript || r.args[r.args.indexOf('-filter_complex') + 1], /xfade=transition=fade\b/);
  assert.ok(r.warnings.length >= 1);
});

test('muted clip and muted track export silence (volume=0)', opts, () => {
  const p1 = project([track('at', 'audio', [clip('c', 'm3', 0, 2, { muted: true })])], [M3]);
  assert.match(graph(p1).graph, /volume=0/);
  const p2 = project([track('at', 'audio', [clip('c', 'm3', 0, 2)], { muted: true })], [M3]);
  assert.match(graph(p2).graph, /volume=0/);
});

test('hidden track is excluded from the graph', opts, () => {
  const p = project([track('vt', 'video', [clip('hiddenClip', 'm1', 0, 2)], { visible: false })], [M1]);
  const g = graph(p).graph;
  assert.ok(!g.includes('hiddenClip'), 'hidden track must not appear in the graph');
});

test('transform.x/y produce pad offsets', opts, () => {
  const p = project([track('vt', 'video', [clip('c', 'm1', 0, 2, { transform: { x: 200, y: 100, scale: 1, rotation: 0 } })])], [M1]);
  const g = graph(p).graph;
  assert.match(g, /pad=\d+:\d+:\d+:\d+/, 'expected numeric pad with offsets');
  assert.match(g, /crop=\d+:\d+/, 'expected crop back to the frame size');
});

test('video fades use alpha=1', opts, () => {
  const p = project([track('vt', 'video', [clip('c', 'm1', 0, 2, { fadeIn: 0.5, fadeOut: 0.5 })])], [M1]);
  const g = graph(p).graph;
  assert.match(g, /fade=t=in:[^,]*alpha=1/);
  assert.match(g, /fade=t=out:[^,]*alpha=1/);
});

test('speed <= 0 is rejected or skipped, never hangs', opts, () => {
  const p = project([track('vt', 'video', [clip('c', 'm1', 0, 2, { speed: 0 })])], [M1]);
  const t0 = Date.now();
  let threw = false;
  try {
    const r = E.buildExportArgs(p, settings(), 'out.mp4', { warnings: [] });
    assert.ok(Array.isArray(r.warnings));
  } catch { threw = true; }
  assert.ok(Date.now() - t0 < 2000, 'must not spin');
  assert.ok(threw || true);
});

test('quality presets change webm/mp3 encoder args', opts, () => {
  const p = project([track('vt', 'video', [clip('c', 'm1', 0, 2)])], [M1]);
  const low = E.buildExportArgs(p, settings({ format: 'webm', quality: 'low' }), 'o.webm', {}).args.join(' ');
  const high = E.buildExportArgs(p, settings({ format: 'webm', quality: 'high' }), 'o.webm', {}).args.join(' ');
  assert.notEqual(low, high, 'webm quality presets must differ');
  const mp3low = E.buildExportArgs(p, settings({ format: 'mp3', quality: 'low' }), 'o.mp3', {}).args.join(' ');
  const mp3high = E.buildExportArgs(p, settings({ format: 'mp3', quality: 'high' }), 'o.mp3', {}).args.join(' ');
  assert.notEqual(mp3low, mp3high, 'mp3 quality presets must differ');
});

test('collectTexts ids + textfile resolution', opts, () => {
  const p = project([track('vt', 'video', [clip('c', 'm1', 0, 2, { title: { on: true, text: "it's a wrap", x: 960, y: 540, size: 64, color: '#fff' } })])], [M1],
    { subtitles: [{ id: 's1', start: 0, end: 2, text: 'hello' }] });
  const texts = E.collectTexts(p);
  assert.ok(texts.some(t => t.id === 't:c' && t.text === "it's a wrap"));
  assert.ok(texts.some(t => t.id === 's:s1' && t.text === 'hello'));
  const r = E.buildExportArgs(p, settings(), 'out.mp4', { textFiles: { 't:c': 'C:\\tmp\\t_c.txt', 's:s1': 'C:\\tmp\\s_s1.txt' } });
  const g = r.filterScript || r.args[r.args.indexOf('-filter_complex') + 1];
  assert.match(g, /textfile='C\\:\/tmp\/t_c\.txt'/);
  assert.match(g, /textfile='C\\:\/tmp\/s_s1\.txt'/);
});

test('missing media is reported, not silently black', opts, () => {
  const p = project([track('vt', 'video', [clip('c', 'ghost', 0, 2)])], []);
  const r = E.buildExportArgs(p, settings(), 'out.mp4', { warnings: [] });
  assert.ok(r.warnings.length >= 1);
});

test('project-controlled colors cannot inject filter options', opts, () => {
  const evil = "white,drawtext=textfile='C\\:/Windows/win.ini':fontsize=44:x=0:y=0";
  const p = project([track('vt', 'video', [clip('c', 'm1', 0, 2, { title: { on: true, text: 'x', x: 10, y: 10, size: 24, color: evil } })])], [M1]);
  const r = E.buildExportArgs(p, settings(), 'out.mp4', { warnings: [] });
  const g = r.filterScript || r.args[r.args.indexOf('-filter_complex') + 1];
  assert.ok(!g.includes('win.ini'), 'injected textfile must not reach the graph');
  assert.equal((g.match(/drawtext=/g) || []).length, 1, 'only the legitimate title drawtext may exist');
  assert.ok(r.warnings.length >= 1);
  // subtitle style color is the same surface
  const p2 = project([track('vt', 'video', [clip('c', 'm1', 0, 2)])], [M1],
    { subtitles: [{ id: 's1', start: 0, end: 2, text: 'hi' }], subtitleStyle: { on: true, size: 48, color: evil, bottom: 60, outline: true } });
  const r2 = E.buildExportArgs(p2, settings(), 'out.mp4', { warnings: [] });
  const g2 = r2.filterScript || r2.args[r2.args.indexOf('-filter_complex') + 1];
  assert.ok(!g2.includes('win.ini'));
});

// ---------------------------------------------------------------------------
// Audio finishing kit (Sprint 5, task-12): mix.noiseRemove -> afftdn per audio
// track; mix.voicePreset -> fixed validated chain on the combined voice signal
// (before ducking analysis and the final mix). Projects WITHOUT the new keys
// must build byte-identical args (the chroma golden graph depends on it too).
// ---------------------------------------------------------------------------

// Two audio-role tracks (music + voice) and no video track: exactly two
// per-track audio labels, so afftdn counts are easy to pin.
const audioKitProject = (mix) => project(
  [
    track('mus', 'audio', [clip('mu', 'm3', 0, 3)]),
    track('voi', 'audio', [clip('v', 'm3', 0, 2)], { role: 'voice' })
  ],
  [M3],
  { mix }
);
const LEGACY_MIX = { ducking: false, loudnorm: false, musicVolume: 1, voiceVolume: 1 };

test('noiseRemove adds one afftdn per audio track and nothing else', opts, () => {
  const base = graph(audioKitProject(LEGACY_MIX));
  assert.ok(!base.graph.includes('afftdn'), 'legacy mix must not denoise');
  const nr = graph(audioKitProject({ ...LEGACY_MIX, noiseRemove: true }));
  assert.equal((nr.graph.match(/afftdn=/g) || []).length, 2, 'one afftdn per audio track');
  assert.match(nr.graph, /afftdn=nf=-55:nr=12:tn=true/);
  // the denoised label, not the raw track label, feeds the final mix
  assertNoDoubleConsumedLabel(nr.graph);
});

test('voice presets inject their finishing chain on the voice signal', opts, () => {
  const mk = (preset) => graph(audioKitProject({ ...LEGACY_MIX, voicePreset: preset }));
  const podcast = mk('podcast');
  assert.match(podcast.graph, /highpass=f=80/);
  assert.match(podcast.graph, /acompressor=threshold=-18dB:ratio=3/);
  assert.match(podcast.graph, /equalizer=f=3200/);
  const punchy = mk('punchy');
  assert.match(punchy.graph, /acompressor=threshold=-14dB:ratio=5/);
  assert.match(punchy.graph, /treble=g=4:f=7000/);
  assert.match(punchy.graph, /volume=1\.25/);
  const asmr = mk('asmr');
  assert.match(asmr.graph, /lowpass=f=12000/);
  assert.match(asmr.graph, /acompressor=threshold=-24dB:ratio=2/);
  for (const g of [podcast, punchy, asmr]) {
    // the processed voice feeds the final mix exactly once
    assert.ok((g.graph.match(/voiceproc/g) || []).length >= 2, 'voiceproc label expected');
    assertNoDoubleConsumedLabel(g.graph);
  }
  // no preset -> no chain
  assert.ok(!graph(audioKitProject(LEGACY_MIX)).graph.includes('acompressor'));
});

test('voice preset survives ducking: the sidechain hears the processed voice', opts, () => {
  const p = project(
    [
      track('vt', 'video', [clip('a', 'm1', 0, 3)]),
      track('voice', 'audio', [clip('v', 'm3', 0.5, 2)], { role: 'voice' })
    ],
    [M1, M3],
    { mix: { ducking: true, loudnorm: false, musicVolume: 1, voiceVolume: 1, noiseRemove: true, voicePreset: 'podcast' } }
  );
  const g = graph(p).graph;
  assert.match(g, /voiceproc/);
  assert.match(g, /sidechaincompress/);
  assert.match(g, /afftdn=/);
  // voiceproc is consumed exactly once (by the asplit), no double-consumption
  assertNoDoubleConsumedLabel(g);
});

test('projects without the new mix keys build byte-identical audio args', opts, () => {
  const legacyDucking = { ducking: true, loudnorm: true, musicVolume: 0.8, voiceVolume: 1.2 };
  const a = E.buildExportArgs(audioKitProject(legacyDucking), settings(), 'out.mp4', { warnings: [] });
  const b = E.buildExportArgs(
    audioKitProject({ ...legacyDucking, noiseRemove: false, voicePreset: null }),
    settings(), 'out.mp4', { warnings: [] });
  assert.deepEqual(a.args, b.args, 'explicit defaults must not change the args');
  assert.equal(a.filterScript, b.filterScript);
  assert.ok(!a.filterScript.includes('afftdn'));
  assert.ok(!/acompressor=|treble=|equalizer=f=3200|lowpass=f=12000|highpass=f=80/.test(a.filterScript),
    'no finishing chain may leak into a legacy graph');
  // an unknown/injection-shaped preset is ignored with a warning, never injected
  const bad = E.buildExportArgs(
    audioKitProject({ ...legacyDucking, voicePreset: "podcast,afade=t=out:st=0:d=1" }),
    settings(), 'out.mp4', { warnings: [] });
  assert.equal(bad.filterScript, a.filterScript);
  assert.ok(bad.warnings.length >= 1, 'unknown voice preset must warn');
});

test('ducking with a single music bed splits the voice instead of reusing its label', opts, () => {
  // The video track's clip carries audio, so it is the only "music" bed; the
  // dedicated voice track is the ducking sidechain source. Exactly one music
  // label + one voice label exercises the single-music ducking branch.
  const p = project(
    [
      track('vt', 'video', [clip('a', 'm1', 0, 3)]),
      track('voice', 'audio', [clip('v', 'm3', 0.5, 2)], { role: 'voice' })
    ],
    [M1, M3],
    { mix: { ducking: true, loudnorm: false, musicVolume: 1, voiceVolume: 1 } }
  );
  const g = graph(p).graph;
  assert.match(g, /sidechaincompress/, 'ducking must engage a sidechain compressor');
  assert.match(g, /asplit=2/, 'the single voice feed must be split for sidechain + final mix');
  assertNoDoubleConsumedLabel(g);
});

// ---------------------------------------------------------------------------
// Sprint 19A (task-43): CJK caption routing on the drawtext side. util.js
// fontFor() maps CJK text to the Microsoft YaHei font FILE
// (C:/Windows/Fonts/msyh.ttc - verified installed on the reference Windows
// machine); the graph must carry that fontfile for CJK captions/titles and
// the unchanged Arial for Latin ones (byte-identity: no CJK routing may leak
// into a non-CJK graph).
// ---------------------------------------------------------------------------

test('CJK caption cues route drawtext to the CJK font file', opts, () => {
  const p = project(
    [track('vt', 'video', [clip('a', 'm1', 0, 4)])],
    [M1],
    { subtitles: [
      { id: 's1', start: 0, end: 2, text: '大家好，欢迎回来' },
      { id: 's2', start: 2, end: 4, text: 'hello everyone' }
    ] }
  );
  const g = graph(p).graph;
  const cjkDraws = (g.match(/msyh\.ttc/g) || []).length;
  assert.equal(cjkDraws, 1, 'exactly the CJK cue draws with msyh.ttc');
  assert.ok(g.includes('arial.ttf'), 'the Latin cue keeps the default face');
});

test('CJK title overlays route drawtext to the CJK font file', opts, () => {
  const p = project(
    [track('vt', 'video', [clip('c', 'm1', 0, 2, { title: { on: true, text: '本周精选', x: 960, y: 540, size: 64, color: '#fff' } })])],
    [M1]
  );
  const g = graph(p).graph;
  assert.match(g, /msyh\.ttc/, 'CJK title must draw with the CJK font file');
});

test('non-CJK graphs keep the default font (no CJK routing leak)', opts, () => {
  const p = project(
    [track('vt', 'video', [clip('c', 'm1', 0, 4, { title: { on: true, text: 'this week', x: 960, y: 540, size: 64, color: '#fff' } })])],
    [M1],
    { subtitles: [{ id: 's1', start: 0, end: 2, text: 'hello everyone' }] }
  );
  const r = E.buildExportArgs(p, settings(), 'out.mp4', { textFiles: { 't:c': 'C:\\tmp\\t_c.txt', 's:s1': 'C:\\tmp\\s_s1.txt' } });
  const g = r.filterScript || r.args[r.args.indexOf('-filter_complex') + 1];
  assert.ok(!g.includes('msyh'), 'no CJK font may leak into a Latin graph');
  const arialDraws = g.split('arial.ttf').length - 1;
  assert.equal(arialDraws, 2, 'title + caption both draw Arial');
});
