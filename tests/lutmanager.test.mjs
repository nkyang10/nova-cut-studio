// tests/lutmanager.test.mjs - Sprint 70A LUT Management engine contract
// (task-117). Hermetic: everything runs in-process against the pure ESM
// modules; the only external dependency is the bundled FFmpeg for the
// EMPIRICAL blend-shape tests (skipped when node_modules is absent), which
// prove the shipped mix-weights shape bit-exactly: i=0 renders identical to
// the un-graded source, i=1 identical to the plain lut3d chain, mid values
// interpolate exactly linearly (the probes that selected mix over
// blend=all_opacity - see the lutmanager.js header).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import nodePath from 'node:path';
import { spawnSync } from 'node:child_process';
import { ROOT, core, FFMPEG } from './helpers.mjs';

const C = await core('color');
const LM = await core('lutmanager');
const U = await core('util');

// A small, obviously-valid cube for structural tests (size 2 -> 8 grid points).
const cube2 = (fn) => {
  const lines = ['TITLE "test"', 'LUT_3D_SIZE 2'];
  for (let k = 0; k < 2; k++) {
    for (let j = 0; j < 2; j++) {
      for (let i = 0; i < 2; i++) lines.push(fn(i / 1, j / 1, k / 1).map((v) => v.toFixed(6)).join(' '));
    }
  }
  return lines.join('\n') + '\n';
};
const identity2 = cube2((r, g, b) => [r, g, b]);
const tealText = C.lutById('teal-orange').cubeText(); // the real 16^3 pack cube

// ---------------------------------------------------------------------------
// 1. validateCubeLut - valid files
// ---------------------------------------------------------------------------

test('validateCubeLut: valid pack cube (teal-orange, size 16)', () => {
  const v = LM.validateCubeLut(tealText);
  assert.equal(v.ok, true, `errors: ${JSON.stringify(v.errors)}`);
  assert.equal(v.size, 16);
  assert.deepEqual(v.errors, []);
  assert.deepEqual(v.warnings, []);
});

test('validateCubeLut: minimal valid size-2 cube', () => {
  const v = LM.validateCubeLut(identity2);
  assert.equal(v.ok, true, `errors: ${JSON.stringify(v.errors)}`);
  assert.equal(v.size, 2);
});

test('validateCubeLut: BOM + CRLF + comments + DOMAIN + TITLE-after-size are accepted', () => {
  // color.js header + probes: ffmpeg skips blank/#/TITLE/DOMAIN_* between data
  // lines and accepts BOM/CRLF; none of these is a deviation.
  const text = '\ufeffTITLE "t"\r\n# a comment\r\nLUT_3D_SIZE 2\r\nDOMAIN_MIN 0 0 0\r\nDOMAIN_MAX 1 1 1\r\nTITLE "after"\r\n0.000000 0.000000 0.000000\r\n' +
    identity2.split('\n').slice(3).join('\r\n'); // data lines 2..8 of identity2
  const v = LM.validateCubeLut(text);
  assert.equal(v.ok, true, `errors: ${JSON.stringify(v.errors)}`);
  assert.equal(v.size, 2);
  assert.deepEqual(v.warnings, []);
});

// ---------------------------------------------------------------------------
// 2. validateCubeLut - malformed files are refused with a reason
// ---------------------------------------------------------------------------

test('validateCubeLut: empty / junk input refused', () => {
  for (const junk of ['', '   \n\t ', null, undefined, 42, true, [], {}]) {
    const v = LM.validateCubeLut(junk);
    assert.equal(v.ok, false, `junk ${JSON.stringify(junk)} must be refused`);
    assert.ok(v.errors.length > 0, `errors expected for ${JSON.stringify(junk)}`);
    assert.equal(typeof v.size, 'undefined');
  }
});

test('validateCubeLut: missing LUT_3D_SIZE refused', () => {
  const v = LM.validateCubeLut('TITLE "t"\n0.5 0.5 0.5\n');
  assert.equal(v.ok, false);
  assert.ok(v.errors.some((e) => /no LUT_3D_SIZE/i.test(e)), JSON.stringify(v.errors));
});

test('validateCubeLut: malformed / out-of-range size refused', () => {
  const noNum = LM.validateCubeLut('LUT_3D_SIZE\n0.5 0.5 0.5\n');
  assert.equal(noNum.ok, false);
  assert.ok(noNum.errors.some((e) => /integer/i.test(e)), JSON.stringify(noNum.errors));
  const frac = LM.validateCubeLut('LUT_3D_SIZE 2.5\n');
  assert.equal(frac.ok, false);
  const one = LM.validateCubeLut('LUT_3D_SIZE 1\n0.5 0.5 0.5\n'); // ffmpeg rejects size 1 (probed)
  assert.equal(one.ok, false);
  assert.ok(one.errors.some((e) => /minimum/i.test(e)), JSON.stringify(one.errors));
  const huge = LM.validateCubeLut(`LUT_3D_SIZE ${LM.LUT_LIMITS.sizeMax + 1}\n`);
  assert.equal(huge.ok, false);
  assert.ok(huge.errors.some((e) => /maximum/i.test(e)), JSON.stringify(huge.errors));
  const dup = LM.validateCubeLut(`LUT_3D_SIZE 2\nLUT_3D_SIZE 2\n`);
  assert.equal(dup.ok, false);
  assert.ok(dup.errors.some((e) => /duplicate/i.test(e)), JSON.stringify(dup.errors));
});

test('validateCubeLut: truncated grid refused (never half-applies)', () => {
  // size 2 needs 8 data lines; drop the last 3.
  const text = 'LUT_3D_SIZE 2\n0 0 0\n0 0 1\n0 1 0\n0 1 1\n1 0 0\n1 0 1\n1 1 0\n';
  const v = LM.validateCubeLut(text);
  assert.equal(v.ok, false);
  assert.ok(v.errors.some((e) => /truncated/i.test(e) && /7 data line/.test(e)), JSON.stringify(v.errors));
  // a real pack cube truncated by 10 lines must also refuse
  const lines = tealText.split('\n');
  const trunc = lines.slice(0, lines.length - 11).join('\n');
  const vt = LM.validateCubeLut(trunc);
  assert.equal(vt.ok, false);
  assert.ok(vt.errors.some((e) => /truncated/i.test(e)));
});

test('validateCubeLut: bad data lines refused', () => {
  const nonNumeric = LM.validateCubeLut('LUT_3D_SIZE 2\n' + Array.from({ length: 7 }, () => '0 0 0').join('\n') + '\na b c\n');
  assert.equal(nonNumeric.ok, false);
  assert.ok(nonNumeric.errors.some((e) => /not a finite number/i.test(e)), JSON.stringify(nonNumeric.errors));
  const twoValues = LM.validateCubeLut('LUT_3D_SIZE 2\n' + Array.from({ length: 7 }, () => '0 0 0').join('\n') + '\n0.5 0.5\n');
  assert.equal(twoValues.ok, false); // ffmpeg fails on short data lines (probed)
  assert.ok(twoValues.errors.some((e) => /expected 3/i.test(e)), JSON.stringify(twoValues.errors));
});

test('validateCubeLut: LOOK_NAME after LUT_3D_SIZE refused (ffmpeg aborts)', () => {
  const v = LM.validateCubeLut('TITLE "t"\nLUT_3D_SIZE 2\nLOOK_NAME "x"\n0 0 0\n');
  assert.equal(v.ok, false);
  assert.ok(v.errors.some((e) => /LOOK_NAME after LUT_3D_SIZE/i.test(e)), JSON.stringify(v.errors));
});

// ---------------------------------------------------------------------------
// 3. validateCubeLut - tolerated deviations are warnings, not errors
// ---------------------------------------------------------------------------

test('validateCubeLut: out-of-range values warn (ffmpeg clamps - probed bit-exact)', () => {
  const text = 'LUT_3D_SIZE 2\n' + Array.from({ length: 8 }, (_, i) => (i === 0 ? '1.5 0 0' : '0 0 0')).join('\n') + '\n';
  const v = LM.validateCubeLut(text);
  assert.equal(v.ok, true, `errors: ${JSON.stringify(v.errors)}`);
  assert.ok(v.warnings.some((w) => /outside 0..1/i.test(w) && /clamps/i.test(w)), JSON.stringify(v.warnings));
  const neg = LM.validateCubeLut('LUT_3D_SIZE 2\n' + Array.from({ length: 8 }, (_, i) => (i === 0 ? '-0.2 0 0' : '0 0 0')).join('\n') + '\n');
  assert.equal(neg.ok, true);
  assert.ok(neg.warnings.some((w) => /outside 0..1/i.test(w)));
});

test('validateCubeLut: extra data lines / extra tokens / pre-size junk warn', () => {
  const extra = LM.validateCubeLut(identity2 + '0.5 0.5 0.5\n'); // 9 lines for size 2
  assert.equal(extra.ok, true);
  assert.ok(extra.warnings.some((w) => /extra data line/i.test(w)), JSON.stringify(extra.warnings));
  const fourTokens = LM.validateCubeLut('LUT_3D_SIZE 2\n' + Array.from({ length: 8 }, (_, i) => (i === 0 ? '0 0 0 0.9' : '0 0 0')).join('\n') + '\n');
  assert.equal(fourTokens.ok, true); // ffmpeg reads the first 3 (probed)
  assert.ok(fourTokens.warnings.some((w) => /first 3/i.test(w)), JSON.stringify(fourTokens.warnings));
  const preSize = LM.validateCubeLut('0.5 0.5 0.5\n' + identity2); // outer scan ignores it
  assert.equal(preSize.ok, true);
  assert.ok(preSize.warnings.some((w) => /before LUT_3D_SIZE/i.test(w)), JSON.stringify(preSize.warnings));
});

test('validateCubeLut: error/warning lists are capped with a summary line', () => {
  // a huge file of garbage data lines: errors cap at LUT_LIMITS.maxErrors
  const bad = 'LUT_3D_SIZE 2\n' + Array.from({ length: 200 }, () => 'x y z').join('\n') + '\n';
  const v = LM.validateCubeLut(bad);
  assert.equal(v.ok, false);
  assert.ok(v.errors.length <= LM.LUT_LIMITS.maxErrors + 1, `errors length ${v.errors.length}`);
  assert.ok(v.errors.some((e) => /more error/i.test(e)), JSON.stringify(v.errors.slice(-2)));
});

// ---------------------------------------------------------------------------
// 4. validateLutFile - path-or-text, injected reader, .cube gate
// ---------------------------------------------------------------------------

test('validateLutFile: text mode', () => {
  const v = LM.validateLutFile(tealText);
  assert.equal(v.ok, true);
  assert.equal(v.size, 16);
  const bad = LM.validateLutFile('TITLE "t"\n');
  assert.equal(bad.ok, false);
});

test('validateLutFile: path mode uses opts.readText (no fs in the engine)', () => {
  const p = 'C:\\Users\\me\\looks\\teal.cube';
  const ok = LM.validateLutFile(p, { readText: () => tealText });
  assert.equal(ok.ok, true);
  assert.equal(ok.size, 16);
  // missing reader -> error result, never a throw
  const noReader = LM.validateLutFile(p);
  assert.equal(noReader.ok, false);
  assert.ok(noReader.errors.some((e) => /readText/i.test(e)), JSON.stringify(noReader.errors));
  // throwing reader -> error result
  const threw = LM.validateLutFile(p, { readText: () => { throw new Error('ENOENT'); } });
  assert.equal(threw.ok, false);
  assert.ok(threw.errors.some((e) => /ENOENT/.test(e)), JSON.stringify(threw.errors));
});

test('validateLutFile: only .cube paths are wired (color.js rule)', () => {
  for (const bad of ['C:\\x\\look.dat', 'C:\\x\\look.txt', 'C:\\x\\look.3dl']) {
    const v = LM.validateLutFile(bad, { readText: () => tealText });
    assert.equal(v.ok, false, `${bad} must be refused`);
    assert.ok(v.errors.some((e) => /not a \.cube file/i.test(e)), JSON.stringify(v.errors));
  }
  const objBad = LM.validateLutFile({ path: 'C:\\x\\y.txt', text: tealText });
  assert.equal(objBad.ok, false);
  const objGood = LM.validateLutFile({ path: 'C:\\x\\y.cube', text: tealText });
  assert.equal(objGood.ok, true);
});

test('validateLutFile: junk input refused without throwing', () => {
  for (const junk of [42, null, undefined, true, []]) {
    const v = LM.validateLutFile(junk);
    assert.equal(v.ok, false);
    assert.ok(v.errors.length > 0);
  }
});

// ---------------------------------------------------------------------------
// 5. library entry shape + normalizeLutEntry
// ---------------------------------------------------------------------------

test('normalizeLutEntry: the four kinds, canonical key order', () => {
  const entries = [
    { id: 'look-teal', name: 'Teal', kind: 'pack', path: '' },
    { id: 'my-cube', name: 'My Cube', kind: 'custom', path: 'C:\\looks\\mine.cube' },
    { id: 'rec709', name: '709->601', kind: 'conversion', path: '/home/me/rec601.cube' },
    { id: 'dev-look', name: 'Dev', kind: 'creative', path: '\\\\server\\share\\dev.cube' }
  ];
  for (const e of entries) {
    const n = LM.normalizeLutEntry(e);
    assert.ok(n, `entry ${e.id} must be accepted`);
    assert.deepEqual(Object.keys(n), ['id', 'name', 'path', 'kind']);
    assert.equal(n.kind, e.kind);
    assert.ok(Object.isFrozen(n));
  }
});

test('normalizeLutEntry: repairs (name -> id, junk kind -> custom, intensity rules)', () => {
  const warns = [];
  const w = (m) => warns.push(m);
  const noName = LM.normalizeLutEntry({ id: 'abc', kind: 'custom', path: 'C:\\a.cube' }, w);
  assert.equal(noName.name, 'abc');
  const junkKind = LM.normalizeLutEntry({ id: 'abc', name: 'n', kind: 'banana', path: 'C:\\a.cube' }, w);
  assert.equal(junkKind.kind, 'custom');
  assert.ok(warns.some((m) => /banana/.test(m)));
  // intensity: 1 omitted, partial kept, clamped warned, junk defaulted
  const half = LM.normalizeLutEntry({ id: 'a', kind: 'custom', path: 'C:\\a.cube', intensity: 0.5 });
  assert.equal(half.intensity, 0.5);
  const full = LM.normalizeLutEntry({ id: 'a', kind: 'custom', path: 'C:\\a.cube', intensity: 1 });
  assert.equal('intensity' in full, false);
  const zero = LM.normalizeLutEntry({ id: 'a', kind: 'custom', path: 'C:\\a.cube', intensity: 0 });
  assert.equal(zero.intensity, 0);
  const over = LM.normalizeLutEntry({ id: 'a', kind: 'custom', path: 'C:\\a.cube', intensity: 5 }, w);
  assert.equal('intensity' in over, false); // clamped to 1 -> omitted (the full-LUT default)
  assert.ok(warns.some((m) => /clamped/i.test(m)));
  const junkI = LM.normalizeLutEntry({ id: 'a', kind: 'custom', path: 'C:\\a.cube', intensity: 'abc' }, w);
  assert.equal('intensity' in junkI, false);
});

test('normalizeLutEntry: refusals (no id, bad paths) follow the color.js rules', () => {
  assert.equal(LM.normalizeLutEntry({ name: 'x', kind: 'custom', path: 'C:\\a.cube' }), null);
  assert.equal(LM.normalizeLutEntry(42), null);
  assert.equal(LM.normalizeLutEntry(null), null);
  for (const bad of ['relative/x.cube', 'http://x/y.cube', 'C:\\x\\y.txt', "C:\\o'brien\\x.cube"]) {
    assert.equal(LM.normalizeLutEntry({ id: 'a', kind: 'custom', path: bad }), null, `${bad} must refuse`);
  }
  // pack entries may carry '' (generated in-engine) and drop a junk path
  const packEmpty = LM.normalizeLutEntry({ id: 'teal-orange', kind: 'pack', path: '' });
  assert.deepEqual(packEmpty.path, '');
  const packJunk = LM.normalizeLutEntry({ id: 'x', kind: 'pack', path: 'nope.txt' }, (() => { const a = []; return (m) => a.push(m); })());
  assert.equal(packJunk.path, '');
});

// ---------------------------------------------------------------------------
// 6. library serialize / deserialize
// ---------------------------------------------------------------------------

const sampleLibrary = [
  { id: 'teal-orange', name: 'Teal & Orange', kind: 'pack', path: '' },
  { id: 'my-look', name: 'My Look', kind: 'custom', path: 'C:\\looks\\my.cube', intensity: 0.65 },
  { id: 'rec601', name: 'Rec.601', kind: 'conversion', path: '/home/me/rec601.cube' },
  { id: 'film-dev', name: 'Film Dev', kind: 'creative', path: '\\\\nas\\dev.cube', intensity: 0.25 }
];

test('serializeLutLibrary: envelope shape + byte-stable round-trip', () => {
  const json = LM.serializeLutLibrary(sampleLibrary);
  const doc = JSON.parse(json);
  assert.equal(doc.format, 'novacut-lut-library');
  assert.equal(doc.version, 1);
  assert.equal(doc.luts.length, 4);
  assert.deepEqual(Object.keys(doc.luts[1]), ['id', 'name', 'path', 'kind', 'intensity']);
  // determinism: the same library serialises to the identical byte string
  assert.equal(LM.serializeLutLibrary(sampleLibrary), json);
  const back = LM.deserializeLutLibrary(json);
  assert.equal(LM.serializeLutLibrary(back), json, 'serialize(deserialize(x)) must be byte-identical');
  assert.deepEqual(back, sampleLibrary.map((e) => LM.normalizeLutEntry(e)));
});

test('deserializeLutLibrary: frozen result, BOM tolerated, junk refused', () => {
  const json = LM.serializeLutLibrary(sampleLibrary);
  const back = LM.deserializeLutLibrary(json);
  assert.ok(Object.isFrozen(back));
  assert.ok(back.every((e) => Object.isFrozen(e)));
  const bom = LM.deserializeLutLibrary('\ufeff' + json);
  assert.deepEqual(bom, back);
  assert.throws(() => LM.deserializeLutLibrary('not json'), /not valid JSON/);
  assert.throws(() => LM.deserializeLutLibrary('42'), /expected a library object/);
  assert.throws(() => LM.deserializeLutLibrary(JSON.stringify({ format: 'other', version: 1, luts: [] })), /format must be/);
  assert.throws(() => LM.deserializeLutLibrary(JSON.stringify({ format: 'novacut-lut-library', version: 99, luts: [] })), /unsupported library version/);
  assert.throws(() => LM.deserializeLutLibrary(JSON.stringify({ format: 'novacut-lut-library', version: 1, luts: 'x' })), /must be an array/);
  assert.throws(() => LM.serializeLutLibrary('nope'), /expects an array/);
  assert.throws(() => LM.serializeLutLibrary([{ id: 'a', kind: 'custom', path: 'C:\\a.cube' }, { id: 'a', kind: 'pack', path: '' }]), /duplicate LUT id/);
  assert.throws(() => LM.deserializeLutLibrary(JSON.stringify({ format: 'novacut-lut-library', version: 1, luts: [{ id: 'a' }] })), /whole library is refused/);
});

test('library: __proto__ keys in untrusted JSON can never leak', () => {
  const evil = JSON.stringify({ format: 'novacut-lut-library', version: 1, luts: [{ id: 'a', kind: 'custom', path: 'C:\\a.cube', __proto__: { polluted: true }, constructor: {} }] });
  const back = LM.deserializeLutLibrary(evil);
  assert.deepEqual(Object.keys(back[0]), ['id', 'name', 'path', 'kind']);
  assert.equal(back[0].polluted, undefined);
  assert.equal({}.polluted, undefined);
  assert.equal(Object.prototype.polluted, undefined);
});

test('lutEntryById: arrays and {entries}/{luts} wrappers', () => {
  const lib = LM.deserializeLutLibrary(LM.serializeLutLibrary(sampleLibrary));
  assert.equal(LM.lutEntryById(lib, 'my-look').intensity, 0.65);
  assert.equal(LM.lutEntryById({ entries: lib }, 'rec601').kind, 'conversion');
  assert.equal(LM.lutEntryById({ luts: lib }, 'film-dev').kind, 'creative');
  assert.equal(LM.lutEntryById(lib, 'nope'), null);
  assert.equal(LM.lutEntryById(null, 'x'), null);
});

// ---------------------------------------------------------------------------
// 7. lutIntensityArgs - the empirically verified blend shape
// ---------------------------------------------------------------------------

const CUBE = 'C:\\looks\\teal.cube';

test('lutIntensityArgs: intensity 0 and junk degrade to no filters', () => {
  const zero = LM.lutIntensityArgs({ custom: CUBE }, 0, {});
  assert.deepEqual(zero.filters, []);
  assert.deepEqual(zero.warnings, []);
  const junk = LM.lutIntensityArgs({ custom: CUBE }, 'abc', {});
  assert.deepEqual(junk.filters, []);
  assert.ok(junk.warnings.some((w) => /not a finite number/i.test(w)));
  const neg = LM.lutIntensityArgs({ custom: CUBE }, -1, {});
  assert.deepEqual(neg.filters, []);
  assert.ok(neg.warnings.some((w) => /clamped/i.test(w)));
});

test('lutIntensityArgs: intensity 1 is the plain lut3d filter, byte-identical to buildColorFilters', () => {
  const mine = LM.lutIntensityArgs({ custom: CUBE }, 1, {});
  assert.equal(mine.filters.length, 1);
  assert.match(mine.filters[0], /^lut3d=file='/);
  const theirs = C.buildColorFilters({ on: true, lut: { custom: CUBE } }, {}).filters;
  assert.deepEqual(mine.filters, theirs, 'full-strength output must be byte-identical to the S10 builder');
  const over = LM.lutIntensityArgs({ custom: CUBE }, 2, {});
  assert.deepEqual(over.filters, mine.filters);
  assert.ok(over.warnings.some((w) => /clamped/i.test(w)));
});

test('lutIntensityArgs: partial intensity emits the split/lut3d/mix segment', () => {
  const r = LM.lutIntensityArgs({ custom: CUBE }, 0.5, {});
  assert.equal(r.filters.length, 1);
  const seg = r.filters[0];
  assert.match(seg, /^\[0:v\]split=2\[lutmixsrc\]\[lutmixwork\];/);
  assert.match(seg, /\[lutmixwork\]lut3d=file='/);
  assert.match(seg, /\[lutmixlut\]\[lutmixsrc\]mix=weights='0\.5000 0\.5000'\[lutmixout\]$/);
  assert.ok(Object.isFrozen(r) && Object.isFrozen(r.filters));
  // determinism
  assert.deepEqual(LM.lutIntensityArgs({ custom: CUBE }, 0.5, {}), r);
  // custom label prefix + input label
  const custom = LM.lutIntensityArgs({ custom: CUBE }, 0.25, { labelPrefix: 'mix1', inputLabel: '1:v' });
  assert.match(custom.filters[0], /^\[1:v\]split=2\[mix1src\]/);
  assert.match(custom.filters[0], /mix=weights='0\.2500 0\.7500'\[mix1out\]$/);
  // junk labels fall back with a warning
  const junkLabels = LM.lutIntensityArgs({ custom: CUBE }, 0.5, { labelPrefix: 'bad;prefix', inputLabel: 'x]y' });
  assert.match(junkLabels.filters[0], /^\[0:v\]split=2\[lutmixsrc\]/);
  assert.equal(junkLabels.warnings.length, 2);
});

test('lutIntensityArgs: LUT reference resolution (pack ids, textFiles, path rules)', () => {
  // 'none' is a clean no-op, never a warning
  const none = LM.lutIntensityArgs('none', 0.5, {});
  assert.deepEqual(none.filters, []);
  assert.deepEqual(none.warnings, []);
  // unknown pack id
  const unknown = LM.lutIntensityArgs('no-such-lut', 0.5, {});
  assert.deepEqual(unknown.filters, []);
  assert.ok(unknown.warnings.some((w) => /unknown/i.test(w)));
  // known pack id needs the prepared .cube file (color.js text channel contract)
  const noPrep = LM.lutIntensityArgs('teal-orange', 0.5, {});
  assert.deepEqual(noPrep.filters, []);
  assert.ok(noPrep.warnings.some((w) => /no prepared \.cube file/i.test(w)));
  const prep = LM.lutIntensityArgs('teal-orange', 0.5, { textFiles: { 'lut:teal-orange': 'C:\\tmp\\teal.cube' } });
  assert.equal(prep.filters.length, 1);
  assert.match(prep.filters[0], /lut3d=file='C\\:\/tmp\/teal\.cube'/); // escapeFilterPath escapes the drive colon
  const prepBad = LM.lutIntensityArgs('teal-orange', 0.5, { textFiles: { 'lut:teal-orange': 'C:\\tmp\\teal.txt' } });
  assert.deepEqual(prepBad.filters, []);
  // custom path rules (color.js customLutPathProblem mirror)
  for (const bad of ["C:\\o'brien\\x.cube", 'relative/x.cube', 'http://x/y.cube']) {
    const r = LM.lutIntensityArgs({ custom: bad }, 0.5, {});
    assert.deepEqual(r.filters, [], `${bad} must be refused`);
    assert.ok(r.warnings.length > 0);
  }
  // library entry objects
  const entry = LM.normalizeLutEntry(sampleLibrary[1]);
  const r = LM.lutIntensityArgs(entry, 0.5, {});
  assert.equal(r.filters.length, 1);
  assert.match(r.filters[0], /lut3d=file='C\\:\/looks\/my\.cube'/);
  // pack library entry -> pack branch on its id
  const packEntry = LM.normalizeLutEntry(sampleLibrary[0]);
  const rp = LM.lutIntensityArgs(packEntry, 0.5, { textFiles: { 'lut:teal-orange': 'C:\\tmp\\teal.cube' } });
  assert.equal(rp.filters.length, 1);
  // junk lut values
  for (const junk of [42, true, [], { nope: 1 }]) {
    const rj = LM.lutIntensityArgs(junk, 0.5, {});
    assert.deepEqual(rj.filters, []);
    assert.ok(rj.warnings.length > 0, `warning expected for ${JSON.stringify(junk)}`);
  }
});

// ---------------------------------------------------------------------------
// 8. compose with color.js's lut field
// ---------------------------------------------------------------------------

test('entryToColorLut: pack -> id, file kinds -> {custom}, junk -> none', () => {
  assert.equal(LM.entryToColorLut(LM.normalizeLutEntry(sampleLibrary[0])), 'teal-orange');
  assert.deepEqual(LM.entryToColorLut(LM.normalizeLutEntry(sampleLibrary[1])), { custom: 'C:\\looks\\my.cube' });
  assert.equal(LM.entryToColorLut({ id: 'x', kind: 'pack' }), 'x');
  assert.equal(LM.entryToColorLut({ id: 'none', kind: 'pack' }), 'none');
  assert.equal(LM.entryToColorLut({ id: 'x', kind: 'custom', path: 'relative.cube' }), 'none');
  assert.equal(LM.entryToColorLut(42), 'none');
});

test('composeClipColor: library feeds clip.color.lut, input never mutated', () => {
  const lib = LM.deserializeLutLibrary(LM.serializeLutLibrary(sampleLibrary));
  const state = Object.freeze({ on: false, exposure: 0.2, contrast: 0, saturation: 0, temperature: 0, lut: 'none' });
  const frozenBefore = JSON.stringify(state);

  const byPackId = LM.composeClipColor(state, 'teal-orange');
  assert.equal(byPackId.lut, 'teal-orange');
  assert.equal(byPackId.on, true);
  assert.equal(byPackId.exposure, 0.2, 'existing knobs are preserved');

  const byEntryId = LM.composeClipColor(state, 'my-look', { library: lib });
  assert.deepEqual(byEntryId.lut, { custom: 'C:\\looks\\my.cube' });
  assert.equal(byEntryId.on, true);

  const byEntry = LM.composeClipColor(state, lib[2]);
  assert.deepEqual(byEntry.lut, { custom: '/home/me/rec601.cube' });

  const customObj = LM.composeClipColor(state, { custom: 'C:\\a\\b.cube' });
  assert.deepEqual(customObj.lut, { custom: 'C:\\a\\b.cube' });

  const warns = [];
  const unknown = LM.composeClipColor(state, 'nope', { library: lib, warn: (m) => warns.push(m) });
  assert.equal(unknown.lut, 'none');
  assert.ok(warns.some((m) => /not a known LUT or library entry/.test(m)));

  const junk = LM.composeClipColor(state, 42, { warn: (m) => warns.push(m) });
  assert.equal(junk.lut, 'none');
  assert.ok(warns.some((m) => /not a string or object/.test(m)));

  // the composed value is exactly what color.js accepts at load time
  assert.deepEqual(C.normalizeLut(byEntryId.lut), byEntryId.lut);
  assert.deepEqual(C.normalizeLut(byPackId.lut), byPackId.lut);
  // purity: input untouched, result frozen
  assert.equal(JSON.stringify(state), frozenBefore);
  assert.ok(Object.isFrozen(byPackId) && Object.isFrozen(byEntryId));
  assert.equal(state.on, false, 'the input object must keep its own on value');
});

test('composeClipColor: junk color state degrades through color.js rules', () => {
  const warns = [];
  const r = LM.composeClipColor('junk', 'teal-orange', { warn: (m) => warns.push(m) });
  assert.equal(r.on, true);
  assert.equal(r.lut, 'teal-orange');
  assert.deepEqual({ on: r.on, exposure: r.exposure, contrast: r.contrast, saturation: r.saturation, temperature: r.temperature, lut: r.lut },
    { ...C.COLOR_DEFAULTS, on: true, lut: 'teal-orange' });
});

// ---------------------------------------------------------------------------
// 9. purity / determinism sweep
// ---------------------------------------------------------------------------

test('purity: frozen inputs are never mutated, results are frozen, repeats are equal', () => {
  const lib = Object.freeze(sampleLibrary.map((e) => Object.freeze({ ...e })));
  const before = JSON.stringify(lib);
  const json1 = LM.serializeLutLibrary(lib);
  const json2 = LM.serializeLutLibrary(lib);
  assert.equal(json1, json2);
  assert.equal(JSON.stringify(lib), before);
  const d1 = LM.deserializeLutLibrary(json1);
  const d2 = LM.deserializeLutLibrary(json1);
  assert.deepEqual(d1, d2);
  const v1 = LM.validateCubeLut(tealText);
  const v2 = LM.validateCubeLut(tealText);
  assert.deepEqual(v1, v2);
  assert.ok(Object.isFrozen(v1) && Object.isFrozen(v1.errors) && Object.isFrozen(v1.warnings));
  const a1 = LM.lutIntensityArgs({ custom: CUBE }, 0.375, {});
  const a2 = LM.lutIntensityArgs({ custom: CUBE }, 0.375, {});
  assert.deepEqual(a1, a2);
});

// ---------------------------------------------------------------------------
// 10. EMPIRICAL (bundled FFmpeg 6.1.1): the shipped mix shape is bit-exact.
// Probes selected mix over blend=all_opacity (the blend branch forced yuv444p
// and offset both endpoints by +1/channel - lutmanager.js header). Here the
// ENGINE'S OWN fragments are rendered and compared byte-for-byte.
// ---------------------------------------------------------------------------

test('real ffmpeg: intensity blend shape - i=0 no-op, i=1 == plain lut3d, mid linear', {
  skip: !fs.existsSync(FFMPEG) ? 'bundled ffmpeg not available' : false
}, () => {
  const tmp = nodePath.join(ROOT, 'tests', '.tmp', 'lutmanager');
  fs.mkdirSync(tmp, { recursive: true });
  const cubePath = nodePath.join(tmp, 'teal.cube');
  fs.writeFileSync(cubePath, tealText, 'utf8');
  const SRC = 'color=0x4080c0:s=64x64:d=0.4:r=30';

  const render = (script, name) => {
    const scriptPath = nodePath.join(tmp, name + '.txt');
    fs.writeFileSync(scriptPath, script, 'utf8');
    const out = nodePath.join(tmp, name + '.raw');
    const r = spawnSync(FFMPEG, [
      '-hide_banner', '-f', 'lavfi', '-i', SRC,
      '-filter_complex_script', scriptPath, '-map', '[out]',
      '-f', 'rawvideo', '-pix_fmt', 'rgb24', out, '-y'
    ], { encoding: 'utf8' });
    assert.equal(r.status, 0, `${name} render failed:\n${(r.stderr || '').slice(-1200)}`);
    return fs.readFileSync(out);
  };
  const meanR = (buf) => {
    let s = 0; const n = buf.length / 3;
    for (let i = 0; i < buf.length; i += 3) s += buf[i];
    return s / n;
  };

  const base = render('[0:v]null[out]', 'lm-base');
  // i=1: the engine's shortcut fragment must render IDENTICALLY to the plain
  // single-filter lut3d chain (the byte-identity claim above, proven in pixels)
  const fullArgs = LM.lutIntensityArgs({ custom: cubePath }, 1, {});
  const full = render(`[0:v]${fullArgs.filters[0]}[out]`, 'lm-full');
  // i=0: the engine emits NO filters; prove the underlying claim anyway - the
  // mix shape at weight 0 is byte-identical to the un-graded source.
  const zeroMix = render(
    `[0:v]split=2[zsrc][zwork];[zwork]lut3d=file='${U.escapeFilterPath(cubePath)}'[zlut];[zlut][zsrc]mix=weights='0.0000 1.0000'[out]`,
    'lm-zero'
  );
  assert.ok(zeroMix.equals(base), 'mix at i=0 must be byte-identical to the source (the i<=0 skip is exact)');
  // i=1 bit-exactness against a plain lut3d render
  const plainFull = render(`[0:v]lut3d=file='${U.escapeFilterPath(cubePath)}'[out]`, 'lm-plainfull');
  assert.ok(full.equals(plainFull), 'the engine i=1 fragment must equal the plain lut3d render');
  assert.ok(!full.equals(base), 'sanity: the LUT must actually change pixels');
  // mid intensities: the engine's own mix segments interpolate exactly and
  // monotonically between base and full
  const rBase = meanR(base);
  const rFull = meanR(full);
  assert.ok(rFull < rBase, 'sanity: teal-orange dips red on this source');
  let prev = rBase;
  for (const i of [0.25, 0.5, 0.75]) {
    const args = LM.lutIntensityArgs({ custom: cubePath }, i, {});
    // the engine's segment ends at [lutmixout]; the test render maps [out]
    const buf = render(args.filters[0].replace(/\[lutmixout\]$/, '[out]'), `lm-mix-${i}`);
    const r = meanR(buf);
    const expected = rBase + (rFull - rBase) * i;
    assert.ok(Math.abs(r - expected) <= 0.51, `i=${i}: mean R ${r} vs linear ${expected}`);
    assert.ok(r <= prev + 1e-9, `i=${i}: mean R must be monotonic (prev ${prev}, got ${r})`);
    prev = r;
  }
  // the segment survives a longer chain (eq before the split - probed clean)
  const chainArgs = LM.lutIntensityArgs({ custom: cubePath }, 0.5, { labelPrefix: 'lmx' });
  const chainSeg = chainArgs.filters[0].replace(/^\[0:v\]/, '').replace(/\[lmxout\]$/, '[out]');
  const chained = render(`[0:v]eq=contrast=1.2,${chainSeg}`, 'lm-chain');
  assert.ok(chained.length > 0);
});