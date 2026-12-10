// tests/validate.test.mjs - project schema validation/normalization contract.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import nodePath from 'node:path';
import { ROOT, project, track, clip, media } from './helpers.mjs';

const validatePath = nodePath.join(ROOT, 'renderer', 'js', 'validate.js');
const hasValidate = fs.existsSync(validatePath);
const V = hasValidate ? await import('file:///' + validatePath.replace(/\\/g, '/')) : null;

const opts = { skip: !hasValidate ? 'renderer/js/validate.js not implemented yet' : false };

test('normalizeProject fills defaults for missing clip fields', opts, () => {
  const p = V.normalizeProject({
    tracks: [{ id: 't', kind: 'video', name: 'V', clips: [{ id: 'c', mediaId: 'm1', start: 0, duration: 2, speed: 1, inPoint: 0 }] }],
    media: [media('m1', 'clip1.mp4', 'video', 10)],
  });
  const c = p.tracks[0].clips[0];
  assert.deepEqual(c.transform, { x: 0, y: 0, scale: 1, rotation: 0 });
  assert.equal(c.volume, 1);
  assert.equal(c.opacity, 1);
  assert.equal(c.muted, false);
  assert.equal(c.title.on, false);
  assert.equal(c.transition, null);
});

test('normalizeProject clamps duration to available source and warns', () => {
  const p = V.normalizeProject({
    tracks: [{ id: 't', kind: 'video', name: 'V', clips: [clip('c', 'm1', 0, 99, { inPoint: 8 })] }],
    media: [media('m1', 'clip1.mp4', 'video', 10)],
    warnings: [],
  });
  assert.ok(p.tracks[0].clips[0].duration <= 2 + 1e-9);
  assert.ok(p.warnings.length >= 1);
});

test('normalizeProject drops clips whose media is unknown and warns', () => {
  const p = V.normalizeProject({
    tracks: [{ id: 't', kind: 'video', name: 'V', clips: [clip('c', 'ghost', 0, 2)] }],
    media: [], warnings: [],
  });
  assert.equal(p.tracks[0].clips.length, 0);
  assert.ok(p.warnings.length >= 1);
});

test('normalizeProject rejects prototype-pollution keys', () => {
  const raw = JSON.parse('{"tracks":[],"media":[],"__proto__":{"polluted":true},"constructor":{"x":1}}');
  assert.throws(() => V.normalizeProject(raw));
  assert.equal({}.polluted, undefined);
});

test('normalizeProject enforces limits', () => {
  const clips = Array.from({ length: 5001 }, (_, i) => clip('c' + i, 'm1', i, 1));
  assert.throws(() => V.normalizeProject({
    tracks: [{ id: 't', kind: 'video', name: 'V', clips }],
    media: [media('m1', 'clip1.mp4', 'video', 100000)],
  }));
});

test('normalizeProject repairs or drops non-finite / non-positive timing', () => {
  for (const bad of [{ duration: NaN }, { duration: 0 }, { duration: -1 }, { speed: 0 }, { speed: Infinity }]) {
    let repaired = false;
    try {
      const p = V.normalizeProject({
        tracks: [{ id: 't', kind: 'video', name: 'V', clips: [{ ...clip('c', 'm1', 0, 2), ...bad }] }],
        media: [media('m1', 'clip1.mp4', 'video', 10)],
        warnings: [],
      });
      repaired = p.tracks[0].clips.length === 0 && p.warnings.length >= 1;
    } catch { repaired = true; }
    assert.ok(repaired, `expected drop-or-throw for ${JSON.stringify(bad)}`);
  }
  // negative start is repairable: clamp to 0 with a warning
  const p = V.normalizeProject({
    tracks: [{ id: 't', kind: 'video', name: 'V', clips: [{ ...clip('c', 'm1', 0, 2), start: -1 }] }],
    media: [media('m1', 'clip1.mp4', 'video', 10)], warnings: [],
  });
  assert.equal(p.tracks[0].clips[0].start, 0);
  assert.ok(p.warnings.length >= 1);
});

test('validateProject reports rather than throws', opts, () => {
  const r = V.validateProject({ tracks: null, media: [] });
  assert.equal(r.valid, false);
  assert.ok(r.errors.length >= 1);
});

test('validateProject accepts a clean project', opts, () => {
  const r = V.validateProject(project([track('vt', 'video', [clip('c', 'm1', 0, 2)])], [media('m1', 'clip1.mp4', 'video', 10)]));
  assert.equal(r.valid, true);
  assert.deepEqual(r.errors, []);
});

// ---------- Sprint 18A: media organization normalization (tags / rating / keywords) ----------
// CASE POLICY under test: tags AND keywords are stored lowercase, compared
// case-insensitively (mediaorg.js normalizeMediaTags/normalizeMediaKeywords).
// LEGACY BYTE STABILITY under test: a media entry without the new fields
// serializes identically until the first write - the keys are never seeded.

const s18Tracks = () => [{ id: 't', kind: 'video', name: 'V', clips: [] }];

test('normalizeProject normalizes media tags (lowercase, dedupe, caps, junk)', opts, () => {
  const p = V.normalizeProject({
    tracks: s18Tracks(),
    media: [media('m1', 'clip1.mp4', 'video', 10, { tags: ['Beach', 'beach', ' Drone ', 'y'.repeat(30)] })],
  });
  assert.deepEqual(p.media[0].tags, ['beach', 'drone', 'y'.repeat(24)]);
  assert.ok(p.warnings.some(w => w.includes('truncated')), 'char-cap truncation warns');
  // count cap + empty drops warn
  const p2 = V.normalizeProject({
    tracks: s18Tracks(),
    media: [media('m1', 'clip1.mp4', 'video', 10, { tags: ['', '  ', ...Array.from({ length: 20 }, (_, i) => 'Tag' + i)] })],
  });
  assert.equal(p2.media[0].tags.length, 12);
  assert.equal(p2.media[0].tags[0], 'tag0');
  assert.ok(p2.warnings.some(w => w.includes('dropped')), 'dropped entries warn');
});

test('normalizeProject normalizes media keywords like tags', opts, () => {
  const p = V.normalizeProject({
    tracks: s18Tracks(),
    media: [media('m1', 'clip1.mp4', 'video', 10, { keywords: ['Sunset', 'SUNSET', ' beach ', 'k'.repeat(30)] })],
  });
  assert.deepEqual(p.media[0].keywords, ['sunset', 'beach', 'k'.repeat(24)]);
  assert.ok(p.warnings.some(w => w.includes('truncated')));
});

test('normalizeProject clamps media rating, keeps null, removes junk', opts, () => {
  const p = V.normalizeProject({
    tracks: s18Tracks(),
    media: [
      media('m1', 'a.mp4', 'video', 10, { rating: 9 }),
      media('m2', 'b.mp4', 'video', 10, { rating: -3 }),
      media('m3', 'c.mp4', 'video', 10, { rating: 4.4 }),
      media('m4', 'd.mp4', 'video', 10, { rating: null }),   // canonical unrated: stays
      media('m5', 'e.mp4', 'video', 10, { rating: 'abc' }),  // junk: removed + warned
      media('m6', 'f.mp4', 'video', 10, { rating: '3' }),    // numeric string: coerced
      media('m7', 'g.mp4', 'video', 10),                     // absent stays absent
    ],
  });
  assert.equal(p.media[0].rating, 5);
  assert.equal(p.media[1].rating, 0);
  assert.equal(p.media[2].rating, 4);
  assert.equal(p.media[3].rating, null);
  assert.equal('rating' in p.media[4], false);
  assert.equal(p.media[5].rating, 3);
  assert.equal('rating' in p.media[6], false);
  assert.ok(p.warnings.some(w => w.includes('rating')));
  // a canonical rating does not warn
  const p2 = V.normalizeProject({
    tracks: s18Tracks(),
    media: [media('m1', 'a.mp4', 'video', 10, { rating: 3 })],
  });
  assert.equal(p2.media[0].rating, 3);
  assert.ok(!p2.warnings.some(w => w.includes('rating')), 'canonical rating is silent');
});

test('normalizeProject drops non-array tags/keywords; explicit [] is kept', opts, () => {
  const p = V.normalizeProject({
    tracks: s18Tracks(),
    media: [
      media('m1', 'clip1.mp4', 'video', 10, { tags: 'nope', keywords: 42 }),
      media('m2', 'clip2.mp4', 'video', 10, { tags: [], keywords: [] }), // explicit empty kept
      media('m3', 'clip3.mp4', 'video', 10, { tags: null }),             // explicit null == missing
    ],
  });
  assert.equal('tags' in p.media[0], false);
  assert.equal('keywords' in p.media[0], false);
  assert.deepEqual(p.media[1].tags, [], 'explicit empty list kept (keyframes precedent)');
  assert.deepEqual(p.media[1].keywords, []);
  assert.equal('tags' in p.media[2], false);
  assert.ok(p.warnings.length >= 2);
});

test('LEGACY byte-stability: media without the new fields round-trips identically', opts, () => {
  // A fully-formed project in the CANONICAL shape the app writes (makeClip +
  // serialize output: explicit lowercase bgColor - normalizeColor lowercases
  // hex, so an uppercase hand-crafted bgColor is a pre-existing first-pass
  // repair, out of S18A scope). Normalizing must not touch the media entry -
  // in particular it never seeds tags/rating/keywords - and the round-trip
  // must be byte-identical.
  const legacyMedia = media('m1', 'clip1.mp4', 'video', 10);
  const canonicalClip = {
    ...clip('c1', 'm1', 0, 2),
    title: { on: false, text: '', x: 960, y: 540, size: 64, color: '#ffffff', animation: 'fade', bg: false, bgColor: '#ff8fc7', bgOpacity: 0.9, uppercase: false, font: 'rounded' },
  };
  const proj = project([track('vt', 'video', [canonicalClip])], [legacyMedia], {
    markers: [],
    subtitleStyle: { on: true, size: 48, color: '#ffffff', bottom: 60, outline: true, bg: false, bgColor: '#ff8fc7', bgOpacity: 0.9, animation: 'fade', uppercase: false, style: 'classic' },
    brand: { on: false, mediaId: null, corner: 'br', margin: 48, scale: 0.16, opacity: 0.9 },
    mix: { ducking: false, loudnorm: false, musicVolume: 1, voiceVolume: 1, noiseRemove: false, voicePreset: null },
    beats: null,
  });
  const p1 = V.normalizeProject(JSON.parse(JSON.stringify(proj)));
  const json = JSON.stringify(p1);
  const p2 = V.normalizeProject(JSON.parse(json));
  assert.equal(JSON.stringify(p2), json, 'round-trip must be byte-identical');
  // the media entry itself is untouched: no keys seeded, same serialization
  assert.equal('tags' in p1.media[0], false);
  assert.equal('rating' in p1.media[0], false);
  assert.equal('keywords' in p1.media[0], false);
  assert.equal(JSON.stringify(p1.media[0]), JSON.stringify(legacyMedia));
  // once written, the fields ride the round-trip (canonical shape is stable)
  const written = JSON.parse(JSON.stringify(proj));
  written.media[0].tags = ['beach'];
  written.media[0].rating = 4;
  written.media[0].keywords = ['sunset'];
  const w1 = V.normalizeProject(written);
  const wJson = JSON.stringify(w1);
  const w2 = V.normalizeProject(JSON.parse(wJson));
  assert.equal(JSON.stringify(w2), wJson, 'a metadata-carrying project is stable too');
  assert.deepEqual(w1.media[0].tags, ['beach']);
  assert.equal(w1.media[0].rating, 4);
  assert.deepEqual(w1.media[0].keywords, ['sunset']);
});

// =====================================================================
// Sprint 30B (task-66): project.subtitleProfile normalization.
// Contract: ABSENT STAYS ABSENT (byte-stable legacy round-trip); known ids
// pass through in canonical trimmed form; an unknown non-empty id is repaired
// to genericSrt WITH a warning (the subtitles.js profileById contract - the
// complement of store.setSubtitleProfile, which rejects unknown ids on the
// write path); explicit null / non-string / blank values are dropped.
// (An explicit `undefined` cannot survive parseInput's JSON deep-clone - the
// branch is defensive, exactly like the comments/multicamGroups precedent.)
// =====================================================================

test('S30-B: subtitleProfile absent stays absent (byte-stable legacy round-trip)', () => {
  const proj = project([track('vt', 'video', [])], [media('m1', 'clip1.mp4', 'video', 10)]);
  assert.equal('subtitleProfile' in proj, false);
  const p1 = V.normalizeProject(JSON.parse(JSON.stringify(proj)));
  assert.equal('subtitleProfile' in p1, false, 'normalize never seeds the key');
  const json = JSON.stringify(p1);
  const p2 = V.normalizeProject(JSON.parse(json));
  assert.equal(JSON.stringify(p2), json, 'round-trip is byte-identical');
});

test('S30-B: known subtitle profiles pass through (canonical trimmed form)', () => {
  for (const id of ['youtubeSrt', 'reelsBurned', 'genericSrt']) {
    const proj = project([track('vt', 'video', [])], [media('m1', 'clip1.mp4', 'video', 10)], { subtitleProfile: id });
    const p = V.normalizeProject(JSON.parse(JSON.stringify(proj)));
    assert.equal(p.subtitleProfile, id);
    const json = JSON.stringify(p);
    assert.equal(JSON.stringify(V.normalizeProject(JSON.parse(json))), json, 'byte-stable');
  }
  // a padded known id normalizes to the canonical form the store writes
  const padded = project([track('vt', 'video', [])], [media('m1', 'clip1.mp4', 'video', 10)], { subtitleProfile: ' youtubeSrt ' });
  assert.equal(V.normalizeProject(JSON.parse(JSON.stringify(padded))).subtitleProfile, 'youtubeSrt');
});

test('S30-B: an unknown subtitle profile is repaired to genericSrt with a warning', () => {
  const proj = project([track('vt', 'video', [])], [media('m1', 'clip1.mp4', 'video', 10)], { subtitleProfile: 'definitely-not-a-profile' });
  const p = V.normalizeProject(JSON.parse(JSON.stringify(proj)));
  assert.equal(p.subtitleProfile, 'genericSrt');
  assert.ok(p.warnings.some(w => /unknown/.test(w) && /genericSrt/.test(w)),
    'the warning names the fallback: ' + JSON.stringify(p.warnings));
  // idempotent: the repaired project round-trips byte-stably without re-warning
  const json = JSON.stringify(p);
  const p2 = V.normalizeProject(JSON.parse(json));
  assert.equal(JSON.stringify(p2), json);
  assert.ok(!p2.warnings.some(w => /subtitle profile/i.test(w)), 'the repair does not re-warn');
});

test('S30-B: junk subtitleProfile values are dropped (null/non-string/blank)', () => {
  const base = [track('vt', 'video', [])];
  const mediaList = [media('m1', 'clip1.mp4', 'video', 10)];
  for (const junk of [null, 42, {}, [], true]) {
    const proj = project(base, mediaList, { subtitleProfile: junk });
    const p = V.normalizeProject(JSON.parse(JSON.stringify(proj)));
    assert.equal('subtitleProfile' in p, false, `${JSON.stringify(junk)} must drop the key`);
  }
  // blank/whitespace == absent (profileById treats blank as the genericSrt default)
  const blank = project(base, mediaList, { subtitleProfile: '   ' });
  const bp = V.normalizeProject(JSON.parse(JSON.stringify(blank)));
  assert.equal('subtitleProfile' in bp, false);
});

// =====================================================================
// Sprint 35 (task-71 item 9): normalizeColor PASS-1 IDEMPOTENCE.
// Flagged by S21-A + S26-C: title.bgColor fallback '#FF8FC7' was written
// UPPERCASE on pass 1 (normalizeColor returns the fallback verbatim) and
// lowercased on pass 2 (the hex literal matches the lowercase regex).
// Fix: validate.js now passes a lowercase fallback AND wraps normalizeColor
// in normalizeColorHex, which forces every hex result to lowercase (this
// also makes 3-digit hex '#F0A' case-stable: util.js expands it WITHOUT
// lowercasing). normalizeProject must now be pass-1-idempotent for any
// input; CSS names still pass through untouched.
// =====================================================================

test('S35: normalizeProject is pass-1-idempotent for title.bgColor (any input)', () => {
  const inputs = [undefined, null, '#FF8FC7', '#ff8fc7', '#F0A', '#f0a', 'hotpink', 'NotAColor!!', 42, {}];
  for (const bg of inputs) {
    const c = clip('c', 'm1', 0, 2, {
      title: { on: true, text: 'hi', ...(bg === undefined ? {} : { bgColor: bg }) },
    });
    const p1 = V.normalizeProject(project([track('t', 'video', [c])], [media('m1', 'clip1.mp4', 'video', 10)]));
    const after1 = p1.tracks[0].clips[0].title.bgColor;
    const json = JSON.stringify(p1);
    const p2 = V.normalizeProject(JSON.parse(json));
    assert.equal(p2.tracks[0].clips[0].title.bgColor, after1,
      `bgColor ${JSON.stringify(bg)} must not change case between passes (pass1=${after1})`);
    assert.equal(JSON.stringify(p2), json, 'full project byte-stable on second pass');
    // canonical form: hex always lowercase
    if (typeof after1 === 'string' && after1.startsWith('#')) {
      assert.equal(after1, after1.toLowerCase(), `hex fallback must be lowercase: ${after1}`);
    }
  }
});

test('S35: subtitle style colors are pass-1-idempotent (3-digit hex + names)', () => {
  for (const color of ['#F0A', '#FFF', 'red', '#ff8fc7']) {
    const proj = project([track('t', 'video', [])], [media('m1', 'clip1.mp4', 'video', 10)], {
      subtitleStyle: { on: true, size: 48, color, bottom: 60, outline: true, bg: true, bgColor: null },
    });
    const s1 = V.normalizeProject(proj);
    const json = JSON.stringify(s1);
    const s2 = V.normalizeProject(JSON.parse(json));
    assert.equal(s2.subtitleStyle.color, s1.subtitleStyle.color, `color ${color} case-stable`);
    assert.equal(s2.subtitleStyle.bgColor, s1.subtitleStyle.bgColor, 'bgColor case-stable');
    assert.equal(s1.subtitleStyle.bgColor, '#ff8fc7', 'null bgColor falls back lowercase');
    assert.equal(JSON.stringify(s2), json, 'byte-stable second pass');
  }
});

// =====================================================================
// Sprint 40A (task-74): project.audioChains load-path normalization -
// the legacy byte-stability + repair contract (the multicamGroups/
// comments/subtitleProfile precedents). The store-side mechanics live in
// tests/store.test.mjs and the engine in tests/audiochain.test.mjs.
// =====================================================================

const acPath = nodePath.join(ROOT, 'renderer', 'js', 'audiochain.js');
const AC = await import('file:///' + acPath.replace(/\\/g, '/'));

function chainProject(extra) {
  return project(
    [track('vt', 'video', []), track('at', 'audio', [], { role: 'voice' })],
    [media('m1', 'clip1.mp4', 'video', 10)],
    extra
  );
}

test('S40-A: absent audioChains stays absent and round-trips byte-identically', () => {
  const p = V.normalizeProject(chainProject({}));
  assert.equal('audioChains' in p, false, 'the load path never seeds the key');
  const json = JSON.stringify(p);
  const p2 = V.normalizeProject(JSON.parse(json));
  assert.equal(JSON.stringify(p2), json, 'byte-stable round-trip');
  assert.equal('audioChains' in p2, false);
});

test('S40-A: explicit null drops the key; non-object values are dropped with a warning', () => {
  for (const junk of [null, 42, 'chains', [], true]) {
    const p = V.normalizeProject(chainProject({ audioChains: junk }));
    assert.equal('audioChains' in p, false, `${JSON.stringify(junk)} must drop the key`);
  }
  const p = V.normalizeProject(chainProject({ audioChains: 'chains' }));
  assert.ok(p.warnings.some(w => /audioChains is not an object/.test(w)),
    'the non-object case warns: ' + JSON.stringify(p.warnings));
});

test('S40-A: present chains are repaired with track-prefixed warnings, canonically ordered, idempotent', () => {
  const p = V.normalizeProject(chainProject({
    audioChains: {
      at: [{ id: 'volume', params: { gain: 2 } }],
      vt: [{ id: 'eq', params: { trebleGainDb: 99 } }, { id: 'eq' }, { id: 'definitely-not-a-stage' }]
    }
  }));
  assert.deepEqual(Object.keys(p.audioChains), ['at', 'vt'], 'canonical ascending trackId order');
  assert.equal(p.audioChains.vt.length, 1, 'duplicate eq + unknown stage dropped');
  assert.equal(p.audioChains.vt[0].params.trebleGainDb, 24, 'clamped to the schema max');
  assert.ok(p.warnings.some(w => /Audio chain for track "vt": Duplicate "eq"/.test(w)), JSON.stringify(p.warnings));
  assert.ok(p.warnings.some(w => /clamped/.test(w)));
  const json = JSON.stringify(p);
  const p2 = V.normalizeProject(JSON.parse(json));
  assert.equal(JSON.stringify(p2), json, 'byte-stable second pass');
  assert.ok(!p2.warnings.some(w => /Audio chain/i.test(w)), 'the repair does not re-warn');
});

test('S40-A: dangling track ids, non-array chains and empty-after-normalize entries are dropped', () => {
  const p = V.normalizeProject(chainProject({
    audioChains: {
      'ghost-track': [{ id: 'volume' }],
      vt: 'not-an-array',
      at: [{ id: 'definitely-not-a-stage' }] // normalizes to zero stages -> dropped
    }
  }));
  assert.deepEqual(Object.keys(p.audioChains), [], 'all entries unusable -> the empty map is kept');
  assert.ok(p.warnings.some(w => /ghost-track/.test(w) && /track does not exist/.test(w)), JSON.stringify(p.warnings));
  assert.ok(p.warnings.some(w => /Audio chain for track "vt" is not an array/.test(w)));
});

test('S40-A: too many chains are trimmed to LIMITS.audioChains with a warning', () => {
  const chains = {};
  for (let i = 0; i < 70; i++) chains['ghost' + i] = [{ id: 'volume' }];
  chains.vt = [{ id: 'volume' }]; // 71 entries, cap 64: vt is LAST in insertion order
  const p = V.normalizeProject(chainProject({ audioChains: chains }));
  assert.ok(p.warnings.some(w => /Too many audio chains \(71\); kept the first 64/.test(w)), JSON.stringify(p.warnings));
  // the cap keeps insertion-order-first (the multicamGroups precedent): all
  // 64 kept entries are dangling ghosts -> dropped, vt never reached processing
  assert.deepEqual(Object.keys(p.audioChains), []);
});

test('S40-A: a preset chain loaded through normalizeProject equals what the store writes', () => {
  const p = V.normalizeProject(chainProject({
    audioChains: { at: AC.presetChain('podcastVoice') }
  }));
  assert.deepEqual(p.audioChains.at, AC.normalizeChain(AC.presetChain('podcastVoice')).chain,
    'load-path repair === write-path repair (the house parity)');
  assert.equal(AC.chainToFilters(p.audioChains.at), AC.chainToFilters(AC.CHAIN_PRESETS.podcastVoice),
    'the loaded chain emits the identical filter string');
});

// =====================================================================
// Sprint 41 (task-80 item 3): coverPlans normalization (the audioChains
// precedent, one-for-one). The store-side registry semantics live in
// tests/store.test.mjs; the pure record normalizer in tests/covers.test.mjs.
// =====================================================================

const cvPath = nodePath.join(ROOT, 'renderer', 'js', 'covers.js');
const CV = await import('file:///' + cvPath.replace(/\\/g, '/'));

function coverProject(extra) {
  return project([track('vt', 'video', [])], [media('m1', 'clip1.mp4', 'video', 10)], extra);
}

test('S41: absent coverPlans stays absent and round-trips byte-identically', () => {
  const p = V.normalizeProject(coverProject({}));
  assert.equal('coverPlans' in p, false, 'the load path never seeds the key');
  const json = JSON.stringify(p);
  const p2 = V.normalizeProject(JSON.parse(json));
  assert.equal(JSON.stringify(p2), json, 'byte-stable round-trip');
  assert.equal('coverPlans' in p2, false);
});

test('S41: explicit null drops the key; non-object values are dropped with a warning', () => {
  for (const junk of [null, 42, 'plans', [], true]) {
    const p = V.normalizeProject(coverProject({ coverPlans: junk }));
    assert.equal('coverPlans' in p, false, `${JSON.stringify(junk)} must drop the key`);
  }
  const p = V.normalizeProject(coverProject({ coverPlans: 'plans' }));
  assert.ok(p.warnings.some(w => /coverPlans is not an object/.test(w)),
    'the non-object case warns: ' + JSON.stringify(p.warnings));
});

test('S41: present plans are repaired entry-by-entry, canonically ordered, idempotent', () => {
  const p = V.normalizeProject(coverProject({
    coverPlans: {
      zeta: { template: 'nope', size: 'not-a-size', headline: 'x'.repeat(300), junk: 1 },
      alpha: { headline: '  hello   world  ' }
    }
  }));
  assert.deepEqual(Object.keys(p.coverPlans), ['alpha', 'zeta'], 'canonical ascending plan-id order');
  assert.equal(p.coverPlans.zeta.size, 'youtube', 'unknown size -> the registry fallback');
  assert.equal(p.coverPlans.zeta.template, '', 'unknown template -> the silent default form');
  assert.equal([...p.coverPlans.zeta.headline].length, CV.MAX_HEADLINE_CHARS, 'text caps ride');
  assert.ok(!('junk' in p.coverPlans.zeta), 'unknown record keys never ride');
  assert.equal(p.coverPlans.alpha.headline, 'hello world', 'whitespace collapses');
  assert.ok(p.warnings.some(w => /Cover plan "zeta"/.test(w)), JSON.stringify(p.warnings));
  // byte-stable second pass + no re-warnings (the S40-A parity)
  const json = JSON.stringify(p);
  const p2 = V.normalizeProject(JSON.parse(json));
  assert.equal(JSON.stringify(p2), json, 'byte-stable second pass');
  assert.ok(!p2.warnings.some(w => /Cover plan/i.test(w)), 'the repair does not re-warn');
});

test('S41: blank ids drop with a warning; load repair === write repair (house parity)', () => {
  const p = V.normalizeProject(coverProject({
    coverPlans: { '   ': { headline: 'ghost' }, 'ok': { headline: 'fine' } }
  }));
  assert.deepEqual(Object.keys(p.coverPlans), ['ok'], 'the blank id is dropped');
  assert.ok(p.warnings.some(w => /plan id is blank/.test(w)), JSON.stringify(p.warnings));
  // the SAME normalizer the store write path rides: a record saved through
  // the store's normalizer loads back byte-identically
  const fields = { template: 'bold-banner', size: 'shorts', headline: 'Parity', caption: 'x' };
  const { record } = CV.normalizeCoverPlanRecord(fields);
  const p2 = V.normalizeProject(coverProject({ coverPlans: { parity: fields } }));
  assert.deepEqual(p2.coverPlans.parity, record, 'load-path repair === write-path repair');
});

test('S41: too many plans are trimmed to LIMITS.coverPlans with a warning', () => {
  const plans = {};
  for (let i = 0; i < 70; i++) plans['plan-' + i] = { headline: 'h' + i };
  const p = V.normalizeProject(coverProject({ coverPlans: plans }));
  assert.ok(p.warnings.some(w => /Too many cover plans \(70\); kept the first 64/.test(w)), JSON.stringify(p.warnings));
  assert.equal(Object.keys(p.coverPlans).length, V.LIMITS.coverPlans);
  assert.equal(V.LIMITS.coverPlans, CV.COVER_PLAN_LIMIT, 'the cap rides covers.js as the single source');
});

// =====================================================================
// Sprint 110-F (task-177): comment-STATUS persistence wiring - the load
// path (normalizeProject) keeps the additive status key the S110-A engine
// owns (feedback.js COMMENT_STATUSES/normalizeStatus). Contract: valid
// statuses ('open'/'resolved'/'approved') keep; junk repairs to the 'open'
// default + warning through the EXISTING warn() channel; the default itself
// rides NO key; status sits LAST in the stored shape {id, time, author,
// label, text, annotations?, status?} - so a status-less project serializes
// byte-identically to v1 and a status-bearing one survives save->load.
// APPEND-ONLY: every pre-existing comment pin above rides untouched (they
// carry no status). Two-arg tests only (the four-arg VACUOUS trap).
// =====================================================================

const s110fProject = (comments) => V.normalizeProject(project(
  [track('vt', 'video', [])], [media('m1', 'clip1.mp4', 'video', 10)], { comments }
));

test('S110-F: a valid status survives normalizeProject (status kept, key LAST)', () => {
  const p = s110fProject([
    { id: 'c1', time: 2, author: 'A', label: 'hook', text: 'resolved one', status: 'resolved' },
    { id: 'c2', time: 5, author: 'B', text: 'approved two', status: 'approved' },
    { time: 7, author: 'C', text: 'explicit open', status: 'open' },  // default rides no key
    { time: 9, author: 'D', text: 'no status at all' },               // v1 shape
    { time: 1, author: 'E', text: 'trimmed', status: ' resolved ' }   // trimmed keeps
  ]);
  assert.equal(p.comments.length, 5);
  const byAuthor = Object.fromEntries(p.comments.map(c => [c.author, c]));
  assert.equal(byAuthor.A.status, 'resolved');
  assert.equal(byAuthor.B.status, 'approved');
  assert.ok(!('status' in byAuthor.C), "the default 'open' rides no key");
  assert.ok(!('status' in byAuthor.D), 'status-less stays status-less');
  assert.equal(byAuthor.E.status, 'resolved', 'a padded valid status keeps (the engine trims)');
  // canonical key order: status LAST
  assert.deepEqual(Object.keys(byAuthor.A), ['id', 'time', 'author', 'label', 'text', 'status']);
  assert.deepEqual(Object.keys(byAuthor.B), ['id', 'time', 'author', 'label', 'text', 'status']);
  assert.deepEqual(Object.keys(byAuthor.D), ['id', 'time', 'author', 'label', 'text'],
    'the status-less v1 key order is untouched');
  // annotations + status: status sits after annotations (LAST in the shape)
  const p2 = s110fProject([
    { id: 'ann', time: 1, author: 'F', text: 'with ops', status: 'approved',
      annotations: [{ kind: 'rect', x: 0.1, y: 0.1, w: 0.2, h: 0.2 }] }
  ]);
  assert.deepEqual(Object.keys(p2.comments[0]), ['id', 'time', 'author', 'label', 'text', 'annotations', 'status']);
  // a valid status never warns
  assert.ok(!p.warnings.some(w => /status/.test(w)), JSON.stringify(p.warnings));
});

test('S110-F: junk statuses drop to the default + warn (the existing warn channel)', () => {
  const p = s110fProject([
    { id: 'j1', time: 1, author: 'A', text: 'bogus', status: 'bogus' },
    { id: 'j2', time: 2, author: 'B', text: 'number', status: 42 },
    { id: 'j3', time: 3, author: 'C', text: 'null-ish', status: null },
    { id: 'j4', time: 4, author: 'D', text: 'case', status: 'Resolved' } // case-sensitive
  ]);
  for (const c of p.comments) {
    assert.ok(!('status' in c), `junk status must not ride a key (${c.author})`);
  }
  assert.ok(p.warnings.some(w => /status/.test(w)),
    'the junk statuses warn through the Review comment channel: ' + JSON.stringify(p.warnings));
  // idempotent: the repaired project round-trips byte-stably without re-warning
  const json = JSON.stringify(p);
  const p2 = V.normalizeProject(JSON.parse(json));
  assert.equal(JSON.stringify(p2), json, 'byte-stable second pass');
  assert.ok(!p2.warnings.some(w => /status/.test(w)), 'the repair does not re-warn');
});

test('S110-F: status-less comments serialize byte-identically (the v1 golden)', () => {
  // the exact pre-S110-F serialized shape a status-less comment produced
  const v1Golden = '[{"id":"c9","time":1,"author":"A","label":"","text":"legacy"}]';
  const p = s110fProject([{ id: 'c9', time: 1, author: 'A', text: 'legacy' }]);
  assert.equal(JSON.stringify(p.comments), v1Golden, 'the status-less comment keeps its v1 bytes');
  assert.ok(!JSON.stringify(p).includes('status'), 'no status key may leak into a v1 project');
  // byte-stable round-trip (the project helper's defaulted sections normalize once)
  const json = JSON.stringify(p);
  const p2 = V.normalizeProject(JSON.parse(json));
  assert.equal(JSON.stringify(p2), json, 'round-trip is byte-identical');
});

test('S110-F: a status-bearing project is byte-stable on save->load', () => {
  const p = s110fProject([
    { id: 'c1', time: 2, author: 'A', text: 'resolved one', status: 'resolved' },
    { id: 'c2', time: 5, author: 'B', text: 'approved two', status: 'approved' },
    { time: 7, author: 'C', text: 'plain' }
  ]);
  const json = JSON.stringify(p);
  const p2 = V.normalizeProject(JSON.parse(json));
  assert.equal(JSON.stringify(p2), json, 'the status-bearing project round-trips byte-identically');
  assert.deepEqual(p2.comments.map(c => c.status), ['resolved', 'approved', undefined],
    'statuses survive the load->save->load cycle');
});

test('normalizeProject clamps a sped-up clip by source/speed, not just source', () => {
  const p = V.normalizeProject({
    tracks: [{ id: 't', kind: 'video', name: 'V', clips: [clip('c', 'm1', 0, 10, { inPoint: 0, speed: 2 })] }],
    media: [media('m1', 'clip1.mp4', 'video', 10)],
    warnings: [],
  });
  const c = p.tracks[0].clips[0];
  assert.equal(c.duration, 5, 'a 10s source at 2x is 5 timeline seconds');
  assert.ok(p.warnings.some(w => /clamped to 5/.test(w)), 'the clamp is reported');
  // the same geometry written through the store is already 5s; load must agree
  assert.ok(c.duration * c.speed <= 10 + 1e-9, 'source use never exceeds the media');
});

test('normalizeChroma accepts uppercase 3-digit hex (valid green-screen colours)', () => {
  const p = V.normalizeProject({
    tracks: [{ id: 't', kind: 'video', name: 'V', clips: [clip('c', 'm1', 0, 2, {
      chroma: { on: true, color: '#F0A' }
    })] }],
    media: [media('m1', 'clip1.mp4', 'video', 10)],
    warnings: [],
  });
  assert.equal(p.tracks[0].clips[0].chroma.color, '#ff00aa', 'uppercase 3-digit hex expands instead of resetting');
  assert.ok(!p.warnings.some(w => /chroma key colour/.test(w)), 'no bogus colour warning');
});
