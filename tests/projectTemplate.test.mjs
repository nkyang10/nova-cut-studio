// tests/projectTemplate.test.mjs - unit tests for the Project Template
// Library pure engine (renderer/js/projectTemplate.js, Sprint 56A, task-93).
// Fully hermetic: synthetic projects built inline from tests/helpers.mjs
// fixtures, no ffmpeg, no DOM, no files touched. NOT registered in
// package.json (run via `node --test tests/projectTemplate.test.mjs`).
import test from 'node:test';
import assert from 'node:assert/strict';
import { core, media, clip, track, project as projFixture, MEDIA } from './helpers.mjs';

const PT = await core('projectTemplate');
const {
  TEMPLATE_FORMAT, TEMPLATE_VERSION, TEMPLATE_LIBRARY_FORMAT, TEMPLATE_LIBRARY_VERSION,
  INTRO_WINDOW_SEC,
  TEMPLATE_TRACK_ROLES, TEMPLATE_BRAND_CORNERS, TEMPLATE_CAPTION_ANIMATIONS,
  TEMPLATE_CHROMA_BG_TYPES, TEMPLATE_VOICE_PRESETS, TEMPLATE_SUBTITLE_STYLE_DEFAULTS,
  TEMPLATE_MIX_DEFAULTS,
  extractTemplate, validateTemplate, applyTemplate,
  serializeTemplate, parseTemplate,
  createLibrary, serializeLibrary, parseLibrary, listLibrary
} = PT;

const deepFreeze = (v) => {
  if (v && typeof v === 'object' && !Object.isFrozen(v)) {
    Object.freeze(v);
    for (const k of Object.keys(v)) deepFreeze(v[k]);
  }
  return v;
};
const clone = (v) => JSON.parse(JSON.stringify(v));

// ---------- inline fixtures ----------
// A 16:9 project: video track with an intro title clip (start 0), a graded
// chroma clip with keyframes, an image clip; an audio track; brand watermark
// + custom mix + custom subtitle style + markers.
const buildProject = () => projFixture(
  [
    {
      id: 't-v', kind: 'video', name: 'Video 1', height: 64,
      muted: false, locked: false, visible: true,
      clips: [
        {
          id: 'c1', mediaId: 'm-a', start: 0, inPoint: 0, duration: 3,
          speed: 1, volume: 1, opacity: 1, muted: false, fit: 'contain',
          transform: { x: 0, y: 0, scale: 1, rotation: 0 }, fadeIn: 0.25, fadeOut: 0,
          chroma: { on: false, color: '#00ff00', similarity: 0.3, blend: 0.1, bg: { type: 'none', color: '#000000', mediaId: null } },
          title: { on: true, text: 'Hello world', x: 100, y: 100, size: 40, color: '#ff0000', animation: 'pop', bg: false, bgColor: '#FF8FC7', bgOpacity: 0.9, uppercase: false, font: 'rounded' },
          transition: { type: 'fade', duration: 0.5 }
        },
        {
          id: 'c2', mediaId: 'm-a', start: 5, inPoint: 1, duration: 4,
          speed: 1, volume: 0.8, opacity: 1, muted: false, fit: 'cover',
          transform: { x: 10, y: 20, scale: 1.5, rotation: 90 }, fadeIn: 0, fadeOut: 0.5,
          chroma: { on: true, color: '#00ff00', similarity: 0.4, blend: 0.2, bg: { type: 'image', color: '#000000', mediaId: 'm-c' } },
          title: { on: false, text: '', x: 960, y: 540, size: 64, color: '#ffffff' },
          transition: null,
          keyframes: [{ prop: 'x', from: 0, to: 100, start: 5, end: 9, ease: 'linear' }]
        },
        {
          id: 'c3', mediaId: 'm-c', start: 12, inPoint: 0, duration: 3,
          speed: 1, volume: 1, opacity: 1, muted: false, fit: 'contain',
          transform: { x: 0, y: 0, scale: 1, rotation: 0 }, fadeIn: 0, fadeOut: 0,
          chroma: null, title: null, transition: null
        }
      ]
    },
    {
      id: 't-a', kind: 'audio', name: 'Music', role: 'music', height: 48,
      muted: false, locked: false, visible: true,
      clips: [
        {
          id: 'c4', mediaId: 'm-b', start: 5, inPoint: 0, duration: 20,
          speed: 1, volume: 1, opacity: 1, muted: false, fit: 'contain',
          transform: { x: 0, y: 0, scale: 1, rotation: 0 }, fadeIn: 0, fadeOut: 0,
          title: { on: false, text: '', x: 960, y: 540, size: 64, color: '#ffffff' },
          transition: null
        }
      ]
    }
  ],
  [
    media('m-a', 'beach.mp4', 'video', 10, { tags: ['Beach'], rating: 4, keywords: ['Sunset'] }),
    media('m-b', 'voice.wav', 'audio', 30),
    media('m-c', 'logo.png', 'image', 5)
  ],
  {
    preset: 'youtube',
    brand: { on: true, mediaId: 'm-c', corner: 'tl', margin: 30, scale: 0.2, opacity: 0.8 },
    mix: { ducking: true, loudnorm: true, musicVolume: 0.8, voiceVolume: 1, noiseRemove: true, voicePreset: 'punchy' },
    subtitleStyle: { on: true, size: 52, color: '#00ff00', bottom: 70, outline: false, bg: true, bgColor: '#123456', bgOpacity: 0.5, animation: 'pop', uppercase: true, style: 'bubble' },
    markers: [ { id: 'x1', time: 5, label: 'hook' }, { id: 'x2', time: 2, label: '' } ]
  }
);

// First-reference bin key order for the fixture: c1 refs m-a -> m1,
// c3 refs m-c -> m2, c4 refs m-b -> m3 (brand refs m-c, already keyed).
const KEY_A = 'm1', KEY_C = 'm2', KEY_B = 'm3';

// ---------- extractTemplate: structure + placeholders ----------

test('extractTemplate: captures the template envelope + header', () => {
  const { template, warnings } = extractTemplate(buildProject(), { name: 'Beach Vlog Kit', description: 'My go-to structure' });
  assert.deepEqual(warnings, []);
  assert.equal(template.format, TEMPLATE_FORMAT);
  assert.equal(template.version, TEMPLATE_VERSION);
  assert.equal(template.id, 'beach-vlog-kit');
  assert.equal(template.name, 'Beach Vlog Kit');
  assert.equal(template.description, 'My go-to structure');
  assert.equal(template.project.name, 'test');
  assert.equal(template.project.width, 1920);
  assert.equal(template.project.height, 1080);
  assert.equal(template.project.fps, 30);
  assert.equal(template.project.preset, 'youtube');
});

test('extractTemplate: captures track layout (keys, kinds, names, role, flags)', () => {
  const { template } = extractTemplate(buildProject());
  const [v, a] = template.project.tracks;
  assert.equal(v.key, 't1');
  assert.equal(v.kind, 'video');
  assert.equal(v.name, 'Video 1');
  assert.equal(v.height, 64);
  assert.equal(v.muted, false);
  assert.equal(v.locked, false);
  assert.equal(v.visible, true);
  assert.equal(v.role, undefined); // video tracks never carry a role
  assert.equal(a.key, 't2');
  assert.equal(a.kind, 'audio');
  assert.equal(a.name, 'Music');
  assert.equal(a.role, 'music');
  assert.equal(a.height, 48);
});

test('extractTemplate: media refs become placeholders, never file paths', () => {
  const { template } = extractTemplate(buildProject());
  const json = JSON.stringify(template);
  assert.ok(!json.includes(MEDIA), 'template JSON must not leak media file paths');
  assert.ok(!json.includes('thumbUrl'), 'template JSON must not carry thumbnails');
  const [v] = template.project.tracks;
  assert.deepEqual(v.clips.map(c => c.mediaRef), [KEY_A, KEY_A, KEY_C]); // deduped, first-reference order
  const entries = template.mediaBin.entries;
  assert.deepEqual(entries.map(e => e.key), [KEY_A, KEY_C, KEY_B]);
  assert.deepEqual(entries.map(e => e.name), ['beach.mp4', 'logo.png', 'voice.wav']);
  for (const e of entries) {
    assert.equal(e.placeholder, 'media');
    assert.ok(!('path' in e), 'bin entries must not carry a path key');
  }
  const ea = entries[0];
  assert.equal(ea.kind, 'video');
  assert.equal(ea.duration, 10);
  assert.equal(ea.width, 1920);
  assert.equal(ea.height, 1080);
  assert.equal(ea.fps, 30);
  assert.equal(ea.hasVideo, true);
  assert.equal(ea.hasAudio, true);
  // organization rides along, normalized the mediaorg.js way (lowercase)
  assert.deepEqual(ea.tags, ['beach']);
  assert.equal(ea.rating, 4);
  assert.deepEqual(ea.keywords, ['sunset']);
  // audio media: width 0 normalizes to null
  const eb = entries[2];
  assert.equal(eb.width, null);
  assert.equal(eb.height, null);
});

test('extractTemplate: captures effect defaults (mix, brand mediaRef, subtitleStyle, markers)', () => {
  const { template } = extractTemplate(buildProject());
  assert.deepEqual(template.project.mix, { ducking: true, loudnorm: true, musicVolume: 0.8, voiceVolume: 1, noiseRemove: true, voicePreset: 'punchy' });
  assert.deepEqual(template.project.brand, { on: true, mediaRef: KEY_C, corner: 'tl', margin: 30, scale: 0.2, opacity: 0.8 });
  assert.equal(template.project.subtitleStyle.size, 52);
  assert.equal(template.project.subtitleStyle.style, 'bubble');
  assert.equal(template.project.subtitleStyle.animation, 'pop');
  // markers: ids dropped, sorted by time
  assert.deepEqual(template.project.markers, [ { time: 2, label: '' }, { time: 5, label: 'hook' } ]);
});

test('extractTemplate: captures clip effects (title, transition, chroma bg ref, keyframes)', () => {
  const { template } = extractTemplate(buildProject());
  const [v] = template.project.tracks;
  const [c1, c2, c3] = v.clips;
  assert.equal(c1.ref, 'c1');
  assert.equal(c1.title.on, true);
  assert.equal(c1.title.text, 'Hello world');
  assert.equal(c1.title.animation, 'pop');
  assert.deepEqual(c1.transition, { type: 'fade', duration: 0.5 });
  assert.equal(c1.fadeIn, 0.25);
  assert.equal(c2.fit, 'cover');
  assert.deepEqual(c2.transform, { x: 10, y: 20, scale: 1.5, rotation: 90 });
  assert.equal(c2.chroma.on, true);
  assert.equal(c2.chroma.bg.type, 'image');
  assert.equal(c2.chroma.bg.mediaRef, KEY_C); // chroma bg mediaId -> mediaRef
  assert.deepEqual(c2.keyframes, [{ prop: 'x', from: 0, to: 100, start: 5, end: 9, ease: 'linear' }]);
  // absent chroma/title (c3) normalize to the engine defaults
  assert.equal(c3.chroma.on, false);
  assert.equal(c3.title.on, false);
  assert.equal(c3.title.animation, 'fade');
  assert.equal(c3.transition, null);
  assert.ok(!('keyframes' in c3), 'absent keyframes stay absent');
});

// ---------- extract -> apply round-trip ----------

test('round-trip: applyTemplate(extractTemplate(project)) preserves the structure', () => {
  const { template } = extractTemplate(buildProject());
  const res = applyTemplate(template);
  assert.equal(res.ok, true);
  assert.deepEqual(res.errors, []);
  const p = res.project;
  // header + newProject scaffold keys
  assert.equal(p.name, 'test');
  assert.equal(p.width, 1920);
  assert.equal(p.height, 1080);
  assert.equal(p.fps, 30);
  assert.equal(p.preset, 'youtube');
  assert.deepEqual(p.subtitles, []);
  assert.deepEqual(p.comments, []);
  assert.deepEqual(p.multicamGroups, []);
  assert.deepEqual(p.audioChains, {});
  assert.deepEqual(p.coverPlans, {});
  assert.equal(p.beats, null);
  // tracks
  assert.equal(p.tracks.length, 2);
  assert.equal(p.tracks[0].id, 't1');
  assert.equal(p.tracks[0].kind, 'video');
  assert.equal(p.tracks[0].name, 'Video 1');
  assert.equal(p.tracks[1].id, 't2');
  assert.equal(p.tracks[1].role, 'music');
  assert.equal(p.tracks[0].clips.length, 3);
  assert.equal(p.tracks[1].clips.length, 1);
  // clips: deterministic ids, mediaIds resolve to placeholder media
  const [c1, c2, c3] = p.tracks[0].clips;
  assert.equal(c1.id, 'c1');
  assert.equal(c1.mediaId, KEY_A);
  assert.equal(c1.start, 0);
  assert.equal(c1.duration, 3);
  assert.equal(c1.title.text, 'Hello world');
  assert.deepEqual(c1.transition, { type: 'fade', duration: 0.5 });
  assert.equal(c2.mediaId, KEY_A);
  assert.equal(c2.fit, 'cover');
  assert.equal(c2.volume, 0.8);
  assert.equal(c2.inPoint, 1);
  assert.equal(c2.chroma.bg.mediaId, KEY_C);
  assert.deepEqual(c2.keyframes, [{ prop: 'x', from: 0, to: 100, start: 5, end: 9, ease: 'linear' }]);
  assert.equal(c3.mediaId, KEY_C);
  // placeholder media: empty path = "relink me", original metadata kept
  assert.equal(p.media.length, 3);
  assert.deepEqual(p.media.map(m => m.id), [KEY_A, KEY_C, KEY_B]);
  for (const m of p.media) {
    assert.equal(m.path, '', 'placeholder media must carry an empty path for the relink flow');
    assert.equal(m.thumbUrl, null);
  }
  assert.equal(p.media[0].name, 'beach.mp4');
  assert.equal(p.media[0].kind, 'video');
  assert.equal(p.media[0].duration, 10);
  assert.deepEqual(p.media[0].tags, ['beach']);
  assert.equal(p.media[0].rating, 4);
  assert.deepEqual(p.media[0].keywords, ['sunset']);
  assert.equal(p.media[1].name, 'logo.png');
  assert.equal(p.media[2].name, 'voice.wav');
  // brand + mix + subtitleStyle + markers
  assert.equal(p.brand.on, true);
  assert.equal(p.brand.mediaId, KEY_C);
  assert.equal(p.brand.corner, 'tl');
  assert.equal(p.mix.voicePreset, 'punchy');
  assert.equal(p.subtitleStyle.size, 52);
  assert.deepEqual(p.markers, [ { id: 'mk1', time: 2, label: '' }, { id: 'mk2', time: 5, label: 'hook' } ]);
});

test('round-trip: re-extracting an applied project yields a deep-equal template', () => {
  const first = extractTemplate(buildProject()).template;
  const applied = applyTemplate(first).project;
  const second = extractTemplate(applied).template;
  assert.deepEqual(second, first);
});

test('round-trip: applyTemplate opts.name overrides the project name', () => {
  const { template } = extractTemplate(buildProject());
  const res = applyTemplate(template, { name: 'Applied Project' });
  assert.equal(res.ok, true);
  assert.equal(res.project.name, 'Applied Project');
  // junk override is ignored with a warning
  const res2 = applyTemplate(template, { name: 42 });
  assert.equal(res2.project.name, 'test');
  assert.ok(res2.warnings.some(w => w.includes('opts.name')));
});

// ---------- determinism ----------

test('determinism: identical input -> byte-identical JSON (extract + apply)', () => {
  const t1 = extractTemplate(buildProject()).template;
  const t2 = extractTemplate(buildProject()).template;
  assert.equal(JSON.stringify(t1), JSON.stringify(t2));
  const a1 = applyTemplate(t1);
  const a2 = applyTemplate(t2);
  assert.equal(JSON.stringify(a1.project), JSON.stringify(a2.project));
  // validate of extract output is a no-op (idempotent) -> serialize is stable
  const v = validateTemplate(t1);
  assert.equal(v.ok, true);
  assert.deepEqual(v.template, t1);
  assert.equal(serializeTemplate(t1).json, serializeTemplate(v.template).json);
});

test('determinism: validation is idempotent on a junk template too', () => {
  const { template } = extractTemplate(buildProject());
  template.project.tracks[0].clips[0].duration = 'nope'; // junk -> dropped
  template.project.width = 'wide';                        // junk -> 1920
  const v1 = validateTemplate(template);
  assert.equal(v1.ok, true);
  const v2 = validateTemplate(v1.template);
  assert.equal(v2.ok, true);
  assert.deepEqual(v2.template, v1.template);
});

// ---------- purity (frozen inputs) ----------

test('purity: extractTemplate on a deep-frozen project neither throws nor mutates', () => {
  const p = deepFreeze(buildProject());
  const before = JSON.stringify(p);
  const { template } = extractTemplate(p);
  assert.ok(template);
  assert.equal(JSON.stringify(p), before, 'the source project must not be mutated');
  assert.ok(!Object.isFrozen(template), 'the template must be a fresh, mutable structure');
});

test('purity: applyTemplate on a deep-frozen template neither throws nor mutates', () => {
  const { template } = extractTemplate(buildProject());
  deepFreeze(template);
  const before = JSON.stringify(template);
  const res = applyTemplate(template);
  assert.equal(res.ok, true);
  assert.equal(JSON.stringify(template), before, 'the template must not be mutated');
  assert.ok(!Object.isFrozen(res.project), 'the project must be a fresh, mutable structure');
});

// ---------- validation refusal (never half-applies) ----------

test('validation refuses non-object templates', () => {
  for (const junk of [null, undefined, 'nope', 42, [], true]) {
    const v = validateTemplate(junk);
    assert.equal(v.ok, false, `expected refusal for ${JSON.stringify(junk)}`);
    assert.equal(v.template, null);
    assert.ok(v.errors.length >= 1);
    const a = applyTemplate(junk);
    assert.equal(a.ok, false);
    assert.equal(a.project, null);
    assert.ok(a.errors.length >= 1);
  }
});

test('validation refuses unknown format / missing or unsupported version', () => {
  const { template } = extractTemplate(buildProject());
  const wrongFormat = validateTemplate({ ...template, format: 'somebody-elses-template' });
  assert.equal(wrongFormat.ok, false);
  assert.ok(wrongFormat.errors.some(e => e.includes('format')));
  const futureVersion = validateTemplate({ ...template, version: TEMPLATE_VERSION + 1 });
  assert.equal(futureVersion.ok, false);
  assert.ok(futureVersion.errors.some(e => e.includes('version')));
  const noVersion = validateTemplate({ ...template, version: undefined });
  assert.equal(noVersion.ok, false);
  const stringVersion = validateTemplate({ ...template, version: '1' });
  assert.equal(stringVersion.ok, false);
  // a refused template never half-applies
  const a = applyTemplate({ ...template, version: 99 });
  assert.equal(a.ok, false);
  assert.equal(a.project, null);
});

test('validation refuses structural breakage (project/tracks/bin shape, dup keys, track kind)', () => {
  const { template } = extractTemplate(buildProject());
  const cases = [
    { ...template, project: undefined },
    { ...template, project: 'nope' },
    { ...template, project: { ...template.project, tracks: 'nope' } },
    { ...template, project: { ...template.project, tracks: [{ ...template.project.tracks[0], kind: 'bogus' }] } },
    { ...template, project: { ...template.project, tracks: [{ ...template.project.tracks[0], clips: 'nope' }] } },
    { ...template, mediaBin: { entries: 'nope' } },
    { ...template, mediaBin: { entries: [...template.mediaBin.entries, { ...template.mediaBin.entries[0] }] } } // duplicate key
  ];
  for (const bad of cases) {
    const v = validateTemplate(bad);
    assert.equal(v.ok, false, `expected refusal: ${JSON.stringify(bad).slice(0, 120)}`);
    assert.equal(v.template, null);
    assert.ok(v.errors.length >= 1);
  }
});

// ---------- junk tolerance (repairs, never throws) ----------

test('junk tolerance: uninterpretable clips/tracks are dropped with warnings', () => {
  const { template } = extractTemplate(buildProject());
  const t = template.project.tracks[0];
  t.clips.unshift(
    'not-a-clip',                                     // non-object
    { ref: 'junk1', mediaRef: KEY_A, start: 'abc', duration: 2, inPoint: 0 }, // non-numeric timing
    { ref: 'junk2', mediaRef: KEY_A, start: 1, duration: 0, inPoint: 0 },    // zero duration
    { ref: 'junk3', mediaRef: KEY_A, start: 1, duration: 2, inPoint: 0, speed: 0 }, // zero speed
    { ref: 'junk4', mediaRef: 'm-does-not-exist', start: 1, duration: 2, inPoint: 0, speed: 1 } // dangling ref
  );
  t.clips.push({ ref: 'junk5', mediaRef: KEY_A, start: 30, duration: 2, inPoint: 0, speed: 1 }); // valid, kept
  const v = validateTemplate(template);
  assert.equal(v.ok, true);
  const clips = v.template.project.tracks[0].clips;
  assert.equal(clips.length, 4, 'c1..c3 + the valid junk5 clip survive');
  assert.ok(clips.every(c => c.mediaRef), 'no clip lost its media ref');
  const joined = v.warnings.join('\n');
  assert.ok(joined.includes('not an object'));
  assert.ok(joined.includes('non-numeric timing'));
  assert.ok(joined.includes('must be > 0'));
  assert.ok(joined.includes('unknown media ref'));
  // applying the repaired template is complete (never half-applies)
  const a = applyTemplate(v.template);
  assert.equal(a.ok, true);
  assert.equal(a.project.tracks[0].clips.length, 4);
});

test('junk tolerance: junk fields repair to defaults with warnings', () => {
  const { template } = extractTemplate(buildProject());
  template.project.width = 'wide';
  template.project.brand = 5;
  template.project.mix = null;
  template.project.tracks[1].role = 'guitar';
  template.project.tracks[0].clips[1].fit = 'zoom';
  template.project.tracks[0].clips[1].chroma.bg.mediaRef = 'm-gone';
  template.mediaBin.entries[2].duration = 'fast'; // KEY_B (voice): c4 inPoint 0 stays valid
  const v = validateTemplate(template);
  assert.equal(v.ok, true);
  const t = v.template;
  assert.equal(t.project.width, 1920);
  assert.deepEqual(t.project.brand, { on: false, mediaRef: null, corner: 'br', margin: 48, scale: 0.16, opacity: 0.9 });
  assert.deepEqual(t.project.mix, { ...TEMPLATE_MIX_DEFAULTS });
  assert.equal(t.project.tracks[1].role, 'music');
  assert.equal(t.project.tracks[0].clips[1].fit, 'contain');
  assert.equal(t.project.tracks[0].clips[1].chroma.bg.mediaRef, null);
  assert.equal(t.mediaBin.entries[2].duration, 1);
  const joined = v.warnings.join('\n');
  assert.ok(joined.includes('width'));
  assert.ok(joined.includes('brand'));
  assert.ok(joined.includes('role'));
  assert.ok(joined.includes('fit'));
  assert.ok(joined.includes('cleared'));
  assert.ok(joined.includes('duration'));
});

test('junk tolerance: unknown extra keys are ignored; extract never throws', () => {
  const { template } = extractTemplate(buildProject());
  template.extra = 'ignored';
  template.project.tracks[0].bogus = { deep: [1, 2, 3] };
  template.project.tracks[0].clips[0].zzz = 'ignored';
  const v = validateTemplate(template);
  assert.equal(v.ok, true);
  assert.ok(!('extra' in v.template));
  assert.ok(!('bogus' in v.template.project.tracks[0]));
  assert.ok(!('zzz' in v.template.project.tracks[0].clips[0]));
  // extract-side junk: non-object project, junk project fields
  assert.equal(extractTemplate(null).template, null);
  assert.ok(extractTemplate(null).warnings.length >= 1);
  assert.equal(extractTemplate('nope').template, null);
  const sparse = extractTemplate({ name: 'Sparse', tracks: 'nope', media: 'nope' });
  assert.ok(sparse.template);
  assert.deepEqual(sparse.template.project.tracks, []);
  assert.deepEqual(sparse.template.mediaBin.entries, []);
  assert.ok(sparse.warnings.length >= 2);
});

test('limits: track cap (64) trims with a warning', () => {
  const mediaList = [media('m1', 'x.mp4', 'video', 10)];
  const tracks = [];
  for (let i = 0; i < 70; i++) {
    tracks.push({ id: `t${i}`, kind: 'video', name: `Video ${i}`, height: 64, muted: false, locked: false, visible: true, clips: [] });
  }
  const { template, warnings } = extractTemplate(projFixture(tracks, mediaList));
  assert.equal(template.project.tracks.length, 64);
  assert.ok(warnings.some(w => w.includes('track cap')));
});

// ---------- includeBins / includeIntro options ----------

test('includeBins:false captures lean entries (no org metadata) and still round-trips', () => {
  const { template, warnings } = extractTemplate(buildProject(), { includeBins: false });
  assert.deepEqual(warnings, []);
  const json = JSON.stringify(template);
  assert.ok(!json.includes('tags'), 'lean entries must not carry tags');
  assert.ok(!json.includes('rating'), 'lean entries must not carry ratings');
  assert.ok(!json.includes('keywords'), 'lean entries must not carry keywords');
  for (const e of template.mediaBin.entries) {
    assert.deepEqual(Object.keys(e).sort(), ['duration', 'key', 'kind', 'name', 'placeholder'].sort());
  }
  // lean entries stay lean through validation (absent stays absent)
  const v = validateTemplate(template);
  assert.equal(v.ok, true);
  assert.deepEqual(v.template, template);
  // apply still produces relinkable placeholder media (gaps filled)
  const a = applyTemplate(template);
  assert.equal(a.ok, true);
  assert.equal(a.project.media[0].name, 'beach.mp4');
  assert.equal(a.project.media[0].width, null, 'lean gaps fill to null at instantiation');
  assert.equal(a.project.tracks[0].clips.length, 3);
});

test('includeIntro:false strips the intro/title sequence', () => {
  const { template, warnings } = extractTemplate(buildProject(), { includeIntro: false });
  const [v, a] = template.project.tracks;
  // c1 (start 0 + title overlay) is stripped; c2 (start 5), c3 (start 12), c4 (start 5) stay
  assert.equal(v.clips.length, 2);
  assert.deepEqual(v.clips.map(c => c.start), [5, 12]);
  assert.equal(a.clips.length, 1);
  assert.ok(warnings.some(w => w.includes('stripped 1 intro/title clip')));
  // the window constant is pinned
  assert.equal(INTRO_WINDOW_SEC, 3);
  // apply still works on the stripped template
  const res = applyTemplate(template);
  assert.equal(res.ok, true);
  assert.equal(res.project.tracks[0].clips.length, 2);
});

// ---------- serialize / parse ----------

test('serializeTemplate + parseTemplate round-trip byte-stably', () => {
  const { template } = extractTemplate(buildProject());
  const s = serializeTemplate(template);
  assert.equal(s.ok, true);
  assert.deepEqual(s.errors, []);
  const p = parseTemplate(s.json);
  assert.equal(p.ok, true);
  assert.deepEqual(p.template, template);
  // re-serializing the parsed template is byte-identical
  assert.equal(serializeTemplate(p.template).json, s.json);
  // a BOM is tolerated
  assert.equal(parseTemplate('\uFEFF' + s.json).ok, true);
});

test('parseTemplate refuses malformed input', () => {
  assert.equal(parseTemplate('not json {').ok, false);
  assert.equal(parseTemplate(null).ok, false);
  assert.equal(parseTemplate(42).ok, false);
  const s = serializeTemplate(extractTemplate(buildProject()).template);
  const junk = JSON.parse(s.json);
  junk.version = 99;
  assert.equal(parseTemplate(JSON.stringify(junk)).ok, false);
});

test('serializeTemplate refuses an invalid template (no json escapes)', () => {
  const s = serializeTemplate(null);
  assert.equal(s.ok, false);
  assert.equal(s.json, null);
  assert.ok(s.errors.length >= 1);
});

// ---------- library persistence shape ----------

test('createLibrary is strict on write; parseLibrary is lenient on read', () => {
  const t1 = extractTemplate(buildProject()).template;
  const t2 = extractTemplate(buildProject(), { name: 'Second' }).template;
  // strict write: one bad entry refuses the whole library
  const bad = createLibrary([t1, 'junk']);
  assert.equal(bad.ok, false);
  assert.equal(bad.library, null);
  assert.ok(bad.errors.some(e => e.includes('templates[1]')));
  // clean write
  const lib = createLibrary([t1, t2]);
  assert.equal(lib.ok, true);
  assert.equal(lib.library.format, TEMPLATE_LIBRARY_FORMAT);
  assert.equal(lib.library.version, TEMPLATE_LIBRARY_VERSION);
  assert.equal(lib.library.templates.length, 2);
  // serialize -> parse round-trip
  const s = serializeLibrary(lib.library);
  assert.equal(s.ok, true);
  const parsed = parseLibrary(s.json);
  assert.equal(parsed.ok, true);
  assert.deepEqual(parsed.library.templates, lib.library.templates);
  assert.deepEqual(parsed.warnings, []);
  // lenient read: corrupt entries are skipped, the rest survives
  const mixed = JSON.stringify({ format: TEMPLATE_LIBRARY_FORMAT, version: 1, templates: [t1, 'junk', null, { ...t2, format: 'wrong' }] });
  const lenient = parseLibrary(mixed);
  assert.equal(lenient.ok, true);
  assert.equal(lenient.library.templates.length, 1);
  assert.ok(lenient.warnings.length >= 3);
  // structural refusals still refuse
  assert.equal(parseLibrary('{"format":"nope","version":1,"templates":[]}').ok, false);
  assert.equal(parseLibrary('{"format":"' + TEMPLATE_LIBRARY_FORMAT + '","version":7,"templates":[]}').ok, false);
  assert.equal(parseLibrary('{"format":"' + TEMPLATE_LIBRARY_FORMAT + '","version":1}').ok, false); // templates missing
  assert.equal(parseLibrary('broken {').ok, false);
});

test('serializeLibrary refuses bad shapes and corrupt entries', () => {
  assert.equal(serializeLibrary(null).ok, false);
  assert.equal(serializeLibrary({ format: 'nope', version: 1, templates: [] }).ok, false);
  assert.equal(serializeLibrary({ format: TEMPLATE_LIBRARY_FORMAT, version: 1, templates: 'nope' }).ok, false);
  assert.equal(serializeLibrary({ format: TEMPLATE_LIBRARY_FORMAT, version: 1, templates: ['junk'] }).ok, false);
});

test('listLibrary projects GUI list items junk-tolerantly', () => {
  const t1 = extractTemplate(buildProject(), { name: 'Beach Vlog Kit' }).template;
  const lib = { format: TEMPLATE_LIBRARY_FORMAT, version: 1, templates: [t1, 'junk', { name: 42 }, { name: 'No Id', description: 'x', version: 1 }] };
  const { ok, items, warnings } = listLibrary(lib);
  assert.equal(ok, true);
  assert.equal(items.length, 3); // the non-object entry is skipped
  assert.equal(items[0].id, 'beach-vlog-kit');
  assert.equal(items[0].name, 'Beach Vlog Kit');
  assert.equal(items[0].description, '');
  assert.equal(items[0].version, TEMPLATE_VERSION);
  assert.equal(items[1].name, 'Untitled Template'); // junk name -> default
  assert.equal(items[1].id, 'untitled-template');
  assert.ok(warnings.length >= 1);
  assert.equal(listLibrary(null).ok, false);
});

// ---------- engine constant mirrors (the SPONSOR_VOICE_PRESETS precedent) ----------

test('engine constant mirrors match the owning modules', async () => {
  const V = await core('validate');
  const U = await core('util');
  assert.deepEqual([...TEMPLATE_TRACK_ROLES], V.TRACK_ROLES);
  assert.deepEqual([...TEMPLATE_BRAND_CORNERS], V.BRAND_CORNERS);
  assert.deepEqual([...TEMPLATE_CAPTION_ANIMATIONS], V.CAPTION_ANIMATIONS);
  assert.deepEqual([...TEMPLATE_CHROMA_BG_TYPES], V.CHROMA_BG_TYPES);
  assert.deepEqual([...TEMPLATE_VOICE_PRESETS], V.VOICE_PRESETS);
  assert.deepEqual({ ...TEMPLATE_SUBTITLE_STYLE_DEFAULTS }, V.SUBTITLE_STYLE_DEFAULTS);
  assert.deepEqual({ ...TEMPLATE_MIX_DEFAULTS }, V.MIX_DEFAULTS);
  assert.deepEqual(U.TRANSITION_LIST.includes('fade'), true);
});

test('template timing caps a sped-up clip by source/speed (extract and apply agree)', () => {
  const p = projFixture(
    [track('t-v', 'video', [clip('c1', 'm1', 0, 10, { speed: 2 })])],
    [media('m1', 'beach.mp4', 'video', 10)],
    {}
  );
  const { template, warnings } = extractTemplate(p);
  const c1 = template.project.tracks[0].clips[0];
  assert.equal(c1.duration, 5, '10s source at 2x is 5 timeline seconds');
  assert.ok(warnings.some((w) => /clamped to 5/.test(w)), 'the clamp is warned');
  const applied = applyTemplate(JSON.parse(JSON.stringify(template)));
  assert.equal(applied.ok, true);
  const out = applied.project.tracks[0].clips[0];
  assert.equal(out.duration, 5, 'apply re-instantiates the valid source range');
  assert.equal(out.duration * out.speed, 10, 'no template can write a 20s use of a 10s source');
});