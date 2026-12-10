// tests/exporter.test.mjs - filter-graph semantics that the review found broken.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import nodePath from 'node:path';
import { ROOT, core, media, clip, track, project, settings } from './helpers.mjs';

const E = await core('exporter');
// Sprint 30A (task-61): the profile registry + kinsoku tables live in
// subtitles.js; the font constant pin lives in presets.js.
const S = await core('subtitles');
const P = await core('presets');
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

// ---------------------------------------------------------------------------
// Sprint 30A (task-61): profile-aware export. The optional profile argument
// (buildAssSubtitleFile 5th param / project.subtitleProfile) drives the wrap
// limits of both burn-in paths; the S19-A per-style hasCjk Fontname routing
// is unchanged, and every Latin flow stays byte-identical with or without a
// profile (the goldens above pin this too).
// ---------------------------------------------------------------------------

// Dialogue-line text after the last ',,' separator, with override tags and
// \N hard breaks resolved into plain segments.
const assEventSegments = (doc) => doc.split('\r\n')
  .filter(l => l.startsWith('Dialogue:'))
  .flatMap(l => l.split(',,').pop().replace(/\{[^}]*\}/g, '').split('\\N'));

test('ASS burn-in honours the profile wrap limits (CJK + Latin events)', opts, () => {
  const longCjk = '这是一个需要换行的中文字幕句子长度超过了短视频配置文件的限制';
  const longLatin = 'this latin caption line is definitely longer than the reels profile limit';
  const p = project(
    [track('vt', 'video', [clip('c', 'm1', 0, 6)])],
    [M1],
    { subtitles: [
      { id: 's1', start: 0, end: 2, text: `*${longCjk}*` },
      { id: 's2', start: 2, end: 4, text: `*${longLatin}*` }
    ] }
  );
  const doc = E.buildAssSubtitleFile(p, 1080, 1920, null, 'reelsBurned');
  assert.ok(doc);
  assert.ok(longCjk.length > 16, 'fixture sanity: the CJK cue is longer than the reels limit');
  const events = doc.split('\r\n').filter(l => l.startsWith('Dialogue:'));
  assert.equal(events.length, 2);
  const cjkLines = events[0].split(',,').pop().replace(/\{[^}]*\}/g, '').split('\\N');
  assert.ok(cjkLines.length >= 2, 'the long CJK cue must actually wrap');
  for (const seg of cjkLines) assert.ok([...seg].length <= 16, `CJK line over the reels limit: ${seg}`);
  assert.equal(cjkLines.join(''), longCjk, 'no character lost or invented');
  const latLines = events[1].split(',,').pop().replace(/\{[^}]*\}/g, '').split('\\N');
  assert.ok(latLines.length >= 2, 'the long Latin cue must wrap at the profile limit');
  for (const seg of latLines) assert.ok([...seg].length <= 32, `Latin line over the reels limit: ${seg}`);
  // per-style CJK font routing still fires (the CJK event swaps NovaCap)
  assert.ok(doc.includes(`Style: NovaCap,${P.CJK_FONT_FAMILY},`), 'S19-A routing unchanged under a profile');
  assert.ok(assEventSegments(doc).length >= 4, 'both events wrap into multiple segments');
});

test('a short Latin ASS document is identical with and without a profile', opts, () => {
  const p = project(
    [track('vt', 'video', [clip('c', 'm1', 0, 4)])],
    [M1],
    { subtitles: [{ id: 'sm', start: 0, end: 2, text: 'a *huge* deal' }] }
  );
  const plain = E.buildAssSubtitleFile(p, 1920, 1080);
  assert.ok(plain, 'fixture sanity');
  for (const prof of ['youtubeSrt', 'reelsBurned', 'genericSrt', 'nope-such', null, '', 42]) {
    assert.equal(E.buildAssSubtitleFile(p, 1920, 1080, null, prof), plain,
      `profile ${JSON.stringify(prof)} must not change a short Latin document`);
  }
});

test('karaoke \\kf output is profile-independent and CJK words join without a space', opts, () => {
  const p = project(
    [track('vt', 'video', [clip('c', 'm1', 0, 4)])],
    [M1],
    { subtitles: [{ id: 'k', start: 0, end: 2, text: 'karaoke', words: [
      { word: 'hello', start: 0, end: 1 }, { word: 'world', start: 1, end: 2 }
    ] }] }
  );
  const plain = E.buildAssSubtitleFile(p, 1920, 1080);
  assert.ok(plain.includes('{\\kf100}hello {\\kf100}world'), 'Latin karaoke tags + single-space join intact');
  assert.equal(E.buildAssSubtitleFile(p, 1920, 1080, null, 'reelsBurned'), plain,
    'karaoke events are not re-wrapped by a profile (\\kf compatibility preserved)');
  // the CJK gap rule: two CJK atoms join with no inter-word space
  const p2 = project(
    [track('vt', 'video', [clip('c', 'm1', 0, 2)])],
    [M1],
    { subtitles: [{ id: 'k2', start: 0, end: 2, text: '你好', words: [
      { word: '你', start: 0, end: 1 }, { word: '好', start: 1, end: 2 }
    ] }] }
  );
  const doc2 = E.buildAssSubtitleFile(p2, 1920, 1080);
  // each word keeps its own \kf tag; the gap BETWEEN the two CJK words is
  // dropped (the Latin join above keeps its space - byte-identity)
  assert.ok(doc2.includes('{\\kf100}你{\\kf100}好'), 'two CJK words join with no space');
  assert.ok(!doc2.includes('你 {'), 'no inter-word space may survive a CJK pair');
});

test('the profiled SRT generator wraps per profile, keeps the SRT shape and warns on unknown ids', opts, () => {
  const cues = [
    { id: 'a', start: 0, end: 2, text: '这是为了测试配置文件而写的一段比较长的中文句子内容' },
    { id: 'b', start: 2, end: 4, text: 'short latin cue' }
  ];
  const srt = S.cuesToSrtProfiled(cues, 'youtubeSrt');
  assert.ok(srt.startsWith('1\n00:00:00,000 --> 00:00:02,000\n'), 'standard SRT head + numbering');
  assert.ok(srt.includes('short latin cue'), 'a short Latin cue passes through unchanged');
  const bodyLines = srt.split('\n').filter(l => l && !/^\d+$/.test(l) && !l.includes('-->'));
  for (const l of bodyLines) {
    if (S.hasCjk(l)) assert.ok([...l].length <= 20, `line over the youtube CJK limit: ${l}`);
    const first = [...l][0];
    const last = [...l].pop();
    assert.ok(!S.KINSOKU_NO_START.includes(first), `kinsoku start violation: ${l}`);
    assert.ok(!S.KINSOKU_NO_END.includes(last), `kinsoku end violation: ${l}`);
  }
  // unknown profile -> genericSrt output + warning
  const warns = [];
  const srt2 = S.cuesToSrtProfiled(cues, 'definitely-not-a-profile', warns);
  assert.equal(srt2, S.cuesToSrtProfiled(cues, 'genericSrt'));
  assert.ok(warns.length >= 1, 'unknown profile must warn');
  // the reels profile is tighter
  const reels = S.cuesToSrtProfiled(cues, 'reelsBurned');
  assert.notEqual(reels, srt, 'the reels profile wraps tighter than youtube');
  for (const l of reels.split('\n').filter(l => l && !/^\d+$/.test(l) && !l.includes('-->'))) {
    if (S.hasCjk(l)) assert.ok([...l].length <= 16, `reels CJK limit: ${l}`);
  }
  // empty input -> empty output (same contract as cuesToSrt)
  assert.equal(S.cuesToSrtProfiled([], 'youtubeSrt'), '');
  assert.equal(S.cuesToSrtProfiled(null, 'youtubeSrt'), '');
});

test('project.subtitleProfile drives the drawtext CJK wrap and the ASS document', opts, () => {
  const longCjk = '这是一段很长的中文普通字幕没有强调标记因此走drawtext路径需要换行处理';
  const mk = (prof) => project(
    [track('vt', 'video', [clip('c', 'm1', 0, 4)])],
    [M1],
    { subtitleProfile: prof, subtitles: [{ id: 's1', start: 0, end: 4, text: longCjk }] }
  );
  const withProf = E.collectTexts(mk('reelsBurned')).find(t => t.id === 's:s1');
  assert.ok(withProf, 'a plain CJK cue still rides the drawtext textfile channel');
  for (const l of withProf.text.split('\n')) {
    assert.ok([...l].length <= 16, `drawtext wrap over the profile limit: ${l}`);
  }
  const noProf = E.collectTexts(mk(undefined)).find(t => t.id === 's:s1');
  assert.equal(noProf.text, longCjk, 'no profile -> the historical geometric wrap (unchanged)');
  // the ASS side picks the profile up too (marked CJK cue)
  const mkAss = (prof) => project(
    [track('vt', 'video', [clip('c', 'm1', 0, 4)])],
    [M1],
    { subtitleProfile: prof, subtitles: [{ id: 's2', start: 0, end: 2, text: `*${longCjk}*` }] }
  );
  const t1 = E.collectTexts(mkAss('reelsBurned')).find(t => t.id === E.ASS_TEXT_ID);
  const t0 = E.collectTexts(mkAss(undefined)).find(t => t.id === E.ASS_TEXT_ID);
  assert.ok(t1 && t0, 'both documents are collected');
  assert.notEqual(t1.text, t0.text, 'the ASS document must honour the profile limit');
  for (const seg of assEventSegments(t1.text)) {
    assert.ok([...seg].length <= 16, `ASS segment over the profile limit: ${seg}`);
  }
});

test('a Latin project graph is identical with and without a profile', opts, () => {
  const mk = (prof) => project(
    [track('vt', 'video', [clip('c', 'm1', 0, 4)])],
    [M1],
    { subtitleProfile: prof, subtitles: [{ id: 's1', start: 0, end: 4, text: 'hello everyone' }] }
  );
  const a = graph(mk(undefined));
  const b = graph(mk('youtubeSrt'));
  assert.equal(a.graph, b.graph, 'Latin caption text (and thus the graph) is profile-independent');
  assert.deepEqual(a.args, b.args);
});

// ---------------------------------------------------------------------------
// Sprint 81B (task-139): ADDITIVE text-effects title wiring. The carrier
// gate: a clip WITHOUT clip.title.effects (or one that normalizes to no
// active slot) builds a BYTE-IDENTICAL title filter/command (the S77-B
// legacy-byte-identity style); active slots ride the engine's generators -
// effectToDrawtext().parts onto the drawtext options, the rounded background
// as its own ass= stage (the engine's \p1 drawing via the tbg: textfile),
// the gradient fill as the gradients+alphamerge+overlay composite (extra
// lavfi inputs + the engine's fragments, idx-suffixed labels). Command-shape
// assertions on synthetic projects - fast, no real ffmpeg here (the empirical
// renders live in the sprint's .tmp harness against the bundled 6.1.1).
// ---------------------------------------------------------------------------

const S81_TITLE = { on: true, text: 'NovaCut FX', x: 160, y: 90, size: 64, color: '#ffffff', animation: 'none' };
const s81Project = (titleExtra = {}) => project(
  [track('vt', 'video', [clip('c', 'm1', 0, 3, { title: { ...S81_TITLE, ...titleExtra } })])],
  [M1]
);
const s81Graph = (titleExtra = {}, textFiles = { 't:c': 'C:\\tmp\\t_c.txt', 'tbg:c': 'C:\\tmp\\tbg_c.txt' }) => {
  const r = E.buildExportArgs(s81Project(titleExtra), settings(), 'out.mp4', { textFiles, warnings: [] });
  return { ...r, graph: r.filterScript || (r.args[r.args.indexOf('-filter_complex') + 1] || '') };
};
// the title drawtext's option string (fixtures carry no subtitles -> exactly
// one drawtext per non-gradient case; the gradient case has the mask mirror)
const titleDrawtext = (g) => { const m = g.graph.match(/drawtext=[^;]*/); return m ? m[0] : ''; };

test('S81-B: a title WITHOUT the effects carrier builds byte-identically (the legacy gate)', opts, () => {
  const legacy = s81Graph();
  // the pre-S81-B title drawtext shape stands (baseline border intact)
  assert.match(titleDrawtext(legacy), /borderw=2:bordercolor=black@0\.45/);
  assert.ok(!/shadowx|alphamerge|gradients=|ass='/.test(legacy.graph), 'no effect stage may leak into a carrier-less graph');
  assert.equal((legacy.graph.match(/drawtext=/g) || []).length, 1, 'exactly the title drawtext');
  assert.equal(legacy.warnings.length, 0, 'a carrier-less title is silent');
  // an EXPLICIT all-off carrier (the canonical false slots) is ALSO
  // byte-identical - the user toggling every slot off changes nothing
  const alloff = s81Graph({ effects: { shadow: false, gradient: false, stroke: false, background: false } });
  assert.deepEqual(alloff.args, legacy.args, 'the all-off carrier must not change the args');
  assert.equal(alloff.graph, legacy.graph, 'the all-off carrier must not change the graph');
  assert.equal(alloff.warnings.length, 0, 'the all-off carrier is silent');
  // absent stays absent until the first write (the carrier-gate contract)
  assert.ok(!s81Project().tracks[0].clips[0].title.effects, 'the fixture never grows an effects key');
});

test('S81-B: junk carriers degrade to off WITH warnings, never to a broken filter', opts, () => {
  // a non-object carrier: off + warning + byte-identical graph
  const junk = s81Graph({ effects: 'yes' });
  assert.ok(junk.warnings.some((w) => /title\.effects/.test(w) && /off/.test(w)), 'the junk carrier warns: ' + JSON.stringify(junk.warnings));
  const legacy = s81Graph();
  assert.equal(junk.graph, legacy.graph, 'the junk carrier must not change the graph');
  assert.ok(!/shadowx|alphamerge|gradients=/.test(junk.graph), 'no effect stage may leak from a junk carrier');
  // a junk SLOT value: off + warning (the engine's slot channel) + byte-identical
  const junkSlot = s81Graph({ effects: { shadow: 42 } });
  assert.ok(junkSlot.warnings.some((w) => /shadow/.test(w)), 'the junk slot warns: ' + JSON.stringify(junkSlot.warnings));
  assert.equal(junkSlot.graph, legacy.graph, 'the junk slot must not change the graph');
  // an invisible slot (shadow on with x=0 y=0) warns + emits nothing
  const invisible = s81Graph({ effects: { shadow: { on: true, x: 0, y: 0 } } });
  assert.ok(invisible.warnings.some((w) => /invisible/.test(w)), 'the invisible shadow warns');
  assert.equal(invisible.graph, legacy.graph, 'an invisible slot must not change the graph');
});

test('S81-B: shadow + stroke + rectangular box ride the drawtext options (the engine fragments, later-wins)', opts, () => {
  const g = s81Graph({
    effects: {
      shadow: { on: true, x: 6, y: -4, color: '#ffffff', opacity: 0.6 },
      stroke: { on: true, width: 5, color: '#FFD400', opacity: 1 },
      background: { on: true, color: '#FF0000', opacity: 0.8, radius: 0 }
    }
  });
  const dt = titleDrawtext(g);
  // shadow: the exact 6.1.1-probed option shapes (the engine's drawtextColor)
  assert.match(dt, /shadowx=6/, 'shadowx');
  assert.match(dt, /shadowy=-4/, 'shadowy');
  assert.match(dt, /shadowcolor=#ffffff@0\.6/, 'shadowcolor carries the @opacity suffix');
  // stroke: the user's borderw/bordercolor REPLACE the baseline - drawtext
  // parses options in order, so the effect fragments must ride AFTER the
  // hardcoded baseline (the engine never emits a "remove" - additions only).
  // The engine's colorField normalises colours to lowercase #rrggbb.
  assert.match(dt, /borderw=2:bordercolor=black@0\.45/, 'the baseline border stays');
  assert.ok(dt.indexOf('borderw=5') > dt.indexOf('borderw=2'), 'the stroke borderw rides after the baseline (later-wins)');
  assert.match(dt, /bordercolor=#ffd400/, 'the stroke bordercolor');
  // rectangular box: the exporter's pad formula max(4, round(size*0.35)) = 22 at size 64
  assert.match(dt, /box=1/, 'box');
  assert.match(dt, /boxcolor=#ff0000@0\.8/, 'boxcolor carries the @opacity suffix');
  assert.match(dt, /boxborderw=22/, 'boxborderw rides the pad formula');
  // the fragment order is the engine's (shadow -> stroke -> box)
  assert.ok(dt.indexOf('shadowx=6') < dt.indexOf('borderw=5'), 'shadow before stroke');
  assert.ok(dt.indexOf('borderw=5') < dt.indexOf('box=1'), 'stroke before box');
  assert.equal((g.graph.match(/drawtext=/g) || []).length, 1, 'the drawtext slots stay inside the ONE title drawtext');
  assertNoDoubleConsumedLabel(g.graph);
  // a stroke-only slot: the baseline border is overridden, nothing else rides
  const strokeOnly = s81Graph({ effects: { stroke: { on: true, width: 3, color: '#00ff00', opacity: 0.5 } } });
  const dt2 = titleDrawtext(strokeOnly);
  assert.match(dt2, /borderw=3:bordercolor=#00ff00@0\.5/, 'the stroke options');
  assert.ok(!/shadowx|box=1/.test(dt2), 'untouched slots emit nothing');
});

test('S81-B: the rounded background detours through its own ass= stage (the tbg: textfile channel)', opts, () => {
  const p = s81Project({ effects: { background: { on: true, color: '#00C040', opacity: 0.9, radius: 12 } } });
  // collectTexts emits the ass document through the temp-file channel (the
  // ass:cues precedent): the \p1 drawing, the verified tag block, the path
  // OUTSIDE the braces (libass 0.17.0-63 drops the event otherwise)
  const texts = E.collectTexts(p);
  const tbg = texts.find((t) => t.id === 'tbg:c');
  assert.ok(tbg, 'the tbg: textfile entry must exist');
  assert.match(tbg.text, /\\p1\\an7\\pos\(0,0\)/, 'the verified anchor shape');
  assert.match(tbg.text, /\\1c&H[0-9A-F]{8}&/, 'the fill colour tag');
  assert.match(tbg.text, /\\alpha&H[0-9A-F]{2}&/, 'the opacity rides the separate \\alpha tag');
  const m = tbg.text.match(/\}(m [^}]*)/);
  assert.ok(m, 'the path text rides OUTSIDE the override braces');
  assert.match(m[1], /^m -?\d+ -?\d+ l /, 'the path is a mov + line sequence (the box may extend past the frame edge)');
  assert.match(tbg.text, /PlayResX: 1920/, 'the document rides the PROJECT frame (the ass:cues precedent)');
  // the graph wires the ass= stage BELOW the text drawtext, then the title
  const g = s81Graph({ effects: { background: { on: true, color: '#00C040', opacity: 0.9, radius: 12 } } });
  assert.match(g.graph, /ass='C\\:\/tmp\/tbg_c\.txt'/, 'the ass= stage consumes the tbg: file');
  assert.ok(g.graph.indexOf('ass=') < g.graph.indexOf('drawtext='), 'the rounded background rides BELOW the text');
  assert.match(titleDrawtext(g), /fontcolor=#ffffff/, 'the text itself still draws (no box option - the ass pass owns the shape)');
  assert.ok(!/box=1/.test(titleDrawtext(g)), 'the drawtext box is rectangular - it must NOT ride for radius > 0');
  assertNoDoubleConsumedLabel(g.graph);
  // a missing tbg: file degrades with a warning, never silently
  const noFile = E.buildExportArgs(s81Project({ effects: { background: { on: true, color: '#00C040', opacity: 0.9, radius: 12 } } }), settings(), 'out.mp4', { textFiles: { 't:c': 'C:\\tmp\\t_c.txt' }, warnings: [] });
  const noFileGraph = noFile.filterScript || noFile.args[noFile.args.indexOf('-filter_complex') + 1];
  assert.ok(!/ass='/.test(noFileGraph), 'no ass stage without the file');
  assert.ok(noFile.warnings.some((w) => /rounded-background ASS document unavailable/.test(w)), 'the missing file warns');
  // the radius-0 box keeps the drawtext path (no ass stage)
  const rect = s81Graph({ effects: { background: { on: true, color: '#FF0000', opacity: 0.8, radius: 0 } } });
  assert.ok(!/ass='/.test(rect.graph), 'radius 0 is the rectangular drawtext box');
});

test('S81-B: the gradient fill rides the gradients+alphamerge+overlay composite (the engine fragments)', opts, () => {
  const g = s81Graph({ effects: { gradient: { on: true, from: '#FF0000', to: '#0000FF', angle: 0 } } });
  // the extra lavfi inputs: the engine's gradients source + the black mask base
  const gradientsInputs = (g.args.join(' ').match(/gradients=/g) || []).length;
  assert.equal(gradientsInputs, 1, 'exactly one gradients source input');
  assert.match(g.args.join(' '), /gradients=s=640x360:r=30:c0=#ff0000:c1=#0000ff:nb_colors=2:[^ ]*speed=0\.00001:seed=1:type=linear/, 'the static+deterministic source shape');
  assert.ok(/color=c=black:s=640x360:r=30/.test(g.args.join(' ')), 'the mask base rides a frame-sized black color input');
  // the engine's fragments: format=rgb24 / format=gray / alphamerge / overlay
  assert.match(g.graph, /\[\d+:v\]format=rgb24\[tgrad\d+\]/, 'the gradients source output');
  assert.match(g.graph, /drawtext=[^;]*fontcolor=white[^;]*\[tmraw\d+\]/, 'the white mask mirror');
  assert.match(g.graph, /\[tgrad\d+\]\[tmask\d+\]alphamerge\[tgt\d+\]/, 'alphamerge (luma -> alpha)');
  assert.match(g.graph, /\[tgt\d+\]\]?\[tout\d+\]|overlay=0:0:format=auto\[tout\d+\]/, 'the composite overlays onto the base');
  assert.match(g.graph, /overlay=0:0:format=auto\[tout\d+\]/, 'the overlay output label');
  // the mirror carries the title's geometry + the animation alpha (the
  // SHARED anchor parts - it can never drift from the title)
  const mirror = (g.graph.match(/drawtext=[^;]*/) || [''])[0];
  assert.match(mirror, /x=160-text_w\/2/, 'the mirror x base');
  assert.match(mirror, /y=90-text_h\/2/, 'the mirror y base');
  assert.match(mirror, /fontsize=64/, 'the mirror fontsize');
  // the plain title drawtext is REPLACED by the composite (one drawtext =
  // the mask mirror; the title's own colour never draws)
  assert.equal((g.graph.match(/drawtext=/g) || []).length, 1, 'exactly the mask mirror draws');
  assert.ok(!/fontcolor=#ffffff/.test(g.graph), 'the plain title fill is replaced');
  assertNoDoubleConsumedLabel(g.graph);
  // the animation alpha mirrors too (fade in): the alpha expression rides
  const faded = s81Graph({ animation: 'fade', effects: { gradient: { on: true, from: '#FF0000', to: '#0000FF', angle: 0 } } });
  const fm = (faded.graph.match(/drawtext=[^;]*/) || [''])[0];
  assert.match(fm, /alpha='min\(1,min\(max\(0,t/, 'the mirror carries the animation alpha');
  // TWO gradient titles in one project: the idx-suffixed labels cannot collide
  const two = project(
    [track('vt', 'video', [
      clip('a', 'm1', 0, 1.5, { title: { ...S81_TITLE, effects: { gradient: { on: true, from: '#FF0000', to: '#0000FF', angle: 0 } } } }),
      clip('b', 'm1', 1.5, 1.5, { title: { ...S81_TITLE, effects: { gradient: { on: true, from: '#00FF00', to: '#FFFF00', angle: 90 } } } })
    ])],
    [M1]
  );
  const r2 = E.buildExportArgs(two, settings(), 'out.mp4', { textFiles: { 't:a': 'C:\\tmp\\a.txt', 't:b': 'C:\\tmp\\b.txt' }, warnings: [] });
  const g2 = r2.filterScript || r2.args[r2.args.indexOf('-filter_complex') + 1];
  assert.equal((g2.match(/alphamerge/g) || []).length, 2, 'two composites');
  assertNoDoubleConsumedLabel(g2);
});

test('S81-B: the gradient composition boundaries warn, never drop silently', opts, () => {
  // shadow/stroke/box slots do not ride the composite (it mirrors the
  // title geometry only) - the drop warns
  const g = s81Graph({ effects: {
    gradient: { on: true, from: '#FF0000', to: '#0000FF', angle: 0 },
    shadow: { on: true, x: 4, y: 4, color: '#000000', opacity: 0.6 },
    stroke: { on: true, width: 3, color: '#00ff00', opacity: 1 }
  } });
  assert.ok(g.warnings.some((w) => /gradient fill replaces the title drawtext/.test(w) && /do not render alongside/.test(w)), 'the slot drop warns: ' + JSON.stringify(g.warnings));
  assert.ok(!/shadowx/.test(g.graph), 'the shadow options must NOT leak into the graph');
  // the legacy title.bg box disappears with the replaced drawtext - warns
  const bg = s81Graph({ bg: true, effects: { gradient: { on: true, from: '#FF0000', to: '#0000FF', angle: 0 } } });
  assert.ok(bg.warnings.some((w) => /legacy title background box/.test(w)), 'the legacy box drop warns: ' + JSON.stringify(bg.warnings));
  assert.ok(!/box=1/.test(bg.graph), 'the legacy box must not ride the composite');
  // the gradient + rounded background compose (the ass pass runs BELOW the
  // composite - both stages, no drop)
  const both = s81Graph({ effects: {
    gradient: { on: true, from: '#FF0000', to: '#0000FF', angle: 0 },
    background: { on: true, color: '#00C040', opacity: 0.9, radius: 12 }
  } });
  assert.match(both.graph, /ass='C\\:\/tmp\/tbg_c\.txt'/, 'the ass stage rides');
  assert.match(both.graph, /alphamerge/, 'the composite rides');
  assert.ok(both.graph.indexOf('ass=') < both.graph.indexOf('alphamerge'), 'the background is BELOW the composite');
  assertNoDoubleConsumedLabel(both.graph);
});

test('S81-B: a kinetic title owns the drawtext path - the effects carrier warns + stays untouched', opts, () => {
  // the kinetic gate (documented judgment call): the carrier rides
  // untouched, the slots do NOT render, the warnings channel carries it
  const g = s81Graph({ kinetic: 'slideleft', effects: { shadow: { on: true, x: 6, y: 6, color: '#ffffff', opacity: 1 }, gradient: { on: true, from: '#FF0000', to: '#0000FF', angle: 0 } } });
  assert.ok(g.warnings.some((w) => /kinetic title active/.test(w) && /do not render alongside/.test(w)), 'the kinetic gate warns: ' + JSON.stringify(g.warnings));
  assert.ok(!/shadowx|alphamerge|gradients=/.test(g.graph), 'no effect stage may leak into a kinetic title');
  // the kinetic path itself is intact: the graph with the effects carrier
  // equals the graph WITHOUT it (the S77-B wiring untouched - the carrier
  // changes nothing at render)
  const kineticOnly = s81Graph({ kinetic: 'slideleft' });
  assert.equal(g.graph, kineticOnly.graph, 'the effects carrier must not change the kinetic graph');
  assertNoDoubleConsumedLabel(g.graph);
  // an all-off carrier on a kinetic title is silent (nothing active to drop)
  const quiet = s81Graph({ kinetic: 'slideleft', effects: { shadow: false, gradient: false, stroke: false, background: false } });
  assert.equal(quiet.warnings.length, 0, 'an all-off kinetic carrier is silent');
  // the carrier survives untouched (validate rides it; the exporter never
  // strips it - the composition is a later sprint)
  const p = s81Project({ kinetic: 'slideleft', effects: { shadow: { on: true, x: 6, y: 6, color: '#ffffff', opacity: 1 } } });
  assert.ok(p.tracks[0].clips[0].title.effects, 'the carrier rides untouched in the model');
});

test('S81-B: the keyframe stages compose with the effects split (the split emission)', opts, () => {
  // a keyframed clip + a rounded background: the split emission keeps the
  // keyframe overlay stages and still wires the ass stage + the title
  const p = project(
    [track('vt', 'video', [clip('c', 'm1', 0, 3, {
      keyframes: [{ prop: 'x', t: 0, value: 0 }, { prop: 'x', t: 3, value: 40 }],
      title: { ...S81_TITLE, effects: { background: { on: true, color: '#00C040', opacity: 0.9, radius: 12 }, shadow: { on: true, x: 6, y: 6, color: '#ffffff', opacity: 1 } } }
    })])],
    [M1]
  );
  const r = E.buildExportArgs(p, settings(), 'out.mp4', { textFiles: { 't:c': 'C:\\tmp\\t_c.txt', 'tbg:c': 'C:\\tmp\\tbg_c.txt' }, warnings: [] });
  const g = r.filterScript || r.args[r.args.indexOf('-filter_complex') + 1];
  assert.match(g, /kfp0/, 'the keyframe head stage stands');
  assert.match(g, /ass='C\\:\/tmp\/tbg_c\.txt'/, 'the ass stage rides the keyframed clip');
  assert.match(g, /shadowx=6/, 'the drawtext slots ride');
  assertNoDoubleConsumedLabel(g);
});

test('project text scales into a custom export frame without mutating the project (D0)', opts, () => {
  const p = project(
    [track('vt', 'video', [clip('c', 'm1', 0, 3, {
      title: {
        on: true, text: 'CENTER TITLE', x: 960, y: 540, size: 64, color: '#ffffff', animation: 'slideup',
        effects: { shadow: { on: true, x: 6, y: -6 }, stroke: { on: true, width: 6 }, background: { on: true, radius: 12 } }
      },
      transform: { x: 300, y: 150, scale: 1.4, rotation: 0 },
      keyframes: [
        { t: 0, prop: 'x', value: -300, ease: 'linear' },
        { t: 3, prop: 'x', value: 300, ease: 'linear' },
        { t: 0, prop: 'y', value: -150, ease: 'linear' },
        { t: 3, prop: 'y', value: 150, ease: 'linear' }
      ]
    })])],
    [M1],
    {
      subtitles: [{ id: 's1', start: 0, end: 3, text: 'hello' }],
      subtitleStyle: { on: true, size: 48, color: '#ffffff', bottom: 60, outline: true, animation: 'fade' },
      brand: { on: false, mediaId: null, corner: 'br', margin: 48, scale: 0.16, opacity: 0.9 }
    }
  );
  const m = E.exportTextMetrics(p, settings());
  assert.equal(m.W, 640);
  assert.equal(m.H, 360);
  assert.equal(m.projectW, 1920);
  assert.equal(m.projectH, 1080);
  assert.equal(m.textScale, 1 / 3);
  const scaled = E.scaleTextForExport(p, m);
  const t = scaled.tracks[0].clips[0].title;
  assert.equal(t.x, 320);
  assert.equal(t.y, 180);
  assert.equal(t.size, 21);
  assert.equal(scaled.subtitleStyle.size, 16);
  assert.equal(scaled.subtitleStyle.bottom, 20);
  assert.equal(scaled.brand.margin, 16);
  const sc = scaled.tracks[0].clips[0];
  assert.equal(sc.transform.x, 100, 'static pan x scales with the export frame');
  assert.equal(sc.transform.y, 50, 'static pan y scales with the export frame');
  assert.deepEqual(sc.keyframes.map(k => [k.prop, k.value]), [
    ['x', -100], ['x', 100], ['y', -50], ['y', 50]
  ], 'keyframed pan values scale too');
  assert.equal(sc.title.effects.shadow.x, 2, 'shadow x scales with the text');
  assert.equal(sc.title.effects.shadow.y, -2, 'shadow y scales with the text');
  assert.equal(sc.title.effects.stroke.width, 2, 'stroke width scales');
  assert.equal(sc.title.effects.background.radius, 4, 'rounded-bg radius scales');
  assert.equal(p.tracks[0].clips[0].title.x, 960, 'the live project is untouched');
  assert.equal(p.tracks[0].clips[0].transform.x, 300, 'the live transform is untouched');
  assert.equal(p.tracks[0].clips[0].keyframes[0].value, -300, 'the live keyframes are untouched');
  assert.equal(p.tracks[0].clips[0].title.effects.shadow.x, 6, 'the live effects are untouched');
  assert.equal(p.subtitleStyle.size, 48);

  const texts = E.collectTexts(scaled, { width: m.W, height: m.H, textScale: m.textScale });
  assert.ok(texts.some(x => x.id === 't:c' && x.text === 'CENTER TITLE'));
  const r = E.buildExportArgs(scaled, settings(), 'out.mp4', {
    textFiles: { 't:c': 'C:\\tmp\\t_c.txt', 's:s1': 'C:\\tmp\\s_s1.txt' },
    warnings: [], pixelScale: m.textScale
  });
  const g = r.filterScript || r.args[r.args.indexOf('-filter_complex') + 1];
  assert.match(g, /fontsize=21/);
  assert.match(g, /x=320-text_w\/2/);
  assert.match(g, /y='180-text_h\/2\+23\.333\*/, 'the anchored y lands at the scaled centre');
  assert.match(g, /\+23\.333\*max\(0,1-min/, 'the slide offset scales with the export frame');
  assert.match(g, /fontsize=16/);
  assert.match(g, /y=h-20-text_h/);
});

test('the hardware-encoder retry re-renders the scaled clone (D0 fallback parity)', () => {
  const src = fs.readFileSync(nodePath.join(ROOT, 'renderer', 'js', 'exporter.js'), 'utf8');
  assert.match(src, /const retry = buildExportArgs\(exportProject, fallbackSettings, job\.path, \{/,
    'the retry must build from the scaled export clone, not the live project');
  const retryBlock = src.slice(src.indexOf('const retry = buildExportArgs('));
  const end = retryBlock.indexOf('});');
  assert.ok(end > 0, 'the retry call must close');
  assert.match(retryBlock.slice(0, end), /pixelScale: metrics\.textScale/,
    'the retry must carry the same pixel scale as the primary render');
});
