// tests/footageSearch.test.mjs - Sprint 37A: the Spoken-Word Footage Search
// engine (research signal N22: Resolve IntelliSearch / Reelback / ClipCatalog),
// hermetic. Pure module only (footageSearch + its wordtiming/util/mediaorg
// deps): synthetic PCM is generated inline, no media files, no store, no DOM.
// Covers index building (timed/estimated/orphan/none), the envelope-estimation
// PCM path, query ranking (whole-word > substring, earlier-match tiebreak),
// multi-term AND + split-term guidance, zh substring matching, diacritic/case
// tolerance, the ~12-word *context* snippet, junk tolerance (never throws),
// determinism + purity, and the b-roll tag/keyword suggestions.
import test from 'node:test';
import assert from 'node:assert/strict';
import { core, media, clip, track, project } from './helpers.mjs';

const fsx = await core('footageSearch');

// ---------- synthetic PCM (the wordtiming.test.mjs pattern) ----------
const SR = 48000;
function synth(seconds, bursts, freq = 440) {
  const n = Math.round(seconds * SR);
  const data = new Float32Array(n);
  for (const b of bursts) {
    const amp = b[2] == null ? 0.9 : b[2];
    const from = Math.max(0, Math.round(b[0] * SR));
    const to = Math.min(n, Math.round(b[1] * SR));
    for (let i = from; i < to; i++) data[i] = amp * Math.sin((2 * Math.PI * freq * i) / SR);
  }
  return data;
}

// ---------- the standard fixture project ----------
//  c1 (m1 video) [0,4):  cue_1 [0,2] TIMED 'hello bright world'
//                        cue_2 [2,4] estimated 'second cue here'
//  c2 (m2 video) [4,8):  cue_3 [4,6] estimated 'beach sunset vibes'
//                        cue_4 [6,8] estimated zh '我们去了海边拍摄日落'
//  cue_5 [20,22] ORPHAN (outside every clip)
//  m3 (audio, no cues) -> NO index entry (unindexed media)
const makeProject = () => project(
  [track('v1', 'video', [clip('c1', 'm1', 0, 4), clip('c2', 'm2', 4, 4)]), track('a1', 'audio', [])],
  [
    media('m1', 'interview.mp4', 'video', 10, { tags: ['interview', 'talking'], keywords: ['a-roll'] }),
    media('m2', 'beach.mp4', 'video', 10, { tags: ['beach'], keywords: ['sunset'] }),
    media('m3', 'music.mp3', 'audio', 30, { tags: ['music'], keywords: ['bgm'] })
  ],
  {
    subtitles: [
      {
        id: 'cue_1', start: 0, end: 2, text: 'hello bright world',
        words: [
          { word: 'hello', start: 0, end: 0.5 },
          { word: 'bright', start: 0.6, end: 1.1 },
          { word: 'world', start: 1.2, end: 1.9 }
        ]
      },
      { id: 'cue_2', start: 2, end: 4, text: 'second cue here' },
      { id: 'cue_3', start: 4, end: 6, text: 'beach sunset vibes' },
      { id: 'cue_4', start: 6, end: 8, text: '我们去了海边拍摄日落' },
      { id: 'cue_5', start: 20, end: 22, text: 'orphan cue here' }
    ]
  }
);

const mapToObj = (idx) => Object.fromEntries(idx.byMedia);

// ---------- 1. index building ----------
test('buildSearchIndex: timed cues verbatim, estimated cues evenly distributed, media without cues absent', () => {
  const proj = makeProject();
  const idx = fsx.buildSearchIndex(proj);
  assert.ok(idx.byMedia instanceof Map);
  assert.deepEqual([...idx.byMedia.keys()], ['m1', 'm2']); // m3 has no cues -> no entry

  const m1 = idx.byMedia.get('m1');
  // mixed media: cue_1 timed + cue_2 estimated -> BOTH flags true
  assert.equal(m1.timed, true);
  assert.equal(m1.estimated, true);
  // timed words verbatim, r3, global i + cueIndex
  assert.deepEqual(m1.words.slice(0, 3), [
    { i: 0, word: 'hello', start: 0, end: 0.5, cueIndex: 0 },
    { i: 1, word: 'bright', start: 0.6, end: 1.1, cueIndex: 0 },
    { i: 2, word: 'world', start: 1.2, end: 1.9, cueIndex: 0 }
  ]);
  // estimated words: tokenizeCue + even distribution across [2,4] (3 words)
  assert.equal(m1.words.length, 6);
  assert.deepEqual(m1.words.slice(3), [
    { i: 3, word: 'second', start: 2, end: 2.667, cueIndex: 1 },
    { i: 4, word: 'cue', start: 2.667, end: 3.333, cueIndex: 1 },
    { i: 5, word: 'here', start: 3.333, end: 4, cueIndex: 1 }
  ]);

  const m2 = idx.byMedia.get('m2');
  // estimated-only media: cue_3 (3 words) + cue_4 (ONE CJK atom, no spaces)
  assert.equal(m2.timed, false);
  assert.equal(m2.estimated, true);
  assert.equal(m2.words.length, 4);
  assert.equal(m2.words[0].i, 6); // global word index continues across media
  assert.deepEqual(m2.words[3], { i: 9, word: '我们去了海边拍摄日落', start: 6, end: 8, cueIndex: 3 });

  // the orphan cue (midpoint outside every clip) is warned, not indexed
  assert.ok(idx.warnings.some(w => /1 cue falls outside every clip/.test(w)), JSON.stringify(idx.warnings));
  const allWords = [...idx.byMedia.values()].flatMap(e => e.words);
  assert.ok(!allWords.some(w => w.word === 'orphan'));
});

test('buildSearchIndex: purity (project never mutated) + determinism (same bytes twice)', () => {
  const proj = makeProject();
  const before = JSON.stringify(proj);
  const a = fsx.buildSearchIndex(proj);
  const b = fsx.buildSearchIndex(proj);
  assert.equal(JSON.stringify(proj), before, 'buildSearchIndex must not mutate the project');
  assert.deepEqual(mapToObj(a), mapToObj(b));
  assert.deepEqual(a.warnings, b.warnings);
});

test('buildSearchIndex: junk projects degrade with warnings, never throw', () => {
  for (const junk of [null, undefined, 42, 'nope', [], {}]) {
    const idx = fsx.buildSearchIndex(junk);
    assert.ok(idx.byMedia instanceof Map);
    assert.equal(idx.byMedia.size, 0);
    assert.ok(Array.isArray(idx.warnings));
  }
  // no subtitles key at all -> warned empty index
  const idx = fsx.buildSearchIndex({ media: [] });
  assert.equal(idx.byMedia.size, 0);
  assert.ok(idx.warnings.some(w => /no subtitles array/.test(w)), JSON.stringify(idx.warnings));
  // an empty (but well-formed) project indexes nothing without warnings about media
  const idx2 = fsx.buildSearchIndex(project([], []));
  assert.equal(idx2.byMedia.size, 0);
});

// ---------- 2. envelope estimation via opts.samplesByMedia ----------
test('buildSearchIndex: samplesByMedia runs the envelope estimator (words land in the tone bursts)', () => {
  const proj = makeProject();
  // m2's clip c2 sits at timeline [4,8) with inPoint 0 speed 1 -> the cue
  // windows map 1:1 onto source seconds; four 0.6s bursts, 0.4s pauses.
  const samples = synth(4, [[0.2, 0.8], [1.2, 1.8], [2.2, 2.8], [3.2, 3.8]]);
  const idx = fsx.buildSearchIndex(proj, { samplesByMedia: { m2: { samples, sampleRate: SR } } });
  const m2 = idx.byMedia.get('m2');
  const cue3 = m2.words.filter(w => w.cueIndex === 2); // 'beach sunset vibes', window [4,6]
  assert.equal(cue3.length, 3);
  const tol = 0.12; // envelope frame/hop quantization at 48 kHz
  // first word starts at the first burst (4.2s timeline), NOT at even-distribution 4.0
  assert.ok(Math.abs(cue3[0].start - 4.2) <= tol, `word 1 start ${cue3[0].start}`);
  // the pause between bursts 1-2 is respected (no word spans it)
  assert.ok(cue3[1].start - cue3[0].end >= 0.3, `pause respected: ${JSON.stringify(cue3)}`);
  // the last word ends at the cue end (the estimator's anchor rule)
  assert.equal(cue3[2].end, 6);
  for (const w of cue3) assert.ok(w.start >= 4 && w.end <= 6, 'inside the cue window');
  // m1 got no PCM -> stays even-distributed (proves the provider is per-media)
  const m1cue2 = idx.byMedia.get('m1').words.filter(w => w.cueIndex === 1);
  assert.equal(m1cue2[0].start, 2);
});

test('buildSearchIndex: junk/short samplesByMedia entries fall back to even distribution with warnings', () => {
  const proj = makeProject();
  // unusable entry (junk samples) -> warning + even distribution
  const idx1 = fsx.buildSearchIndex(proj, { samplesByMedia: { m2: { samples: 'nope', sampleRate: SR } } });
  assert.ok(idx1.warnings.some(w => /unusable/.test(w)), JSON.stringify(idx1.warnings));
  assert.equal(idx1.byMedia.get('m2').words[0].start, 4); // even distribution start
  // PCM too short to cover the cue window -> warning + even distribution
  const shortSamples = synth(1, [[0.1, 0.5]]);
  const idx2 = fsx.buildSearchIndex(proj, { samplesByMedia: { m2: { samples: shortSamples, sampleRate: SR } } });
  assert.ok(idx2.warnings.some(w => /does not cover/.test(w)), JSON.stringify(idx2.warnings));
  // a Map provider works exactly like the object form
  const idx3 = fsx.buildSearchIndex(proj, { samplesByMedia: new Map([['m2', { samples: synth(4, [[0.2, 0.8], [1.2, 1.8], [2.2, 2.8], [3.2, 3.8]]), sampleRate: SR }]]) });
  const idxObj = fsx.buildSearchIndex(proj, { samplesByMedia: { m2: { samples: synth(4, [[0.2, 0.8], [1.2, 1.8], [2.2, 2.8], [3.2, 3.8]]), sampleRate: SR } } });
  assert.deepEqual(mapToObj(idx3), mapToObj(idxObj));
  // junk provider itself -> warning, everything even
  const idx4 = fsx.buildSearchIndex(proj, { samplesByMedia: 'nope' });
  assert.ok(idx4.warnings.some(w => /samplesByMedia/.test(w)), JSON.stringify(idx4.warnings));
});

// ---------- 3. querySearch: hit shape + ranking ----------
test('querySearch: a whole-word hit carries the full documented shape', () => {
  const proj = makeProject();
  const idx = fsx.buildSearchIndex(proj);
  const r = fsx.querySearch(idx, proj, 'bright');
  assert.deepEqual(r.warnings, []);
  assert.equal(r.hits.length, 1);
  const hit = r.hits[0];
  assert.deepEqual(Object.keys(hit).sort(), ['clipId', 'context', 'mediaId', 'score', 'text', 'time']);
  assert.equal(hit.mediaId, 'm1');
  assert.equal(hit.clipId, 'c1'); // the clip containing the anchor word's midpoint
  assert.equal(hit.time, 0.6);    // the anchor word's start (timeline seconds)
  assert.equal(hit.text, 'hello bright world');
  assert.equal(hit.context, 'hello *bright* world');
  assert.equal(hit.score, 2);     // one whole-word term
});

test('querySearch: whole-word outranks substring; wholeWord restricts to whole-word only', () => {
  const proj = makeProject();
  const idx = fsx.buildSearchIndex(proj);
  // 'brigh' matches 'bright' by SUBSTRING only -> score 1
  const sub = fsx.querySearch(idx, proj, 'brigh');
  assert.equal(sub.hits.length, 1);
  assert.equal(sub.hits[0].score, 1);
  // wholeWord:true -> the substring match is not a hit at all
  const ww = fsx.querySearch(idx, proj, 'brigh', { wholeWord: true });
  assert.equal(ww.hits.length, 0);
  // 'bright' whole-word still hits under wholeWord:true (score 2)
  const ww2 = fsx.querySearch(idx, proj, 'bright', { wholeWord: true });
  assert.equal(ww2.hits.length, 1);
  assert.equal(ww2.hits[0].score, 2);
});

test('querySearch: ranking - whole-word hit above substring hit at equal term count', () => {
  // two media, same query: ma carries the whole word 'bright', mb only 'brightest'
  const proj = project(
    [track('v1', 'video', [clip('ca', 'ma', 0, 4), clip('cb', 'mb', 4, 8)])],
    [media('ma', 'a.mp4', 'video', 10), media('mb', 'b.mp4', 'video', 10)],
    {
      subtitles: [
        { id: 'ca', start: 0, end: 2, text: 'bright day', words: [{ word: 'bright', start: 0, end: 1 }, { word: 'day', start: 1, end: 2 }] },
        { id: 'cb', start: 4, end: 6, text: 'brightest day', words: [{ word: 'brightest', start: 4, end: 5 }, { word: 'day', start: 5, end: 6 }] }
      ]
    }
  );
  const idx = fsx.buildSearchIndex(proj);
  const r = fsx.querySearch(idx, proj, 'bright');
  assert.equal(r.hits.length, 2);
  assert.equal(r.hits[0].mediaId, 'ma'); // whole-word (score 2) first
  assert.equal(r.hits[0].score, 2);
  assert.equal(r.hits[1].mediaId, 'mb'); // substring (score 1) second
  assert.equal(r.hits[1].score, 1);
});

test('querySearch: score ties break to the earlier match, then deterministically', () => {
  const proj = project(
    [track('v1', 'video', [clip('c1', 'm1', 0, 10)])],
    [media('m1', 'a.mp4', 'video', 20)],
    {
      subtitles: [
        { id: 'later', start: 6, end: 8, text: 'sunset glow', words: [{ word: 'sunset', start: 6, end: 7 }, { word: 'glow', start: 7, end: 8 }] },
        { id: 'earlier', start: 1, end: 3, text: 'sunset rise', words: [{ word: 'sunset', start: 1, end: 2 }, { word: 'rise', start: 2, end: 3 }] }
      ]
    }
  );
  const idx = fsx.buildSearchIndex(proj);
  const r = fsx.querySearch(idx, proj, 'sunset');
  assert.equal(r.hits.length, 2);
  assert.equal(r.hits[0].time, 1); // equal scores (2) -> earlier anchor first
  assert.equal(r.hits[1].time, 6);
  // determinism: identical results across runs
  assert.deepEqual(r, fsx.querySearch(idx, proj, 'sunset'));
});

// ---------- 4. multi-term AND ----------
test('querySearch: multi-term AND requires every term within one cue; score sums', () => {
  const proj = makeProject();
  const idx = fsx.buildSearchIndex(proj);
  // both terms in cue_1 -> one hit, score 2+2
  const both = fsx.querySearch(idx, proj, 'hello world');
  assert.equal(both.hits.length, 1);
  assert.equal(both.hits[0].score, 4);
  // terms split across cues -> no hits + the split guidance warning
  const split = fsx.querySearch(idx, proj, 'hello second');
  assert.equal(split.hits.length, 0);
  assert.ok(split.warnings.some(w => /no single cue contains all/.test(w)), JSON.stringify(split.warnings));
  // a term missing everywhere -> its own warning
  const missing = fsx.querySearch(idx, proj, 'hello moon');
  assert.equal(missing.hits.length, 0);
  assert.ok(missing.warnings.some(w => /no indexed word matches "moon"/.test(w)), JSON.stringify(missing.warnings));
  // AND over estimated words too (cue_2: 'second cue here')
  const est = fsx.querySearch(idx, proj, 'second here');
  assert.equal(est.hits.length, 1);
  assert.equal(est.hits[0].score, 4);
  assert.equal(est.hits[0].time, 2);
  // duplicate terms dedupe (the score does not double)
  const dup = fsx.querySearch(idx, proj, 'hello hello');
  assert.equal(dup.hits.length, 1);
  assert.equal(dup.hits[0].score, 2);
});

test('querySearch: more than MAX_QUERY_TERMS terms truncate with a warning', () => {
  const proj = makeProject();
  const idx = fsx.buildSearchIndex(proj);
  const many = ['hello', 'bright', 'world', 'second', 'cue', 'here', 'beach', 'sunset', 'vibes', 'moon'];
  const r = fsx.querySearch(idx, proj, many.join(' '));
  assert.ok(r.warnings.some(w => /more than 8 terms/.test(w)), JSON.stringify(r.warnings));
  // the first 8 terms still AND-match cue_1 (hello bright world) + fail on the rest
  assert.equal(r.hits.length, 0); // 'second cue here' misses 'vibes' etc; cue_1 misses 'second'
});

// ---------- 5. zh substring matching ----------
test('querySearch: CJK matches by substring inside the word atom (no spaces)', () => {
  const proj = makeProject();
  const idx = fsx.buildSearchIndex(proj);
  // the cue is ONE atom '我们去了海边拍摄日落'; '海边' matches inside it
  const r = fsx.querySearch(idx, proj, '海边');
  assert.equal(r.hits.length, 1);
  assert.equal(r.hits[0].mediaId, 'm2');
  assert.equal(r.hits[0].text, '我们去了海边拍摄日落');
  assert.equal(r.hits[0].context, '*我们去了海边拍摄日落*'); // the whole atom is marked
  assert.equal(r.hits[0].score, 1); // substring (whole equality would need atom === term)
  // wholeWord:true -> substring is not enough (the atom is the whole clause)
  const ww = fsx.querySearch(idx, proj, '海边', { wholeWord: true });
  assert.equal(ww.hits.length, 0);
});

// ---------- 6. diacritic + case tolerance ----------
test('querySearch: diacritics fold by default; caseSensitive flips case only', () => {
  const proj = project(
    [track('v1', 'video', [clip('c1', 'm1', 0, 6)])],
    [media('m1', 'a.mp4', 'video', 10)],
    {
      subtitles: [
        { id: 'cafe', start: 0, end: 2, text: 'café culture', words: [{ word: 'café', start: 0, end: 1 }, { word: 'culture', start: 1, end: 2 }] },
        { id: 'resume', start: 2, end: 4, text: 'my résumé now', words: [{ word: 'my', start: 2, end: 2.5 }, { word: 'résumé', start: 2.5, end: 3.5 }, { word: 'now', start: 3.5, end: 4 }] }
      ]
    }
  );
  const idx = fsx.buildSearchIndex(proj);
  // default: case- AND diacritic-insensitive
  assert.equal(fsx.querySearch(idx, proj, 'CAFE').hits.length, 1);
  assert.equal(fsx.querySearch(idx, proj, 'cafe').hits.length, 1);
  assert.equal(fsx.querySearch(idx, proj, 'resume').hits.length, 1);
  // caseSensitive: case matters, diacritics STILL fold
  const cs1 = fsx.querySearch(idx, proj, 'CAFE', { caseSensitive: true });
  assert.equal(cs1.hits.length, 0);
  const cs2 = fsx.querySearch(idx, proj, 'café', { caseSensitive: true });
  assert.equal(cs2.hits.length, 1);
  const cs3 = fsx.querySearch(idx, proj, 'cafe', { caseSensitive: true });
  assert.equal(cs3.hits.length, 1); // diacritic folding survives case sensitivity
});

// ---------- 7. context snippet ----------
test('querySearch: the context is a ~12-word window around the anchor with *term* markers', () => {
  const longText = Array.from({ length: 20 }, (_, i) => `w${i + 1}`).join(' ');
  const text = longText.replace('w16', 'target'); // 'target' at 0-based index 15
  const proj = project(
    [track('v1', 'video', [clip('c1', 'm1', 0, 30)])],
    [media('m1', 'a.mp4', 'video', 40)],
    { subtitles: [{ id: 'long', start: 0, end: 30, text }] } // estimated: 20 even words
  );
  const idx = fsx.buildSearchIndex(proj);
  const r = fsx.querySearch(idx, proj, 'target');
  assert.equal(r.hits.length, 1);
  const words = r.hits[0].context.split(' ');
  assert.ok(words.length <= 12, `context must stay ~12 words, got ${words.length}`);
  assert.ok(r.hits[0].context.includes('*target*'), 'the matched word is marked');
  // the window slides to keep the anchor visible (words 9..20 of 20)
  assert.ok(words.includes('w10'), JSON.stringify(words));
  assert.ok(words.includes('w20'), JSON.stringify(words));
});

// ---------- 8. junk tolerance (never throws) ----------
test('querySearch: junk queries return hits+warnings instead of throwing', () => {
  const proj = makeProject();
  const idx = fsx.buildSearchIndex(proj);
  const junkQueries = [null, undefined, '', '   ', '\t\n', '***', 42, {}, [], true, '👋🏻', 'café'.repeat(0)];
  for (const q of junkQueries) {
    let r;
    assert.doesNotThrow(() => { r = fsx.querySearch(idx, proj, q); }, `query ${String(q)} threw`);
    assert.ok(Array.isArray(r.hits) && r.hits.length === 0, `query ${String(q)} must yield no hits`);
    assert.ok(Array.isArray(r.warnings));
  }
});

test('querySearch: junk indexes and junk projects degrade safely', () => {
  const proj = makeProject();
  const good = fsx.buildSearchIndex(proj);
  for (const junk of [null, undefined, 42, {}, { byMedia: 'x' }, { byMedia: new Map([['m1', null]]) }]) {
    let r;
    assert.doesNotThrow(() => { r = fsx.querySearch(junk, proj, 'bright'); }, `index ${String(junk)} threw`);
    assert.ok(Array.isArray(r.hits));
    assert.ok(Array.isArray(r.warnings) && r.warnings.length > 0);
  }
  // junk project: the hit survives with clipId null + text from the words
  const r = fsx.querySearch(good, null, 'bright');
  assert.equal(r.hits.length, 1);
  assert.equal(r.hits[0].clipId, null);
  assert.equal(r.hits[0].text, 'hello bright world'); // fallback: joined words
  const r2 = fsx.querySearch(good, {}, 'bright');
  assert.equal(r2.hits.length, 1);
});

test('querySearch: maxResults junk falls back to 50; huge values cap at 500 with a warning', () => {
  const proj = makeProject();
  const idx = fsx.buildSearchIndex(proj);
  for (const bad of ['abc', 0, -3, 1.5, null, true]) {
    const r = fsx.querySearch(idx, proj, 'e', { maxResults: bad });
    assert.ok(Array.isArray(r.hits));
    assert.ok(r.warnings.some(w => /maxResults/.test(w)), `maxResults ${String(bad)} must warn: ${JSON.stringify(r.warnings)}`);
  }
  const capped = fsx.querySearch(idx, proj, 'e', { maxResults: 1000 });
  assert.ok(capped.warnings.some(w => /capped at 500/.test(w)), JSON.stringify(capped.warnings));
  assert.ok(capped.hits.length <= 500);
});

// ---------- 9. clipId resolution ----------
test('querySearch: clipId resolves per anchor word across clips of one media', () => {
  const proj = project(
    [track('v1', 'video', [clip('c1', 'm1', 0, 4), clip('c2', 'm1', 4, 8)])],
    [media('m1', 'a.mp4', 'video', 20)],
    {
      subtitles: [
        { id: 'a', start: 0, end: 2, text: 'alpha text', words: [{ word: 'alpha', start: 0, end: 1 }, { word: 'text', start: 1, end: 2 }] },
        { id: 'b', start: 4, end: 6, text: 'beta text', words: [{ word: 'beta', start: 4, end: 5 }, { word: 'text', start: 5, end: 6 }] }
      ]
    }
  );
  const idx = fsx.buildSearchIndex(proj);
  const r = fsx.querySearch(idx, proj, 'text');
  assert.equal(r.hits.length, 2);
  const byCue = Object.fromEntries(r.hits.map(h => [h.text, h.clipId]));
  assert.equal(byCue['alpha text'], 'c1');
  assert.equal(byCue['beta text'], 'c2');
});

// ---------- 10. suggestBrollFromQuery ----------
test('suggestBrollFromQuery: any-match tags/keywords ranking, video preferred, indexed flag', () => {
  const proj = makeProject();
  const idx = fsx.buildSearchIndex(proj);
  // 'beach sunset': only m2 carries both (tag 'beach' + keyword 'sunset')
  const both = fsx.suggestBrollFromQuery(idx, proj.media, 'beach sunset');
  assert.deepEqual(both.suggestions, [
    { id: 'm2', name: 'beach.mp4', kind: 'video', score: 2, matched: ['beach', 'sunset'], indexed: true }
  ]);
  assert.deepEqual(both.warnings, []);
  // 'interview beach': m1 + m2 each score 1; both video, unrated -> name asc (beach < interview)
  const tie = fsx.suggestBrollFromQuery(idx, proj.media, 'interview beach');
  assert.deepEqual(tie.suggestions.map(s => s.id), ['m2', 'm1']);
  // video preferred over image at equal score (b-roll ranking)
  const withImage = [...proj.media, media('m4', 'photo.png', 'image', 0, { tags: ['beach'] })];
  const ranked = fsx.suggestBrollFromQuery(idx, withImage, 'beach');
  assert.deepEqual(ranked.suggestions.map(s => s.id), ['m2', 'm4']); // video first, image second
  // unindexed media still suggest (the indexed flag is informational)
  const music = fsx.suggestBrollFromQuery(idx, proj.media, 'music');
  assert.deepEqual(music.suggestions, [
    { id: 'm3', name: 'music.mp3', kind: 'audio', score: 1, matched: ['music'], indexed: false }
  ]);
});

test('suggestBrollFromQuery: kinds filter, indexedOnly, limit, junk safety, purity', () => {
  const proj = makeProject();
  const idx = fsx.buildSearchIndex(proj);
  const before = JSON.stringify(proj.media);
  // kinds filter (case-insensitive)
  const kinds = fsx.suggestBrollFromQuery(idx, proj.media, 'beach music', { kinds: ['AUDIO'] });
  assert.deepEqual(kinds.suggestions.map(s => s.id), ['m3']);
  // indexedOnly drops media without a transcript
  const only = fsx.suggestBrollFromQuery(idx, proj.media, 'music', { indexedOnly: true });
  assert.deepEqual(only.suggestions, []);
  // limit truncates the ranked list ('beach music' -> m2 video + m3 audio,
  // both score 1; the kind preference puts the video first)
  const lim = fsx.suggestBrollFromQuery(idx, proj.media, 'beach music', { limit: 1 });
  assert.deepEqual(lim.suggestions.map(s => s.id), ['m2']);
  // junk inputs never throw
  for (const junk of [null, undefined, 42]) {
    assert.doesNotThrow(() => fsx.suggestBrollFromQuery(junk, proj.media, 'beach'));
    assert.doesNotThrow(() => fsx.suggestBrollFromQuery(idx, junk, 'beach'));
    assert.doesNotThrow(() => fsx.suggestBrollFromQuery(idx, proj.media, junk));
  }
  const noIndex = fsx.suggestBrollFromQuery(null, proj.media, 'beach');
  assert.equal(noIndex.suggestions.length, 1); // matching still works...
  assert.equal(noIndex.suggestions[0].indexed, false); // ...but the flag degrades
  assert.ok(noIndex.warnings.some(w => /not a search index/.test(w)), JSON.stringify(noIndex.warnings));
  assert.equal(JSON.stringify(proj.media), before, 'mediaList must never be mutated');
});