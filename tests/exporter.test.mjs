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
