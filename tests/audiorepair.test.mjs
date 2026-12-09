// tests/audiorepair.test.mjs - Sprint 63A (task-105): the Audio-Repair
// Presets engine contract. Hermetic: NO ffmpeg dependency (the filter strings
// are pinned against the EMPIRICALLY VERIFIED FFmpeg 6.1.1 option signatures
// - see the renderer/js/audiorepair.js header for the full probe log:
// `-h filter=<name>` signatures + sine/aevalsrc/anoisesrc render probes
// measured through volumedetect; a separate manual e2e smoke render proves
// every emitted string runs on the bundled build - the suite itself never
// spawns a process).
// Covers: preset registry schemas + frozen constants, repairFilterArgs
// verified shapes + intensity mappings + clamp/junk repair, composeRepairChains
// canonical order + dedupe + junk tolerance, composeWithAudioChain S40-B
// parity, determinism, frozen-input purity.
import test from 'node:test';
import assert from 'node:assert/strict';
import { core } from './helpers.mjs';

const A = await core('audiorepair');
const C = await core('audiochain');

// =====================================================================
// 1. Registry schemas + frozen constants
// =====================================================================

test('S63-A: REPAIR_PRESETS covers the four repair ids with complete schemas', () => {
  assert.deepEqual([...A.REPAIR_PRESET_IDS].sort(), Object.keys(A.REPAIR_PRESETS).sort());
  assert.deepEqual([...A.REPAIR_PRESET_IDS].sort(), ['deClick', 'deEss', 'deHum', 'denoise']);
  for (const id of A.REPAIR_PRESET_IDS) {
    const st = A.REPAIR_PRESETS[id];
    assert.equal(st.id, id);
    assert.ok(typeof st.name === 'string' && st.name.length > 2, `${id}: has a name`);
    for (const [key, spec] of Object.entries(st.params)) {
      assert.ok(typeof spec.doc === 'string' && spec.doc.length > 10, `${id}.${key}: documented`);
      if (spec.type === 'number') {
        assert.ok(Number.isFinite(spec.min) && Number.isFinite(spec.max), `${id}.${key}: finite bounds`);
        assert.ok(spec.min < spec.max, `${id}.${key}: min < max`);
        assert.ok(Number.isFinite(spec.default), `${id}.${key}: finite default`);
        assert.ok(spec.default >= spec.min && spec.default <= spec.max, `${id}.${key}: default in range`);
      } else if (spec.type === 'boolean') {
        assert.equal(typeof spec.default, 'boolean', `${id}.${key}: boolean default`);
      } else if (spec.type === 'enum') {
        assert.ok(Array.isArray(spec.enum) && spec.enum.length >= 2, `${id}.${key}: enum list`);
        assert.ok(spec.enum.includes(spec.default), `${id}.${key}: default in enum`);
      } else {
        assert.fail(`${id}.${key}: unknown param type ${spec.type}`);
      }
      assert.equal(st.defaults[key], spec.default, `${id}.${key}: defaults derived from params`);
    }
    assert.deepEqual(Object.keys(st.defaults), Object.keys(st.params), `${id}: defaults cover every param`);
  }
  // the deHum freq enum is exactly the two mains frequencies (the spec contract)
  assert.deepEqual(A.REPAIR_PRESETS.deHum.params.freq.enum, [50, 60]);
  assert.equal(A.REPAIR_PRESETS.deHum.params.freq.default, 50);
});

test('S63-A: the registry, ids and canonical order are frozen engine constants', () => {
  assert.ok(Object.isFrozen(A.REPAIR_PRESETS));
  assert.ok(Object.isFrozen(A.REPAIR_PRESET_IDS));
  assert.ok(Object.isFrozen(A.REPAIR_CANONICAL_ORDER));
  for (const id of A.REPAIR_PRESET_IDS) {
    assert.ok(Object.isFrozen(A.REPAIR_PRESETS[id]), `${id}: frozen`);
    assert.ok(Object.isFrozen(A.REPAIR_PRESETS[id].params), `${id}.params: frozen`);
    assert.ok(Object.isFrozen(A.REPAIR_PRESETS[id].defaults), `${id}.defaults: frozen`);
  }
  assert.throws(() => { A.REPAIR_PRESETS.deEss = null; }, TypeError);
  // the canonical order is a permutation of the registry ids, no dups
  assert.deepEqual([...A.REPAIR_CANONICAL_ORDER].sort(), [...A.REPAIR_PRESET_IDS].sort());
  assert.equal(new Set(A.REPAIR_CANONICAL_ORDER).size, A.REPAIR_CANONICAL_ORDER.length);
});

// =====================================================================
// 2. repairFilterArgs - empirically verified shapes at defaults
//    (option names/ranges pinned against `-h filter=<name>` on the bundled
//    6.1.1 build; the deesser m-inverse mapping, the adeclick threshold
//    sensitivity band and the equalizer hum-notch behaviour were
//    additionally probe-rendered - see the module header)
// =====================================================================

test('S63-A: repairFilterArgs emits the verified filter shape per preset at defaults', () => {
  // deesser: i=0.7 (intensity), m = 1 - 24/48 = 0.5, f=0.5, s=1 pinned
  assert.equal(A.repairFilterArgs('deEss'), 'deesser=i=0.7:m=0.5:f=0.5:s=1');
  // adeclick: defaults w=55:o=75:a=2:b=2, t = round(10*(1-0.8)) = 2 (the
  // filter default), method pinned to overlap-add
  assert.equal(A.repairFilterArgs('deClick'), 'adeclick=w=55:o=75:a=2:t=2:b=2:m=add');
  // deHum: three notches (fundamental + 2nd/3rd harmonics), g=-40, Q=30
  assert.equal(A.repairFilterArgs('deHum'),
    'equalizer=g=-40:f=50:width_type=q:w=30,equalizer=g=-40:f=100:width_type=q:w=30,equalizer=g=-40:f=150:width_type=q:w=30');
  // denoise: S5/S40-B parity (nf=-55:nr=12:tn=true) + explicit nt for
  // determinism
  assert.equal(A.repairFilterArgs('denoise'), 'afftdn=nf=-55:nr=12:tn=true:nt=white');
  // no whitespace/newlines can ever reach the graph (comma-joined filtergraph)
  for (const id of A.REPAIR_PRESET_IDS) {
    const s = A.repairFilterArgs(id);
    assert.ok(!/\s/.test(s), `${id}: no whitespace in the filter string`);
  }
});

test('S63-A: deEss maps maxReductionDb through the verified inverse-m formula', () => {
  // source: maxdess = 10^((1-m)*48/20) -> maxReductionDb = (1-m)*48;
  // probe-verified: m=1 reduces NOTHING, m=0.5 caps at ~24 dB
  assert.equal(A.repairFilterArgs('deEss', { maxReductionDb: 48 }), 'deesser=i=0.7:m=0:f=0.5:s=1');
  assert.equal(A.repairFilterArgs('deEss', { maxReductionDb: 24 }), 'deesser=i=0.7:m=0.5:f=0.5:s=1');
  assert.equal(A.repairFilterArgs('deEss', { maxReductionDb: 0 }), 'deesser=i=0.7:m=1:f=0.5:s=1');
  // out-of-range clamps into the native 0..48 band (m stays inside 0..1)
  assert.equal(A.repairFilterArgs('deEss', { maxReductionDb: 1e308 }), 'deesser=i=0.7:m=0:f=0.5:s=1');
  assert.equal(A.repairFilterArgs('deEss', { maxReductionDb: -1e308 }), 'deesser=i=0.7:m=1:f=0.5:s=1');
});

test('S63-A: deClick maps intensity onto the verified threshold sensitivity band', () => {
  // probe: t=1..8 removes narrow impulses, t>=10 removes nothing
  assert.equal(A.repairFilterArgs('deClick', { intensity: 1 }), 'adeclick=w=55:o=75:a=2:t=1:b=2:m=add');
  assert.equal(A.repairFilterArgs('deClick', { intensity: 0.8 }), 'adeclick=w=55:o=75:a=2:t=2:b=2:m=add');
  assert.equal(A.repairFilterArgs('deClick', { intensity: 0.5 }), 'adeclick=w=55:o=75:a=2:t=5:b=2:m=add');
  // intensity 0 lands on t=10 - the empirical no-detection boundary ("off")
  assert.equal(A.repairFilterArgs('deClick', { intensity: 0 }), 'adeclick=w=55:o=75:a=2:t=10:b=2:m=add');
  // clamps: intensity clamps into the product 0..1 band first - 2 -> 1 (t=1),
  // -1 -> 0 (t=10, the no-detection boundary)
  assert.match(A.repairFilterArgs('deClick', { intensity: 2 }), /t=1:/);
  assert.match(A.repairFilterArgs('deClick', { intensity: -1 }), /t=10:/);
  // window/overlap/arorder/burst clamp into the native ranges
  assert.equal(A.repairFilterArgs('deClick', { window: 1e9, overlap: -5, arorder: 99, burst: -1 }),
    'adeclick=w=100:o=50:a=25:t=2:b=0:m=add');
});

test('S63-A: deHum honours freq 50|60, harmonics toggle, depth and Q', () => {
  // numeric-string freq accepted (house precedent), same output as 60
  assert.equal(A.repairFilterArgs('deHum', { freq: '60' }),
    'equalizer=g=-40:f=60:width_type=q:w=30,equalizer=g=-40:f=120:width_type=q:w=30,equalizer=g=-40:f=180:width_type=q:w=30');
  // harmonics off: fundamental only
  assert.equal(A.repairFilterArgs('deHum', { harmonics: false }),
    'equalizer=g=-40:f=50:width_type=q:w=30');
  // depth + Q pass through; depth clamps to the product -90..0 band
  assert.equal(A.repairFilterArgs('deHum', { depthDb: -30, q: 10, harmonics: false }),
    'equalizer=g=-30:f=50:width_type=q:w=10');
  assert.match(A.repairFilterArgs('deHum', { depthDb: -1e308, harmonics: false }), /g=-90:/);
  assert.match(A.repairFilterArgs('deHum', { depthDb: 50, harmonics: false }), /g=0:/);
  assert.match(A.repairFilterArgs('deHum', { q: 1e9, harmonics: false }), /w=100$/);
  assert.match(A.repairFilterArgs('deHum', { q: 0, harmonics: false }), /w=1$/);
});

test('S63-A: denoise passes the afftdn tuning surface through and clamps it', () => {
  assert.equal(A.repairFilterArgs('denoise', { noiseType: 'vinyl' }), 'afftdn=nf=-55:nr=12:tn=true:nt=vinyl');
  assert.equal(A.repairFilterArgs('denoise', { noiseType: 'shellac', reductionDb: 24, trackNoise: false }),
    'afftdn=nf=-55:nr=24:tn=false:nt=shellac');
  // nf clamps into the native -80..-20 band, nr into the product 1..48 band
  assert.equal(A.repairFilterArgs('denoise', { noiseFloorDb: -200, reductionDb: 1e9 }),
    'afftdn=nf=-80:nr=48:tn=true:nt=white');
  assert.equal(A.repairFilterArgs('denoise', { noiseFloorDb: 0, reductionDb: 0 }),
    'afftdn=nf=-20:nr=1:tn=true:nt=white');
});

test('S63-A: repairFilterArgs silently repairs junk - no NaN/Infinity/undefined can reach the graph', () => {
  const junk = [
    ['deEss', { intensity: NaN, maxReductionDb: Infinity, frequency: 'loud' }],
    ['deClick', { intensity: 'abc', window: null, overlap: Infinity, arorder: -3, burst: {} }],
    ['deHum', { freq: 55, depthDb: 'wide', q: NaN, harmonics: 'yes' }],
    ['denoise', { noiseFloorDb: 'loud', reductionDb: -5, trackNoise: 1, noiseType: 'custom' }],
  ];
  for (const [id, opts] of junk) {
    const s = A.repairFilterArgs(id, opts);
    assert.ok(typeof s === 'string' && s.length > 0, `${id}: junk params still emit a string`);
    assert.ok(!/NaN|Infinity|undefined|null/.test(s), `${id}: no junk tokens leaked: ${s}`);
  }
  // every junk param fell back to its default (the write-path split):
  assert.equal(A.repairFilterArgs('deEss', { intensity: NaN, maxReductionDb: Infinity, frequency: 'loud' }),
    'deesser=i=0.7:m=0.5:f=0.5:s=1');
  assert.equal(A.repairFilterArgs('deHum', { freq: 55, depthDb: 'wide', q: NaN, harmonics: 'yes' }),
    'equalizer=g=-40:f=50:width_type=q:w=30,equalizer=g=-40:f=100:width_type=q:w=30,equalizer=g=-40:f=150:width_type=q:w=30');
  assert.equal(A.repairFilterArgs('denoise', { noiseFloorDb: 'loud', reductionDb: -5, trackNoise: 1, noiseType: 'custom' }),
    'afftdn=nf=-55:nr=1:tn=true:nt=white'); // nf junk -> default; nr -5 CLAMPS to 1
  // numeric strings are accepted and canonicalized
  assert.equal(A.repairFilterArgs('deEss', { intensity: '0.9', frequency: '0.25' }),
    'deesser=i=0.9:m=0.5:f=0.25:s=1');
  assert.equal(A.repairFilterArgs('denoise', { noiseFloorDb: '-60', reductionDb: '20' }),
    'afftdn=nf=-60:nr=20:tn=true:nt=white');
  // unknown / junk preset ids -> null (never a string)
  assert.equal(A.repairFilterArgs('nope'), null);
  assert.equal(A.repairFilterArgs(''), null);
  assert.equal(A.repairFilterArgs(null), null);
  assert.equal(A.repairFilterArgs({}), null);
  assert.equal(A.repairFilterArgs(['deEss']), null);
  assert.equal(A.repairFilterArgs('__proto__'), null);
  assert.equal(A.repairFilterArgs('constructor'), null);
  // whitespace-padded known ids still resolve (trim, house style)
  assert.equal(A.repairFilterArgs('  deEss  '), 'deesser=i=0.7:m=0.5:f=0.5:s=1');
  // opts that are not objects fall back to defaults (with a warning on the
  // normalize path - checked in section 5)
  assert.equal(A.repairFilterArgs('deEss', 'loud'), 'deesser=i=0.7:m=0.5:f=0.5:s=1');
  assert.equal(A.repairFilterArgs('deEss', [1, 2]), 'deesser=i=0.7:m=0.5:f=0.5:s=1');
});

// =====================================================================
// 3. repairPresetParams - fresh mutable copies of the frozen defaults
// =====================================================================

test('S63-A: repairPresetParams returns fresh copies that never alias the registry', () => {
  const p = A.repairPresetParams('deHum');
  assert.deepEqual(p, A.REPAIR_PRESETS.deHum.defaults);
  assert.ok(!Object.isFrozen(p), 'the copy is mutable');
  p.freq = 60;
  p.depthDb = -10;
  assert.equal(A.REPAIR_PRESETS.deHum.defaults.freq, 50, 'registry untouched');
  assert.equal(A.repairPresetParams('nope'), null);
  assert.equal(A.repairPresetParams(null), null);
  assert.equal(A.repairPresetParams('__proto__'), null);
});

// =====================================================================
// 4. composeRepairChains - canonical order, dedupe, junk tolerance
// =====================================================================

const ALL4 = ['deClick', 'deHum', 'denoise', 'deEss'];
const ALL4_FILTER = 'adeclick=w=55:o=75:a=2:t=2:b=2:m=add,'
  + 'equalizer=g=-40:f=50:width_type=q:w=30,equalizer=g=-40:f=100:width_type=q:w=30,equalizer=g=-40:f=150:width_type=q:w=30,'
  + 'afftdn=nf=-55:nr=12:tn=true:nt=white,'
  + 'deesser=i=0.7:m=0.5:f=0.5:s=1';

test('S63-A: composeRepairChains emits in the canonical order regardless of input order', () => {
  const a = A.composeRepairChains(['deEss', 'deClick', 'deHum', 'denoise']);
  const b = A.composeRepairChains(ALL4);
  const c = A.composeRepairChains(['denoise', 'deHum', 'deEss', 'deClick']);
  assert.equal(a.filter, ALL4_FILTER);
  assert.equal(b.filter, ALL4_FILTER);
  assert.equal(c.filter, ALL4_FILTER, 'order-invariant: the same SET emits the same string');
  assert.deepEqual(a.warnings, []);
});

test('S63-A: composeRepairChains drops duplicates first-wins and unknown ids, with warnings', () => {
  const r = A.composeRepairChains(['deEss', 'deEss', 'nope', 'deHum', 'deEss']);
  // first-wins on deEss; the dup + unknown warnings fire; canonical order
  // still places deHum before deEss
  assert.equal(r.filter,
    'equalizer=g=-40:f=50:width_type=q:w=30,equalizer=g=-40:f=100:width_type=q:w=30,equalizer=g=-40:f=150:width_type=q:w=30,deesser=i=0.7:m=0.5:f=0.5:s=1');
  assert.ok(r.warnings.some((w) => w.includes('Duplicate "deEss"')), 'duplicate warned');
  assert.ok(r.warnings.some((w) => w.includes('unknown audio repair preset "nope"')), 'unknown warned');
  // three warnings: dup at entry 2, unknown "nope", dup again at entry 5
  assert.equal(r.warnings.length, 3);
});

test('S63-A: composeRepairChains applies per-preset opts and their junk warnings', () => {
  const r = A.composeRepairChains(['deHum', 'denoise'], {
    deHum: { freq: 60, depthDb: -30 },
    denoise: { noiseType: 'vinyl' },
    deEss: { intensity: 0.9 }, // did not ride -> ignored silently
  });
  assert.equal(r.filter,
    'equalizer=g=-30:f=60:width_type=q:w=30,equalizer=g=-30:f=120:width_type=q:w=30,equalizer=g=-30:f=180:width_type=q:w=30,afftdn=nf=-55:nr=12:tn=true:nt=vinyl');
  assert.deepEqual(r.warnings, []);
  // junk option objects repair with warnings (the load-path split)
  const j = A.composeRepairChains(['deEss'], { deEss: { intensity: 'loud', bogus: 1 } });
  assert.equal(j.filter, 'deesser=i=0.7:m=0.5:f=0.5:s=1');
  assert.ok(j.warnings.some((w) => w.includes('not a finite number')), 'junk value warned');
  assert.ok(j.warnings.some((w) => w.includes('Unknown "deEss" parameter "bogus" dropped')), 'unknown key warned');
  // opts that are not objects fall back to defaults (warned)
  const n = A.composeRepairChains(['deEss'], 'loud');
  assert.equal(n.filter, 'deesser=i=0.7:m=0.5:f=0.5:s=1');
  assert.ok(n.warnings.some((w) => w.includes('not an object')), 'non-object opts warned');
});

test('S63-A: composeRepairChains junk-tolerates the id list itself', () => {
  // non-array -> warning + empty
  const na = A.composeRepairChains('deEss');
  assert.equal(na.filter, '');
  assert.equal(na.warnings.length, 1);
  // junk entries dropped with warnings; the valid one rides
  const r = A.composeRepairChains([42, null, { id: 'deEss' }, '__proto__', 'deEss', 'constructor']);
  assert.equal(r.filter, 'deesser=i=0.7:m=0.5:f=0.5:s=1');
  assert.ok(r.warnings.length >= 4, `junk entries warned (${r.warnings.length})`);
  // empty / all-junk -> '' with no crash
  const e = A.composeRepairChains([]);
  assert.equal(e.filter, '');
  assert.deepEqual(e.warnings, []);
  const aj = A.composeRepairChains([1, 2, 3]);
  assert.equal(aj.filter, '');
  assert.equal(aj.warnings.length, 3);
});

// =====================================================================
// 5. composeWithAudioChain - repairs slot into the S40-B chain
// =====================================================================

test('S63-A: composeWithAudioChain puts the repairs in front of the chain stages', () => {
  const chain = C.CHAIN_PRESETS.podcastVoice; // eq + compressor
  const r = A.composeWithAudioChain(chain, ['deEss']);
  assert.equal(r.filter,
    'deesser=i=0.7:m=0.5:f=0.5:s=1,'
    + 'bass=g=-2:f=110:width_type=q:w=0.5,treble=g=2.5:f=4000:width_type=q:w=0.5,'
    + 'acompressor=threshold=-18dB:ratio=3:attack=12:release=180:makeup=4');
  assert.deepEqual(r.warnings, []);
  // the chain half alone matches chainToFilters EXACTLY (S40-B parity)
  const bare = A.composeWithAudioChain(chain, []);
  assert.equal(bare.filter, C.chainToFilters(chain));
});

test('S63-A: composeWithAudioChain normalizes the chain half exactly like chainToFilters', () => {
  // junk chain stages: unknown dropped + warned, junk params silently
  // repaired (the same normalizeChain path chainToFilters uses)
  const chain = [
    { id: 'gate', params: { thresholdDb: 'x', ratio: 1e9 } },
    { id: 'nope' },
    { id: 'volume', params: { gain: 2 } },
  ];
  const r = A.composeWithAudioChain(chain, ['denoise']);
  assert.equal(r.filter,
    'afftdn=nf=-55:nr=12:tn=true:nt=white,'
    + 'agate=threshold=-35dB:ratio=20:attack=5:release=100:makeup=1:detection=rms,'
    + 'volume=2');
  assert.ok(r.warnings.some((w) => w.includes('unknown audio chain stage "nope"')), 'chain junk warned');
  // repairs ride even when the chain is empty; the reverse too; both empty -> ''
  const onlyRepairs = A.composeWithAudioChain([], ['deEss']);
  assert.equal(onlyRepairs.filter, 'deesser=i=0.7:m=0.5:f=0.5:s=1');
  const onlyChain = A.composeWithAudioChain(C.CHAIN_PRESETS.punchy, []);
  assert.equal(onlyChain.filter, C.chainToFilters(C.CHAIN_PRESETS.punchy));
  const none = A.composeWithAudioChain([], []);
  assert.equal(none.filter, '');
  assert.deepEqual(none.warnings, []);
  // junk preset list + junk chain compose to warnings only
  const junk = A.composeWithAudioChain('not an array', 'nope');
  assert.equal(junk.filter, '');
  assert.ok(junk.warnings.length >= 2);
  // warning order: repair warnings first, chain warnings second
  const mixed = A.composeWithAudioChain([{ id: 'nope' }], ['nope2']);
  assert.ok(mixed.warnings[0].includes('nope2'), 'repair warning first');
  assert.ok(mixed.warnings[1].includes('nope'), 'chain warning second');
});

test('S63-A: composeWithAudioChain never mutates its inputs (frozen-input purity)', () => {
  const chain = JSON.parse(JSON.stringify(C.CHAIN_PRESETS.broadcast));
  const chainBefore = JSON.stringify(chain);
  const presetIds = ['denoise', 'deEss'];
  const idsBefore = JSON.stringify(presetIds);
  const opts = Object.freeze({ deEss: Object.freeze({ intensity: 0.9 }) });
  const r = A.composeWithAudioChain(Object.freeze(chain.map((s) => Object.freeze(s))), presetIds, opts);
  assert.equal(JSON.stringify(chain), chainBefore, 'chain untouched');
  assert.equal(JSON.stringify(presetIds), idsBefore, 'preset id list untouched');
  assert.ok(r.filter.startsWith('afftdn=nf=-55:nr=12:tn=true:nt=white,deesser=i=0.9:m=0.5:f=0.5:s=1,'));
  // the frozen registry survives frozen opts too
  const frozen = A.composeRepairChains(Object.freeze(['deHum']), Object.freeze({ deHum: Object.freeze({ freq: Object.freeze(60) }) }));
  assert.match(frozen.filter, /f=60/);
});

// =====================================================================
// 6. Determinism + normalizeRepairOptions warning surface
// =====================================================================

test('S63-A: every emission is deterministic and JSON-stable across calls', () => {
  for (const id of A.REPAIR_PRESET_IDS) {
    const s1 = A.repairFilterArgs(id);
    const s2 = A.repairFilterArgs(id);
    assert.equal(s1, s2, `${id}: identical across calls`);
  }
  // key order inside opts is irrelevant (schema order wins)
  const a = A.repairFilterArgs('denoise', { noiseType: 'vinyl', reductionDb: 20, noiseFloorDb: -60, trackNoise: false });
  const b = A.repairFilterArgs('denoise', { trackNoise: false, noiseFloorDb: -60, reductionDb: 20, noiseType: 'vinyl' });
  assert.equal(a, b);
  // compose results are stable across repeated calls
  const c1 = A.composeRepairChains(['deEss', 'deHum'], { deHum: { freq: 60 } });
  const c2 = A.composeRepairChains(['deHum', 'deEss'], { deHum: { freq: '60' } });
  assert.equal(c1.filter, c2.filter);
  assert.equal(JSON.stringify(c1.warnings), JSON.stringify(c2.warnings));
});

test('S63-A: normalizeRepairOptions is the warning half of the house split', () => {
  // clean opts -> no warnings, params equal the schema defaults + overrides
  const ok = A.normalizeRepairOptions('deEss', { intensity: 0.5 });
  assert.deepEqual(ok.warnings, []);
  assert.equal(ok.params.intensity, 0.5);
  assert.equal(ok.params.maxReductionDb, 24);
  // absent opts == all defaults
  const d = A.normalizeRepairOptions('denoise', undefined);
  assert.deepEqual(d.warnings, []);
  assert.deepEqual(d.params, A.REPAIR_PRESETS.denoise.defaults);
  // param key order follows the schema (deterministic JSON)
  assert.deepEqual(Object.keys(d.params), Object.keys(A.REPAIR_PRESETS.denoise.params));
  // clamping warns
  const cl = A.normalizeRepairOptions('denoise', { noiseFloorDb: -200 });
  assert.ok(cl.warnings.some((w) => w.includes('clamped to -80')), 'clamp warned');
  assert.equal(cl.params.noiseFloorDb, -80);
  // wrong types fall back with warnings; numeric strings canonicalize silently
  const tj = A.normalizeRepairOptions('deClick', { intensity: 'loud', window: '70' });
  assert.ok(tj.warnings.some((w) => w.includes('not a finite number')), 'wrong type warned');
  assert.equal(tj.params.intensity, 0.8);
  assert.equal(tj.params.window, 70, 'numeric string accepted');
  // enum warnings: bad string enum + bad numeric enum
  const en = A.normalizeRepairOptions('denoise', { noiseType: 'custom' });
  assert.ok(en.warnings.some((w) => w.includes('not one of white|vinyl|shellac')), 'string enum warned');
  const en2 = A.normalizeRepairOptions('deHum', { freq: 100 });
  assert.ok(en2.warnings.some((w) => w.includes('not one of 50|60')), 'numeric enum warned');
  assert.equal(en2.params.freq, 50);
  // unknown preset id -> params null + warning
  const un = A.normalizeRepairOptions('nope', {});
  assert.equal(un.params, null);
  assert.ok(un.warnings.some((w) => w.includes('Unknown audio repair preset "nope"')));
  // junk preset ids
  assert.equal(A.normalizeRepairOptions(null).params, null);
  assert.equal(A.normalizeRepairOptions('__proto__').params, null);
});