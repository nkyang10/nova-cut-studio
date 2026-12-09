// tests/looks.test.mjs - Sprint 73A Grading Looks engine contract (task-121).
// Hermetic: everything runs in-process against the pure ESM modules
// (looks.js composing color.js + lutmanager.js). No ffmpeg, no disk, no DOM.
import test from 'node:test';
import assert from 'node:assert/strict';
import { core } from './helpers.mjs';

const C = await core('color');
const LM = await core('lutmanager');
const LK = await core('looks');

const deepFreeze = (v) => {
  if (v !== null && typeof v === 'object' && !Object.isFrozen(v)) {
    Object.freeze(v);
    for (const k of Object.keys(v)) deepFreeze(v[k]);
  }
  return v;
};
const collectWarns = () => { const a = []; return { warns: a, fn: (m) => a.push(m) }; };

// Sample custom look library (the S70 entry shape, composed with S74).
const sampleLooks = [
  { id: 'sunsetDrive', name: 'Sunset Drive', category: 'cinematic', patch: { exposure: 0.06, temperature: 0.2, lut: 'warm-golden' } },
  { id: 'noirCube', name: 'Noir Cube', category: 'creative', patch: { contrast: 0.2, lut: { custom: 'C:\\looks\\noir.cube' } } },
  { id: 'libraryRef', name: 'Library Ref', category: 'conversion', patch: { lut: { libraryEntry: 'rec601' } } },
  { id: 'bareRef', name: 'Bare Ref', category: 'creative', patch: { lut: 'rec601' } }
];
// Sample LUT library (lutmanager entries) the look library references.
const sampleLutLibrary = LM.deserializeLutLibrary(LM.serializeLutLibrary([
  { id: 'rec601', name: 'Rec.601', kind: 'custom', path: '/home/me/rec601.cube' },
  { id: 'teal-orange', name: 'Teal & Orange', kind: 'pack', path: '' }
]));

// ---------------------------------------------------------------------------
// 1. the built-in registry
// ---------------------------------------------------------------------------

test('registry: LOOKS is deep-frozen with unique camelCase-safe ids', () => {
  assert.ok(Object.isFrozen(LK.LOOKS));
  assert.ok(LK.LOOKS.length >= 4, 'the registry needs a real catalog');
  const ids = LK.LOOKS.map((l) => l.id);
  assert.equal(new Set(ids).size, ids.length, 'ids must be unique');
  for (const l of LK.LOOKS) {
    assert.match(l.id, /^[A-Za-z][A-Za-z0-9]*$/, `id ${l.id}`);
    assert.ok(Object.isFrozen(l) && Object.isFrozen(l.patch));
  }
  assert.deepEqual([...LK.LOOK_IDS], ids);
  assert.ok(Object.isFrozen(LK.LOOK_IDS));
  assert.equal(LK.lookById('tealOrange').id, 'tealOrange');
  assert.equal(LK.lookById('nope'), null);
  assert.equal(LK.lookById(42), null);
  // required catalog entries from the task spec
  for (const required of ['tealOrange', 'vintageFilm', 'cleanCommercial', 'nightVision']) {
    assert.ok(LK.lookById(required), `${required} must exist`);
  }
});

test('registry: every look has a name, a valid category, in-range knobs and known pack LUTs', () => {
  for (const l of LK.LOOKS) {
    assert.ok(typeof l.name === 'string' && l.name.trim(), `${l.id} needs a name`);
    assert.ok(LK.LOOK_CATEGORIES.includes(l.category), `${l.id} category ${l.category}`);
    for (const key of ['exposure', 'contrast', 'saturation', 'temperature']) {
      if (l.patch[key] === undefined) continue;
      assert.equal(typeof l.patch[key], 'number');
      assert.ok(Number.isFinite(l.patch[key]) && l.patch[key] >= -1 && l.patch[key] <= 1,
        `${l.id}.${key} must be a finite -1..1 number`);
    }
    // built-ins only reference color.js LUT_PACK ids (resolvable with no library)
    if (l.patch.lut !== undefined) {
      assert.equal(typeof l.patch.lut, 'string');
      assert.ok(l.patch.lut === 'none' || C.lutById(l.patch.lut), `${l.id} lut "${l.patch.lut}" must be a known pack id`);
    }
  }
  // all three categories are represented
  const cats = new Set(LK.LOOKS.map((l) => l.category));
  for (const cat of LK.LOOK_CATEGORIES) assert.ok(cats.has(cat), `category ${cat} must appear`);
});

// ---------------------------------------------------------------------------
// 2. lookToColorModel - patches
// ---------------------------------------------------------------------------

test('lookToColorModel: exact frozen patch for a built-in look, deterministic', () => {
  const patch = LK.lookToColorModel('tealOrange');
  assert.deepEqual(patch, { contrast: 0.08, saturation: 0.05, lut: 'teal-orange' });
  assert.deepEqual(Object.keys(patch), ['contrast', 'saturation', 'lut']);
  assert.ok(Object.isFrozen(patch));
  const again = LK.lookToColorModel('tealOrange');
  assert.deepEqual(again, patch);
  assert.notEqual(again, patch, 'each call builds a NEW patch object (the registry is never handed out)');
});

test('lookToColorModel: patch keys stay within the stable clip.color knobs', () => {
  const allowed = new Set(['exposure', 'contrast', 'saturation', 'temperature', 'lut']);
  for (const l of LK.LOOKS) {
    const patch = LK.lookToColorModel(l.id);
    for (const key of Object.keys(patch)) assert.ok(allowed.has(key), `${l.id} emits unknown key ${key}`);
  }
});

test('lookToColorModel: unknown / junk look ids -> null + warning, never a throw', () => {
  for (const junk of ['nope', 'Teal Orange', '', '   ', null, undefined, 42, true, {}, []]) {
    const { warns, fn } = collectWarns();
    const patch = LK.lookToColorModel(junk, { warn: fn });
    assert.equal(patch, null, `junk ${JSON.stringify(junk)} must give null`);
    assert.ok(warns.length > 0, `warning expected for ${JSON.stringify(junk)}`);
  }
  // no warn callback supplied -> still null, no throw
  assert.equal(LK.lookToColorModel('nope'), null);
});

test('lookToColorModel: opts.looks adds custom entries; built-in wins a same-id clash', () => {
  const { warns, fn } = collectWarns();
  const raw = { id: 'rawLook', name: 'Raw', category: 'creative', patch: { contrast: 0.5, saturation: 'junk' } };
  const patch = LK.lookToColorModel('rawLook', { looks: [raw], warn: fn });
  assert.deepEqual(patch, { contrast: 0.5 }, 'the junk knob is dropped, the valid one kept');
  assert.ok(warns.some((m) => /saturation/.test(m)));
  // junk entries in looks are dropped with a warning, lookup continues
  const { warns: w2, fn: fn2 } = collectWarns();
  assert.equal(LK.lookToColorModel('rawLook', { looks: [42, null, raw], warn: fn2 }).contrast, 0.5);
  assert.ok(w2.length >= 2);
  // built-in registry wins over a library entry with the same id
  const clash = LK.lookToColorModel('tealOrange', { looks: [{ id: 'tealOrange', name: 'Evil Twin', category: 'creative', patch: { contrast: -1 } }] });
  assert.deepEqual(clash, { contrast: 0.08, saturation: 0.05, lut: 'teal-orange' });
  // custom look from a real library round-trip
  const looks = LK.deserializeLookLibrary(LK.serializeLookLibrary(sampleLooks));
  assert.deepEqual(LK.lookToColorModel('sunsetDrive', { looks }), { exposure: 0.06, temperature: 0.2, lut: 'warm-golden' });
  assert.equal(LK.lookToColorModel('stillMissing', { looks }), null);
});

test('compose: every built-in patch feeds normalizeClipColor with ZERO warnings', () => {
  for (const l of LK.LOOKS) {
    const patch = LK.lookToColorModel(l.id);
    const { warns, fn } = collectWarns();
    const state = C.normalizeClipColor({ ...C.COLOR_DEFAULTS, ...patch, on: true }, fn);
    assert.deepEqual(warns, [], `${l.id} must be silently valid`);
    assert.equal(state.on, true);
    for (const key of Object.keys(patch)) assert.deepEqual(state[key], patch[key], `${l.id}.${key}`);
  }
});

// ---------------------------------------------------------------------------
// 3. composition with color.js's buildColorFilters (the export path)
// ---------------------------------------------------------------------------

test('compose: tealOrange patch renders eq + lut3d through buildColorFilters', () => {
  const [state] = LK.applyLooksToGroup('tealOrange', [{ on: false }]);
  const { filters, warnings } = C.buildColorFilters(state, { textFiles: { 'lut:teal-orange': 'C:\\tmp\\teal.cube' } });
  assert.deepEqual(warnings, []);
  assert.equal(filters[0], 'eq=contrast=1.0800:saturation=1.0500', 'exact eq literals (patch domain -> color.js mapping)');
  assert.equal(filters.length, 2);
  assert.match(filters[1], /^lut3d=file='/);
});

test('compose: coolMovie brightness derives from EQ_BRIGHTNESS_GAIN (color.js constant)', () => {
  const [state] = LK.applyLooksToGroup('coolMovie', [{}]);
  const { filters } = C.buildColorFilters(state, {});
  const brightness = (-0.05 * C.EQ_BRIGHTNESS_GAIN).toFixed(4);
  assert.equal(filters[0], `eq=brightness=${brightness}:contrast=1.1000`);
});

test('compose: nightVision full desaturation + cool kelvin literals', () => {
  const [state] = LK.applyLooksToGroup('nightVision', [{}]);
  const { filters } = C.buildColorFilters(state, {});
  const exposure = (0.12 * C.EQ_BRIGHTNESS_GAIN).toFixed(4);
  assert.equal(filters[0], `eq=brightness=${exposure}:contrast=1.3000:saturation=0.0000`);
  const kelvin = Math.round(C.TEMP_KELVIN_CENTER - (-0.25) * C.TEMP_KELVIN_SPAN);
  assert.equal(filters[1], `colortemperature=temperature=${kelvin}`);
});

test('compose: a patch WITHOUT a lut key keeps the base LUT (patch semantics)', () => {
  const [state] = LK.applyLooksToGroup('cleanCommercial', [{ lut: 'cool-movie', saturation: -0.5 }]);
  assert.equal(state.lut, 'cool-movie', 'cleanCommercial mentions no LUT - the base LUT survives');
  assert.equal(state.saturation, 0.08, 'the patch OVERRIDES the base saturation');
  assert.equal(state.on, true);
});

// ---------------------------------------------------------------------------
// 4. composition with lutmanager.js (library-entry LUT references)
// ---------------------------------------------------------------------------

test('library refs: {libraryEntry} and bare-string ids resolve through lutmanager', () => {
  const looks = LK.deserializeLookLibrary(LK.serializeLookLibrary(sampleLooks));
  const opts = { looks, library: sampleLutLibrary };
  // { libraryEntry } on a custom-kind entry -> { custom: path }
  assert.deepEqual(LK.lookToColorModel('libraryRef', opts), { lut: { custom: '/home/me/rec601.cube' } });
  // a bare string that is not a pack id -> library entry lookup -> { custom }
  assert.deepEqual(LK.lookToColorModel('bareRef', opts), { lut: { custom: '/home/me/rec601.cube' } });
  // pack-kind library entry -> its id (color.js LUT_PACK id)
  const packRef = { id: 'packRef', name: 'P', category: 'creative', patch: { lut: { libraryEntry: 'teal-orange' } } };
  assert.deepEqual(LK.lookToColorModel('packRef', { looks: [packRef], library: sampleLutLibrary }), { lut: 'teal-orange' });
  // group application resolves too
  const [state] = LK.applyLooksToGroup('libraryRef', [{}], opts);
  assert.deepEqual(state.lut, { custom: '/home/me/rec601.cube' });
});

test('library refs: missing entry / missing library / unknown id -> none + warning', () => {
  const looks = LK.deserializeLookLibrary(LK.serializeLookLibrary(sampleLooks));
  // entry id exists in no library
  const { warns, fn } = collectWarns();
  assert.deepEqual(LK.lookToColorModel('bareRef', { looks, warn: fn }), { lut: 'none' });
  assert.ok(warns.some((m) => /not a known pack LUT or LUT library entry/.test(m)));
  // { libraryEntry } with no library at all
  const w2 = collectWarns();
  assert.deepEqual(LK.lookToColorModel('libraryRef', { looks, warn: w2.fn }), { lut: 'none' });
  assert.ok(w2.warns.some((m) => /no LUT library was provided/.test(m)));
  // { libraryEntry } with a library that lacks the entry
  const w3 = collectWarns();
  assert.deepEqual(LK.lookToColorModel('libraryRef', { looks, library: [], warn: w3.fn }), { lut: 'none' });
  assert.ok(w3.warns.some((m) => /was not found/.test(m)));
  // a junk LUT reference degrades to 'none' with a warning
  const junkLook = { id: 'junkLut', name: 'J', category: 'creative', patch: { lut: 42 } };
  const w4 = collectWarns();
  assert.deepEqual(LK.lookToColorModel('junkLut', { looks: [junkLook], warn: w4.fn }), {});
  assert.ok(w4.warns.some((m) => /dropped/.test(m)));
});

test('library refs: {custom} paths are validated by color.js normalizeLut at apply time', () => {
  const looks = LK.deserializeLookLibrary(LK.serializeLookLibrary([
    { id: 'quoted', name: 'Q', category: 'creative', patch: { lut: { custom: "C:\\o'brien.cube" } } },
    { id: 'plain', name: 'P', category: 'creative', patch: { lut: { custom: 'C:\\a.cube' } } }
  ]));
  // NOTE: serialize normalizes {custom} against the lutmanager path rules -
  // the quoted path is DROPPED at storage time, so it never even reaches apply.
  const stored = looks.find((l) => l.id === 'quoted');
  assert.equal('lut' in stored.patch, false, 'the quote-unsafe path must be refused at normalize time');
  const plain = LK.lookToColorModel('plain', { looks });
  assert.deepEqual(plain, { lut: { custom: 'C:\\a.cube' } });
  // and color.js accepts that value downstream (buildColorFilters wires it)
  const [state] = LK.applyLooksToGroup('plain', [{}], { looks });
  const { filters } = C.buildColorFilters(state, {});
  assert.match(filters[0], /^lut3d=file='/);
});

// ---------------------------------------------------------------------------
// 5. normalizeLook - the library entry shape
// ---------------------------------------------------------------------------

test('normalizeLook: canonical shape, key order, frozen result', () => {
  const n = LK.normalizeLook({ id: 'myLook', name: 'My Look', category: 'cinematic', patch: { contrast: 0.2, lut: 'teal-orange' }, extra: 'x' });
  assert.ok(n);
  assert.deepEqual(Object.keys(n), ['id', 'name', 'category', 'patch']);
  assert.deepEqual(Object.keys(n.patch), ['contrast', 'lut']);
  assert.equal(n.id, 'myLook');
  assert.equal(n.category, 'cinematic');
  assert.ok(Object.isFrozen(n) && Object.isFrozen(n.patch));
});

test('normalizeLook: repairs (name -> id, junk category, clamp, dropped junk keys)', () => {
  const { warns, fn } = collectWarns();
  const noName = LK.normalizeLook({ id: 'abc', category: 'creative', patch: {} }, fn);
  assert.equal(noName.name, 'abc');
  const junkCat = LK.normalizeLook({ id: 'abc', name: 'n', category: 'banana', patch: {} }, fn);
  assert.equal(junkCat.category, 'creative');
  assert.ok(warns.some((m) => /banana/.test(m)));
  const clamped = LK.normalizeLook({ id: 'abc', name: 'n', category: 'creative', patch: { contrast: 1.5, exposure: -3 } }, fn);
  assert.equal(clamped.patch.contrast, 1);
  assert.equal(clamped.patch.exposure, -1);
  assert.ok(warns.some((m) => /clamped/.test(m)));
  const junkKnob = LK.normalizeLook({ id: 'abc', name: 'n', category: 'creative', patch: { exposure: 'abc', contrast: null } }, fn);
  assert.deepEqual(Object.keys(junkKnob.patch), [], 'junk knobs are dropped, not forced to 0');
  const numString = LK.normalizeLook({ id: 'abc', name: 'n', category: 'creative', patch: { saturation: '0.25' } }, fn);
  assert.equal(numString.patch.saturation, 0.25, 'numeric strings coerce (color.js toNum semantics)');
  const noneLut = LK.normalizeLook({ id: 'abc', name: 'n', category: 'creative', patch: { lut: 'none' } }, fn);
  assert.equal(noneLut.patch.lut, 'none');
  const longId = LK.normalizeLook({ id: 'x'.repeat(LK.LOOK_LIMITS.id + 10), name: 'n', category: 'creative', patch: {} }, fn);
  assert.equal(longId.id.length, LK.LOOK_LIMITS.id);
  assert.ok(warns.some((m) => /truncated/.test(m)));
  // a non-object patch degrades to an empty patch with a warning
  const noPatch = LK.normalizeLook({ id: 'abc', name: 'n', category: 'creative' }, fn);
  assert.deepEqual(noPatch.patch, {});
  assert.ok(warns.some((m) => /patch is not an object/.test(m)));
});

test('normalizeLook: refusals (no usable id, non-object) with warnings', () => {
  const { warns, fn } = collectWarns();
  assert.equal(LK.normalizeLook({ name: 'x', category: 'creative', patch: {} }, fn), null);
  assert.equal(LK.normalizeLook({ id: '   ', name: 'x', patch: {} }, fn), null);
  assert.equal(LK.normalizeLook({ id: 'a\u0000b', patch: {} }, fn), null);
  assert.equal(LK.normalizeLook(42, fn), null);
  assert.equal(LK.normalizeLook(null, fn), null);
  assert.ok(warns.length >= 5);
});

test('normalizeLook: __proto__ keys never leak; frozen inputs are never mutated', () => {
  const evil = JSON.parse('{"id":"evil","name":"Evil","category":"cinematic","patch":{"contrast":0.1},"__proto__":{"polluted":true},"constructor":{"x":1}}');
  const n = LK.normalizeLook(evil);
  assert.deepEqual(Object.keys(n), ['id', 'name', 'category', 'patch']);
  assert.equal(n.polluted, undefined);
  assert.equal({}.polluted, undefined);
  assert.equal(Object.prototype.polluted, undefined);
  assert.equal(Object.getPrototypeOf(n), Object.prototype);
  // frozen input: deep-equal before/after, no mutation
  const frozen = deepFreeze({ id: 'f', name: 'F', category: 'creative', patch: { contrast: 2 } });
  const snapshot = JSON.parse(JSON.stringify({ ...frozen, patch: { ...frozen.patch } }));
  LK.normalizeLook(frozen);
  assert.deepEqual(JSON.parse(JSON.stringify({ ...frozen, patch: { ...frozen.patch } })), snapshot);
});

test('normalizeLook: {custom} path rules mirror lutmanager (storage-time gate)', () => {
  const base = { name: 'P', category: 'creative' };
  const keep = (p) => LK.normalizeLook({ id: 'x', ...base, patch: { lut: { custom: p } } });
  for (const ok of ['C:\\a.cube', '/home/a.cube', '\\\\server\\share\\a.cube', 'D:\\deep\\folder\\my look.CUBE']) {
    const n = keep(ok);
    assert.deepEqual(n.patch.lut, { custom: ok.trim() }, `${ok} must be kept`);
  }
  for (const bad of ['relative/x.cube', 'http://x/y.cube', 'C:\\x\\y.txt', "C:\\o'brien\\x.cube", '', '   ']) {
    const { warns, fn } = collectWarns();
    const n = LK.normalizeLook({ id: 'x', ...base, patch: { lut: { custom: bad } } }, fn);
    assert.equal('lut' in n.patch, false, `${bad} must be dropped`);
    assert.ok(warns.length > 0, `warning expected for ${JSON.stringify(bad)}`);
  }
});

// ---------------------------------------------------------------------------
// 6. library serialize / deserialize (all-or-nothing)
// ---------------------------------------------------------------------------

test('library: envelope shape + byte-stable round-trip', () => {
  const json = LK.serializeLookLibrary(sampleLooks);
  const doc = JSON.parse(json);
  assert.equal(doc.format, 'novacut-look-library');
  assert.equal(doc.version, 1);
  assert.equal(doc.looks.length, 4);
  assert.deepEqual(Object.keys(doc.looks[0]), ['id', 'name', 'category', 'patch']);
  assert.equal(LK.serializeLookLibrary(sampleLooks), json, 'determinism: identical bytes');
  const back = LK.deserializeLookLibrary(json);
  assert.equal(LK.serializeLookLibrary(back), json, 'serialize(deserialize(x)) must be byte-identical');
  assert.deepEqual(back, sampleLooks.map((l) => LK.normalizeLook(l)));
  // wrappers accepted
  assert.equal(LK.serializeLookLibrary({ entries: sampleLooks }), json);
  assert.equal(LK.serializeLookLibrary({ looks: sampleLooks }), json);
});

test('library: deserialize is frozen, BOM tolerated, object input accepted', () => {
  const json = LK.serializeLookLibrary(sampleLooks);
  const back = LK.deserializeLookLibrary(json);
  assert.ok(Object.isFrozen(back));
  assert.ok(back.every((l) => Object.isFrozen(l) && Object.isFrozen(l.patch)));
  assert.deepEqual(LK.deserializeLookLibrary('\ufeff' + json), back);
  assert.deepEqual(LK.deserializeLookLibrary(JSON.parse(json)), back);
  // round-tripped looks still drive lookToColorModel
  assert.deepEqual(LK.lookToColorModel('noirCube', { looks: back }), { contrast: 0.2, lut: { custom: 'C:\\looks\\noir.cube' } });
});

test('library: ALL-OR-NOTHING - one bad entry or duplicate id refuses everything', () => {
  assert.throws(() => LK.deserializeLookLibrary('not json'), /not valid JSON/);
  assert.throws(() => LK.deserializeLookLibrary('42'), /expected a library object/);
  assert.throws(() => LK.deserializeLookLibrary(JSON.stringify({ format: 'other', version: 1, looks: [] })), /format must be/);
  assert.throws(() => LK.deserializeLookLibrary(JSON.stringify({ format: 'novacut-look-library', version: 99, looks: [] })), /unsupported library version/);
  assert.throws(() => LK.deserializeLookLibrary(JSON.stringify({ format: 'novacut-look-library', version: 1, looks: 'x' })), /must be an array/);
  assert.throws(() => LK.deserializeLookLibrary(JSON.stringify({ format: 'novacut-look-library', version: 1, looks: [{ id: 'a', name: 'A', category: 'creative', patch: {} }, { name: 'no id' }] })), /whole library is refused/);
  assert.throws(() => LK.deserializeLookLibrary(JSON.stringify({ format: 'novacut-look-library', version: 1, looks: [{ id: 'a', patch: {} }, { id: 'a', patch: {} }] })), /duplicate look id/);
  assert.throws(() => LK.serializeLookLibrary('nope'), /expects an array/);
  assert.throws(() => LK.serializeLookLibrary([sampleLooks[0], { name: 'no id' }]), /whole library is refused/);
  assert.throws(() => LK.serializeLookLibrary([sampleLooks[0], sampleLooks[0]]), /duplicate look id/);
});

// ---------------------------------------------------------------------------
// 7. applyLooksToGroup (S74 group grading)
// ---------------------------------------------------------------------------

test('group: patches every state, forces on true, keeps unpatched base keys', () => {
  const out = LK.applyLooksToGroup('tealOrange', [
    { on: false, exposure: 0.4 },
    { on: true, temperature: -0.5 }
  ]);
  assert.equal(out.length, 2);
  assert.deepEqual(out[0], { on: true, exposure: 0.4, contrast: 0.08, saturation: 0.05, temperature: 0, lut: 'teal-orange' });
  assert.deepEqual(out[1], { on: true, exposure: 0, contrast: 0.08, saturation: 0.05, temperature: -0.5, lut: 'teal-orange' });
  assert.ok(Object.isFrozen(out) && out.every((s) => Object.isFrozen(s)));
});

test('group: junk states normalize to defaults with index-prefixed warnings', () => {
  const { warns, fn } = collectWarns();
  const out = LK.applyLooksToGroup('bwClassic', [undefined, 'junk', { exposure: '0.2', contrast: 5 }], { warn: fn });
  assert.equal(out.length, 3);
  // undefined -> defaults silently (legacy-absent semantics), then patched
  assert.deepEqual(out[0], { on: true, contrast: 0.12, exposure: 0, saturation: 0, temperature: 0, lut: 'bw-classic' });
  // junk state -> defaults with a warning
  assert.equal(out[1].on, true);
  assert.ok(warns.some((m) => /^colorStates\[1\]: color field is not an object/.test(m)), JSON.stringify(warns));
  // numeric-string knob coerces and survives (the patch mentions no exposure);
  // the base contrast 5 is clamped (WITH a warning) during the base repair,
  // then bwClassic's patch contrast 0.12 OVERRIDES it (patch semantics)
  assert.equal(out[2].exposure, 0.2);
  assert.equal(out[2].contrast, 0.12);
  assert.ok(warns.some((m) => /^colorStates\[2\]: contrast 5 clamped to 1\./.test(m)), JSON.stringify(warns));
});

test('group: frozen inputs -> purity + determinism (results deep-frozen, inputs untouched)', () => {
  const states = [{ on: false, exposure: 0.2 }, { lut: 'cool-movie' }, 'junk', undefined];
  const snapshot = structuredClone(states);
  const frozen = deepFreeze(states);
  const a = LK.applyLooksToGroup('vintageFilm', frozen);
  const b = LK.applyLooksToGroup('vintageFilm', frozen);
  assert.deepEqual(a, b, 'determinism');
  assert.deepEqual(states, snapshot, 'frozen inputs are never mutated');
  assert.ok(Object.isFrozen(a) && a.every((s) => Object.isFrozen(s)));
  // the unfrozen run gives the identical result
  assert.deepEqual(LK.applyLooksToGroup('vintageFilm', snapshot), a);
  // registry itself is untouched
  assert.equal(LK.lookById('vintageFilm').patch.lut, 'vintage-fade');
});

test('group: throws on an unknown look or a non-array state list (never half-applies)', () => {
  assert.throws(() => LK.applyLooksToGroup('nope', [{}]), /refuses look "nope"/);
  assert.throws(() => LK.applyLooksToGroup(null, [{}]), /refuses look/);
  assert.throws(() => LK.applyLooksToGroup('tealOrange', 'nope'), /expects an array/);
  assert.throws(() => LK.applyLooksToGroup('tealOrange', null), /expects an array/);
});

test('group: custom look library + LUT library compose end-to-end', () => {
  const looks = LK.deserializeLookLibrary(LK.serializeLookLibrary(sampleLooks));
  const out = LK.applyLooksToGroup('noirCube', [{}, { exposure: 0.3 }], { looks });
  for (const s of out) {
    assert.equal(s.on, true);
    assert.equal(s.contrast, 0.2);
    assert.deepEqual(s.lut, { custom: 'C:\\looks\\noir.cube' });
  }
  assert.equal(out[1].exposure, 0.3, 'noirCube mentions no exposure - the base survives');
  const lib = LK.applyLooksToGroup('libraryRef', [{}], { looks, library: sampleLutLibrary });
  assert.deepEqual(lib[0].lut, { custom: '/home/me/rec601.cube' });
});

// ---------------------------------------------------------------------------
// 8. cross-engine purity sweep
// ---------------------------------------------------------------------------

test('purity: repeated calls are deep-equal; LOOKS registry survives every entry point', () => {
  const registryBefore = JSON.parse(JSON.stringify(LK.LOOKS));
  for (const l of LK.LOOKS) {
    assert.deepEqual(LK.lookToColorModel(l.id), LK.lookToColorModel(l.id));
    LK.applyLooksToGroup(l.id, [{}, 'junk', { exposure: 2 }]);
  }
  LK.serializeLookLibrary(sampleLooks);
  LK.deserializeLookLibrary(LK.serializeLookLibrary(sampleLooks));
  for (const junk of [null, 42, {}, 'x', []]) LK.normalizeLook(junk);
  assert.deepEqual(JSON.parse(JSON.stringify(LK.LOOKS)), registryBefore, 'the registry is immutable');
  // every look id round-trips through the full pipeline without throwing
  for (const l of LK.LOOKS) {
    const patch = LK.lookToColorModel(l.id);
    const [state] = LK.applyLooksToGroup(l.id, [C.COLOR_DEFAULTS]);
    assert.equal(state.on, true);
    for (const key of ['exposure', 'contrast', 'saturation', 'temperature']) {
      if (patch[key] !== undefined) assert.equal(state[key], patch[key]);
    }
    if (patch.lut !== undefined) assert.deepEqual(state.lut, patch.lut);
  }
});