// tests/mastering.test.mjs - Sprint 64A (task-108): the Mastering Chain Presets
// engine contract. Hermetic: NO ffmpeg dependency (the filter strings are
// pinned against the EMPIRICALLY VERIFIED FFmpeg 6.1.1 alimiter option
// signature - see renderer/js/mastering.js header - and a manual smoke render
// proves the composed strings run end to end; the suite itself never spawns a
// process, the audiochain.test.mjs precedent). Covers: the preset registry +
// limiter schema, the empirically-verified limiter filter shape, chain
// composition + audiochain/loudness byte-parity, loudness-target compose
// (id / custom object / junk), normalizeMasteringPreset junk repair,
// determinism, frozen-input purity, and the minimal-master junk policy.
import test from 'node:test';
import assert from 'node:assert/strict';
import { core } from './helpers.mjs';

const M = await core('mastering');
const A = await core('audiochain');
const L = await core('loudness');

// The empirically verified limiter emission (module header): limit in the
// verified "dB" form + attack/release + the pinned level=false (absolute
// ceiling) + latency=true (A/V-sync-safe delay compensation).
const LIMITER_PIN = {
  podcastMaster: 'alimiter=limit=-1.5dB:attack=2:release=100:level=false:latency=true',
  musicMaster: 'alimiter=limit=-1dB:attack=2:release=50:level=false:latency=true',
  voiceMaster: 'alimiter=limit=-2dB:attack=1:release=80:level=false:latency=true',
  broadcastMaster: 'alimiter=limit=-1dB:attack=2:release=100:level=false:latency=true'
};

// Byte-pinned full filter strings per preset (EQ -> compressor -> limiter ->
// loudnorm, N40 workflow; loudnorm composed from the preset's S61 target).
const FULL_PIN = {
  podcastMaster: 'bass=g=-2:f=110:width_type=q:w=0.5,treble=g=2.5:f=4000:width_type=q:w=0.5,acompressor=threshold=-18dB:ratio=3:attack=12:release=180:makeup=4,alimiter=limit=-1.5dB:attack=2:release=100:level=false:latency=true,loudnorm=I=-16:TP=-1:LRA=11:linear=true',
  musicMaster: 'bass=g=-1:f=80:width_type=q:w=0.5,treble=g=1:f=8000:width_type=q:w=0.5,acompressor=threshold=-14dB:ratio=2:attack=10:release=150:makeup=1,alimiter=limit=-1dB:attack=2:release=50:level=false:latency=true,loudnorm=I=-14:TP=-1:LRA=11:linear=true',
  voiceMaster: 'bass=g=-1.5:f=90:width_type=q:w=0.5,treble=g=3:f=5000:width_type=q:w=0.5,acompressor=threshold=-16dB:ratio=2.5:attack=8:release=150:makeup=2,alimiter=limit=-2dB:attack=1:release=80:level=false:latency=true,loudnorm=I=-14:TP=-1:LRA=11:linear=true',
  broadcastMaster: 'bass=g=-1.5:f=100:width_type=q:w=0.5,treble=g=2:f=5000:width_type=q:w=0.5,acompressor=threshold=-20dB:ratio=4:attack=10:release=200:makeup=3,alimiter=limit=-1dB:attack=2:release=100:level=false:latency=true,loudnorm=I=-23:TP=-1:LRA=11:linear=true'
};

const deepFreeze = (o) => {
  for (const v of Object.values(o)) {
    if (v && typeof v === 'object' && !Object.isFrozen(v)) deepFreeze(v);
  }
  return Object.freeze(o);
};

// =====================================================================
// 1. Registry + schema
// =====================================================================

test('S64-A: MASTERING_PRESETS covers the four mastering ids with complete presets', () => {
  assert.deepEqual([...M.MASTERING_PRESET_IDS], ['podcastMaster', 'musicMaster', 'voiceMaster', 'broadcastMaster']);
  assert.deepEqual(Object.keys(M.MASTERING_PRESETS).sort(), [...M.MASTERING_PRESET_IDS].sort());
  for (const id of M.MASTERING_PRESET_IDS) {
    const p = M.MASTERING_PRESETS[id];
    assert.ok(typeof p.label === 'string' && p.label.length > 2, `${id}: has a label`);
    assert.ok(typeof p.description === 'string' && p.description.length > 20, `${id}: documented`);
    assert.ok(Array.isArray(p.stages) && p.stages.length >= 1, `${id}: has stages`);
    // N40 workflow: EQ first, exactly one limiter, every id whitelisted.
    assert.equal(p.stages[0].id, 'eq', `${id}: the workflow starts with EQ`);
    assert.equal(p.stages.filter(s => s.id === 'limiter').length, 1, `${id}: exactly one limiter`);
    for (const s of p.stages) assert.ok(M.MASTERING_STAGE_IDS.includes(s.id), `${id}: stage ${s.id} whitelisted`);
    // target: a real loudness.js platform id (registry membership).
    assert.ok(Object.hasOwn(L.LOUDNESS_TARGETS, p.target), `${id}: target ${p.target} is a loudness platform id`);
  }
  // target semantics per preset (loudness.js registry cross-check).
  assert.equal(L.targetFor(M.MASTERING_PRESETS.podcastMaster.target).lufs, -16);
  assert.equal(M.MASTERING_PRESETS.musicMaster.target, 'spotify');
  assert.equal(M.MASTERING_PRESETS.voiceMaster.target, 'youtube');
  assert.equal(M.MASTERING_PRESETS.broadcastMaster.target, 'broadcast');
  assert.equal(L.targetFor(M.MASTERING_PRESETS.broadcastMaster.target).standard, 'EBU R128');
});

test('S64-A: the registry, stage ids and limiter schema are frozen engine constants', () => {
  assert.ok(Object.isFrozen(M.MASTERING_PRESETS));
  assert.ok(Object.isFrozen(M.MASTERING_PRESET_IDS));
  assert.ok(Object.isFrozen(M.MASTERING_STAGE_IDS));
  assert.ok(Object.isFrozen(M.MASTER_STAGES));
  assert.throws(() => { M.MASTERING_PRESETS.podcastMaster = null; }, TypeError);
  assert.throws(() => { M.MASTERING_PRESETS.podcastMaster.stages[0].params.bassGainDb = 0; }, TypeError);
});

test('S64-A: MASTERING_STAGE_IDS = CHAIN_STAGE_IDS + limiter (the workflow splice)', () => {
  const withoutLimiter = M.MASTERING_STAGE_IDS.filter(id => id !== 'limiter');
  assert.deepEqual(withoutLimiter, [...A.CHAIN_STAGE_IDS]);
  assert.equal(M.MASTERING_STAGE_IDS.length, A.CHAIN_STAGE_IDS.length + 1);
  // N40: the limiter splices in after the compressor (EQ > compressor > limiter).
  assert.equal(M.MASTERING_STAGE_IDS.indexOf('limiter'), M.MASTERING_STAGE_IDS.indexOf('compressor') + 1);
});

test('S64-A: the limiter schema mirrors the audiochain stage shape with native-band ranges', () => {
  const lim = M.MASTER_STAGES.limiter;
  assert.equal(lim.id, 'limiter');
  assert.ok(typeof lim.name === 'string' && lim.name.length > 2);
  assert.deepEqual(Object.keys(lim.params), ['limitDb', 'attackMs', 'releaseMs']);
  // product bands are exactly the verified FFmpeg 6.1.1 native bands:
  // limit linear 0.0625..1 = -24..0 dB, attack 0.1..80 ms, release 1..8000 ms.
  assert.equal(lim.params.limitDb.min, -24);
  assert.equal(lim.params.limitDb.max, 0);
  assert.equal(lim.params.attackMs.min, 0.1);
  assert.equal(lim.params.attackMs.max, 80);
  assert.equal(lim.params.releaseMs.min, 1);
  assert.equal(lim.params.releaseMs.max, 8000);
  for (const [key, spec] of Object.entries(lim.params)) {
    assert.ok(typeof spec.doc === 'string' && spec.doc.length > 10, `${key}: documented`);
    assert.ok(Number.isFinite(spec.min) && spec.min < spec.max, `${key}: finite range`);
    assert.ok(spec.default >= spec.min && spec.default <= spec.max, `${key}: default in range`);
    assert.equal(lim.defaults[key], spec.default, `${key}: defaults derived from params`);
  }
});

// =====================================================================
// 2. The empirically verified limiter filter shape
// =====================================================================

test('S64-A: limiter emission pins the verified alimiter shape (dB limit + pinned level/latency)', () => {
  const { preset, warnings } = M.normalizeMasteringPreset({ stages: [{ id: 'limiter' }] });
  assert.deepEqual(warnings, []);
  assert.deepEqual(preset.stages[0].params, { limitDb: -1.5, attackMs: 2, releaseMs: 100 });
  const filter = M.masteringChainToFilters({ stages: [{ id: 'limiter' }] }, { target: 'spotify' });
  // minimal master: the limiter stage + the composed loudnorm stage.
  assert.equal(filter, 'alimiter=limit=-1.5dB:attack=2:release=100:level=false:latency=true,loudnorm=I=-14:TP=-1:LRA=11:linear=true');
  // the dB form always carries the suffix + the pinned non-default options.
  assert.match(filter, /^alimiter=limit=-?\d+(\.\d+)?dB:attack=-?\d+(\.\d+)?:release=-?\d+(\.\d+)?:level=false:latency=true/);
});

test('S64-A: limiter params are repaired exactly like the audiochain stage schema', () => {
  // out of range -> clamped (the native band rejects junk at the FFmpeg level,
  // so the product band clamps first): -30 dB -> -24, 200 ms -> 80, 0.5 -> 1.
  const clamped = M.normalizeMasteringPreset({
    stages: [{ id: 'limiter', params: { limitDb: -30, attackMs: 200, releaseMs: 0.5 } }]
  });
  assert.deepEqual(clamped.preset.stages[0].params, { limitDb: -24, attackMs: 80, releaseMs: 1 });
  assert.equal(clamped.warnings.filter(w => w.includes('clamped')).length, 3);
  // numeric strings are accepted and canonicalized; junk values -> defaults.
  const strings = M.normalizeMasteringPreset({
    stages: [{ id: 'limiter', params: { limitDb: '-3.5', attackMs: '4', releaseMs: 'x' } }]
  });
  assert.deepEqual(strings.preset.stages[0].params, { limitDb: -3.5, attackMs: 4, releaseMs: 100 });
  assert.equal(strings.warnings.filter(w => w.includes('not a finite number')).length, 1);
  // non-object params + unknown keys + the audiochain duplicate policy (a
  // duplicate stage is dropped BEFORE its params are inspected).
  const junk = M.normalizeMasteringPreset({
    stages: [
      { id: 'limiter', params: 'nope' },
      { id: 'eq', params: { bogus: 2 } },
      { id: 'limiter', params: { limitDb: 1 } }
    ]
  });
  assert.deepEqual(junk.preset.stages.map(s => s.id), ['limiter', 'eq'], 'the duplicate limiter dropped (first wins)');
  assert.deepEqual(junk.preset.stages[0].params, { limitDb: -1.5, attackMs: 2, releaseMs: 100 });
  assert.ok(junk.warnings.some(w => w.includes('The "limiter" stage parameters are not an object')));
  assert.ok(junk.warnings.some(w => w.includes('Duplicate "limiter" stage dropped')));
  assert.ok(junk.warnings.some(w => w.includes('Unknown "eq" parameter "bogus"')));
});

// =====================================================================
// 3. Chain composition + audiochain/loudness byte-parity
// =====================================================================

test('S64-A: every preset emits its byte-pinned full filter string', () => {
  for (const id of M.MASTERING_PRESET_IDS) {
    assert.equal(M.masteringChainToFilters(id), FULL_PIN[id], `${id}: pinned filter string`);
  }
});

test('S64-A: audiochain segments delegate byte-for-byte to stageFilter (parity by construction)', () => {
  for (const id of M.MASTERING_PRESET_IDS) {
    const preset = M.masterPreset(id);
    const full = M.masteringChainToFilters(id);
    // the audiochain half (eq + compressor) composes EXACTLY what
    // audiochain.chainToFilters emits for the same stages:
    const acHalf = preset.stages.filter(s => s.id !== 'limiter');
    assert.ok(full.startsWith(A.chainToFilters(acHalf)), `${id}: starts with the audiochain half`);
    // per audiochain stage: stageFilter delegation.
    for (const s of acHalf) {
      assert.ok(full.includes(A.stageFilter({ id: s.id, params: s.params })), `${id}: ${s.id} segment`);
    }
    // the limiter segment is the pinned empirical shape:
    assert.ok(full.includes(LIMITER_PIN[id]), `${id}: limiter segment`);
    // the final loudnorm segment is byte-identical to loudness.loudnormArgs():
    const loudSeg = L.loudnormArgs(preset.target);
    assert.ok(full.endsWith(',' + loudSeg), `${id}: ends with the loudnorm segment`);
    assert.ok(!full.slice(0, full.length - loudSeg.length).includes('loudnorm='), `${id}: loudnorm appears exactly once`);
  }
});

test('S64-A: stage order preserves the caller order and appends/replaces loudnorm (N40)', () => {
  // custom preset stacking the FULL whitelist: order preserved, loudnorm last.
  const custom = {
    stages: [
      { id: 'volume' }, { id: 'gate' }, { id: 'noiseRemove' }, { id: 'eq' },
      { id: 'compressor' }, { id: 'limiter' }
    ],
    target: 'appleMusic'
  };
  const filter = M.masteringChainToFilters(custom);
  // tokens in PRESET stage order (volume first, loudnorm composed last):
  const order = ['volume=', 'agate=', 'afftdn=', 'bass=', 'acompressor=', 'alimiter=', 'loudnorm=']
    .map(token => filter.indexOf(token));
  for (const i of order) assert.ok(i >= 0, 'every stage rides');
  assert.deepEqual(order, [...order].sort((a, b) => a - b), 'stages ride in the preset order');
  assert.ok(filter.endsWith('loudnorm=I=-16:TP=-1:LRA=11:linear=true'), 'appleMusic target composed last');
  // an EXISTING loudnorm stage is rewritten in place (the target wins, the
  // position is preserved - the audiochain order-preservation rule).
  const withLoudnorm = M.applyMasteringTarget(
    { stages: [{ id: 'loudnorm', params: { targetLufs: -30 } }, { id: 'eq' }], target: 'spotify' }
  );
  assert.equal(withLoudnorm.chain[0].id, 'loudnorm');
  assert.deepEqual(withLoudnorm.chain[0].params, { targetLufs: -14, truePeakDb: -1, lra: 11, linear: true });
  assert.equal(withLoudnorm.chain[1].id, 'eq');
  assert.ok(withLoudnorm.filter.startsWith('loudnorm=I=-14:TP=-1:LRA=11:linear=true,'));
});

// =====================================================================
// 4. Loudness-target compose (S61)
// =====================================================================

test('S64-A: the preset target is the default; an id/object/junk override resolves through loudness.js', () => {
  // default: the preset's own target (broadcastMaster -> EBU R128 -23).
  assert.ok(M.masteringChainToFilters('broadcastMaster').endsWith('loudnorm=I=-23:TP=-1:LRA=11:linear=true'));
  // id override.
  const overridden = M.applyMasteringTarget('podcastMaster', 'youtube');
  assert.equal(overridden.target.platform, 'youtube');
  assert.equal(overridden.preset.target, 'youtube');
  assert.ok(overridden.filter.endsWith('loudnorm=I=-14:TP=-1:LRA=11:linear=true'));
  // parity: applyMasteringTarget's filter == masteringChainToFilters with opts.target.
  assert.equal(overridden.filter, M.masteringChainToFilters('podcastMaster', { target: 'youtube' }));
  // custom object target: repaired against the loudness.js custom defaults.
  const custom = M.applyMasteringTarget('podcastMaster', { lufs: -13.5, tp: -2 });
  assert.equal(custom.target.lufs, -13.5);
  assert.equal(custom.target.tp, -2);
  assert.equal(custom.target.lra, 11);
  assert.equal(custom.target.policy, 'normalize');
  assert.ok(custom.filter.endsWith('loudnorm=I=-13.5:TP=-2:LRA=11:linear=true'));
  // junk target -> the documented default (-14/-1 attenuate-only) + warning.
  const junk = M.applyMasteringTarget('podcastMaster', 'nope');
  assert.equal(junk.target.platform, 'default');
  assert.equal(junk.target.lufs, -14);
  assert.ok(junk.warnings.some(w => w.includes('Unknown loudness target')));
  // the resolved target object is fresh (mutating it never touches the registry).
  junk.target.lufs = 0;
  assert.equal(L.LOUDNESS_TARGETS.youtube.lufs, -14);
});

test('S64-A: the composed chain carries the target as a canonical loudnorm stage', () => {
  const { chain, target } = M.applyMasteringTarget('musicMaster');
  const last = chain[chain.length - 1];
  assert.equal(last.id, 'loudnorm');
  assert.deepEqual(Object.keys(last.params), ['targetLufs', 'truePeakDb', 'lra', 'linear']);
  assert.equal(last.params.targetLufs, target.lufs);
  assert.equal(last.params.truePeakDb, target.tp);
  assert.equal(last.params.lra, target.lra);
  assert.equal(last.params.linear, target.linear);
  // the loudnorm schema ranges are identical to the loudness.js product ranges,
  // so the composed params are always canonical (no repair can fire):
  const schema = A.CHAIN_STAGES.loudnorm.params;
  assert.ok(last.params.targetLufs >= schema.targetLufs.min && last.params.targetLufs <= schema.targetLufs.max);
  assert.ok(last.params.truePeakDb >= schema.truePeakDb.min && last.params.truePeakDb <= schema.truePeakDb.max);
  assert.ok(last.params.lra >= schema.lra.min && last.params.lra <= schema.lra.max);
});

// =====================================================================
// 5. normalizeMasteringPreset - junk repair, purity, idempotence
// =====================================================================

test('S64-A: normalizeMasteringPreset copies the registry fresh and never aliases it', () => {
  const { preset, warnings } = M.normalizeMasteringPreset('podcastMaster');
  assert.deepEqual(warnings, []);
  assert.equal(preset.id, 'podcastMaster');
  assert.deepEqual(preset, { id: 'podcastMaster', ...M.masterPreset('podcastMaster') });
  // mutating the result never reaches the frozen registry:
  preset.stages.push({ id: 'eq' });
  preset.target = 'nope';
  assert.equal(M.MASTERING_PRESETS.podcastMaster.stages.length, 3);
  assert.equal(M.MASTERING_PRESETS.podcastMaster.target, 'podcast');
  // masterPreset hands out fresh mutable copies too.
  const copy = M.masterPreset('podcastMaster');
  copy.stages[0].params.bassGainDb = 99;
  assert.equal(M.MASTERING_PRESETS.podcastMaster.stages[0].params.bassGainDb, -2);
  assert.ok(M.masterPreset('  voiceMaster  '), 'ids are trimmed');
  assert.equal(M.masterPreset('nope'), null);
  assert.equal(M.masterPreset(42), null);
  assert.equal(M.masterPreset(null), null);
});

test('S64-A: normalizeMasteringPreset repairs junk stages (whitelist, dedupe, params)', () => {
  const { preset, warnings } = M.normalizeMasteringPreset({
    stages: [
      'not an object',
      { id: 'nopeStage' },
      { id: 'eq', params: { bassGainDb: 99, trebleFreqHz: 'nonsense', extra: 1 } },
      { id: 'eq', params: { bassGainDb: -5 } },
      { id: 'limiter' },
      { id: '__proto__' }
    ],
    target: 'spotify',
    label: '  My Master  ',
    description: 42
  });
  assert.deepEqual(preset.stages.map(s => s.id), ['eq', 'limiter'], 'unknown/junk/duplicate stages dropped, first eq wins');
  // eq params: 99 clamped to 24, 'nonsense' -> default 7000, extra dropped.
  assert.equal(preset.stages[0].params.bassGainDb, 24);
  assert.equal(preset.stages[0].params.trebleFreqHz, 7000);
  assert.ok(!Object.hasOwn(preset.stages[0].params, 'extra'));
  assert.ok(warnings.some(w => w.includes('Dropped a mastering stage that is not an object')));
  assert.ok(warnings.some(w => w.includes('Dropped unknown mastering stage "nopeStage"')));
  assert.ok(warnings.some(w => w.includes('Duplicate "eq" stage dropped')));
  assert.ok(warnings.some(w => w.includes('clamped to 24')));
  assert.ok(warnings.some(w => w.includes('not a finite number')));
  assert.ok(warnings.some(w => w.includes('Unknown "eq" parameter "extra"')));
  assert.equal(preset.label, 'My Master', 'labels are trimmed');
  assert.equal(preset.description, '', 'junk description -> empty');
  assert.ok(warnings.some(w => w.includes('description')));
  assert.equal(preset.target, 'spotify');
  // junk/unknown targets and label/description types.
  const junk = M.normalizeMasteringPreset({ stages: [], target: 42, label: 7 });
  assert.equal(junk.preset.target, null);
  assert.ok(junk.warnings.some(w => w.includes('target is not a platform id or object')));
  assert.ok(junk.warnings.some(w => w.includes('label')));
  const unknownTarget = M.normalizeMasteringPreset({ stages: [], target: 'nope' });
  assert.equal(unknownTarget.preset.target, null);
  assert.ok(unknownTarget.warnings.some(w => w.includes('not a loudness platform id')));
  const nonArray = M.normalizeMasteringPreset({ stages: 'nope' });
  assert.deepEqual(nonArray.preset.stages, []);
  assert.ok(nonArray.warnings.some(w => w.includes('not an array')));
  const junkInput = M.normalizeMasteringPreset(42);
  assert.deepEqual(junkInput.preset.stages, []);
  assert.equal(junkInput.preset.label, 'Custom Master');
  assert.ok(junkInput.warnings.some(w => w.includes('not a preset id or object')));
  const unknownId = M.normalizeMasteringPreset('nope');
  assert.deepEqual(unknownId.preset.stages, []);
  assert.ok(unknownId.warnings.some(w => w.includes('not a registered preset id')));
});

test('S64-A: normalization is idempotent, key-order independent, and frozen-input pure', () => {
  const raw = {
    stages: [
      { id: 'eq', params: { trebleFreqHz: 7000, bassGainDb: 3, trebleGainDb: 1, bassFreqHz: 100 } },
      { id: 'limiter', params: { releaseMs: 120, limitDb: -2, attackMs: 3 } }
    ],
    target: { lufs: -15, tp: -1.5 },
    label: 'X', description: 'd'
  };
  const reversed = JSON.parse(JSON.stringify(raw));
  // key-order independence: the same logical preset -> identical canonical output.
  reversed.stages[0].params = { bassFreqHz: 100, trebleGainDb: 1, bassGainDb: 3, trebleFreqHz: 7000 };
  const a = M.normalizeMasteringPreset(raw).preset;
  const b = M.normalizeMasteringPreset(reversed).preset;
  assert.equal(JSON.stringify(a), JSON.stringify(b));
  // idempotence: normalizing the canonical form is a fixed point.
  const again = M.normalizeMasteringPreset(a).preset;
  assert.equal(JSON.stringify(a), JSON.stringify(again));
  // frozen-input purity: nothing writes to the input (deep-frozen), and the
  // object target is copied fresh (never aliased).
  const frozen = deepFreeze(JSON.parse(JSON.stringify(raw)));
  const snapshot = JSON.stringify(frozen);
  M.normalizeMasteringPreset(frozen);
  M.applyMasteringTarget(frozen);
  M.masteringChainToFilters(frozen);
  assert.equal(JSON.stringify(frozen), snapshot, 'the input is never mutated');
  const applied = M.applyMasteringTarget(frozen);
  assert.notEqual(applied.preset.target, frozen.target, 'the object target is copied');
  assert.deepEqual(applied.preset.target, frozen.target);
  // determinism: identical input -> byte-identical output, every run.
  assert.equal(M.masteringChainToFilters(raw), M.masteringChainToFilters(raw));
  assert.equal(JSON.stringify(M.applyMasteringTarget(raw)), JSON.stringify(M.applyMasteringTarget(raw)));
  assert.equal(M.masteringChainToFilters(raw).split(',')[0],
    M.masteringChainToFilters(reversed).split(',')[0], 'key order never reaches the graph');
});

// =====================================================================
// 6. masteringChainToFilters - junk policy + warnings channel
// =====================================================================

test('S64-A: junk input resolves to the minimal master (default-target loudnorm), never throws', () => {
  const w1 = [];
  const f1 = M.masteringChainToFilters('nope', { warnings: w1 });
  assert.equal(f1, 'loudnorm=I=-14:TP=-1:LRA=11:linear=true');
  assert.ok(w1.some(w => w.includes('not a registered preset id')));
  const w2 = [];
  const f2 = M.masteringChainToFilters(42, { warnings: w2 });
  assert.equal(f2, 'loudnorm=I=-14:TP=-1:LRA=11:linear=true');
  assert.ok(w2.length >= 1);
  // no warnings array -> silent repair, still a valid graph.
  assert.equal(M.masteringChainToFilters(null), 'loudnorm=I=-14:TP=-1:LRA=11:linear=true');
  // applyMasteringTarget carries the same policy in its result.
  const res = M.applyMasteringTarget('nope');
  assert.equal(res.filter, 'loudnorm=I=-14:TP=-1:LRA=11:linear=true');
  assert.ok(res.warnings.length >= 1);
  assert.deepEqual(Object.keys(res).sort(), ['chain', 'filter', 'preset', 'target', 'warnings']);
});

test('S64-A: applyMasteringTarget hands out fresh chains/presets per call (no aliasing)', () => {
  const r1 = M.applyMasteringTarget('podcastMaster');
  const r2 = M.applyMasteringTarget('podcastMaster');
  // the result chain is in mastering format: audiochain stages + the limiter
  // (audiochain.normalizeChain would drop the limiter - documented boundary).
  assert.deepEqual(r1.chain.map(s => s.id), ['eq', 'compressor', 'limiter', 'loudnorm']);
  const { chain } = A.normalizeChain(r1.chain);
  assert.deepEqual(chain.map(s => s.id), ['eq', 'compressor', 'loudnorm'],
    'the audiochain half survives audiochain normalization unchanged');
  r1.chain.push({ id: 'volume' });
  r1.preset.label = 'mutated';
  assert.equal(r2.chain.length, 4, 'the second result is untouched');
  assert.equal(r2.preset.label, 'Podcast Master');
});