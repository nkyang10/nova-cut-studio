// tests/ducking.test.mjs - Sprint 62A (task-104): the Ducking Editor &
// Sidechain Routing engine contract. Hermetic: NO ffmpeg dependency (the filter
// strings are pinned against the EMPIRICALLY VERIFIED FFmpeg 6.1.1 sidechain-
// compress option signature - see renderer/js/ducking.js header - and a manual
// render probe proves the emitted strings duck; the suite itself never spawns a
// process). Covers: the ducking control model + normalizeDucking repair, the
// sidechain-compression filter-string shape, sidechain routing resolution,
// default byte-stability with the shipped ducking, determinism, frozen-input
// purity and junk tolerance.
import test from 'node:test';
import assert from 'node:assert/strict';
import { core, track } from './helpers.mjs';

const D = await core('ducking');

// The shipped S5/S40 ducking filter (exporter.js final-mix segment), for the
// byte-parity / default-correspondence assertions.
const SHIPPED_DUCKING = 'sidechaincompress=threshold=0.05:ratio=6:attack=18:release=420:level_sc=1:makeup=1';

function deepFreeze(o) {
  for (const v of Object.values(o)) {
    if (v && typeof v === 'object' && !Object.isFrozen(v)) deepFreeze(v);
  }
  return Object.freeze(o);
}

// =====================================================================
// 1. The ducking control model
// =====================================================================

test('S62-A: DUCKING_DEFAULTS is a frozen constant with the six model fields', () => {
  assert.ok(Object.isFrozen(D.DUCKING_DEFAULTS));
  assert.deepEqual(Object.keys(D.DUCKING_DEFAULTS).sort(),
    ['attack', 'enabled', 'ratio', 'release', 'sidechainSource', 'threshold'].sort());
  assert.equal(D.DUCKING_DEFAULTS.threshold, -26);
  assert.equal(D.DUCKING_DEFAULTS.ratio, 6);
  assert.equal(D.DUCKING_DEFAULTS.attack, 18);
  assert.equal(D.DUCKING_DEFAULTS.release, 420);
  assert.equal(D.DUCKING_DEFAULTS.sidechainSource, 'voice');
  assert.equal(D.DUCKING_DEFAULTS.enabled, true);
});

test('S62-A: DUCKING_SCHEMA is frozen, documented and self-consistent', () => {
  assert.ok(Object.isFrozen(D.DUCKING_SCHEMA));
  for (const [key, spec] of Object.entries(D.DUCKING_SCHEMA)) {
    assert.ok(typeof spec.doc === 'string' && spec.doc.length > 10, `${key}: documented`);
    assert.ok(['number', 'boolean', 'string'].includes(spec.type), `${key}: known type`);
    if (spec.type === 'number') {
      assert.ok(Number.isFinite(spec.min) && Number.isFinite(spec.max), `${key}: finite bounds`);
      assert.ok(spec.min < spec.max, `${key}: min < max`);
      assert.ok(Number.isFinite(spec.default), `${key}: finite default`);
      assert.ok(spec.default >= spec.min && spec.default <= spec.max, `${key}: default in range`);
    } else {
      assert.equal(spec.default, D.DUCKING_DEFAULTS[key], `${key}: default matches`);
    }
  }
  // DUCKING_DEFAULTS is DERIVED from the schema (no drift)
  for (const [key, spec] of Object.entries(D.DUCKING_SCHEMA)) {
    assert.equal(D.DUCKING_DEFAULTS[key], spec.default, `${key}: defaults derived from schema`);
  }
});

test('S62-A: the schema bands are subsets of the verified FFmpeg ranges', () => {
  // sidechaincompress native (FFmpeg 6.1.1 -h filter=): threshold linear
  // 0.000976563..1 == -60..0 dB, ratio 1..20, attack 0.01..2000 ms,
  // release 0.01..9000 ms. A normalized model can never emit out-of-range.
  const s = D.DUCKING_SCHEMA;
  assert.ok(s.threshold.min >= -60 && s.threshold.max <= 0, 'threshold within -60..0 dB');
  assert.ok(s.ratio.min >= 1 && s.ratio.max <= 20, 'ratio within 1..20');
  assert.ok(s.attack.min >= 0.01 && s.attack.max <= 2000, 'attack within 0.01..2000 ms');
  assert.ok(s.release.min >= 0.01 && s.release.max <= 9000, 'release within 0.01..9000 ms');
});

test('S62-A: no editor state (undefined/null) normalizes to exactly DUCKING_DEFAULTS', () => {
  // The "existing ducking behaviour is the DEFAULT" contract, byte-stable.
  assert.deepEqual(D.normalizeDucking(undefined), D.DUCKING_DEFAULTS);
  assert.deepEqual(D.normalizeDucking(null), D.DUCKING_DEFAULTS);
  assert.deepEqual(D.normalizeDucking({}), D.DUCKING_DEFAULTS);
  // ...and silently: no warnings array is even needed, and supplying one stays empty
  const w = [];
  assert.deepEqual(D.normalizeDucking(undefined, w), D.DUCKING_DEFAULTS);
  assert.deepEqual(w, []);
});

test('S62-A: normalizeDucking fills missing fields, clamps and repairs junk', () => {
  const w = [];
  const out = D.normalizeDucking({ threshold: -30, ratio: 3 }, w);
  assert.equal(out.threshold, -30);
  assert.equal(out.ratio, 3);
  assert.equal(out.attack, D.DUCKING_DEFAULTS.attack); // missing -> default
  assert.equal(out.release, D.DUCKING_DEFAULTS.release);
  assert.equal(out.sidechainSource, 'voice');
  assert.equal(out.enabled, true);
  assert.deepEqual(w, []); // clean partial -> no warnings

  // out-of-range clamps with a warning
  const w2 = [];
  const clamped = D.normalizeDucking({ threshold: -200, ratio: 99, attack: -5, release: 1e9 }, w2);
  assert.equal(clamped.threshold, -60);
  assert.equal(clamped.ratio, 20);
  assert.equal(clamped.attack, D.DUCKING_SCHEMA.attack.min);
  assert.equal(clamped.release, D.DUCKING_SCHEMA.release.max);
  assert.equal(w2.length, 4, 'four clamp warnings');

  // non-finite / wrong type -> default with a warning
  const w3 = [];
  const rep = D.normalizeDucking({ threshold: 'abc', ratio: NaN, attack: {}, release: Infinity, enabled: 'yes', sidechainSource: 42 }, w3);
  assert.equal(rep.threshold, D.DUCKING_DEFAULTS.threshold);
  assert.equal(rep.ratio, D.DUCKING_DEFAULTS.ratio);
  assert.equal(rep.attack, D.DUCKING_DEFAULTS.attack);
  assert.equal(rep.release, D.DUCKING_DEFAULTS.release);
  assert.equal(rep.enabled, true);
  assert.equal(rep.sidechainSource, 'voice');
  assert.ok(w3.length >= 6, 'a warning per repaired field');
});

test('S62-A: numeric strings canonicalize; unknown keys are dropped with a warning', () => {
  const w = [];
  const out = D.normalizeDucking({ threshold: '-24', ratio: '4', mystery: 1, extra: 'x' }, w);
  assert.equal(out.threshold, -24); // numeric string accepted
  assert.equal(out.ratio, 4);
  assert.ok(!Object.hasOwn(out, 'mystery') && !Object.hasOwn(out, 'extra'), 'unknown keys dropped');
  assert.ok(w.some(m => m.includes('mystery')) && w.some(m => m.includes('extra')), 'drop warnings');
});

test('S62-A: normalizeDucking is idempotent', () => {
  const a = D.normalizeDucking({ threshold: -22, ratio: 5 });
  const b = D.normalizeDucking(a);
  assert.deepEqual(b, a);
});

// =====================================================================
// 2. The sidechain-compression filter string (empirical shape)
// =====================================================================

test('S62-A: duckingFilterArgs emits the empirically-verified sidechaincompress shape', () => {
  const f = D.duckingFilterArgs(D.DUCKING_DEFAULTS);
  assert.equal(typeof f, 'string');
  assert.ok(f.startsWith('sidechaincompress='), 'sidechaincompress filter');
  // option set + order = byte-parity with the shipped S5/S40 ducking
  assert.equal(
    f,
    'sidechaincompress=threshold=-26dB:ratio=6:attack=18:release=420:level_sc=1:makeup=1'
  );
  // the verified dB-threshold form, ratio/attack/release present, level_sc/makeup pinned
  assert.match(f, /threshold=-26dB/);
  assert.match(f, /ratio=6/);
  assert.match(f, /attack=18/);
  assert.match(f, /release=420/);
  assert.match(f, /level_sc=1/);
  assert.match(f, /makeup=1/);
});

test('S62-A: the default threshold corresponds to the shipped ducking (0.05 linear)', () => {
  // 0.05 linear = -26.02 dB; the model default -26 dB = 0.0501 linear (clean
  // product rounding, functionally identical ducking). ratio/attack/release are
  // EXACT shipped values.
  const linearOfDb = (db) => Math.pow(10, db / 20);
  assert.ok(Math.abs(linearOfDb(D.DUCKING_DEFAULTS.threshold) - 0.05) < 0.001, '-26 dB ~ 0.05 linear');
  assert.equal(D.DUCKING_DEFAULTS.ratio, 6);
  assert.equal(D.DUCKING_DEFAULTS.attack, 18);
  assert.equal(D.DUCKING_DEFAULTS.release, 420);
  // and the shipped filter's non-threshold parameters are reproduced exactly
  const shippedTail = SHIPPED_DUCKING.replace('threshold=0.05', '');
  const emittedTail = D.duckingFilterArgs(D.DUCKING_DEFAULTS).replace('threshold=-26dB', '');
  assert.equal(emittedTail, shippedTail, 'ratio:attack:release:level_sc:makeup byte-parity');
});

test('S62-A: duckingFilterArgs wires the two-input graph when labels are given', () => {
  const f = D.duckingFilterArgs(D.DUCKING_DEFAULTS, { main: 'mus0', sidechain: 'sc0', out: 'duck0' });
  assert.equal(
    f,
    '[mus0][sc0]sidechaincompress=threshold=-26dB:ratio=6:attack=18:release=420:level_sc=1:makeup=1[duck0]'
  );
  // the sidechain (trigger) is the SECOND input - N38 "follow the trigger path"
  assert.ok(f.indexOf('[sc0]') > f.indexOf('[mus0]'), 'sidechain follows main');
});

test('S62-A: duckingFilterArgs returns null when ducking is disabled', () => {
  assert.equal(D.duckingFilterArgs({ ...D.DUCKING_DEFAULTS, enabled: false }), null);
  assert.equal(D.duckingFilterArgs({ enabled: false, threshold: -30 }), null);
});

test('S62-A: duckingFilterArgs repairs junk to the default model (never emits garbage)', () => {
  const junkInputs = [null, undefined, 42, 'duck', [], true, { threshold: 'zzz', ratio: {} }];
  for (const j of junkInputs) {
    const f = D.duckingFilterArgs(j);
    assert.equal(typeof f, 'string', `junk ${JSON.stringify(j)} still yields a string`);
    assert.ok(f.startsWith('sidechaincompress='), `junk ${JSON.stringify(j)} yields a valid filter`);
    assert.ok(!f.includes('NaN') && !f.includes('Infinity') && !f.includes('undefined'),
      `junk ${JSON.stringify(j)} emits no garbage tokens`);
  }
  // a fully-junk model normalizes to the defaults -> the default filter
  assert.equal(D.duckingFilterArgs('nonsense'), D.duckingFilterArgs(D.DUCKING_DEFAULTS));
});

test('S62-A: duckingFilterArgs rejects graph-breaking labels with a warning', () => {
  const w = [];
  const f = D.duckingFilterArgs(D.DUCKING_DEFAULTS, { main: 'mus0];evil', sidechain: 'sc0', out: 'duck0', warnings: w });
  assert.ok(!f.includes('evil'), 'injected label never reaches the graph');
  assert.ok(f.startsWith('sidechaincompress='), 'falls back to the bare filter');
  assert.ok(w.length >= 1, 'a warning is announced');
});

test('S62-A: emitted option values are deterministic and well-formed for any valid model', () => {
  const models = [
    D.DUCKING_DEFAULTS,
    { threshold: -60, ratio: 1, attack: 0.1, release: 1 },
    { threshold: 0, ratio: 20, attack: 500, release: 2000 },
    { threshold: -12.3456789, ratio: 7.5, attack: 22.25, release: 333.333333 }
  ];
  for (const m of models) {
    const f = D.duckingFilterArgs(m);
    // the strict shape already forbids exponent notation (\d+ never matches 'e')
    assert.match(f, /^sidechaincompress=threshold=-?\d+(\.\d+)?dB:ratio=\d+(\.\d+)?:attack=\d+(\.\d+)?:release=\d+(\.\d+)?:level_sc=1:makeup=1$/);
  }
});

// =====================================================================
// 3. Sidechain routing resolution
// =====================================================================

const VOICE = track('voi', 'audio', [], { role: 'voice' });
const MUSIC = track('mus', 'audio', [], { role: 'music' });
const SFX = track('sfx', 'audio', [], { role: 'sfx' });

test('S62-A: resolveSidechainSource matches an explicit track id', () => {
  const w = [];
  const tracks = [MUSIC, VOICE, SFX];
  assert.equal(D.resolveSidechainSource(tracks, 'voi', w), VOICE);
  assert.equal(D.resolveSidechainSource(tracks, 'mus', w), MUSIC);
  assert.deepEqual(w, [], 'a valid id never warns');
});

test('S62-A: resolveSidechainSource matches a role token (case-insensitive)', () => {
  const tracks = [MUSIC, VOICE];
  assert.equal(D.resolveSidechainSource(tracks, 'voice'), VOICE);
  assert.equal(D.resolveSidechainSource(tracks, 'VOICE'), VOICE);
  assert.equal(D.resolveSidechainSource(tracks, 'music'), MUSIC);
});

test('S62-A: resolveSidechainSource defaults to the voice track (shipped behaviour)', () => {
  const tracks = [MUSIC, VOICE, SFX];
  // absent / empty / junk requestedId all fall back to the first voice track
  assert.equal(D.resolveSidechainSource(tracks, undefined), VOICE);
  assert.equal(D.resolveSidechainSource(tracks, null), VOICE);
  assert.equal(D.resolveSidechainSource(tracks, ''), VOICE);
  assert.equal(D.resolveSidechainSource(tracks, '   '), VOICE);
  const w = [];
  assert.equal(D.resolveSidechainSource(tracks, 42, w), VOICE);
  assert.ok(w.length >= 1, 'a non-string requestedId warns');
});

test('S62-A: an unmatched requestedId warns and falls back to the default trigger', () => {
  const w = [];
  const tracks = [MUSIC, VOICE];
  assert.equal(D.resolveSidechainSource(tracks, 'nope', w), VOICE);
  assert.ok(w.some(m => m.includes('nope')), 'the unmatched source is named in the warning');
});

test('S62-A: resolveSidechainSource returns null when there is nothing to trigger', () => {
  // no voice track -> no default trigger
  assert.equal(D.resolveSidechainSource([MUSIC, SFX], undefined), null);
  assert.equal(D.resolveSidechainSource([MUSIC, SFX], 'voice'), null);
  // non-array tracks -> null + a warning (junk-tolerant)
  const w = [];
  assert.equal(D.resolveSidechainSource('not-an-array', 'voice', w), null);
  assert.ok(w.length >= 1, 'non-array tracks warn');
  assert.equal(D.resolveSidechainSource(null, 'voice'), null);
});

test('S62-A: resolveSidechainSource picks the FIRST voice track deterministically', () => {
  const v1 = track('v1', 'audio', [], { role: 'voice' });
  const v2 = track('v2', 'audio', [], { role: 'voice' });
  const tracks = [v1, v2];
  assert.equal(D.resolveSidechainSource(tracks, 'voice'), v1);
  assert.equal(D.resolveSidechainSource(tracks, undefined), v1);
});

// =====================================================================
// 4. Default byte-stability, determinism and purity
// =====================================================================

test('S62-A: the default ducking model + filter are byte-stable across calls', () => {
  const j1 = JSON.stringify(D.normalizeDucking(undefined));
  const j2 = JSON.stringify(D.normalizeDucking(null));
  const j3 = JSON.stringify(D.normalizeDucking({}));
  assert.equal(j1, j2);
  assert.equal(j2, j3);
  assert.equal(j1, JSON.stringify(D.DUCKING_DEFAULTS));
  const f1 = D.duckingFilterArgs(D.DUCKING_DEFAULTS);
  const f2 = D.duckingFilterArgs(D.normalizeDucking(undefined));
  const f3 = D.duckingFilterArgs({});
  assert.equal(f1, f2);
  assert.equal(f2, f3);
  assert.equal(typeof f1, 'string');
});

test('S62-A: normalizeDucking + duckingFilterArgs are deterministic (same input -> same output)', () => {
  const input = { threshold: -21, ratio: 4, attack: 12, release: 300, sidechainSource: 'voi', enabled: true };
  const a = D.normalizeDucking(input);
  const b = D.normalizeDucking(input);
  assert.deepEqual(a, b);
  assert.equal(D.duckingFilterArgs(input), D.duckingFilterArgs(input));
  // key order in the input does not change the normalized result
  const reordered = { enabled: true, sidechainSource: 'voi', release: 300, attack: 12, ratio: 4, threshold: -21 };
  assert.deepEqual(D.normalizeDucking(reordered), a);
});

test('S62-A: frozen-input purity - functions never mutate or throw on frozen inputs', () => {
  const frozenState = deepFreeze({ threshold: -20, ratio: 3 });
  const frozenTracks = deepFreeze([track('voi', 'audio', [], { role: 'voice' }), track('mus', 'audio', [], { role: 'music' })]);
  // these must not throw (strict mode would throw on mutation of a frozen object)
  const norm = D.normalizeDucking(frozenState);
  assert.equal(norm.threshold, -20);
  assert.notEqual(norm, frozenState, 'output is a fresh object, not the frozen input');
  const f = D.duckingFilterArgs(frozenState);
  assert.equal(typeof f, 'string');
  const trig = D.resolveSidechainSource(frozenTracks, 'voice');
  assert.equal(trig, frozenTracks[0], 'the returned trigger is the caller\'s own track');
  // the frozen inputs are unchanged
  assert.equal(frozenState.threshold, -20);
  assert.equal(frozenTracks.length, 2);
});

test('S62-A: junk-tolerance - malformed pieces are skipped, never thrown', () => {
  const messy = [null, undefined, 42, 'str', [], {}, { id: 'voi', role: 'voice' }, { role: 'voice' }, { id: 'x' }];
  // resolveSidechainSource over a messy track list still resolves sanely
  const trig = D.resolveSidechainSource(messy, undefined);
  assert.ok(trig === null || typeof trig === 'object', 'a track or null, never a throw');
  // normalizeDucking over junk containers
  for (const j of [42, 'str', [], true]) {
    const out = D.normalizeDucking(j);
    assert.deepEqual(out, D.DUCKING_DEFAULTS);
  }
  // duckingFilterArgs over junk never throws
  for (const j of [42, 'str', [], true, () => {}]) {
    assert.equal(typeof D.duckingFilterArgs(j), 'string');
  }
});

test('S62-A: warnings are silent unless the caller supplies an array', () => {
  // no array -> no throw, repairs happen silently
  assert.doesNotThrow(() => D.normalizeDucking({ threshold: 'abc' }));
  assert.doesNotThrow(() => D.resolveSidechainSource([VOICE], 'nope'));
  // array -> repairs are announced
  const w = [];
  D.normalizeDucking({ threshold: 'abc' }, w);
  assert.ok(w.length >= 1);
});