// tests/multicam.test.mjs - Sprint 13A Multicam & Sync engine (task-30).
// Hermetic: no ffmpeg, no DOM, no Math.random (synthetic PCM comes from an
// LCG). Covers correlationSync (offsets, confidence/ambiguity gates, junk
// safety, determinism, speed), planAngleSwitches (rotation + boundary
// snapping + validation), flattenMulticamPlan (tape-pause math, speed != 1,
// purity), normalizeMulticamGroup (untrusted-input repair), the validate.js
// load integration (incl. the legacy byte-stability round-trip) and the
// store.js group lifecycle APIs (one history step each).
import test from 'node:test';
import assert from 'node:assert/strict';
import { core, media, clip, track, project } from './helpers.mjs';

const MC = await core('multicam');
const V = await core('validate');
const S = await core('store');

const M1 = media('m1', 'clip1.mp4', 'video', 60);
const M2 = media('m2', 'clip2.mp4', 'video', 60);
const M3 = media('m3', 'clip3.mp4', 'video', 60);

// ---------------------------------------------------------------------------
// synthetic PCM helpers (deterministic LCG - never Math.random)
// ---------------------------------------------------------------------------
function lcg(seed) {
  let s = seed >>> 0;
  return () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 4294967296; };
}

// Speech-like burst train: varying burst lengths/amplitudes/frequencies with
// silent gaps. The LCG seed makes two "sessions" statistically similar but
// content-different - the discrimination case for the ambiguity gate.
function speechLike(durationSec, sampleRate, seed) {
  const rnd = lcg(seed);
  const n = Math.round(durationSec * sampleRate);
  const out = new Float32Array(n);
  let t = 0.2;
  while (t < durationSec - 0.05) {
    const burstLen = 0.15 + rnd() * 0.45;
    const amp = 0.3 + rnd() * 0.7;
    const freq = 180 + rnd() * 240;
    const from = Math.floor(t * sampleRate);
    const to = Math.min(n, Math.floor((t + burstLen) * sampleRate));
    for (let i = from; i < to; i++) {
      const phase = (i - from) / Math.max(1, to - from);
      out[i] = Math.sin(Math.PI * phase) * amp * Math.sin(2 * Math.PI * freq * (i / sampleRate));
    }
    t += burstLen + 0.1 + rnd() * 0.4;
  }
  return out;
}

// B = A delayed by delaySec: leading silence + A truncated at the tail
// (what a camera that started recording later produces).
function delayed(samples, sampleRate, delaySec) {
  const d = Math.round(delaySec * sampleRate);
  const out = new Float32Array(samples.length);
  out.set(samples.subarray(0, samples.length - d), d);
  return out;
}

function resampleLinear(src, fromRate, toRate) {
  const n = Math.floor(src.length * toRate / fromRate);
  const out = new Float32Array(n);
  const ratio = fromRate / toRate;
  for (let i = 0; i < n; i++) {
    const x = i * ratio;
    const i0 = Math.min(src.length - 1, Math.floor(x));
    const i1 = Math.min(src.length - 1, i0 + 1);
    out[i] = src[i0] + (src[i1] - src[i0]) * (x - i0);
  }
  return out;
}

// sampled checksum - proves the inputs were not mutated (purity)
function checksum(f32) {
  let s = 0;
  for (let i = 0; i < f32.length; i += 97) s += f32[i];
  return s;
}

const SR = 48000;
const A30 = speechLike(30, SR, 1); // one shared 30s "session" for the sync tests

// ---------------------------------------------------------------------------
// correlationSync
// ---------------------------------------------------------------------------

test('correlationSync: identical bursts -> offset ~0, confident', () => {
  const r = MC.correlationSync({ samplesA: A30, sampleRateA: SR, samplesB: A30.slice(), sampleRateB: SR });
  assert.equal(r.ok, true);
  assert.ok(Math.abs(r.offsetSec) <= 0.02, `offset ${r.offsetSec} within one frame`);
  assert.ok(r.confidence >= 0.3 && r.confidence <= 1);
});

test('correlationSync: B delayed 0.75s -> offset ~0.75 (+-0.05), ok', () => {
  const B = delayed(A30, SR, 0.75);
  const r = MC.correlationSync({ samplesA: A30, sampleRateA: SR, samplesB: B, sampleRateB: SR });
  assert.equal(r.ok, true);
  assert.ok(Math.abs(r.offsetSec - 0.75) <= 0.05, `offset ${r.offsetSec} ~ 0.75`);
});

test('correlationSync: large delay (12.3s) still lands', () => {
  const B = delayed(A30, SR, 12.3);
  const r = MC.correlationSync({ samplesA: A30, sampleRateA: SR, samplesB: B, sampleRateB: SR });
  assert.equal(r.ok, true);
  assert.ok(Math.abs(r.offsetSec - 12.3) <= 0.05, `offset ${r.offsetSec} ~ 12.3`);
});

test('correlationSync: gain difference does not move the offset', () => {
  const B = new Float32Array(A30.length);
  for (let i = 0; i < A30.length; i++) B[i] = A30[i] * 0.6;
  const r = MC.correlationSync({ samplesA: A30, sampleRateA: SR, samplesB: B, sampleRateB: SR });
  assert.equal(r.ok, true);
  assert.ok(Math.abs(r.offsetSec) <= 0.02);
});

test('correlationSync: mismatched sample rates still align (decimation + grid resample)', () => {
  const SRB = 44100;
  const B = resampleLinear(delayed(A30, SR, 0.75), SR, SRB);
  const r = MC.correlationSync({ samplesA: A30, sampleRateA: SR, samplesB: B, sampleRateB: SRB });
  assert.equal(r.ok, true);
  assert.ok(Math.abs(r.offsetSec - 0.75) <= 0.05, `offset ${r.offsetSec} ~ 0.75`);
});

test('correlationSync: different content -> not ok (ambiguity gate)', () => {
  // two statistically similar but content-different "sessions"
  const other = speechLike(30, SR, 2);
  const r1 = MC.correlationSync({ samplesA: A30, sampleRateA: SR, samplesB: other, sampleRateB: SR });
  assert.equal(r1.ok, false, 'different burst sessions must not claim a confident sync');
  // structurally different content (dense short bursts vs speech-like swells)
  const denseSamples = (() => {
    const rnd = lcg(7);
    const n = Math.round(30 * SR);
    const out = new Float32Array(n);
    let t = 0.1;
    while (t < 29.95) {
      const burstLen = 0.04 + rnd() * 0.08;
      const from = Math.floor(t * SR);
      const to = Math.min(n, Math.floor((t + burstLen) * SR));
      for (let i = from; i < to; i++) {
        const phase = (i - from) / Math.max(1, to - from);
        out[i] = Math.sin(Math.PI * phase) * Math.sin(2 * Math.PI * 440 * (i / SR));
      }
      t += burstLen + 0.05 + rnd() * 0.15;
    }
    return out;
  })();
  const r2 = MC.correlationSync({ samplesA: A30, sampleRateA: SR, samplesB: denseSamples, sampleRateB: SR });
  assert.equal(r2.ok, false);
});

test('correlationSync: empty/short/junk inputs -> ok false, never throws', () => {
  const empty = { offsetSec: 0, confidence: 0, ok: false };
  assert.deepEqual(MC.correlationSync({ samplesA: new Float32Array(0), sampleRateA: SR, samplesB: A30, sampleRateB: SR }), empty);
  assert.deepEqual(MC.correlationSync({ samplesA: A30, sampleRateA: SR, samplesB: new Float32Array(0), sampleRateB: SR }), empty);
  assert.deepEqual(MC.correlationSync({ samplesA: new Float32Array(500), sampleRateA: SR, samplesB: new Float32Array(500), sampleRateB: SR }), empty);
  // pure silence: envelopes are constant -> no correlation structure
  assert.equal(MC.correlationSync({ samplesA: new Float32Array(SR * 5), sampleRateA: SR, samplesB: new Float32Array(SR * 5), sampleRateB: SR }).ok, false);
  // junk arguments of every flavour
  assert.deepEqual(MC.correlationSync(), empty);
  assert.deepEqual(MC.correlationSync(null), empty);
  assert.deepEqual(MC.correlationSync({ samplesA: null, sampleRateA: 'x', samplesB: A30, sampleRateB: SR }), empty);
  assert.deepEqual(MC.correlationSync({ samplesA: A30, sampleRateA: 0, samplesB: A30, sampleRateB: SR }), empty);
  assert.deepEqual(MC.correlationSync({ samplesA: 'nope', sampleRateA: SR, samplesB: A30, sampleRateB: SR }), empty);
  // plain arrays are accepted (converted), NaN entries become silence
  const arr = Array.from(A30.subarray(0, SR * 2));
  arr[10] = NaN;
  const r = MC.correlationSync({ samplesA: arr, sampleRateA: SR, samplesB: Array.from(A30.subarray(0, SR * 2)), sampleRateB: SR });
  assert.equal(typeof r.ok, 'boolean');
});

test('correlationSync: deterministic + pure', () => {
  const B = delayed(A30, SR, 0.75);
  const sumA = checksum(A30), sumB = checksum(B);
  const r1 = MC.correlationSync({ samplesA: A30, sampleRateA: SR, samplesB: B, sampleRateB: SR });
  const r2 = MC.correlationSync({ samplesA: A30, sampleRateA: SR, samplesB: B, sampleRateB: SR });
  assert.deepEqual(r1, r2);
  assert.equal(checksum(A30), sumA, 'input A untouched');
  assert.equal(checksum(B), sumB, 'input B untouched');
});

test('correlationSync: 60s podcast-length inputs complete well under 2s', () => {
  const A60 = speechLike(60, SR, 3);
  const B60 = delayed(A60, SR, 2.5);
  const t0 = Date.now();
  const r = MC.correlationSync({ samplesA: A60, sampleRateA: SR, samplesB: B60, sampleRateB: SR });
  const elapsed = Date.now() - t0;
  assert.equal(r.ok, true);
  assert.ok(Math.abs(r.offsetSec - 2.5) <= 0.05, `offset ${r.offsetSec} ~ 2.5`);
  assert.ok(elapsed < 2000, `sync took ${elapsed}ms (budget 2000ms)`);
});

// ---------------------------------------------------------------------------
// planAngleSwitches
// ---------------------------------------------------------------------------

test('planAngleSwitches: fixed-interval rotation covers [0, duration] completely', () => {
  const sw = MC.planAngleSwitches({ angles: 2, duration: 20 }, { intervalSec: 8 });
  assert.deepEqual(sw, [
    { start: 0, end: 8, angleIndex: 0 },
    { start: 8, end: 16, angleIndex: 1 },
    { start: 16, end: 20, angleIndex: 0 }
  ]);
  // generic coverage invariants
  assert.equal(sw[0].start, 0);
  assert.equal(sw[sw.length - 1].end, 20);
  for (let i = 1; i < sw.length; i++) assert.equal(sw[i].start, sw[i - 1].end, 'contiguous');
  assert.deepEqual(sw.map(s => s.angleIndex), [0, 1, 0], 'index rotation');
});

test('planAngleSwitches: three angles rotate by segment', () => {
  const sw = MC.planAngleSwitches({ angles: 3, duration: 25 }, { intervalSec: 10 });
  assert.deepEqual(sw.map(s => [s.start, s.end, s.angleIndex]), [
    [0, 10, 0], [10, 20, 1], [20, 25, 2]
  ]);
});

test('planAngleSwitches: boundaries snap nearby grid cuts', () => {
  // grid cuts at 8 and 16; 7.5 and 16.5 are within half an interval (4s)
  const sw = MC.planAngleSwitches({ angles: 2, duration: 20 }, { intervalSec: 8, boundaries: [7.5, 16.5] });
  assert.deepEqual(sw, [
    { start: 0, end: 7.5, angleIndex: 0 },
    { start: 7.5, end: 16.5, angleIndex: 1 },
    { start: 16.5, end: 20, angleIndex: 0 }
  ]);
});

test('planAngleSwitches: far boundaries are ignored, near ones snap', () => {
  // grid cuts at 8 and 16. Boundary 1 is far from every cut (stays put);
  // boundary 19 is 3s from the cut at 16 (<= 4s) -> snaps.
  const sw = MC.planAngleSwitches({ angles: 2, duration: 20 }, { intervalSec: 8, boundaries: [1, 19] });
  assert.deepEqual(sw.map(s => [s.start, s.end]), [[0, 8], [8, 19], [19, 20]]);
});

test('planAngleSwitches: junk boundaries are filtered', () => {
  const sw = MC.planAngleSwitches({ angles: 2, duration: 20 }, { intervalSec: 8, boundaries: ['x', NaN, -5, 25, 8] });
  // 8 is a valid boundary exactly on the grid cut -> cut stays 8; junk dropped
  assert.deepEqual(sw.map(s => [s.start, s.end]), [[0, 8], [8, 16], [16, 20]]);
});

test('planAngleSwitches: degenerate durations and single angle', () => {
  const one = MC.planAngleSwitches({ angles: 1, duration: 20 }, { intervalSec: 8 });
  assert.deepEqual(one.map(s => s.angleIndex), [0, 0, 0]);
  const short = MC.planAngleSwitches({ angles: 2, duration: 3 }, { intervalSec: 8 });
  assert.deepEqual(short, [{ start: 0, end: 3, angleIndex: 0 }]);
});

test('planAngleSwitches: invalid geometry throws', () => {
  for (const bad of [0, -1, 1.5, 'x', null, undefined, NaN]) {
    assert.throws(() => MC.planAngleSwitches({ angles: bad, duration: 20 }), /angleCount/, `angles ${String(bad)}`);
  }
  for (const bad of [0, -5, NaN, 'abc', null]) {
    assert.throws(() => MC.planAngleSwitches({ angles: 2, duration: bad }), /duration/, `duration ${String(bad)}`);
  }
});

test('planAngleSwitches: deterministic', () => {
  const a = MC.planAngleSwitches({ angles: 2, duration: 33 }, { intervalSec: 7, boundaries: [6.9, 21] });
  const b = MC.planAngleSwitches({ angles: 2, duration: 33 }, { intervalSec: 7, boundaries: [6.9, 21] });
  assert.deepEqual(a, b);
});

// ---------------------------------------------------------------------------
// flattenMulticamPlan
// ---------------------------------------------------------------------------

const flatClips = () => [
  { id: 'ca', start: 0, inPoint: 0, duration: 60, speed: 1 },
  { id: 'cb', start: 0, inPoint: 0, duration: 60, speed: 1 },
  { id: 'cz', start: 0, inPoint: 0, duration: 60, speed: 1 } // NOT in the group
];
const flatGroup = () => ({
  angles: [{ clipId: 'ca', offsetSec: 0 }, { clipId: 'cb', offsetSec: 0 }],
  switches: [
    { start: 0, end: 8, angleIndex: 0 },
    { start: 8, end: 16, angleIndex: 1 },
    { start: 16, end: 24, angleIndex: 0 }
  ]
});

test('flattenMulticamPlan: alternating windows -> contiguous per-angle ops', () => {
  const group = flatGroup();
  const clips = flatClips();
  const { ops, warnings } = MC.flattenMulticamPlan({ group, clips });
  assert.deepEqual(warnings, []);
  assert.deepEqual(ops, [
    { clipId: 'ca', start: 0, inPoint: 0, duration: 8 },
    { clipId: 'cb', start: 8, inPoint: 0, duration: 8 },
    { clipId: 'ca', start: 16, inPoint: 8, duration: 8 } // tape resumes where it paused
  ]);
  assert.ok(!ops.some(op => op.clipId === 'cz'), 'non-group clips get no ops');
});

test('flattenMulticamPlan: speed != 1 maps timeline windows to source seconds', () => {
  const clips = flatClips();
  // cb: timeline [0, 30] covers the windows; source range [4, 64]
  clips[1] = { id: 'cb', start: 0, inPoint: 4, duration: 30, speed: 2 };
  const { ops, warnings } = MC.flattenMulticamPlan({ group: flatGroup(), clips });
  assert.deepEqual(warnings, []);
  // cb window is 8 timeline seconds at speed 2 -> consumes 16 source seconds
  // from inPoint 4: op inPoint 4, duration 8 (timeline), source end 20 <= 64
  const cbOp = ops.find(op => op.clipId === 'cb');
  assert.deepEqual(cbOp, { clipId: 'cb', start: 8, inPoint: 4, duration: 8 });
});

test('flattenMulticamPlan: offsetSec shifts the source read point', () => {
  const group = flatGroup();
  group.angles[1].offsetSec = 2; // cb delayed 2s -> read 2s later in its source
  const { ops, warnings } = MC.flattenMulticamPlan({ group, clips: flatClips() });
  assert.deepEqual(warnings, []);
  const cbOp = ops.find(op => op.clipId === 'cb');
  assert.deepEqual(cbOp, { clipId: 'cb', start: 8, inPoint: 2, duration: 8 });
});

test('flattenMulticamPlan: gaps between same-angle windows collapse the tape', () => {
  const group = {
    angles: [{ clipId: 'ca', offsetSec: 0 }, { clipId: 'cb', offsetSec: 0 }],
    switches: [
      { start: 0, end: 4, angleIndex: 0 },
      { start: 4, end: 8, angleIndex: 1 },
      { start: 8, end: 12, angleIndex: 0 }
    ]
  };
  const { ops, warnings } = MC.flattenMulticamPlan({ group, clips: flatClips() });
  assert.deepEqual(warnings, []);
  assert.deepEqual(ops, [
    { clipId: 'ca', start: 0, inPoint: 0, duration: 4 },
    { clipId: 'cb', start: 4, inPoint: 0, duration: 4 },
    // ca's second window consumes source [4,8] - NOT [8,12]: the tape paused
    // while cb played and resumes where it left off
    { clipId: 'ca', start: 8, inPoint: 4, duration: 4 }
  ]);
});

test('flattenMulticamPlan: angle running out of source is trimmed with a warning', () => {
  const clips = flatClips();
  clips[0] = { id: 'ca', start: 0, inPoint: 0, duration: 10, speed: 1 }; // source [0,10]
  const { ops, warnings } = MC.flattenMulticamPlan({ group: flatGroup(), clips });
  // ca window 2 wants source [8,16] but only [8,10] exists -> trimmed to 2s
  assert.ok(ops.some(op => op.clipId === 'ca' && op.start === 16 && op.inPoint === 8 && op.duration === 2));
  assert.ok(warnings.some(w => /runs out of source/.test(w)), warnings.join(' | '));
});

test('flattenMulticamPlan: fully exhausted angle drops the window with a warning', () => {
  const clips = flatClips();
  clips[0] = { id: 'ca', start: 0, inPoint: 0, duration: 8, speed: 1 }; // source [0,8]
  const { ops, warnings } = MC.flattenMulticamPlan({ group: flatGroup(), clips });
  assert.deepEqual(ops.filter(op => op.clipId === 'ca'), [
    { clipId: 'ca', start: 0, inPoint: 0, duration: 8 }
  ]);
  assert.ok(warnings.some(w => /no source left/.test(w)), warnings.join(' | '));
});

test('flattenMulticamPlan: consecutive same-angle windows merge into one op', () => {
  const group = {
    angles: [{ clipId: 'ca', offsetSec: 0 }, { clipId: 'cb', offsetSec: 0 }],
    switches: [
      { start: 0, end: 8, angleIndex: 0 },
      { start: 8, end: 12, angleIndex: 0 }
    ]
  };
  const { ops, warnings } = MC.flattenMulticamPlan({ group, clips: flatClips() });
  assert.deepEqual(warnings, []);
  assert.deepEqual(ops, [{ clipId: 'ca', start: 0, inPoint: 0, duration: 12 }]);
});

test('flattenMulticamPlan: purity - inputs never mutated, ops are fresh', () => {
  const group = flatGroup();
  const clips = flatClips();
  const beforeGroup = JSON.stringify(group);
  const beforeClips = JSON.stringify(clips);
  const { ops } = MC.flattenMulticamPlan({ group, clips });
  assert.equal(JSON.stringify(group), beforeGroup);
  assert.equal(JSON.stringify(clips), beforeClips);
  ops[0].duration = 999; // mutating the result cannot leak into the inputs
  assert.equal(JSON.stringify(group), beforeGroup);
});

test('flattenMulticamPlan: junk group/clips degrade to warnings, never throw', () => {
  const r1 = MC.flattenMulticamPlan({ group: null, clips: null });
  assert.deepEqual(r1.ops, []);
  assert.ok(r1.warnings.length >= 1);
  const r2 = MC.flattenMulticamPlan({ group: { angles: 'x', switches: 'y' }, clips: [] });
  assert.deepEqual(r2.ops, []);
  assert.ok(r2.warnings.length >= 1);
  const r3 = MC.flattenMulticamPlan({
    group: { angles: [{ clipId: 'ca' }], switches: [{ start: 0, end: 4, angleIndex: 3 }, { start: 4, end: 2, angleIndex: 0 }, 'junk'] },
    clips: flatClips()
  });
  assert.deepEqual(r3.ops, []);
  assert.ok(r3.warnings.some(w => /angleIndex/.test(w)));
  assert.ok(r3.warnings.some(w => /end must be after start/.test(w)));
});

test('flattenMulticamPlan: planAngleSwitches output feeds flatten directly', () => {
  const switches = MC.planAngleSwitches({ angles: 2, duration: 24 }, { intervalSec: 8 });
  const { group } = MC.normalizeMulticamGroup({
    id: 'g1', name: 'Two cam',
    angles: [{ clipId: 'ca' }, { clipId: 'cb' }],
    switches
  });
  const { ops, warnings } = MC.flattenMulticamPlan({ group, clips: flatClips() });
  assert.deepEqual(warnings, []);
  assert.equal(ops.length, 3);
  assert.equal(ops.reduce((acc, op) => acc + op.duration, 0), 24);
});

// ---------------------------------------------------------------------------
// normalizeMulticamGroup
// ---------------------------------------------------------------------------

test('normalizeMulticamGroup: repairs junk with warnings, fresh objects', () => {
  const junk = {
    name: '  Cam  ',
    angles: [
      { clipId: ' a ' },                   // kept (trimmed)
      { clipId: 'a' },                     // duplicate dropped
      { clipId: '' },                      // dropped
      'junk',                              // dropped
      { clipId: 'b', offsetSec: 'x' },     // offset -> 0 + warning
      { clipId: 'c', offsetSec: 1e9 }      // offset clamped to +300 + warning
    ],
    switches: [
      { start: 4, end: 8, angleIndex: 0 }, // sorted second
      { start: 0, end: 2, angleIndex: 1 }, // sorted first
      { start: 2, end: 2, angleIndex: 0 }, // end == start dropped
      { start: 'x', end: 3, angleIndex: 0 }, // non-finite dropped
      { start: 3, end: 5, angleIndex: 9 }  // angleIndex out of range dropped
    ]
  };
  const before = JSON.stringify(junk);
  const { group, warnings } = MC.normalizeMulticamGroup(junk);
  assert.ok(group.id.startsWith('mcam_'), 'missing id generated');
  assert.equal(group.name, 'Cam');
  assert.deepEqual(group.angles, [
    { clipId: 'a', offsetSec: 0 },
    { clipId: 'b', offsetSec: 0 },
    { clipId: 'c', offsetSec: MC.MULTICAM_MAX_OFFSET_SEC }
  ]);
  assert.deepEqual(group.switches, [
    { start: 0, end: 2, angleIndex: 1 },
    { start: 4, end: 8, angleIndex: 0 }
  ]);
  const ws = warnings.join(' | ');
  assert.match(ws, /generated a missing group id/);
  assert.match(ws, /duplicate angle clip "a"/);
  assert.match(ws, /without a clip id/);
  assert.match(ws, /non-object angle/);
  assert.match(ws, /not finite; using 0/);
  assert.match(ws, /clamped to 300/);
  assert.match(ws, /end is not after its start/);
  assert.match(ws, /non-finite times/);
  assert.match(ws, /angleIndex out of range/);
  assert.equal(JSON.stringify(junk), before, 'input never mutated');
});

test('normalizeMulticamGroup: dangling clip refs dropped with knownClipIds', () => {
  const { group, warnings } = MC.normalizeMulticamGroup(
    { id: 'g', angles: [{ clipId: 'a' }, { clipId: 'ghost' }, { clipId: 'b' }] },
    { knownClipIds: ['a'] }
  );
  assert.deepEqual(group.angles, [{ clipId: 'a', offsetSec: 0 }]);
  assert.match(warnings.join(' | '), /dangling angle clip "ghost"/);
});

test('normalizeMulticamGroup: non-object group + caps', () => {
  const empty = MC.normalizeMulticamGroup('nope');
  assert.deepEqual(empty.group.angles, []);
  assert.deepEqual(empty.group.switches, []);
  assert.ok(empty.warnings.length >= 1);

  const manyAngles = Array.from({ length: 40 }, (_, i) => ({ clipId: 'c' + i }));
  const capped = MC.normalizeMulticamGroup({ id: 'g', angles: manyAngles });
  assert.equal(capped.group.angles.length, MC.MULTICAM_MAX_ANGLES);
  assert.match(capped.warnings.join(' | '), /truncated to 32/);

  const manySwitches = Array.from({ length: MC.MULTICAM_MAX_SWITCHES + 5 }, (_, i) => ({ start: i, end: i + 1, angleIndex: 0 }));
  const swCapped = MC.normalizeMulticamGroup({ id: 'g', angles: [{ clipId: 'c' }], switches: manySwitches });
  assert.equal(swCapped.group.switches.length, MC.MULTICAM_MAX_SWITCHES);
  assert.match(swCapped.warnings.join(' | '), new RegExp(`truncated to ${MC.MULTICAM_MAX_SWITCHES}`));
});

test('normalizeMulticamGroup: deterministic with an id present, pure', () => {
  const src = { id: 'g1', name: 'X', angles: [{ clipId: 'a', offsetSec: 1.23456789 }], switches: [{ start: 1, end: 2, angleIndex: 0 }] };
  const before = JSON.stringify(src);
  const r1 = MC.normalizeMulticamGroup(src);
  const r2 = MC.normalizeMulticamGroup(src);
  assert.deepEqual(r1, r2);
  assert.equal(r1.group.angles[0].offsetSec, 1.23456789, 'finite offsets pass through');
  assert.equal(JSON.stringify(src), before);
});

// ---------------------------------------------------------------------------
// validate.js integration + legacy byte-stability
// ---------------------------------------------------------------------------

test('validate: legacy project without multicamGroups round-trips byte-identically', () => {
  const legacy = project([track('vt', 'video', [clip('c', 'm1', 0, 3)])], [M1]);
  const norm1 = V.normalizeProject(legacy);
  assert.ok(!('multicamGroups' in norm1), 'absent must stay absent (byte-stability rule)');
  assert.deepEqual(norm1.warnings, []);
  // Reach the serializer's fixed point first: title.bgColor is normalized to
  // the UPPERCASE literal fallback on the first pass and lowercased on later
  // passes (pre-existing normalizeColor behaviour, unrelated to multicam).
  const norm2 = V.normalizeProject(norm1);
  assert.ok(!('multicamGroups' in norm2));
  const file = JSON.stringify({ format: 'novacut-project', version: 2, project: norm2 }, null, 2);
  S.deserialize(file);
  assert.equal(S.serialize(), file, 'deserialize -> serialize must be byte-identical');
  assert.ok(!('multicamGroups' in JSON.parse(S.serialize()).project));
});

test('validate: null / non-array multicamGroups degrade; empty array stays', () => {
  const base = () => project([track('vt', 'video', [clip('c', 'm1', 0, 3)])], [M1]);
  const pNull = base(); pNull.multicamGroups = null;
  const nNull = V.normalizeProject(pNull);
  assert.ok(!('multicamGroups' in nNull), 'explicit null == missing');
  const pBad = base(); pBad.multicamGroups = 'nope';
  const nBad = V.normalizeProject(pBad);
  assert.ok(!('multicamGroups' in nBad));
  assert.match(nBad.warnings.join(' | '), /not an array/);
  const pEmpty = base(); pEmpty.multicamGroups = [];
  const nEmpty = V.normalizeProject(pEmpty);
  assert.deepEqual(nEmpty.multicamGroups, [], 'present-empty stays present-empty');
});

test('validate: groups are repaired, dangling refs dropped, single-angle kept', () => {
  const p = project(
    [track('vt', 'video', [clip('c1', 'm1', 0, 30), clip('c2', 'm2', 0, 30), clip('c3', 'm3', 0, 30)])],
    [M1, M2, M3],
    {
      multicamGroups: [
        {
          id: 'g1', name: 'Main',
          angles: [{ clipId: 'c1' }, { clipId: 'c1' }, { clipId: 'ghost' }],
          switches: [{ start: 0, end: 8, angleIndex: 0 }]
        },
        { id: 'g2', name: 'Solo', angles: [{ clipId: 'c3' }], switches: [] },
        'junk-group',
        { id: 'g3', name: 'All dangling', angles: [{ clipId: 'nope' }], switches: [] }
      ]
    }
  );
  const np = V.normalizeProject(p);
  assert.equal(np.multicamGroups.length, 2, 'junk-group dropped, all-dangling group dropped');
  const g1 = np.multicamGroups[0];
  assert.equal(g1.id, 'g1');
  assert.deepEqual(g1.angles, [{ clipId: 'c1', offsetSec: 0 }], 'duplicate + dangling dropped');
  const ws = np.warnings.join(' | ');
  assert.match(ws, /duplicate angle clip "c1"/);
  assert.match(ws, /dangling angle clip "ghost"/);
  assert.match(ws, /not an object/);
  assert.match(ws, /single angle/); // g2 kept WITH the warning
  assert.match(ws, /no valid angles left/); // g3 dropped
  assert.equal(np.multicamGroups[1].id, 'g2');
});

test('validate: a clip belongs to at most one group; switch indices remap', () => {
  const p = project(
    [track('vt', 'video', [clip('c1', 'm1', 0, 30), clip('c2', 'm2', 0, 30), clip('c3', 'm3', 0, 30)])],
    [M1, M2, M3],
    {
      multicamGroups: [
        { id: 'g1', name: 'A', angles: [{ clipId: 'c1' }, { clipId: 'c2' }], switches: [{ start: 0, end: 4, angleIndex: 0 }, { start: 4, end: 8, angleIndex: 1 }] },
        { id: 'g2', name: 'B', angles: [{ clipId: 'c2' }, { clipId: 'c3' }], switches: [{ start: 0, end: 4, angleIndex: 1 }, { start: 4, end: 8, angleIndex: 0 }] }
      ]
    }
  );
  const np = V.normalizeProject(p);
  assert.equal(np.multicamGroups.length, 2);
  const g1 = np.multicamGroups[0], g2 = np.multicamGroups[1];
  assert.deepEqual(g1.angles.map(a => a.clipId), ['c1', 'c2']);
  // g2's c2 was claimed by g1 -> dropped; c3 shifts index 1 -> 0
  assert.deepEqual(g2.angles.map(a => a.clipId), ['c3']);
  assert.deepEqual(g2.switches, [{ start: 0, end: 4, angleIndex: 0 }], 'index 1 remapped; index 0 dropped');
  assert.match(np.warnings.join(' | '), /already belongs to another group/);
  assert.match(np.warnings.join(' | '), /referenced a removed angle/);
});

test('validate: group cap truncates with a warning', () => {
  const clips = [];
  const mediaList = [];
  for (let i = 0; i < 18; i++) {
    const mid = 'm' + i;
    mediaList.push(media(mid, mid + '.mp4', 'video', 60));
    clips.push(clip('c' + i, mid, 0, 30));
  }
  const groups = Array.from({ length: 17 }, (_, i) => ({
    id: 'g' + i, name: 'G' + i, angles: [{ clipId: 'c' + i }], switches: []
  }));
  const np = V.normalizeProject(project([track('vt', 'video', clips)], mediaList, { multicamGroups: groups }));
  assert.equal(np.multicamGroups.length, MC.MULTICAM_MAX_GROUPS);
  assert.match(np.warnings.join(' | '), /Too many multicam groups \(17\)/);
});

test('validate: a well-formed group survives deserialize/serialize losslessly', () => {
  const p = project(
    [track('vt', 'video', [clip('c1', 'm1', 0, 30), clip('c2', 'm2', 0, 30)])],
    [M1, M2],
    {
      multicamGroups: [{
        id: 'g1', name: 'Cam A/B',
        angles: [{ clipId: 'c1', offsetSec: 0 }, { clipId: 'c2', offsetSec: 1.5 }],
        switches: [{ start: 0, end: 8, angleIndex: 0 }, { start: 8, end: 16, angleIndex: 1 }]
      }]
    }
  );
  S.deserialize(JSON.stringify({ format: 'novacut-project', version: 2, project: p }));
  const out = JSON.parse(S.serialize());
  assert.deepEqual(out.project.multicamGroups, [{
    id: 'g1', name: 'Cam A/B',
    angles: [{ clipId: 'c1', offsetSec: 0 }, { clipId: 'c2', offsetSec: 1.5 }],
    switches: [{ start: 0, end: 8, angleIndex: 0 }, { start: 8, end: 16, angleIndex: 1 }]
  }]);
});

// ---------------------------------------------------------------------------
// store.js lifecycle APIs
// ---------------------------------------------------------------------------

let changeCount = 0;
S.on('change', () => changeCount++);

function seedStore() {
  S.newProject();
  S.state.project.tracks[0].clips = [
    clip('A', 'm1', 0, 30), clip('B', 'm2', 0, 30),
    clip('C', 'm3', 0, 30), clip('D', 'm1', 0, 30)
  ];
  S.state.project.media = [M1, M2, M3];
  changeCount = 0;
  return S.state.project;
}

test('store: newProject seeds an empty multicamGroups array', () => {
  S.newProject();
  assert.deepEqual(S.state.project.multicamGroups, []);
});

test('store: legacy deserialize keeps the key absent until first write', () => {
  const legacy = project([track('vt', 'video', [clip('c', 'm1', 0, 3)])], [M1]);
  S.deserialize(JSON.stringify({ format: 'novacut-project', version: 2, project: legacy }));
  assert.ok(!('multicamGroups' in S.state.project), 'load path never seeds (validate.js owns absent)');
  const g = S.createMulticamGroup('G', ['c']);
  assert.ok(g);
  assert.equal(S.state.project.multicamGroups.length, 1, 'first write seeds on demand');
});

test('store: createMulticamGroup validates + one history step + emits', () => {
  seedStore();
  const g = S.createMulticamGroup('Cam A/B', ['A', 'B']);
  assert.ok(g && g.id);
  assert.equal(g.name, 'Cam A/B');
  assert.deepEqual(g.angles, [{ clipId: 'A', offsetSec: 0 }, { clipId: 'B', offsetSec: 0 }]);
  assert.deepEqual(g.switches, []);
  assert.equal(changeCount, 1, 'one emit per mutation');
  assert.equal(S.undo(), true);
  assert.deepEqual(S.state.project.multicamGroups, [], 'one undo step removes the whole group');
  // rejections: unknown clip, empty list, clip already in another group
  seedStore();
  assert.equal(S.createMulticamGroup('x', ['ghost']), null);
  assert.equal(S.createMulticamGroup('x', []), null);
  const g2 = S.createMulticamGroup('x', ['A', 'A']); // duplicate ids collapse to one angle
  assert.equal(g2.angles.length, 1);
  assert.equal(S.createMulticamGroup('y', ['A']), null, 'A is claimed');
  const g3 = S.createMulticamGroup('y', ['B']); // B is free -> allowed
  assert.ok(g3);
  assert.equal(S.createMulticamGroup('z', ['B']), null, 'B is now claimed');
  assert.equal(S.state.project.multicamGroups.length, 2);
});

test('store: createMulticamGroup respects the group cap', () => {
  seedStore();
  const clips = [];
  const mediaList = [];
  for (let i = 0; i < MC.MULTICAM_MAX_GROUPS + 1; i++) {
    const mid = 'm' + i;
    mediaList.push(media(mid, mid + '.mp4', 'video', 60));
    clips.push(clip('c' + i, mid, 0, 30));
  }
  S.state.project.tracks[0].clips = clips;
  S.state.project.media = mediaList;
  for (let i = 0; i < MC.MULTICAM_MAX_GROUPS; i++) {
    assert.ok(S.createMulticamGroup('g' + i, ['c' + i]), `group ${i} created`);
  }
  assert.equal(S.createMulticamGroup('overflow', ['c' + MC.MULTICAM_MAX_GROUPS]), null);
  assert.equal(S.state.project.multicamGroups.length, MC.MULTICAM_MAX_GROUPS);
});

test('store: addAngleToGroup validates membership + clamps offsets', () => {
  seedStore();
  const g = S.createMulticamGroup('G', ['A']);
  changeCount = 0;
  assert.equal(S.addAngleToGroup(g.id, 'B', 0.5), true);
  assert.deepEqual(g.angles, [{ clipId: 'A', offsetSec: 0 }, { clipId: 'B', offsetSec: 0.5 }]);
  assert.equal(changeCount, 1);
  assert.equal(S.addAngleToGroup(g.id, 'A'), false, 'already an angle here');
  assert.equal(S.addAngleToGroup(g.id, 'ghost'), false, 'clip must exist');
  const g2 = S.createMulticamGroup('G2', ['C']);
  assert.equal(S.addAngleToGroup(g.id, 'C'), false, 'claimed by another group');
  assert.equal(S.addAngleToGroup('nope', 'D'), false, 'group must exist');
  assert.equal(S.addAngleToGroup(g2.id, 'D', 1e9), true);
  assert.equal(g2.angles[1].offsetSec, MC.MULTICAM_MAX_OFFSET_SEC, 'offset clamped');
  assert.equal(S.addAngleToGroup(g2.id, 'A', NaN), false, 'A claimed by g');
  // undo removes the last added angle
  assert.equal(S.undo(), true);
  assert.equal(S.getGroupForClip('D'), null);
});

test('store: removeAngleFromGroup remaps or drops switch references', () => {
  seedStore();
  const g = S.createMulticamGroup('G', ['A', 'B']);
  S.setGroupSwitches(g.id, [
    { start: 0, end: 4, angleIndex: 0 },
    { start: 4, end: 8, angleIndex: 1 },
    { start: 8, end: 12, angleIndex: 0 }
  ]);
  assert.equal(S.removeAngleFromGroup(g.id, 'A'), true);
  assert.deepEqual(g.angles, [{ clipId: 'B', offsetSec: 0 }]);
  assert.deepEqual(g.switches, [{ start: 4, end: 8, angleIndex: 0 }], 'idx0 dropped, idx1 shifted');
  assert.equal(S.removeAngleFromGroup(g.id, 'ghost'), false);
  assert.equal(S.removeAngleFromGroup('nope', 'B'), false);
  assert.equal(S.undo(), true);
  const back = S.getGroupForClip('A');
  assert.equal(back.angles.length, 2);
  assert.equal(back.switches.length, 3);
});

test('store: setGroupSwitches sanitises, sorts and rounds', () => {
  seedStore();
  const g = S.createMulticamGroup('G', ['A', 'B']);
  assert.equal(S.setGroupSwitches(g.id, [
    { start: 8.0004, end: 16, angleIndex: 1 },
    { start: 0, end: 8, angleIndex: 0 },
    { start: 4, end: 4, angleIndex: 0 },        // end == start: dropped
    { start: 'x', end: 5, angleIndex: 0 },      // non-finite: dropped
    { start: 2, end: 6, angleIndex: 5 }         // out of range: dropped
  ]), true);
  assert.deepEqual(g.switches, [
    { start: 0, end: 8, angleIndex: 0 },
    { start: 8, end: 16, angleIndex: 1 } // 8.0004 -> ms rounding
  ]);
  assert.equal(S.setGroupSwitches(g.id, 'nope'), false);
  assert.equal(S.setGroupSwitches('nope', []), false);
  assert.equal(S.undo(), true);
  assert.deepEqual(S.getGroupForClip('A').switches, []);
});

test('store: removeMulticamGroup + getGroupForClip', () => {
  seedStore();
  assert.equal(S.getGroupForClip('A'), null);
  const g = S.createMulticamGroup('G', ['A']);
  assert.equal(S.getGroupForClip('A'), g);
  assert.equal(S.getGroupForClip('B'), null);
  assert.equal(S.removeMulticamGroup(g.id), true);
  assert.equal(S.removeMulticamGroup(g.id), false);
  assert.deepEqual(S.state.project.multicamGroups, []);
  assert.equal(S.getGroupForClip('A'), null);
  assert.equal(S.undo(), true);
  assert.equal(S.state.project.multicamGroups.length, 1);
});

// ---------------------------------------------------------------------------
// S13-B (task-33): GUI pure helpers + the switch-preview session cache.
// Hermetic: multicam.js stays DOM-free, so the dialog/timeline helpers are
// unit-testable exactly like the engine.
// ---------------------------------------------------------------------------

test('mc: angleBadgeLabel letters, overflow and junk', () => {
  assert.equal(MC.angleBadgeLabel(0), 'A');
  assert.equal(MC.angleBadgeLabel(1), 'B');
  assert.equal(MC.angleBadgeLabel(25), 'Z');
  // past the alphabet: the decimal number (1-based), all 32 angles distinct
  assert.equal(MC.angleBadgeLabel(26), '27');
  assert.equal(MC.angleBadgeLabel(31), '32');
  assert.equal(MC.angleBadgeLabel(-1), '?');
  assert.equal(MC.angleBadgeLabel(1.5), '?');
  assert.equal(MC.angleBadgeLabel(null), '?');
  assert.equal(MC.angleBadgeLabel(undefined), '?');
  assert.equal(MC.angleBadgeLabel(''), '?');
  assert.equal(MC.angleBadgeLabel(true), '?');
  // numeric strings coerce like the rest of the module (Number())
  assert.equal(MC.angleBadgeLabel('3'), 'D');
});

test('mc: groupColor is deterministic, hex-valid, wrapping and junk-safe', () => {
  const re = /^#[0-9a-fA-F]{6}$/;
  for (let i = 0; i < 40; i++) assert.match(MC.groupColor(i), re);
  assert.equal(MC.groupColor(0), MC.groupColor(0));
  assert.notEqual(MC.groupColor(0), MC.groupColor(1)); // palette starts distinct
  // wraps modulo the palette length (8 entries in GROUP_COLORS)
  assert.equal(MC.groupColor(8), MC.groupColor(0));
  // junk folds to index 0 instead of throwing
  assert.equal(MC.groupColor(-3), MC.groupColor(0));
  assert.equal(MC.groupColor(1.5), MC.groupColor(0));
  assert.equal(MC.groupColor(null), MC.groupColor(0));
});

test('mc: planDurationForGroup takes the latest angle-clip end', () => {
  const group = { angles: [{ clipId: 'A' }, { clipId: 'B' }, { clipId: 'ghost' }] };
  const clips = [
    { id: 'A', start: 0, duration: 30 },
    { id: 'B', start: 2.5, duration: 10 },   // ends at 12.5
    { id: 'C', start: 0, duration: 99 },     // not an angle: ignored
    { id: 'A', start: 40, duration: 5 }      // same angle id again: latest end wins
  ];
  assert.equal(MC.planDurationForGroup(group, clips), 45);
  assert.equal(MC.planDurationForGroup(group, []), 0);
  assert.equal(MC.planDurationForGroup(group, null), 0);
  assert.equal(MC.planDurationForGroup({ angles: [] }, clips), 0);
  assert.equal(MC.planDurationForGroup(null, clips), 0);
  // non-finite spans never contribute
  assert.equal(MC.planDurationForGroup(group, [{ id: 'A', start: 'x', duration: 5 }]), 0);
  assert.equal(MC.planDurationForGroup(group, [{ id: 'A', start: 0, duration: NaN }]), 0);
  // junk angle entries are skipped without throwing
  assert.equal(MC.planDurationForGroup({ angles: [null, 5, { clipId: '  ' }] }, clips), 0);
});

test('mc: planBoundariesForGroup maps scene times through each angle clip', () => {
  const group = { angles: [{ clipId: 'A' }, { clipId: 'B' }] };
  const clips = [
    { id: 'A', mediaId: 'm1', start: 0, inPoint: 2, speed: 1, duration: 30 },
    { id: 'B', mediaId: 'm2', start: 1, inPoint: 0, speed: 2, duration: 30 }
  ];
  const scenesByMedia = {
    m1: [{ time: 12 }, { time: 22.5 }],   // -> 0+(12-2)/1=10, 20.5 timeline
    m2: [{ time: 6 }, { time: 'junk' }],  // speed 2: 1+(6-0)/2=4; junk dropped
    m3: [{ time: 999 }]                   // media no angle uses: ignored
  };
  assert.deepEqual(MC.planBoundariesForGroup(group, clips, scenesByMedia), [4, 10, 20.5]);
  assert.deepEqual(MC.planBoundariesForGroup(group, clips, {}), []);
  assert.deepEqual(MC.planBoundariesForGroup(group, clips, null), []);
  assert.deepEqual(MC.planBoundariesForGroup(null, clips, scenesByMedia), []);
  assert.deepEqual(MC.planBoundariesForGroup(group, [], scenesByMedia), []);
  // duplicate angle entries collapse (one angle per clip)
  const dup = { angles: [{ clipId: 'A' }, { clipId: 'A' }] };
  assert.deepEqual(MC.planBoundariesForGroup(dup, clips, { m1: [{ time: 12 }] }), [10]);
});

test('mc: multicamFragmentLayout sorts, flags first/last and drops junk', () => {
  const ops = [
    { clipId: 'A', start: 8, inPoint: 4, duration: 4 },
    { clipId: 'A', start: 0, inPoint: 0, duration: 8 },
    { clipId: 'A', start: 'x', inPoint: 0, duration: 2 },  // dropped: non-finite
    { clipId: 'A', start: 12, inPoint: 8, duration: 0 }    // dropped: zero duration
  ];
  assert.deepEqual(MC.multicamFragmentLayout(ops), [
    { start: 0, inPoint: 0, duration: 8, first: true, last: false },
    { start: 8, inPoint: 4, duration: 4, first: false, last: true }
  ]);
  assert.deepEqual(MC.multicamFragmentLayout([]), []);
  assert.deepEqual(MC.multicamFragmentLayout(null), []);
  assert.deepEqual(MC.multicamFragmentLayout([null, 'x', 7]), []);
  // a single op is both first and last (the transition stays with it)
  const single = MC.multicamFragmentLayout([{ start: 0, inPoint: 0, duration: 5 }]);
  assert.equal(single.length, 1);
  assert.ok(single[0].first && single[0].last);
  // negative starts/inPoints clamp to 0
  const neg = MC.multicamFragmentLayout([{ start: -2, inPoint: -1, duration: 3 }])[0];
  assert.deepEqual(neg, { start: 0, inPoint: 0, duration: 3, first: true, last: true });
});

test('mc: switch preview cache round-trips, isolates, caps and clears', () => {
  MC.clearSwitchPreview(); // start from a clean module cache
  assert.equal(MC.getSwitchPreview('g1'), null);
  assert.deepEqual(MC.allSwitchPreviews(), {});

  MC.setSwitchPreview('g1', [
    { start: 8, end: 16, angleIndex: 1 },
    { start: 0, end: 8, angleIndex: 0 },
    { start: 'x', end: 4, angleIndex: 0 },    // dropped: non-finite start
    { start: 4, end: 4, angleIndex: 0 },      // dropped: end == start
    { start: 16, end: 20, angleIndex: 9.5 }   // dropped: non-integer index
  ]);
  assert.deepEqual(MC.getSwitchPreview('g1'), [
    { start: 0, end: 8, angleIndex: 0 },   // sorted by start
    { start: 8, end: 16, angleIndex: 1 }
  ]);
  // fresh copies: mutating a result never touches the cache
  const hit = MC.getSwitchPreview('g1');
  hit[0].start = 999;
  assert.equal(MC.getSwitchPreview('g1')[0].start, 0);
  // snapshot isolates too
  MC.setSwitchPreview('g2', [{ start: 0, end: 5, angleIndex: 0 }]);
  const snap = MC.allSwitchPreviews();
  assert.deepEqual(Object.keys(snap).sort(), ['g1', 'g2']);
  snap.g1[0].end = -1;
  assert.equal(MC.getSwitchPreview('g1')[0].end, 8);
  // empty/invalid input deletes the entry
  MC.setSwitchPreview('g2', []);
  assert.equal(MC.getSwitchPreview('g2'), null);
  MC.setSwitchPreview('g2', 'nope');
  assert.equal(MC.getSwitchPreview('g2'), null);
  // single clear vs clear-all
  MC.setSwitchPreview('g2', [{ start: 0, end: 5, angleIndex: 0 }]);
  MC.clearSwitchPreview('g1');
  assert.equal(MC.getSwitchPreview('g1'), null);
  assert.ok(MC.getSwitchPreview('g2'), 'the other entry survives a single clear');
  MC.clearSwitchPreview();
  assert.deepEqual(MC.allSwitchPreviews(), {});
  // cap at MULTICAM_MAX_SWITCHES (validate.js policy)
  const many = [];
  for (let i = 0; i < MC.MULTICAM_MAX_SWITCHES + 5; i++) {
    many.push({ start: i * 2, end: i * 2 + 1, angleIndex: 0 });
  }
  MC.setSwitchPreview('g3', many);
  assert.equal(MC.getSwitchPreview('g3').length, MC.MULTICAM_MAX_SWITCHES);
  MC.clearSwitchPreview();
  assert.deepEqual(MC.allSwitchPreviews(), {});
});

// ---------------------------------------------------------------------------
// S33-A (task-62): audioEnergyPlan + driftCorrection.
// Hermetic like the rest of this file: synthetic PCM from the LCG helpers
// above; no ffmpeg, no DOM, no Math.random.
// ---------------------------------------------------------------------------

// Piecewise-constant-amplitude deterministic signal: a 4096-sample noise
// table (LCG) as carrier, scaled by per-segment amplitudes. Amplitude
// changes land on multiples of the analysis frame (0.75s at the default
// hysteresisSec) so every frame's RMS is exactly amp * tableRms - dB
// differences between angles are exact. Gaps between segments are silence.
const EP_TABLE = 4096;
function ampSignal(durationSec, sampleRate, segments, seed = 1) {
  const rnd = lcg(seed);
  const table = new Float32Array(EP_TABLE);
  for (let i = 0; i < EP_TABLE; i++) table[i] = rnd() * 2 - 1;
  const n = Math.round(durationSec * sampleRate);
  const out = new Float32Array(n);
  for (const seg of segments) {
    const from = Math.max(0, Math.round(seg.from * sampleRate));
    const to = Math.min(n, Math.round(seg.to * sampleRate));
    for (let i = from; i < to; i++) out[i] = table[i & (EP_TABLE - 1)] * seg.amp;
  }
  return out;
}

const SR_T = 8000; // cheap rate for the plan tests; frameSec 0.75 -> hop 6000
const F_ = 0.75;   // analysis frame at the default hysteresisSec (1.5/2)

const epClips = (dur = 24) => [
  { id: 'ca', mediaId: 'ma', start: 0, inPoint: 0, speed: 1, duration: dur },
  { id: 'cb', mediaId: 'mb', start: 0, inPoint: 0, speed: 1, duration: dur }
];
const epGroup = () => ({
  angles: [{ clipId: 'ca', offsetSec: 0 }, { clipId: 'cb', offsetSec: 0 }]
});

// The bare-array returns carry an attached `warnings` property; extract the
// entry fields so deepEqual compares plain literals.
const epEntries = (plan) => plan.map(({ start, end, angleIndex }) => ({ start, end, angleIndex }));
const dcEntries = (corr) => corr.map(({ clipId, oldOffsetSec, newOffsetSec, deltaSec, confidence }) =>
  ({ clipId, oldOffsetSec, newOffsetSec, deltaSec, confidence }));

test('audioEnergyPlan: loud angle wins the windows it dominates', () => {
  const dur = 24;
  // A dominates [0, 10.5), B dominates [10.5, 24) - boundaries on 0.75s frames
  const samplesByMedia = {
    ma: { samples: ampSignal(dur, SR_T, [
      { from: 0, to: 10.5, amp: 0.8 }, { from: 10.5, to: dur, amp: 0.05 }
    ]), sampleRate: SR_T },
    mb: { samples: ampSignal(dur, SR_T, [
      { from: 0, to: 10.5, amp: 0.05 }, { from: 10.5, to: dur, amp: 0.8 }
    ]), sampleRate: SR_T }
  };
  const plan = MC.audioEnergyPlan({ group: epGroup(), clips: epClips(dur), samplesByMedia });
  // true switch at 10.5s; the sustain commits at frame 15 (11.25s); the
  // [8,16) window's majority is B, so the merged plan reports at 8s.
  assert.deepEqual(epEntries(plan), [
    { start: 0, end: 8, angleIndex: 0 },
    { start: 8, end: 24, angleIndex: 1 }
  ]);
  assert.deepEqual(plan.warnings, []);
});

test('audioEnergyPlan: coverage is complete + contiguous (odd duration/window)', () => {
  const dur = 33, windowSec = 7;
  // A dominates [0,15), B [15,33) - 15s = frame 20, frame-aligned
  const samplesByMedia = {
    ma: { samples: ampSignal(dur, SR_T, [
      { from: 0, to: 15, amp: 0.8 }, { from: 15, to: dur, amp: 0.05 }
    ]), sampleRate: SR_T },
    mb: { samples: ampSignal(dur, SR_T, [
      { from: 0, to: 15, amp: 0.05 }, { from: 15, to: dur, amp: 0.8 }
    ]), sampleRate: SR_T }
  };
  const plan = MC.audioEnergyPlan(
    { group: epGroup(), clips: epClips(dur), samplesByMedia },
    { windowSec: 7 } // positional opts style (args.opts also works)
  );
  assert.deepEqual(epEntries(plan), [
    { start: 0, end: 14, angleIndex: 0 },
    { start: 14, end: 33, angleIndex: 1 }
  ]);
  // generic coverage invariants
  assert.equal(plan[0].start, 0);
  assert.equal(plan[plan.length - 1].end, dur);
  for (let i = 1; i < plan.length; i++) assert.equal(plan[i].start, plan[i - 1].end);
  assert.deepEqual(plan.warnings, []);
});

test('audioEnergyPlan: hysteresis prevents flutter on alternating close energies', () => {
  const dur = 24;
  // every 0.75s frame the close pair swaps which one is louder (0.5 vs 0.48:
  // ~0.36 dB apart) - a single-frame lead must never trigger a switch
  const alt = (base, other) => {
    const segs = [];
    for (let f = 0; f * F_ < dur; f++) {
      segs.push({ from: f * F_, to: (f + 1) * F_, amp: f % 2 ? other : base });
    }
    return segs;
  };
  const samplesByMedia = {
    ma: { samples: ampSignal(dur, SR_T, alt(0.5, 0.48)), sampleRate: SR_T },
    mb: { samples: ampSignal(dur, SR_T, alt(0.48, 0.5)), sampleRate: SR_T }
  };
  const plan = MC.audioEnergyPlan(
    { group: epGroup(), clips: epClips(dur), samplesByMedia, opts: { hysteresisSec: 1.5 } }
  );
  // the frame-0 winner (A) holds every window: no switch ever commits
  assert.deepEqual(epEntries(plan), [{ start: 0, end: 24, angleIndex: 0 }]);
  assert.deepEqual(plan.warnings, []);
});

test('audioEnergyPlan: empty/missing/junk samples -> [] + warnings, never throws', () => {
  // no samplesByMedia at all
  const r1 = MC.audioEnergyPlan({ group: epGroup(), clips: epClips() });
  assert.deepEqual(epEntries(r1), []);
  assert.ok(r1.warnings.length >= 1);
  // empty sample arrays for every angle
  const r2 = MC.audioEnergyPlan({
    group: epGroup(), clips: epClips(),
    samplesByMedia: {
      ma: { samples: new Float32Array(0), sampleRate: SR_T },
      mb: { samples: new Float32Array(0), sampleRate: SR_T }
    }
  });
  assert.deepEqual(epEntries(r2), []);
  assert.ok(r2.warnings.length >= 1);
  // one angle usable, the other empty: the usable one plans alone
  const r3 = MC.audioEnergyPlan({
    group: epGroup(), clips: epClips(),
    samplesByMedia: {
      ma: { samples: ampSignal(24, SR_T, [{ from: 0, to: 24, amp: 0.5 }]), sampleRate: SR_T }
    }
  });
  assert.ok(epEntries(r3).length >= 1);
  assert.ok(r3.warnings.some(w => /no usable audio samples/.test(w)), r3.warnings.join(' | '));
  // junk arguments of every flavour
  for (const junk of [undefined, null, 'nope', 42]) {
    const r = MC.audioEnergyPlan(junk);
    assert.deepEqual(epEntries(r), []);
    assert.ok(r.warnings.length >= 1);
  }
  // group without angles / without clips
  const r4 = MC.audioEnergyPlan({ group: { angles: [] }, clips: [] });
  assert.deepEqual(epEntries(r4), []);
  assert.ok(r4.warnings.length >= 1);
  const r5 = MC.audioEnergyPlan({ group: epGroup(), clips: null });
  assert.deepEqual(epEntries(r5), []); // no clips -> no duration -> nothing to plan
  assert.ok(r5.warnings.length >= 1);
});

test('audioEnergyPlan: deterministic + pure (frozen inputs)', () => {
  const samplesByMedia = {
    ma: { samples: ampSignal(24, SR_T, [{ from: 0, to: 10.5, amp: 0.8 }, { from: 10.5, to: 24, amp: 0.05 }]), sampleRate: SR_T },
    mb: { samples: ampSignal(24, SR_T, [{ from: 0, to: 10.5, amp: 0.05 }, { from: 10.5, to: 24, amp: 0.8 }]), sampleRate: SR_T }
  };
  const group = epGroup();
  const clips = epClips();
  Object.freeze(group);
  for (const a of group.angles) Object.freeze(a);
  Object.freeze(clips);
  for (const c of clips) Object.freeze(c);
  Object.freeze(samplesByMedia);
  for (const k of Object.keys(samplesByMedia)) Object.freeze(samplesByMedia[k]);
  const sumA = checksum(samplesByMedia.ma.samples), sumB = checksum(samplesByMedia.mb.samples);
  const r1 = MC.audioEnergyPlan({ group, clips, samplesByMedia });
  const r2 = MC.audioEnergyPlan({ group, clips, samplesByMedia });
  assert.deepEqual(epEntries(r1), epEntries(r2));
  assert.deepEqual(r1.warnings, r2.warnings);
  assert.equal(checksum(samplesByMedia.ma.samples), sumA, 'samples A untouched');
  assert.equal(checksum(samplesByMedia.mb.samples), sumB, 'samples B untouched');
});

test('audioEnergyPlan: 60-min podcast-scale synthetics complete fast', () => {
  const dur = 3600; // 2 x 28.8M samples at 8 kHz
  // A/B alternate dominance in 30-min blocks; boundaries on 0.75s frames
  const samplesByMedia = {
    ma: { samples: ampSignal(dur, SR_T, [{ from: 0, to: 1800, amp: 0.8 }, { from: 1800, to: dur, amp: 0.05 }]), sampleRate: SR_T },
    mb: { samples: ampSignal(dur, SR_T, [{ from: 0, to: 1800, amp: 0.05 }, { from: 1800, to: dur, amp: 0.8 }]), sampleRate: SR_T }
  };
  const group = epGroup(), clips = epClips(dur);
  const t0 = Date.now();
  const plan = MC.audioEnergyPlan({ group, clips, samplesByMedia });
  const elapsed = Date.now() - t0; // plan time only; generation excluded
  const entries = epEntries(plan);
  assert.ok(entries.length >= 1);
  assert.equal(entries[0].start, 0);
  assert.equal(entries[entries.length - 1].end, dur);
  assert.ok(entries.some(e => e.angleIndex === 0) && entries.some(e => e.angleIndex === 1));
  // two 28.8M-sample energyEnvelope passes + the frame state machine
  assert.ok(elapsed < 5000, `60-min plan took ${elapsed}ms (budget 5000ms)`);
  console.log(`[s33] audioEnergyPlan on 60-min synthetics (2 angles, 8 kHz): ${elapsed}ms`);
});

test('driftCorrection: delayed angle -> refined offset ~ true delay, delta = new - old', () => {
  const ref = speechLike(20, SR, 11);
  const group = { angles: [{ clipId: 'ca', offsetSec: 0 }, { clipId: 'cb', offsetSec: 0.2 }] };
  const samplesByRef = { samples: ref, sampleRate: SR };
  const corr = MC.driftCorrection({
    group, samplesByRef,
    samplesByAngle: { ca: { samples: ref, sampleRate: SR }, cb: { samples: delayed(ref, SR, 0.75), sampleRate: SR } }
  });
  assert.equal(corr.length, 1, 'the reference angle (angles[0]) is excluded');
  const cb = corr[0];
  assert.equal(cb.clipId, 'cb');
  assert.equal(cb.oldOffsetSec, 0.2);
  assert.ok(Math.abs(cb.newOffsetSec - 0.75) <= 0.05, `newOffset ${cb.newOffsetSec} ~ 0.75`);
  assert.ok(Math.abs(cb.deltaSec - (cb.newOffsetSec - cb.oldOffsetSec)) <= 0.001, 'delta self-consistent');
  assert.ok(cb.confidence >= 0.3 && cb.confidence <= 1);
  assert.deepEqual(cb.warnings, []);
  assert.deepEqual(corr.warnings, []);
  // a second delay distance lands the same way (args.opts style this time)
  const corr2 = MC.driftCorrection({
    group, samplesByRef,
    samplesByAngle: { cb: { samples: delayed(ref, SR, 2.5), sampleRate: SR } },
    opts: { maxOffsetSec: 30 }
  });
  assert.ok(Math.abs(corr2[0].newOffsetSec - 2.5) <= 0.05, `newOffset ${corr2[0].newOffsetSec} ~ 2.5`);
});

test('driftCorrection: below-confidence angle keeps its old offset + warning', () => {
  const ref = speechLike(20, SR, 11);
  const other = speechLike(20, SR, 12); // statistically similar, content-different
  const corr = MC.driftCorrection({
    group: { angles: [{ clipId: 'ca', offsetSec: 0 }, { clipId: 'cb', offsetSec: 1.2 }] },
    samplesByRef: { samples: ref, sampleRate: SR },
    samplesByAngle: { cb: { samples: other, sampleRate: SR } }
  });
  const cb = corr[0];
  assert.equal(cb.oldOffsetSec, 1.2);
  assert.equal(cb.newOffsetSec, 1.2, 'kept the stored offset');
  assert.equal(cb.deltaSec, 0);
  assert.ok(cb.warnings.length >= 1);
  assert.match(cb.warnings.join(' | '), /kept the stored offset/);
  // pure silence has no correlation structure at all
  const corrSilent = MC.driftCorrection({
    group: { angles: [{ clipId: 'ca', offsetSec: 0 }, { clipId: 'cb', offsetSec: 1.2 }] },
    samplesByRef: { samples: ref, sampleRate: SR },
    samplesByAngle: { cb: { samples: new Float32Array(SR * 10), sampleRate: SR } }
  });
  assert.equal(corrSilent[0].newOffsetSec, 1.2);
  assert.equal(corrSilent[0].deltaSec, 0);
  assert.ok(corrSilent[0].warnings.length >= 1);
});

test('driftCorrection: missing samples per angle keep the old offset + warning', () => {
  const ref = speechLike(10, SR, 13);
  const corr = MC.driftCorrection({
    group: {
      angles: [{ clipId: 'ca', offsetSec: 0 }, { clipId: 'cb', offsetSec: 0.5 }, { clipId: 'cc', offsetSec: -0.3 }]
    },
    samplesByRef: { samples: ref, sampleRate: SR },
    samplesByAngle: { cb: { samples: delayed(ref, SR, 0.4), sampleRate: SR } } // cc missing
  });
  assert.equal(corr.length, 2, 'both non-reference angles are reported');
  const cb = corr.find(e => e.clipId === 'cb');
  assert.ok(Math.abs(cb.newOffsetSec - 0.4) <= 0.05, `newOffset ${cb.newOffsetSec} ~ 0.4`);
  const cc = corr.find(e => e.clipId === 'cc');
  assert.equal(cc.newOffsetSec, -0.3);
  assert.equal(cc.deltaSec, 0);
  assert.ok(cc.warnings.some(w => /no usable samples/.test(w)), cc.warnings.join(' | '));
});

test('driftCorrection: junk inputs degrade to [] + warnings, never throw', () => {
  for (const junk of [undefined, null, 'nope', 42]) {
    const r = MC.driftCorrection(junk);
    assert.deepEqual(dcEntries(r), []);
    assert.ok(r.warnings.length >= 1);
  }
  // no reference samples
  const r2 = MC.driftCorrection({ group: { angles: [{ clipId: 'a', offsetSec: 0 }, { clipId: 'b', offsetSec: 0 }] } });
  assert.deepEqual(dcEntries(r2), []);
  assert.ok(r2.warnings.length >= 1);
  // fewer than two angles
  const r3 = MC.driftCorrection({
    group: { angles: [{ clipId: 'a', offsetSec: 0 }] },
    samplesByRef: { samples: new Float32Array(SR), sampleRate: SR }
  });
  assert.deepEqual(dcEntries(r3), []);
  assert.ok(r3.warnings.length >= 1);
  // junk angle entries are repaired away; only the survivor is reported
  const r4 = MC.driftCorrection({
    group: { angles: ['junk', { clipId: ' a ' }, { clipId: 'a' }, { clipId: 'b', offsetSec: 'x' }] },
    samplesByRef: { samples: new Float32Array(SR * 5), sampleRate: SR }
  });
  assert.equal(r4.length, 1, 'reference "a" excluded, "b" kept (offset repaired to 0)');
  assert.equal(r4[0].clipId, 'b');
  assert.equal(r4[0].oldOffsetSec, 0);
  assert.ok(r4[0].warnings.length >= 1, 'b has no samples -> warning');
});

test('driftCorrection: deterministic + pure', () => {
  const ref = speechLike(15, SR, 14);
  const d = delayed(ref, SR, 0.6);
  const sumRef = checksum(ref), sumD = checksum(d);
  const args = {
    group: { angles: [{ clipId: 'ca', offsetSec: 0 }, { clipId: 'cb', offsetSec: 0.1 }] },
    samplesByRef: { samples: ref, sampleRate: SR },
    samplesByAngle: { cb: { samples: d, sampleRate: SR } }
  };
  const r1 = MC.driftCorrection(args);
  const r2 = MC.driftCorrection(args);
  assert.deepEqual(dcEntries(r1), dcEntries(r2));
  assert.deepEqual(r1.warnings, r2.warnings);
  assert.equal(checksum(ref), sumRef);
  assert.equal(checksum(d), sumD);
});

// ---------------------------------------------------------------------------
// S33-B (task-67): GUI-side pure helpers - extractWarnings / planStats /
// driftStats + the proposal -> preview-cache round-trip. Hermetic like the
// rest of this file: pure DOM-free helpers, S33-A synthetic fixtures above.
// ---------------------------------------------------------------------------

// The loud-angle fixture from the S33-A block (A wins [0, 10.5), B [10.5, 24)).
function s33bSamples(dur = 24) {
  return {
    ma: { samples: ampSignal(dur, SR_T, [{ from: 0, to: 10.5, amp: 0.8 }, { from: 10.5, to: dur, amp: 0.05 }]), sampleRate: SR_T },
    mb: { samples: ampSignal(dur, SR_T, [{ from: 0, to: 10.5, amp: 0.05 }, { from: 10.5, to: dur, amp: 0.8 }]), sampleRate: SR_T }
  };
}

test('extractWarnings: pulls the attached warnings off a bare-array result', () => {
  // audioEnergyPlan returns a BARE array with `warnings` riding along as an
  // own property - the GUI must extract them (documented S33-A quirk).
  const plan = MC.audioEnergyPlan({ group: epGroup(), clips: epClips() }); // no samples -> warnings
  assert.ok(plan.warnings.length >= 1);
  const w = MC.extractWarnings(plan);
  assert.deepEqual(w, plan.warnings);
  assert.notEqual(w, plan.warnings, 'a fresh copy - callers cannot mutate the result');
  // driftCorrection results carry the same shape (per-entry warnings ride on
  // the entries themselves, the module-level ones on the array)
  const corr = MC.driftCorrection({
    group: { angles: [{ clipId: 'a', offsetSec: 0 }, { clipId: 'b', offsetSec: 0 }] },
    samplesByRef: { samples: new Float32Array(SR * 5), sampleRate: SR }
  });
  assert.deepEqual(MC.extractWarnings(corr), corr.warnings);
  // junk: non-array results and missing/non-array properties degrade to []
  for (const junk of [undefined, null, 'nope', 42, {}, []]) {
    assert.deepEqual(MC.extractWarnings(junk), []);
  }
  const bare = [];
  assert.deepEqual(MC.extractWarnings(bare), []);
  bare.warnings = 'not an array';
  assert.deepEqual(MC.extractWarnings(bare), []);
});

test('planStats: windows + interior switches, junk-safe', () => {
  assert.deepEqual(MC.planStats([]), { windows: 0, switches: 0 });
  assert.deepEqual(MC.planStats([{ start: 0, end: 8, angleIndex: 0 }]), { windows: 1, switches: 0 });
  const two = [{ start: 0, end: 8, angleIndex: 0 }, { start: 8, end: 24, angleIndex: 1 }];
  assert.deepEqual(MC.planStats(two), { windows: 2, switches: 1 });
  // the real engine output feeds it unchanged
  const plan = MC.audioEnergyPlan({ group: epGroup(), clips: epClips(24), samplesByMedia: s33bSamples() });
  assert.deepEqual(MC.planStats(plan), { windows: 2, switches: 1 });
  for (const junk of [undefined, null, 'nope', 42]) {
    assert.deepEqual(MC.planStats(junk), { windows: 0, switches: 0 });
  }
});

test('driftStats: refined = non-zero delta, kept = everything else', () => {
  assert.deepEqual(MC.driftStats([]), { total: 0, refined: 0, kept: 0 });
  const results = [
    { clipId: 'b', oldOffsetSec: 0, newOffsetSec: 0.75, deltaSec: 0.75, confidence: 0.9, warnings: [] },
    { clipId: 'c', oldOffsetSec: 1.2, newOffsetSec: 1.2, deltaSec: 0, confidence: 0.1, warnings: ['kept'] }
  ];
  assert.deepEqual(MC.driftStats(results), { total: 2, refined: 1, kept: 1 });
  // junk entries / non-array input degrade, never throw
  assert.deepEqual(MC.driftStats([null, 'x', { deltaSec: 'nope' }]), { total: 3, refined: 0, kept: 3 });
  for (const junk of [undefined, null, 42]) {
    assert.deepEqual(MC.driftStats(junk), { total: 0, refined: 0, kept: 0 });
  }
  // the real engine output feeds it unchanged (delayed angle = refined)
  const ref = speechLike(20, SR, 11);
  const corr = MC.driftCorrection({
    group: { angles: [{ clipId: 'ca', offsetSec: 0 }, { clipId: 'cb', offsetSec: 0.2 }] },
    samplesByRef: { samples: ref, sampleRate: SR },
    samplesByAngle: { cb: { samples: delayed(ref, SR, 0.75), sampleRate: SR } }
  });
  assert.deepEqual(MC.driftStats(corr), { total: 1, refined: 1, kept: 0 });
});

test('S33-B: the audio-energy plan feeds the preview cache unchanged', () => {
  // the GUI flow: ⚡ auto-switch writes the engine plan straight into the
  // switch-preview session cache (the ruler-tick overlay). cleanSwitches
  // must not alter the engine output (ms-rounded, contiguous from 0, valid
  // indices by construction), and the cache reads back identically.
  const plan = MC.audioEnergyPlan({ group: epGroup(), clips: epClips(24), samplesByMedia: s33bSamples() });
  assert.ok(plan.length >= 2, 'fixture must produce a multi-window plan');
  MC.setSwitchPreview('g-auto', plan);
  const cached = MC.getSwitchPreview('g-auto');
  assert.deepEqual(cached, plan.map(({ start, end, angleIndex }) => ({ start, end, angleIndex })));
  assert.deepEqual(MC.allSwitchPreviews()['g-auto'], cached);
  MC.clearSwitchPreview('g-auto');
  assert.equal(MC.getSwitchPreview('g-auto'), null);
});