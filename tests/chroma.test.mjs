// tests/chroma.test.mjs - Sprint 4 chroma key (task-9): model normalization +
// repair, setClipProp merge semantics, export filter graph (chromakey filter,
// color/image background inputs, multi-key index consistency), unkeyed
// byte-identical regression, and one real-ffmpeg render smoke.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import nodePath from 'node:path';
import { spawnSync } from 'node:child_process';
import { core, media, clip, track, project, settings, FFMPEG, ROOT, MEDIA } from './helpers.mjs';

const V = await core('validate');
const S = await core('store');
const E = await core('exporter');

const M1 = media('m1', 'clip1.mp4', 'video', 10);
const M2 = media('m2', 'clip2.mp4', 'video', 10);
const M3 = media('m3', 'music.mp3', 'audio', 10);
const M4 = media('m4', 'still.png', 'image', 5);

// Fresh object per fixture: the bg sub-object must never be shared between
// clips (that would mirror the store-merge bug this sprint guards against).
const chromaOf = (extra = {}) => ({
  on: true, color: '#00ff00', similarity: 0.3, blend: 0.1,
  bg: { type: 'none', color: '#000000', mediaId: null },
  ...extra,
  ...(extra.bg ? { bg: { type: 'none', color: '#000000', mediaId: null, ...extra.bg } } : {})
});

const graphOf = (p, extra = {}) => {
  const r = E.buildExportArgs(p, settings(extra), 'out.mp4', { warnings: [] });
  return { ...r, graph: r.filterScript || (r.args[r.args.indexOf('-filter_complex') + 1] || '') };
};

// A filter output label may feed at most one downstream filter (same check as
// exporter.test.mjs): leading [label] tokens in each ';'-separated description
// are that filter's inputs.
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

// Every [N:v]/[N:a] stream reference must point at a real input index.
function assertStreamRefsValid(graphScript, inputCount) {
  const refs = graphScript.matchAll(/\[(\d+):[va]\]/g);
  for (const m of refs) {
    const n = Number(m[1]);
    assert.ok(n >= 0 && n < inputCount, `stream reference [${m[1]}] outside the ${inputCount} declared inputs`);
  }
}

// ---------------------------------------------------------------------------
// 1. validate.js: normalization + repair
// ---------------------------------------------------------------------------

test('normalizeProject adds the chroma defaults to clips without one', () => {
  const p = V.normalizeProject(project([track('vt', 'video', [clip('a', 'm1', 0, 2)])], [M1]));
  assert.deepEqual(p.tracks[0].clips[0].chroma, {
    on: false, color: '#00ff00', similarity: 0.3, blend: 0.1,
    bg: { type: 'none', color: '#000000', mediaId: null }
  });
});

test('normalizeProject repairs junk chroma values with warnings', () => {
  const p = V.normalizeProject(project([track('vt', 'video', [clip('a', 'm1', 0, 2, {
    chroma: {
      on: 'yes', color: 'banana', similarity: 5, blend: -2,
      bg: { type: 'video', color: 'nope', mediaId: 42 }
    }
  })])], [M1]));
  const ch = p.tracks[0].clips[0].chroma;
  assert.equal(ch.on, false, 'non-boolean on falls back to false');
  assert.equal(ch.color, '#00ff00', 'non-hex key colour falls back to green');
  assert.equal(ch.similarity, 1, 'similarity clamps into 0..1');
  assert.equal(ch.blend, 0, 'blend clamps into 0..1');
  assert.equal(ch.bg.type, 'none', 'unknown bg type drops to none');
  assert.equal(ch.bg.color, '#000000');
  assert.equal(ch.bg.mediaId, null, 'non-string mediaId drops');
  assert.ok(p.warnings.some(w => /chroma/i.test(w)), 'repairs must warn');
});

test('normalizeProject keeps valid chroma and checks the bg image against the library', () => {
  const ok = V.normalizeProject(project([track('vt', 'video', [clip('a', 'm1', 0, 2, {
    chroma: chromaOf({ color: '#00FF00', similarity: 0.42, blend: 0.05, bg: { type: 'image', mediaId: 'm4' } })
  })])], [M1, M4]));
  const chOk = ok.tracks[0].clips[0].chroma;
  assert.equal(chOk.on, true);
  assert.equal(chOk.color, '#00ff00', 'hex colours normalise to lowercase');
  assert.equal(chOk.similarity, 0.42);
  assert.equal(chOk.blend, 0.05);
  assert.equal(chOk.bg.type, 'image');
  assert.equal(chOk.bg.mediaId, 'm4');

  const ghost = V.normalizeProject(project([track('vt', 'video', [clip('a', 'm1', 0, 2, {
    chroma: chromaOf({ bg: { type: 'image', mediaId: 'ghost' } })
  })])], [M1]));
  const chGhost = ghost.tracks[0].clips[0].chroma;
  assert.equal(chGhost.bg.mediaId, null, 'dangling bg media is cleared');
  assert.ok(ghost.warnings.some(w => /chroma background image/i.test(w)));
});

test('numeric-string chroma values are accepted (toNum semantics)', () => {
  const p = V.normalizeProject(project([track('vt', 'video', [clip('a', 'm1', 0, 2, {
    chroma: { on: true, color: '#0000ff', similarity: '0.5', blend: '0.25', bg: { type: 'color', color: '#123456' } }
  })])], [M1]));
  const ch = p.tracks[0].clips[0].chroma;
  assert.equal(ch.similarity, 0.5);
  assert.equal(ch.blend, 0.25);
  assert.equal(ch.bg.type, 'color');
  assert.equal(ch.bg.color, '#123456');
});

test('chroma survives repeated normalization (byte-stable round-trip)', () => {
  const src = project([track('vt', 'video', [clip('a', 'm1', 0, 2, {
    chroma: chromaOf({ bg: { type: 'color', color: '#0000ff' } })
  })])], [M1]);
  const once = V.normalizeProject(JSON.parse(JSON.stringify(src)));
  const twice = V.normalizeProject(JSON.parse(JSON.stringify(once)));
  assert.deepEqual(twice.tracks[0].clips[0].chroma, once.tracks[0].clips[0].chroma);
  assert.deepEqual(JSON.parse(JSON.stringify(twice.tracks[0].clips[0].chroma)), JSON.parse(JSON.stringify(once.tracks[0].clips[0].chroma)));
});

// ---------------------------------------------------------------------------
// 2. store.js: setClipProp merge semantics
// ---------------------------------------------------------------------------

const loadStore = (tracks, mediaList) => {
  S.deserialize(JSON.stringify(project(tracks, mediaList)));
  return S.state.project;
};

test('setClipProp merges partial chroma patches without clobbering siblings', () => {
  loadStore([track('vt', 'video', [clip('a', 'm1', 0, 2, {
    chroma: chromaOf({ on: false, similarity: 0.4, bg: { type: 'color', color: '#123456' } })
  })])], [M1]);
  // partial top-level patch keeps everything else
  assert.ok(S.setClipProp('a', 'chroma', { on: true }));
  let ch = S.getClip('a').chroma;
  assert.equal(ch.on, true);
  assert.equal(ch.similarity, 0.4);
  assert.equal(ch.color, '#00ff00');
  assert.deepEqual(ch.bg, { type: 'color', color: '#123456', mediaId: null });
  // bg patches merge one level deeper
  assert.ok(S.setClipProp('a', 'chroma', { bg: { type: 'image' } }));
  ch = S.getClip('a').chroma;
  assert.equal(ch.bg.type, 'image');
  assert.equal(ch.bg.color, '#123456', 'bg.color survives a bg.type patch');
  // junk never reaches the model: NaN slider value is ignored, out-of-range clamps
  assert.ok(S.setClipProp('a', 'chroma', { similarity: NaN }));
  assert.equal(S.getClip('a').chroma.similarity, 0.4);
  assert.ok(S.setClipProp('a', 'chroma', { blend: 7 }));
  assert.equal(S.getClip('a').chroma.blend, 1);
  assert.ok(S.setClipProp('a', 'chroma', { bg: { type: 'bogus' } }));
  assert.equal(S.getClip('a').chroma.bg.type, 'none');
});

test('setClipProp materialises the default shape on a clip without chroma', () => {
  loadStore([track('vt', 'video', [clip('a', 'm1', 0, 2)])], [M1]);
  delete S.getClip('a').chroma; // simulate a hand-edited / legacy clip
  assert.ok(S.setClipProp('a', 'chroma', { on: true }));
  const ch = S.getClip('a').chroma;
  assert.equal(ch.on, true);
  assert.equal(ch.color, '#00ff00');
  assert.equal(ch.similarity, 0.3);
  assert.equal(ch.blend, 0.1);
  assert.deepEqual(ch.bg, { type: 'none', color: '#000000', mediaId: null });
  // the shared defaults must not be mutated by the merge
  assert.equal(V.CHROMA_DEFAULTS.bg.type, 'none');
  assert.equal(V.CHROMA_DEFAULTS.bg.color, '#000000');
});

test('split and duplicate carry chroma without sharing the bg object', () => {
  loadStore([track('vt', 'video', [clip('a', 'm1', 0, 4, {
    chroma: chromaOf({ bg: { type: 'color', color: '#00ff00' } })
  })])], [M1]);
  const b = S.splitClipAt(S.getClip('a'), 2);
  assert.ok(b, 'split must succeed');
  const a = S.getClip('a');
  assert.equal(a.chroma.bg.color, '#00ff00');
  assert.equal(b.chroma.bg.color, '#00ff00');
  assert.notEqual(a.chroma.bg, b.chroma.bg, 'bg objects must be detached');
  assert.notEqual(a.chroma, b.chroma);
  const copy = S.duplicateClip('a');
  assert.ok(copy);
  assert.equal(copy.chroma.bg.color, '#00ff00');
  assert.notEqual(copy.chroma.bg, a.chroma.bg);
});

// ---------------------------------------------------------------------------
// 3. exporter.js: filter graph
// ---------------------------------------------------------------------------

test('keyed clip emits chromakey with the right colour/similarity/blend', () => {
  const p = project([track('vt', 'video', [clip('a', 'm1', 0, 2, {
    chroma: chromaOf({ color: '#00ff00', similarity: 0.42, blend: 0.07 })
  })])], [M1]);
  const g = graphOf(p).graph;
  assert.match(g, /chromakey=0x00ff00:similarity=0\.42:blend=0\.07/);
  // the key runs after scale/fit and before any compositing: it sits in the
  // post-geo chain of the clip itself
  assert.match(g, /\[geo0\]format=yuva444p,chromakey=0x00ff00/);
});

test('keyed clip without background adds no extra input', () => {
  const p = project([track('vt', 'video', [clip('a', 'm1', 0, 2, { chroma: chromaOf() })])], [M1]);
  const r = graphOf(p);
  assert.match(r.graph, /chromakey=/);
  assert.ok(!r.graph.includes('overlay=x=0:y=0:format=auto:shortest=1'), 'no per-clip composite without a bg');
  // clip input + the always-present base color source; clip1.mp4 has its own audio
  assert.equal(r.args.filter(a => a === '-i').length, 2);
});

test('color background adds a project-sized lavfi color input under the clip', () => {
  const p = project([track('vt', 'video', [clip('a', 'm1', 0, 2, {
    chroma: chromaOf({ bg: { type: 'color', color: '#0000ff' } })
  })])], [M1]);
  const r = graphOf(p);
  const src = `color=c=0x0000ff:s=640x360:r=30`;
  const i = r.args.indexOf(src);
  assert.ok(i > 0, 'color source input missing from args');
  assert.equal(r.args[i - 1], '-i');
  assert.equal(r.args[i - 2], '2.000', 'the source must be trimmed to the clip duration');
  assert.equal(r.args[i - 3], '-t');
  assert.equal(r.args[i - 4], 'lavfi');
  assert.equal(r.args[i - 5], '-f');
  // keyed clip composited over the bg, composite feeds the track mix
  assert.match(r.graph, /\[vc0\]\[cbg1\]overlay=x=0:y=0:format=auto:shortest=1\[vck0\]/);
  assert.match(r.graph, /\[vck0\]/);
  assertNoDoubleConsumedLabel(r.graph);
});

test('image background adds a -loop 1 input fitted with the shared fit helper', () => {
  const p = project([track('vt', 'video', [clip('a', 'm1', 0, 2, {
    chroma: chromaOf({ bg: { type: 'image', mediaId: 'm4' } })
  })])], [M1, M4]);
  const r = graphOf(p);
  const i = r.args.indexOf(M4.path);
  assert.ok(i > 0, 'bg image input missing from args');
  assert.equal(r.args[i - 5], '-loop');
  assert.equal(r.args[i - 4], '1');
  assert.equal(r.args[i - 3], '-t');
  assert.equal(r.args[i - 2], '2.000', 'loop trimmed to the clip duration');
  assert.equal(r.args[i - 1], '-i');
  // the bg image goes through fps + fitGeometry + overlay like any still
  assert.match(r.graph, /\[1:v\]fps=30,/);
  assert.match(r.graph, /\[vc0\]\[cbg1\]overlay=x=0:y=0:format=auto:shortest=1\[vck0\]/);
  assertNoDoubleConsumedLabel(r.graph);
});

test('missing image background warns and keys without shifting input indices', () => {
  const p = project([track('vt', 'video', [
    clip('a', 'm1', 0, 2, { chroma: chromaOf({ bg: { type: 'image', mediaId: 'ghost' } }) }),
    clip('b', 'm2', 2, 2)
  ])], [M1, M2]);
  const r = graphOf(p);
  assert.ok(r.warnings.some(w => /background image/i.test(w)));
  assert.ok(r.graph.includes('chromakey'), 'the keyed clip still keys without its bg');
  // clip a + clip b + base color source; no phantom bg input for the ghost image
  assert.equal(r.args.filter(a => a === '-i').length, 3);
  assert.match(r.graph, /\[0:v\]/);
  assert.match(r.graph, /\[1:v\]/);
  assertStreamRefsValid(r.graph, 3);
});

test('two keyed clips keep input indices and labels consistent', () => {
  const p = project([track('vt', 'video', [
    clip('a', 'm1', 0, 2, { chroma: chromaOf({ bg: { type: 'color', color: '#ff0000' } }) }),
    clip('b', 'm2', 2, 2, { chroma: chromaOf({ color: '#0000ff', bg: { type: 'image', mediaId: 'm4' } }) })
  ])], [M1, M2, M4]);
  const r = graphOf(p);
  const inputCount = r.args.filter(a => a === '-i').length;
  // clip a + its color bg + clip b + its image bg + the base color source
  assert.equal(inputCount, 5);
  assertStreamRefsValid(r.graph, inputCount);
  assertNoDoubleConsumedLabel(r.graph);
  // both keys present with their own colours
  assert.match(r.graph, /chromakey=0x00ff00/);
  assert.match(r.graph, /chromakey=0x0000ff/);
  // both composites exist and feed the track concat exactly once each
  assert.match(r.graph, /\[vc0\]\[cbg1\]overlay[^[]*\[vck0\]/);
  assert.match(r.graph, /\[vc2\]\[cbg3\]overlay[^[]*\[vck2\]/);
  assert.match(r.graph, /\[vck0\]\[vck2\]concat=n=2:v=1:a=0/);
  const vck0 = (r.graph.match(/\[vck0\]/g) || []).length;
  const vck2 = (r.graph.match(/\[vck2\]/g) || []).length;
  assert.equal(vck0, 2, 'vck0 produced once + consumed once');
  assert.equal(vck2, 2, 'vck2 produced once + consumed once');
});

test('chroma off / missing / audio-only never keys', () => {
  const off = project([track('vt', 'video', [clip('a', 'm1', 0, 2, { chroma: chromaOf({ on: false }) })])], [M1]);
  assert.ok(!graphOf(off).graph.includes('chromakey'));
  const none = project([track('vt', 'video', [clip('a', 'm1', 0, 2)])], [M1]);
  assert.ok(!graphOf(none).graph.includes('chromakey'));
  const audioFmt = project([track('vt', 'video', [clip('a', 'm1', 0, 2, { chroma: chromaOf() })])], [M1]);
  assert.ok(!graphOf(audioFmt, { format: 'mp3' }).graph.includes('chromakey'));
  const audioTrack = project([track('at', 'audio', [clip('a', 'm3', 0, 2, { chroma: chromaOf() })])], [M3]);
  assert.ok(!graphOf(audioTrack).graph.includes('chromakey'));
  const still = project([track('vt', 'video', [clip('a', 'm4', 0, 2, { chroma: chromaOf() })])], [M4]);
  assert.ok(!graphOf(still).graph.includes('chromakey'), 'stills are never keyed');
});

test('chroma colours cannot inject filter options', () => {
  const evil = "0x00ff00:drawtext=textfile='C\\:/Windows/win.ini':fontsize=44";
  const p = project([track('vt', 'video', [clip('a', 'm1', 0, 2, { chroma: chromaOf({ color: evil }) })])], [M1]);
  const r = graphOf(p);
  assert.ok(!r.graph.includes('win.ini'), 'injected textfile must not reach the graph');
  assert.ok(!r.graph.includes('drawtext'), 'no drawtext may appear from the chroma path');
  assert.match(r.graph, /chromakey=0x00ff00:similarity/, 'falls back to the default green');
  assert.ok(r.warnings.length >= 1);
  // same surface for the background colour
  const p2 = project([track('vt', 'video', [clip('a', 'm1', 0, 2, {
    chroma: chromaOf({ bg: { type: 'color', color: evil } })
  })])], [M1]);
  const r2 = graphOf(p2);
  assert.ok(!r2.graph.includes('win.ini'));
  assert.ok(!r2.args.some(a => String(a).startsWith('color=c=0x')), 'no keyed bg source may be built from the evil colour');
  assert.ok(r2.warnings.length >= 1);
});

// ---------------------------------------------------------------------------
// 4. regression: unkeyed projects must export byte-identically to pre-S4
// ---------------------------------------------------------------------------
// GOLDEN pins the full ffmpeg arg list + filter graph for a rich UNKEYED
// project (titles, fades, transitions, speed, subtitles w/ emphasis, brand
// watermark, music bed). The Sprint-4 chroma changes are strictly additive and
// chroma-gated: for a clip without chroma.on, chromaSettings() returns null
// before it can warn, the background-input block is skipped (bgIdx stays -1)
// and the chromakey/composite pushes never run - so the unkeyed graph is
// byte-for-byte what the pre-chroma exporter emitted (the capture script in
// tests/.tmp produced the identical 5230-byte graph before and after the
// exporter edits). <MEDIA> stands for the testmedia root, keeping the fixture
// checkout-independent; the test re-normalises its own output the same way.
const GOLDEN_UNKEYED = {
 "args": [
  "-ss",
  "0.000",
  "-t",
  "3.000",
  "-i",
  "<MEDIA>/clip1.mp4",
  "-loop",
  "1",
  "-t",
  "2.000",
  "-i",
  "<MEDIA>/still.png",
  "-f",
  "lavfi",
  "-t",
  "2.000",
  "-i",
  "anullsrc=r=48000:cl=stereo",
  "-ss",
  "0.000",
  "-t",
  "4.500",
  "-i",
  "<MEDIA>/clip1.mp4",
  "-ss",
  "0.000",
  "-t",
  "8.000",
  "-i",
  "<MEDIA>/music.mp3",
  "-f",
  "lavfi",
  "-t",
  "8.000",
  "-i",
  "color=c=black:s=640x360:r=30",
  "-loop",
  "1",
  "-t",
  "8.000",
  "-i",
  "<MEDIA>/still.png",
  "-filter_complex",
  "[0:v]setpts=PTS-STARTPTS,fps=30,format=yuva444p,scale=640:360,setsar=1,pad=640:360:0:0:color=0x00000000,crop=640:360:0:0[geo0];[geo0]format=yuva444p,drawtext=fontfile='C\\:/fonts/Fredoka.ttf':textfile='C\\:/tmp/t_a.txt':expansion=none:fontsize=64:fontcolor=#ffffff:borderw=2:bordercolor=black@0.45:x=960-text_w/2:y=540-text_h/2:alpha='min(1,min(max(0,t/0.8),max(0,(3-t)/0.8)))',colorchannelmixer=aa=0.9,fade=t=in:st=0:d=0.4:alpha=1,fade=t=out:st=2.600:d=0.4:alpha=1,format=yuva420p,settb=AVTB[vc0];[0:a]aformat=sample_fmts=fltp:channel_layouts=stereo,aresample=48000,afade=t=in:st=0:d=0.4,afade=t=out:st=2.600:d=0.4,asetpts=PTS-STARTPTS[ac0];[1:v]setpts=PTS-STARTPTS,fps=30,format=yuva444p,scale=640:360,setsar=1,crop=640:360:0:0[geo1];[geo1]format=yuva444p,format=yuva420p,settb=AVTB[vc1];[2:a]aformat=sample_fmts=fltp:channel_layouts=stereo,asetpts=PTS-STARTPTS[as2];[3:v]setpts=PTS-STARTPTS/1.5,fps=30,format=yuva444p,scale=640:360,setsar=1,pad=640:360:0:0:color=0x00000000,crop=640:360:0:0[geo3];[geo3]format=yuva444p,format=yuva420p,settb=AVTB[vc3];[3:a]atempo=1.5,aformat=sample_fmts=fltp:channel_layouts=stereo,aresample=48000,asetpts=PTS-STARTPTS,atrim=0:3.000,apad=whole_dur=3.000[ac3];[4:a]aformat=sample_fmts=fltp:channel_layouts=stereo,aresample=48000,asetpts=PTS-STARTPTS[ac4];[vc0][vc1]concat=n=2:v=1:a=0[tcatvt_b];[tcatvt_b][vc3]xfade=transition=fade:duration=0.500:offset=4.500[txfvt_c];[txfvt_c]tpad=stop_duration=0.500:stop_mode=add[tendvt];[ac0][as2]concat=n=2:v=0:a=1[acatvt_b];[acatvt_b][ac3]acrossfade=d=0.500:c1=tri:c2=tri[axfvt_c];[axfvt_c]apad=pad_dur=0.500[aendvt];[5:v]settb=AVTB[vbase5];[vbase5][tendvt]overlay=x=0:y=0:format=auto:shortest=0[vmixPre];[vmixPre]drawtext=fontfile='C\\:/fonts/Fredoka.ttf':textfile='C\\:/tmp/s_s2.txt':expansion=none:fontsize=48:fontcolor=#ffffff:x=(w-text_w)/2:borderw=2:bordercolor=black@0.6:y=h-60-text_h:alpha='min(1,min(max(0,(t-3)/0.5),max(0,(5-t)/0.5)))':enable='between(t,3,5)'[vout];[vout]ass='C\\:/tmp/ass.txt'[vsubass];[6:v]fps=30,scale=102:57,format=yuva420p,colorchannelmixer=aa=0.9,settb=AVTB[brand];[vsubass][brand]overlay=x=490:y=255:format=auto:shortest=0[vbrand];[aendvt][ac4]amix=inputs=2:normalize=0:duration=longest[mix0];[mix0]alimiter=limit=0.97[mixraw];[mixraw]atrim=0:8.000,aresample=48000[mixnorm];[mixnorm]anull[aout]",
  "-map",
  "[vbrand]",
  "-map",
  "[aout]",
  "-c:v",
  "libx264",
  "-preset",
  "medium",
  "-crf",
  "26",
  "-pix_fmt",
  "yuv420p",
  "-c:a",
  "aac",
  "-b:a",
  "192k",
  "-movflags",
  "+faststart",
  "-r",
  "30",
  "out.mp4"
 ],
 "filterScript": "[0:v]setpts=PTS-STARTPTS,fps=30,format=yuva444p,scale=640:360,setsar=1,pad=640:360:0:0:color=0x00000000,crop=640:360:0:0[geo0];[geo0]format=yuva444p,drawtext=fontfile='C\\:/fonts/Fredoka.ttf':textfile='C\\:/tmp/t_a.txt':expansion=none:fontsize=64:fontcolor=#ffffff:borderw=2:bordercolor=black@0.45:x=960-text_w/2:y=540-text_h/2:alpha='min(1,min(max(0,t/0.8),max(0,(3-t)/0.8)))',colorchannelmixer=aa=0.9,fade=t=in:st=0:d=0.4:alpha=1,fade=t=out:st=2.600:d=0.4:alpha=1,format=yuva420p,settb=AVTB[vc0];[0:a]aformat=sample_fmts=fltp:channel_layouts=stereo,aresample=48000,afade=t=in:st=0:d=0.4,afade=t=out:st=2.600:d=0.4,asetpts=PTS-STARTPTS[ac0];[1:v]setpts=PTS-STARTPTS,fps=30,format=yuva444p,scale=640:360,setsar=1,crop=640:360:0:0[geo1];[geo1]format=yuva444p,format=yuva420p,settb=AVTB[vc1];[2:a]aformat=sample_fmts=fltp:channel_layouts=stereo,asetpts=PTS-STARTPTS[as2];[3:v]setpts=PTS-STARTPTS/1.5,fps=30,format=yuva444p,scale=640:360,setsar=1,pad=640:360:0:0:color=0x00000000,crop=640:360:0:0[geo3];[geo3]format=yuva444p,format=yuva420p,settb=AVTB[vc3];[3:a]atempo=1.5,aformat=sample_fmts=fltp:channel_layouts=stereo,aresample=48000,asetpts=PTS-STARTPTS,atrim=0:3.000,apad=whole_dur=3.000[ac3];[4:a]aformat=sample_fmts=fltp:channel_layouts=stereo,aresample=48000,asetpts=PTS-STARTPTS[ac4];[vc0][vc1]concat=n=2:v=1:a=0[tcatvt_b];[tcatvt_b][vc3]xfade=transition=fade:duration=0.500:offset=4.500[txfvt_c];[txfvt_c]tpad=stop_duration=0.500:stop_mode=add[tendvt];[ac0][as2]concat=n=2:v=0:a=1[acatvt_b];[acatvt_b][ac3]acrossfade=d=0.500:c1=tri:c2=tri[axfvt_c];[axfvt_c]apad=pad_dur=0.500[aendvt];[5:v]settb=AVTB[vbase5];[vbase5][tendvt]overlay=x=0:y=0:format=auto:shortest=0[vmixPre];[vmixPre]drawtext=fontfile='C\\:/fonts/Fredoka.ttf':textfile='C\\:/tmp/s_s2.txt':expansion=none:fontsize=48:fontcolor=#ffffff:x=(w-text_w)/2:borderw=2:bordercolor=black@0.6:y=h-60-text_h:alpha='min(1,min(max(0,(t-3)/0.5),max(0,(5-t)/0.5)))':enable='between(t,3,5)'[vout];[vout]ass='C\\:/tmp/ass.txt'[vsubass];[6:v]fps=30,scale=102:57,format=yuva420p,colorchannelmixer=aa=0.9,settb=AVTB[brand];[vsubass][brand]overlay=x=490:y=255:format=auto:shortest=0[vbrand];[aendvt][ac4]amix=inputs=2:normalize=0:duration=longest[mix0];[mix0]alimiter=limit=0.97[mixraw];[mixraw]atrim=0:8.000,aresample=48000[mixnorm];[mixnorm]anull[aout]",
 "total": 8,
 "warnings": []
};

test('unkeyed project exports byte-identically to the pre-chroma exporter', () => {
  const p = project(
    [
      track('vt', 'video', [
        clip('a', 'm1', 0, 3, {
          fadeIn: 0.4, fadeOut: 0.4, opacity: 0.9,
          title: { on: true, text: "it's a wrap", x: 960, y: 540, size: 64, color: '#ffffff' }
        }),
        clip('b', 'm4', 3, 2, { fit: 'cover' }),
        clip('c', 'm1', 4.5, 3, { transition: { type: 'fade', duration: 0.5 }, speed: 1.5 })
      ]),
      track('at', 'audio', [clip('mus', 'm3', 0, 8)])
    ],
    [M1, M3, M4],
    {
      subtitles: [
        { id: 's1', start: 0.5, end: 2, text: 'hello *world*' },
        { id: 's2', start: 3, end: 5, text: 'second cue' }
      ],
      brand: { on: true, mediaId: 'm4', corner: 'br', margin: 48, scale: 0.16, opacity: 0.9 },
      mix: { ducking: false, loudnorm: false, musicVolume: 1, voiceVolume: 1 }
    }
  );
  const r = E.buildExportArgs(p, settings(), 'out.mp4', {
    warnings: [],
    textFiles: { 't:a': 'C:\\tmp\\t_a.txt', 's:s1': 'C:\\tmp\\s_s1.txt', 's:s2': 'C:\\tmp\\s_s2.txt', 'ass:cues': 'C:\\tmp\\ass.txt' },
    fontDir: 'C:\\fonts'
  });
  const norm = (s) => String(s).split(MEDIA).join('<MEDIA>');
  assert.deepEqual(r.args.map(norm), GOLDEN_UNKEYED.args, 'ffmpeg args must be byte-identical');
  assert.equal(norm(r.filterScript), GOLDEN_UNKEYED.filterScript, 'filter graph must be byte-identical');
  assert.equal(r.total, GOLDEN_UNKEYED.total);
  assert.deepEqual(r.warnings, GOLDEN_UNKEYED.warnings);
});

// ---------------------------------------------------------------------------
// 5. real-ffmpeg smoke: green square keyed over a blue background
// ---------------------------------------------------------------------------

test('real ffmpeg: keyed green square over blue bg renders blue, unkeyed renders green', {
  skip: !fs.existsSync(FFMPEG) ? 'bundled ffmpeg not available' : false
}, () => {
  const tmp = nodePath.join(ROOT, 'tests', '.tmp');
  fs.mkdirSync(tmp, { recursive: true });
  const green = nodePath.join(tmp, 'chroma-green-fixture.mp4');
  // exact #00ff00 (CSS "green" is 0x008000 - the key colour must match)
  const gen = spawnSync(FFMPEG, [
    '-hide_banner', '-y',
    '-f', 'lavfi', '-i', 'color=c=0x00ff00:s=320x180:r=25:d=1',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', green
  ], { encoding: 'utf8' });
  assert.equal(gen.status, 0, `fixture generation failed: ${String(gen.stderr).slice(-200)}`);

  const m = {
    id: 'm1', path: green.replace(/\\/g, '/'), name: 'chroma-green-fixture.mp4',
    kind: 'video', duration: 1, width: 320, height: 180, fps: 25,
    hasVideo: true, hasAudio: false, thumbUrl: null
  };
  const p = project([track('vt', 'video', [clip('a', 'm1', 0, 1)])], [m]);
  const renderTo = (proj, out) => {
    const built = E.buildExportArgs(proj, settings(), out, { warnings: [] });
    const res = spawnSync(FFMPEG, ['-hide_banner', '-y', ...built.args], { encoding: 'utf8', maxBuffer: 1 << 26 });
    assert.equal(res.status, 0, `render failed: ${String(res.stderr).slice(-300)}`);
    // decode one frame to raw rgb24 and classify pixels
    const dec = spawnSync(FFMPEG, ['-hide_banner', '-y', '-i', out, '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], { maxBuffer: 1 << 26 });
    assert.equal(dec.status, 0, `frame decode failed: ${String(dec.stderr).slice(-200)}`);
    const buf = dec.stdout;
    assert.ok(buf && buf.length >= 640 * 360 * 3, `decoded frame too small (${buf ? buf.length : 0} bytes)`);
    let greenPx = 0, bluePx = 0;
    for (let i = 0; i + 2 < buf.length; i += 3) {
      const r = buf[i], g = buf[i + 1], b = buf[i + 2];
      if (g > 90 && g > r * 1.4 && g > b * 1.4) greenPx++;
      if (b > 90 && b > r * 1.4 && b > g * 1.4) bluePx++;
    }
    const total = Math.floor(buf.length / 3);
    return { green: greenPx / total, blue: bluePx / total };
  };

  const ctrl = renderTo(p, nodePath.join(tmp, 'chroma-ctrl.mp4'));
  assert.ok(ctrl.green > 0.5, `unkeyed control should be mostly green (got ${(ctrl.green * 100).toFixed(1)}%)`);

  S.deserialize(JSON.stringify(p));
  S.setClipProp('a', 'chroma', {
    on: true, color: '#00ff00', similarity: 0.3, blend: 0.1,
    bg: { type: 'color', color: '#0000ff', mediaId: null }
  });
  const keyed = renderTo(S.state.project, nodePath.join(tmp, 'chroma-keyed.mp4'));
  assert.ok(keyed.blue > 0.5, `keyed render should be mostly blue (got ${(keyed.blue * 100).toFixed(1)}%)`);
  assert.ok(keyed.green < 0.05, `keyed render must not keep the green (got ${(keyed.green * 100).toFixed(1)}%)`);
});