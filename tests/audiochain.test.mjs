// tests/audiochain.test.mjs - Sprint 40A (task-74): the Audio Chain Builder
// engine contract. Hermetic: NO ffmpeg dependency (the filter strings are
// pinned against the EMPIRICALLY VERIFIED FFmpeg 6.1.1 option signatures -
// see renderer/js/audiochain.js header - and a separate manual smoke render
// proves the emitted strings run; the suite itself never spawns a process).
// Covers: stage schemas, stageFilter/chainToFilters shapes + determinism,
// CHAIN_PRESETS parity with the S5 VOICE_PRESET_FILTERS, normalizeChain junk
// repair, the store APIs (one history step each) and the validate.js
// byte-stability contract.
import test from 'node:test';
import assert from 'node:assert/strict';
import { core, track, media } from './helpers.mjs';

const A = await core('audiochain');
const S = await core('store');
const V = await core('validate');
// exporter.js is plain ESM and import-safe headlessly (exporter.test.mjs /
// chroma.test.mjs precedent) - the preset-parity test parses the shipped S5
// VOICE_PRESET_FILTERS strings instead of re-typing their numbers.
const E = await core('exporter');

const state = S.state;

function seed() {
  S.newProject();
  return state.project;
}
function countEvents(...evts) {
  const counts = {};
  for (const e of evts) {
    counts[e] = 0;
    S.on(e, () => { counts[e]++; });
  }
  return counts;
}

// =====================================================================
// 1. Stage registry schemas
// =====================================================================

test('S40-A: CHAIN_STAGES covers the six stage ids with complete schemas', () => {
  assert.deepEqual([...A.CHAIN_STAGE_IDS].sort(), Object.keys(A.CHAIN_STAGES).sort());
  for (const id of A.CHAIN_STAGE_IDS) {
    const st = A.CHAIN_STAGES[id];
    assert.equal(st.id, id);
    assert.ok(typeof st.name === 'string' && st.name.length > 2, `${id}: has a name`);
    assert.ok(Object.keys(st.params).length >= 1, `${id}: has params`);
    for (const [key, spec] of Object.entries(st.params)) {
      assert.ok(typeof spec.doc === 'string' && spec.doc.length > 10, `${id}.${key}: documented`);
      if (spec.type === 'number') {
        // finite ranges + default inside the range (the clamp can never push
        // a value outside its own schema)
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
});

test('S40-A: the registry and presets are frozen engine constants', () => {
  assert.ok(Object.isFrozen(A.CHAIN_STAGES));
  assert.ok(Object.isFrozen(A.CHAIN_PRESETS));
  assert.ok(Object.isFrozen(A.CHAIN_STAGE_IDS));
  assert.ok(Object.isFrozen(A.CHAIN_PRESET_IDS));
  assert.throws(() => { A.CHAIN_STAGES.gate = null; }, TypeError);
});

// =====================================================================
// 2. stageFilter - verified FFmpeg 6.1.1 shapes
//    (option names/ranges pinned against `-h filter=<name>` on the bundled
//    6.1.1 build; the dB suffix forms for agate/acompressor threshold were
//    additionally probe-rendered - see the module header)
// =====================================================================

test('S40-A: stageFilter emits the verified filter shape per stage at defaults', () => {
  assert.equal(A.stageFilter({ id: 'gate' }),
    'agate=threshold=-35dB:ratio=10:attack=5:release=100:makeup=1:detection=rms');
  // S5 byte-parity: exporter.js NOISE_REMOVE_FILTER
  assert.equal(A.stageFilter({ id: 'noiseRemove' }), 'afftdn=nf=-55:nr=12:tn=true');
  assert.equal(A.stageFilter({ id: 'noiseRemove' }), E.NOISE_REMOVE_FILTER, 'noiseRemove defaults === S5 NOISE_REMOVE_FILTER');
  assert.equal(A.stageFilter({ id: 'eq' }),
    'bass=g=0:f=100:width_type=q:w=0.5,treble=g=0:f=7000:width_type=q:w=0.5');
  assert.equal(A.stageFilter({ id: 'compressor' }),
    'acompressor=threshold=-18dB:ratio=2:attack=20:release=250:makeup=1');
  assert.equal(A.stageFilter({ id: 'loudnorm' }),
    'loudnorm=I=-16:TP=-1.5:LRA=11:linear=true');
  assert.equal(A.stageFilter({ id: 'volume' }), 'volume=1');
});

test('S40-A: stageFilter honours clamped params and never leaks junk into the graph', () => {
  // out-of-range numbers clamp into the verified option ranges
  assert.equal(A.stageFilter({ id: 'gate', params: { thresholdDb: 1e308, ratio: -5 } }),
    'agate=threshold=0dB:ratio=1:attack=5:release=100:makeup=1:detection=rms');
  assert.equal(A.stageFilter({ id: 'gate', params: { thresholdDb: -1e308, ratio: 1e308 } }),
    'agate=threshold=-60dB:ratio=20:attack=5:release=100:makeup=1:detection=rms');
  // junk params fall back to defaults silently (the write-path split)
  assert.equal(A.stageFilter({ id: 'volume', params: { gain: NaN } }), 'volume=1');
  assert.equal(A.stageFilter({ id: 'compressor', params: { ratio: 'abc', makeup: true } }),
    'acompressor=threshold=-18dB:ratio=2:attack=20:release=250:makeup=1');
  assert.equal(A.stageFilter({ id: 'loudnorm', params: { linear: 'yes' } }),
    'loudnorm=I=-16:TP=-1.5:LRA=11:linear=true');
  // numeric strings are accepted and canonicalized
  assert.equal(A.stageFilter({ id: 'volume', params: { gain: '1.25' } }), 'volume=1.25');
  // battery: no NaN/Infinity/undefined/null can ever reach a filter string
  const junk = [
    { id: 'gate', params: { thresholdDb: Infinity, ratio: NaN, attackMs: -1, releaseMs: 1e9, makeup: 'x', detection: 'loud' } },
    { id: 'noiseRemove', params: { noiseFloorDb: 0, reductionDb: -5, trackNoise: 1 } },
    { id: 'eq', params: { bassGainDb: 'wide', bassFreqHz: -100, trebleGainDb: {}, trebleFreqHz: 1e9 } },
    { id: 'compressor', params: { thresholdDb: 'loud', ratio: 0, attackMs: null, releaseMs: Infinity, makeup: -3 } },
    { id: 'loudnorm', params: { targetLufs: 'x', truePeakDb: 99, lra: -1, linear: null } },
    { id: 'volume', params: { gain: -1e308 } }
  ];
  for (const stage of junk) {
    const out = A.stageFilter(stage);
    assert.ok(typeof out === 'string' && out.length > 0, `${stage.id}: must emit`);
    for (const bad of ['NaN', 'Infinity', 'undefined', 'null']) {
      assert.ok(!out.includes(bad), `${stage.id}: "${bad}" leaked into ${out}`);
    }
  }
});

test('S40-A: stageFilter rejects unknown/malformed stages with null', () => {
  assert.equal(A.stageFilter(null), null);
  assert.equal(A.stageFilter('volume'), null);
  assert.equal(A.stageFilter({}), null);
  assert.equal(A.stageFilter({ id: 'definitely-not-a-stage' }), null);
  assert.equal(A.stageFilter({ id: '__proto__' }), null);
  assert.equal(A.stageFilter({ id: 'constructor' }), null);
});

// =====================================================================
// 3. chainToFilters - determinism + composition
// =====================================================================

test('S40-A: chainToFilters joins stage filters deterministically in chain order', () => {
  const canonical = [
    { id: 'gate', params: { thresholdDb: -40 } },
    { id: 'noiseRemove' },
    { id: 'eq', params: { trebleGainDb: 2 } },
    { id: 'compressor', params: { thresholdDb: -18 } },
    { id: 'loudnorm' },
    { id: 'volume', params: { gain: 1.2 } }
  ];
  const out = A.chainToFilters(canonical);
  // all six families present, in chain order (the N25 pro-chain order here)
  const marks = ['agate=threshold', 'afftdn=', 'bass=g=', 'acompressor=threshold', 'loudnorm=I=', 'volume='];
  let prev = -1;
  for (const m of marks) {
    const at = out.indexOf(m);
    assert.ok(at > prev, ` "${m}" must appear after the previous stage in ${out}`);
    prev = at;
  }
  // determinism: repeated calls + deep-cloned input produce the same string
  for (let i = 0; i < 5; i++) {
    assert.equal(A.chainToFilters(canonical), out);
    assert.equal(A.chainToFilters(JSON.parse(JSON.stringify(canonical))), out);
  }
  // param key order in the input never matters (normalize canonicalizes)
  const shuffled = [
    { id: 'eq', params: { trebleFreqHz: 5000, bassGainDb: -1, trebleGainDb: 2, bassFreqHz: 100 } },
    { id: 'compressor', params: { makeup: 2, releaseMs: 200, attackMs: 10, ratio: 4, thresholdDb: -20 } }
  ];
  const reordered = [
    { id: 'compressor', params: { thresholdDb: -20, ratio: 4, attackMs: 10, releaseMs: 200, makeup: 2 } },
    { id: 'eq', params: { bassGainDb: -1, bassFreqHz: 100, trebleGainDb: 2, trebleFreqHz: 5000 } }
  ];
  // different stage ORDER -> different string (order is honoured, not sorted)
  assert.notEqual(A.chainToFilters(shuffled), A.chainToFilters(reordered));
  // same order, shuffled param keys -> identical string
  assert.equal(A.chainToFilters(shuffled), A.chainToFilters([
    { id: 'eq', params: { bassFreqHz: 100, trebleGainDb: 2, bassGainDb: -1, trebleFreqHz: 5000 } },
    { id: 'compressor', params: { releaseMs: 200, thresholdDb: -20, makeup: 2, attackMs: 10, ratio: 4 } }
  ]));
  // empty + all-junk chains -> ''
  assert.equal(A.chainToFilters([]), '');
  assert.equal(A.chainToFilters(null), '');
  assert.equal(A.chainToFilters([{ id: 'bogus' }]), '');
});

// =====================================================================
// 4. normalizeChain - whitelist, dedupe, ordering, junk repair
// =====================================================================

test('S40-A: normalizeChain drops unknown stages, keeps the first of duplicates', () => {
  const { chain, warnings } = A.normalizeChain([
    { id: 'gate', params: { thresholdDb: -40 } },
    { id: 'gate', params: { thresholdDb: -50 } },
    { id: 'definitely-not-a-stage' },
    'not-an-object',
    null,
    { id: 'volume' }
  ]);
  assert.deepEqual(chain.map(s => s.id), ['gate', 'volume'], 'whitelist + first-wins dedupe');
  assert.equal(chain[0].params.thresholdDb, -40, 'the FIRST gate wins');
  assert.ok(warnings.some(w => /Duplicate "gate"/.test(w)));
  assert.ok(warnings.some(w => /unknown audio chain stage "definitely-not-a-stage"/.test(w)));
  assert.ok(warnings.some(w => /not an object/.test(w)));
});

test('S40-A: normalizeChain preserves the input ordering (no reordering)', () => {
  // the N25 order is a recommendation, not a constraint: volume-first stays
  const { chain } = A.normalizeChain([
    { id: 'volume' }, { id: 'compressor' }, { id: 'gate' }
  ]);
  assert.deepEqual(chain.map(s => s.id), ['volume', 'compressor', 'gate']);
});

test('S40-A: normalizeChain canonicalizes params (defaults, clamps, key order, idempotence)', () => {
  const { chain, warnings } = A.normalizeChain([
    { id: 'compressor', params: { makeup: 2, thresholdDb: -1e308, ratio: 999, attackMs: 'abc', unknownKey: 1 } }
  ]);
  // canonical schema key order + every key present
  assert.deepEqual(Object.keys(chain[0]), ['id', 'params']);
  assert.deepEqual(Object.keys(chain[0].params), ['thresholdDb', 'ratio', 'attackMs', 'releaseMs', 'makeup']);
  assert.equal(chain[0].params.thresholdDb, -60, 'clamped to the schema min');
  assert.equal(chain[0].params.ratio, 20, 'clamped to the schema max');
  assert.equal(chain[0].params.attackMs, 20, 'junk -> default');
  assert.equal(chain[0].params.releaseMs, 250, 'missing -> default');
  assert.equal(chain[0].params.makeup, 2, 'kept');
  assert.ok(!('unknownKey' in chain[0].params), 'unknown params dropped');
  assert.ok(warnings.some(w => /clamped/.test(w)));
  assert.ok(warnings.some(w => /Unknown "compressor" parameter "unknownKey" dropped/.test(w)));
  // idempotent: a second pass changes nothing and warns nothing
  const again = A.normalizeChain(chain);
  assert.equal(JSON.stringify(again.chain), JSON.stringify(chain));
  assert.equal(again.warnings.length, 0);
});

test('S40-A: normalizeChain junk input never throws', () => {
  for (const junk of [null, undefined, 42, 'volume', {}, { id: 'volume' }]) {
    const { chain, warnings } = A.normalizeChain(junk);
    assert.ok(Array.isArray(chain));
    assert.ok(Array.isArray(warnings));
  }
  // non-array -> empty chain with a warning
  const { chain, warnings } = A.normalizeChain('volume');
  assert.deepEqual(chain, []);
  assert.ok(warnings.some(w => /not an array/.test(w)));
  // params that are not an object -> defaults
  const { chain: c2 } = A.normalizeChain([{ id: 'volume', params: 'loud' }]);
  assert.equal(c2[0].params.gain, 1);
});

// =====================================================================
// 5. CHAIN_PRESETS - parity with the S5 VOICE_PRESET_FILTERS semantics
// =====================================================================

// parse the acompressor segment of a fixed VOICE_PRESET_FILTERS string
function s5Compressor(filterString) {
  const m = filterString.match(/acompressor=([^,]+)/);
  assert.ok(m, `no acompressor segment in ${filterString}`);
  const out = {};
  for (const part of m[1].split(':')) {
    const eq = part.indexOf('=');
    const k = part.slice(0, eq);
    const v = part.slice(eq + 1);
    out[k] = v.endsWith('dB') ? Number(v.slice(0, -2)) : Number(v);
  }
  return out;
}

test('S40-A: CHAIN_PRESETS covers the four ids and every preset is a warning-free valid chain', () => {
  assert.deepEqual([...A.CHAIN_PRESET_IDS].sort(), ['asmr', 'broadcast', 'punchy', 'podcastVoice'].sort());
  for (const id of A.CHAIN_PRESET_IDS) {
    const chain = A.CHAIN_PRESETS[id];
    assert.ok(Array.isArray(chain) && chain.length >= 2, `${id}: a real chain`);
    const { chain: norm, warnings } = A.normalizeChain(chain);
    assert.equal(warnings.length, 0, `${id}: preset must be warning-free, got ${JSON.stringify(warnings)}`);
    assert.equal(norm.length, chain.length);
    // every stage id is a known stage; the filter string is non-empty
    for (const stage of chain) assert.ok(Object.hasOwn(A.CHAIN_STAGES, stage.id), `${id}: ${stage.id}`);
    assert.ok(A.chainToFilters(chain).length > 0, `${id}: emits filters`);
  }
});

test('S40-A: podcastVoice/punchy/asmr carry the EXACT S5 compressor numbers (parity, not replacement)', () => {
  // The S5 fixed chains stay shipped (VOICE_PRESETS untouched); the chain
  // presets mirror their compressor parameters exactly and approximate the
  // out-of-stage-set filters (highpass/lowpass/equalizer/treble-width) via
  // the eq stage - documented per preset in audiochain.js.
  const parity = {
    podcastVoice: { threshold: -18, ratio: 3, attack: 12, release: 180, makeup: 4 },
    punchy: { threshold: -14, ratio: 5, attack: 5, release: 110, makeup: 5 },
    asmr: { threshold: -24, ratio: 2, attack: 20, release: 300, makeup: 2 }
  };
  const s5Ids = { podcastVoice: 'podcast', punchy: 'punchy', asmr: 'asmr' };
  for (const [chainId, s5Id] of Object.entries(s5Ids)) {
    const s5 = s5Compressor(E.VOICE_PRESET_FILTERS[s5Id]);
    const presetComp = A.CHAIN_PRESETS[chainId].find(s => s.id === 'compressor');
    assert.ok(presetComp, `${chainId}: has a compressor stage`);
    assert.equal(presetComp.params.thresholdDb, s5.threshold, `${chainId} threshold`);
    assert.equal(presetComp.params.ratio, s5.ratio, `${chainId} ratio`);
    assert.equal(presetComp.params.attackMs, s5.attack, `${chainId} attack`);
    assert.equal(presetComp.params.releaseMs, s5.release, `${chainId} release`);
    assert.equal(presetComp.params.makeup, s5.makeup, `${chainId} makeup`);
  }
  // punchy keeps the S5 output gain
  const vol = A.CHAIN_PRESETS.punchy.find(s => s.id === 'volume');
  assert.ok(vol && vol.params.gain === 1.25, 'punchy volume=1.25 parity');
  // broadcast is the new consolidation entry: denoise + eq + compress + loudnorm
  const bc = A.CHAIN_PRESETS.broadcast.map(s => s.id);
  assert.deepEqual(bc, ['noiseRemove', 'eq', 'compressor', 'loudnorm']);
  // the S5 preset ids themselves are untouched (parity, not replacement)
  assert.deepEqual(V.VOICE_PRESETS, ['podcast', 'punchy', 'asmr']);
});

test('S40-A: presetChain returns fresh mutable copies; the registry never leaks', () => {
  const a = A.presetChain('podcastVoice');
  assert.deepEqual(a, JSON.parse(JSON.stringify(A.CHAIN_PRESETS.podcastVoice)));
  a[0].params.bassGainDb = 99;
  assert.equal(A.CHAIN_PRESETS.podcastVoice[0].params.bassGainDb, -2, 'registry untouched');
  assert.equal(A.presetChain('no-such-preset'), null);
  assert.equal(A.presetChain(42), null);
  assert.equal(A.presetChain(null), null);
});

// =====================================================================
// 6. store APIs - project.audioChains, ONE history step each
// =====================================================================

const chainA = [{ id: 'volume', params: { gain: 1.5 } }];
const chainB = [
  { id: 'gate', params: { thresholdDb: -40 } },
  { id: 'compressor', params: { thresholdDb: -18 } }
];

test('S40-A: setTrackAudioChain writes in ONE history step + emits change once', () => {
  const p = seed();
  const t = p.tracks[0].id;
  assert.deepEqual(p.audioChains, {}, 'newProject seeds the empty map');
  const counts = countEvents('change');
  assert.equal(S.setTrackAudioChain(t, chainA), true);
  assert.equal(counts.change, 1, 'one emit per successful write');
  assert.deepEqual(S.getTrackAudioChain(t), A.normalizeChain(chainA).chain);
  // ONE step: undo removes the entry, redo re-applies it
  assert.equal(S.undo(), true);
  assert.deepEqual(state.project.audioChains, {}, 'undo restores the pre-write state');
  assert.equal(S.redo(), true);
  assert.deepEqual(S.getTrackAudioChain(state.project.tracks[0].id), A.normalizeChain(chainA).chain);
});

test('S40-A: setTrackAudioChain no-ops push NO history and do not emit', () => {
  const p = seed();
  const t = p.tracks[0].id;
  S.setTrackAudioChain(t, chainA); // step 1
  const snap = JSON.stringify(state.project);
  const counts = countEvents('change');
  // identical normalized chain -> no-op (setSubtitleProfile policy)
  assert.equal(S.setTrackAudioChain(t, chainA), false);
  assert.equal(JSON.stringify(state.project), snap, 'a no-op never mutates');
  assert.equal(counts.change, 0, 'a no-op never emits');
  // unknown track -> reject, no history
  assert.equal(S.setTrackAudioChain('no-such-track', chainA), false);
  assert.equal(S.setTrackAudioChain(null, chainA), false);
  // the history stack holds exactly the ONE successful write
  assert.equal(S.undo(), true);
  assert.deepEqual(state.project.audioChains, {});
});

test('S40-A: setTrackAudioChain accepts preset id strings (setMix voicePreset parity)', () => {
  const p = seed();
  const t = p.tracks[0].id;
  assert.equal(S.setTrackAudioChain(t, 'podcastVoice'), true);
  assert.deepEqual(S.getTrackAudioChain(t), A.presetChain('podcastVoice'));
  // re-applying the same preset is a no-op
  assert.equal(S.setTrackAudioChain(t, 'podcastVoice'), false);
  // unknown preset id -> reject, no history step
  assert.equal(S.setTrackAudioChain(t, 'definitely-not-a-preset'), false);
  assert.equal(S.undo(), true, 'exactly ONE history step (the preset write)');
  assert.deepEqual(state.project.audioChains, {});
});

test('S40-A: a chain that normalizes to zero stages CLEARS the entry (never stores empty lists)', () => {
  const p = seed();
  const t = p.tracks[0].id;
  // no entry yet: nothing to clear -> false, no history
  assert.equal(S.setTrackAudioChain(t, []), false);
  assert.equal(S.setTrackAudioChain(t, [{ id: 'bogus' }]), false);
  assert.equal(S.undo(), false, 'no history step was pushed');
  // with an entry: clears it in ONE step
  S.setTrackAudioChain(t, chainA);
  const counts = countEvents('change');
  assert.equal(S.setTrackAudioChain(t, []), true);
  assert.equal(counts.change, 1);
  assert.equal(S.getTrackAudioChain(t), null);
  assert.equal(Object.keys(state.project.audioChains).length, 0);
  assert.equal(S.undo(), true, 'the clear was ONE step');
  assert.ok(S.getTrackAudioChain(t), 'undo restores the chain');
});

test('S40-A: getTrackAudioChain is read-only (never seeds, isolates the store)', () => {
  const p = seed();
  const t = p.tracks[0].id;
  S.setTrackAudioChain(t, chainA);
  const got = S.getTrackAudioChain(t);
  got[0].params.gain = 99; // mutate the returned copy
  assert.equal(S.getTrackAudioChain(t)[0].params.gain, 1.5, 'the store is unaffected');
  // legacy project: absent map -> null, and a READ never seeds the key
  S.deserialize(JSON.stringify({
    format: 'novacut-project', version: 1,
    project: { tracks: [{ id: 'legacy', kind: 'audio', name: 'VO', role: 'voice', clips: [] }], media: [], subtitles: [], subtitleStyle: {} }
  }));
  assert.equal('audioChains' in state.project, false, 'legacy: absent stays absent');
  assert.equal(S.getTrackAudioChain('legacy'), null);
  assert.equal('audioChains' in state.project, false, 'a read never seeds');
  assert.equal(S.clearTrackAudioChain('legacy'), false);
  assert.equal('audioChains' in state.project, false, 'a failed clear never seeds');
  // the first real WRITE seeds the map
  assert.equal(S.setTrackAudioChain('legacy', chainB), true);
  assert.ok(state.project.audioChains.legacy, 'seeded on first write');
  assert.equal(S.getTrackAudioChain('legacy').length, 2);
});

test('S40-A: clearTrackAudioChain removes the entry in ONE history step', () => {
  const p = seed();
  const t = p.tracks[0].id;
  S.setTrackAudioChain(t, chainA); // step 1
  const counts = countEvents('change');
  assert.equal(S.clearTrackAudioChain(t), true); // step 2
  assert.equal(counts.change, 1);
  assert.equal(S.getTrackAudioChain(t), null);
  assert.equal(S.clearTrackAudioChain(t), false, 'absent -> false');
  assert.equal(S.undo(), true, 'undo #1 reverts the clear');
  assert.ok(S.getTrackAudioChain(t), 'the entry is back');
  assert.equal(S.undo(), true, 'undo #2 reverts the write');
  assert.deepEqual(state.project.audioChains, {});
  assert.equal(S.undo(), false, 'and the stack is empty');
});

test('S40-A: removeTrack prunes the track audio chain (no seeding side effects)', () => {
  const p = seed();
  const t = S.addTrack('audio');
  S.setTrackAudioChain(t.id, chainA);
  assert.ok(S.getTrackAudioChain(t.id));
  assert.equal(S.removeTrack(t.id), true);
  assert.equal(S.getTrackAudioChain(t.id), null, 'the chain did not outlive its track');
  // a project that never touched chains stays key-absent through removeTrack
  S.deserialize(JSON.stringify({
    format: 'novacut-project', version: 1,
    project: { tracks: [{ id: 'legacy', kind: 'audio', name: 'VO', role: 'voice', clips: [] }], media: [], subtitles: [], subtitleStyle: {} }
  }));
  const legacyTrack = state.project.tracks[0];
  assert.equal(S.removeTrack(legacyTrack.id), true);
  assert.equal('audioChains' in state.project, false, 'removeTrack never seeds audioChains');
});

test('S40-A: chains on video tracks are accepted (embedded-audio treatment, S40-B note)', () => {
  const p = seed(); // tracks[0] is the video track
  const t = p.tracks[0].id;
  assert.equal(p.tracks[0].kind, 'video');
  assert.equal(S.setTrackAudioChain(t, chainA), true, 'video tracks accept chains');
  assert.ok(S.getTrackAudioChain(t));
});

// =====================================================================
// 7. validate.js - project.audioChains normalization + byte stability
// =====================================================================

function normProject(extra) {
  const proj = {
    name: 'test', width: 1920, height: 1080, fps: 30,
    tracks: [track('t1', 'video', []), track('t2', 'audio', [], { role: 'voice' })],
    media: [media('m1', 'clip1.mp4', 'video', 10)],
    subtitles: [], subtitleStyle: { on: true },
    ...extra
  };
  return V.normalizeProject(JSON.parse(JSON.stringify(proj)));
}

test('S40-A: absent audioChains stays absent (legacy byte-stability)', () => {
  const p = normProject({});
  assert.equal('audioChains' in p, false, 'the key is never seeded by the load path');
  const json = JSON.stringify(p);
  const p2 = V.normalizeProject(JSON.parse(json));
  assert.equal(JSON.stringify(p2), json, 'byte-stable round-trip');
  assert.equal('audioChains' in p2, false);
});

test('S40-A: explicit null drops the key; non-objects are dropped with a warning', () => {
  for (const junk of [null, undefined, 42, 'chains', [], true]) {
    const p = normProject({ audioChains: junk });
    assert.equal('audioChains' in p, false, `${JSON.stringify(junk)} must drop the key`);
  }
  const p = normProject({ audioChains: 42 });
  assert.ok(p.warnings.some(w => /audioChains is not an object/.test(w)), 'warns on the non-object');
});

test('S40-A: a present map is repaired through normalizeChain with prefixed warnings', () => {
  const p = normProject({
    audioChains: {
      t2: [{ id: 'compressor', params: { thresholdDb: -1e308, ratio: 999 } }],
      t1: [{ id: 'volume', params: { gain: 'abc' } }, { id: 'volume' }] // dup + junk
    }
  });
  // junk repaired: compressor clamped, volume deduped to first (gain 1)
  assert.equal(p.audioChains.t2[0].params.thresholdDb, -60);
  assert.equal(p.audioChains.t2[0].params.ratio, 20);
  assert.equal(p.audioChains.t1.length, 1);
  assert.equal(p.audioChains.t1[0].params.gain, 1);
  // warnings are prefixed with the track context (the multicam precedent)
  assert.ok(p.warnings.some(w => /Audio chain for track "t2"/.test(w)), JSON.stringify(p.warnings));
  assert.ok(p.warnings.some(w => /Duplicate "volume"/.test(w)));
  // canonical ascending trackId order (the comments.sort precedent)
  assert.deepEqual(Object.keys(p.audioChains), ['t1', 't2']);
  // idempotent + byte-stable second pass, no re-warning
  const json = JSON.stringify(p);
  const p2 = V.normalizeProject(JSON.parse(json));
  assert.equal(JSON.stringify(p2), json);
  assert.ok(!p2.warnings.some(w => /audio chain|Audio chain/i.test(w)), 'the repair does not re-warn');
});

test('S40-A: dangling track ids and non-array chains are dropped with warnings', () => {
  const p = normProject({
    audioChains: {
      'ghost-track': chainA,
      t1: 'not-an-array',
      t2: [{ id: 'bogus-stage' }] // normalizes to zero stages -> dropped silently
    }
  });
  assert.deepEqual(Object.keys(p.audioChains), [], 'everything unusable -> empty map kept');
  assert.ok(p.warnings.some(w => /ghost-track.*track does not exist/.test(w)), JSON.stringify(p.warnings));
  assert.ok(p.warnings.some(w => /Audio chain for track "t1" is not an array/.test(w)));
});

test('S40-A: entries over the cap are trimmed with a warning (first-N on insertion order)', () => {
  const chains = { t1: chainA }; // valid entry FIRST (insertion order)
  for (let i = 0; i < 70; i++) chains['ghost' + i] = chainA; // 71 entries > LIMITS.audioChains
  assert.equal(V.LIMITS.audioChains, 64);
  const p = normProject({ audioChains: chains });
  assert.ok(p.warnings.some(w => /Too many audio chains \(71\); kept the first 64/.test(w)), JSON.stringify(p.warnings));
  assert.deepEqual(Object.keys(p.audioChains), ['t1'], 'only the valid first entry survives');
});

test('S40-A: store-written chains survive a load/save round-trip byte-identically', () => {
  seed();
  const t = state.project.tracks[0].id;
  S.setTrackAudioChain(t, A.presetChain('broadcast'));
  const t2 = S.addTrack('audio').id;
  S.setTrackAudioChain(t2, 'asmr');
  const json1 = S.serialize();
  S.deserialize(json1); // the load path canonicalizes (ascending trackId order)
  const json2 = S.serialize();
  S.deserialize(json2);
  assert.equal(S.serialize(), json2, 'the round-trip is byte-stable from the first normalized load');
  assert.deepEqual(S.getTrackAudioChain(t), A.presetChain('broadcast'));
  assert.deepEqual(S.getTrackAudioChain(t2), A.presetChain('asmr'));
});

// =====================================================================
// 8. Sprint 40B (task-79): the pure GUI session helpers appended to
// audiochain.js in S40-B (acbEffectiveChain / acbParamStep / acbDirtyJson -
// the bypass-SKIP semantics documented in the module header) + the
// exporter.js audio-path splice they feed. Hermetic: the same no-ffmpeg
// contract as the rest of this file (the graph strings are parsed, never
// rendered). The fixture imports ride a dynamic import so this block stays
// a pure append.
// =====================================================================

const { clip, project, settings } = await import('./helpers.mjs');

// A graph builder mirroring exporter.test.mjs's (local copy - append-only).
function acbGraph(p) {
  const r = E.buildExportArgs(p, settings(), 'out.mp4', { warnings: [] });
  return { ...r, graph: r.filterScript || (r.args[r.args.indexOf('-filter_complex') + 1] || '') };
}
// A filter output label may feed at most one downstream filter (the S5 ducking
// lesson - local copy of exporter.test.mjs's guard).
function acbNoDoubleConsumed(graphScript) {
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

// ---- 8a. acbEffectiveChain: the bypass-SKIP editor view ----

test('S40-B: acbEffectiveChain drops bypassed stages and junk, keeps order', () => {
  const stages = [
    { id: 'eq', params: { bassGainDb: -2 }, bypass: true },      // bypassed: skipped
    { id: 'compressor', params: { thresholdDb: -18 } },           // no bypass key == active
    { id: 'volume', params: { gain: 1.25 }, bypass: false },
    { id: 'bogus-stage' },                                         // unknown id: never rides
    null,                                                           // junk
    { id: 'loudnorm', params: 'junk', bypass: true }                // bypassed + junk params
  ];
  const eff = A.acbEffectiveChain(stages);
  assert.deepEqual(eff.map(s => s.id), ['compressor', 'volume'], 'bypass + junk dropped, chain order kept');
  assert.deepEqual(eff[0].params, { thresholdDb: -18 });
  // the editor's objects never alias the returned chain
  eff[1].params.gain = 99;
  assert.equal(stages[2].params.gain, 1.25, 'the editor state is untouched');
  assert.deepEqual(A.acbEffectiveChain(null), []);
  assert.deepEqual(A.acbEffectiveChain('junk'), []);
  assert.deepEqual(A.acbEffectiveChain([]), []);
});

test('S40-B: the effective chain is exactly what chainToFilters emits (SKIP mapping)', () => {
  const stages = [
    { id: 'eq', params: { trebleGainDb: 2.5 } },
    { id: 'compressor', params: { thresholdDb: -18 }, bypass: true }, // skipped
    { id: 'volume', params: { gain: 1.25 } }
  ];
  const viaEditor = A.chainToFilters(A.acbEffectiveChain(stages));
  assert.equal(viaEditor, A.chainToFilters([stages[0], stages[2]]),
    'the bypassed stage is SKIPPED, not passed through');
  assert.ok(viaEditor.includes('treble=g=2.5'), 'the active stages ride');
  assert.ok(viaEditor.includes('volume=1.25'));
  assert.ok(!viaEditor.includes('acompressor'), 'the bypassed stage emits nothing');
});

// ---- 8b. acbParamStep: the schema-derived slider steps ----

test('S40-B: acbParamStep derives the documented step rules', () => {
  const P = A.CHAIN_STAGES;
  assert.equal(A.acbParamStep(P.gate.params.attackMs), 0.1, 'fractional bound');
  assert.equal(A.acbParamStep(P.loudnorm.params.truePeakDb), 0.1, 'fractional default');
  assert.equal(A.acbParamStep(P.volume.params.gain), 0.05, 'integer span <= 4');
  assert.equal(A.acbParamStep(P.eq.params.bassGainDb), 0.5, 'integer span <= 60');
  assert.equal(A.acbParamStep(P.gate.params.thresholdDb), 0.5);
  assert.equal(A.acbParamStep(P.compressor.params.ratio), 0.5);
  assert.equal(A.acbParamStep(P.loudnorm.params.targetLufs), 0.5);
  assert.equal(A.acbParamStep(P.gate.params.releaseMs), 1, 'wide span');
  assert.equal(A.acbParamStep(P.eq.params.bassFreqHz), 1);
  assert.equal(A.acbParamStep(P.eq.params.trebleFreqHz), 1);
  assert.equal(A.acbParamStep(P.noiseRemove.params.trackNoise), undefined, 'boolean');
  assert.equal(A.acbParamStep(P.gate.params.detection), undefined, 'enum');
  assert.equal(A.acbParamStep(null), undefined);
});

test('S40-B: every CHAIN_PRESETS numeric value is on the acbParamStep grid', () => {
  // the preset values must stay representable by the generated controls -
  // the editor can never load a value its own sliders cannot show
  for (const [presetId, chain] of Object.entries(A.CHAIN_PRESETS)) {
    for (const stage of chain) {
      const schema = A.CHAIN_STAGES[stage.id];
      assert.ok(schema, `${presetId}/${stage.id}: known stage`);
      for (const [key, value] of Object.entries(stage.params || {})) {
        const spec = schema.params[key];
        if (!spec || spec.type !== 'number' || typeof value !== 'number') continue;
        const step = A.acbParamStep(spec);
        assert.ok(value >= spec.min && value <= spec.max, `${presetId}/${stage.id}/${key} in range`);
        const steps = (value - spec.min) / step;
        assert.ok(Math.abs(steps - Math.round(steps)) < 1e-9,
          `${presetId}/${stage.id}/${key}=${value} is on the ${step} step grid from ${spec.min}`);
      }
    }
  }
});

// ---- 8c. acbDirtyJson: the canonical unsaved-changes comparison ----

test('S40-B: acbDirtyJson is canonical and store-parity', () => {
  const a = [{ id: 'volume', params: { gain: 1.5 } }];
  // junk key order + a numeric string + a stage-level junk key: the same
  // logical chain the store would write
  const b = [{ params: { gain: '1.5' }, id: 'volume', junk: true }];
  assert.equal(A.acbDirtyJson(a), A.acbDirtyJson(b), 'canonical across junk/key order');
  assert.equal(A.acbDirtyJson(a), JSON.stringify(A.normalizeChain(a).chain),
    'the store no-op comparison sees the same JSON');
  // bypassed stages drop out of the comparison (SKIP semantics)
  assert.equal(A.acbDirtyJson([{ id: 'volume', params: { gain: 1.5 }, bypass: true }]), '[]');
  assert.equal(A.acbDirtyJson(null), '[]', 'no chain == the empty canonical chain');
  assert.equal(A.acbDirtyJson(A.acbEffectiveChain(a)), A.acbDirtyJson(a), 'effective == editor when nothing is bypassed');
});

// ---- 8d. the exporter splice (exporter.js audio path, S40-B) ----

function acbAudioKit(extra = {}) {
  return project(
    [
      track('mus', 'audio', [clip('mu', 'm3', 0, 3)]),
      track('voi', 'audio', [clip('v', 'm3', 0, 2)], { role: 'voice' })
    ],
    [media('m3', 'music.mp3', 'audio', 10)],
    extra
  );
}

test('S40-B: exporter splice - a chained track rides the graph, consumed once', () => {
  const chain = A.presetChain('podcastVoice');
  const g = acbGraph(acbAudioKit({ audioChains: { voi: chain } })).graph;
  // the voi track assembles to aendvoi (clip 0..2 under a 3s timeline), then
  // the chain splices onto it - the exact engine string, label per the nr convention
  assert.ok(g.includes(`[aendvoi]${A.chainToFilters(chain)}[ach1]`),
    'the chain splices after track assembly with the ach label');
  acbNoDoubleConsumed(g);
});

test('S40-B: exporter splice order - denoise first, chain second, ducking hears the processed voice', () => {
  // voice chain + ducking: the sidechain must hear the PROCESSED voice
  const p = project(
    [
      track('vt', 'video', [clip('a', 'm1', 0, 3)]),
      track('voi', 'audio', [clip('v', 'm3', 0.5, 2)], { role: 'voice' })
    ],
    [media('m1', 'clip1.mp4', 'video', 10), media('m3', 'music.mp3', 'audio', 10)],
    { audioChains: { voi: A.presetChain('broadcast') }, mix: { ducking: true, loudnorm: false } }
  );
  const g = acbGraph(p).graph;
  const iAch = g.indexOf('[ach');
  const iSc = g.indexOf('sidechaincompress');
  assert.ok(iAch >= 0, 'the chain spliced');
  assert.ok(iSc > iAch, 'the ducking sidechain runs AFTER the per-track chain');
  acbNoDoubleConsumed(g);
  // S5 noiseRemove + a chain on the SAME track: afftdn first, the chain on
  // the denoised label (the documented order vs the per-track denoiser)
  const p2 = project(
    [track('voi', 'audio', [clip('v', 'm3', 0, 2)], { role: 'voice' })],
    [media('m3', 'music.mp3', 'audio', 10)],
    { audioChains: { voi: [{ id: 'eq' }] }, mix: { noiseRemove: true, ducking: false, loudnorm: false } }
  );
  const g2 = acbGraph(p2).graph;
  const iNr = g2.indexOf('afftdn=');
  assert.ok(iNr >= 0, 'the S5 denoiser ran');
  assert.ok(g2.includes('[nr0]bass='), 'the chain input is the denoised label');
  assert.ok(g2.indexOf('[nr0]bass=') > iNr, 'denoise first, chain second');
  acbNoDoubleConsumed(g2);
});

test('S40-B: exporter splice - legacy projects stay byte-identical; unusable entries emit nothing', () => {
  const a = E.buildExportArgs(acbAudioKit(), settings(), 'out.mp4', { warnings: [] });
  const b = E.buildExportArgs(acbAudioKit({ audioChains: {} }), settings(), 'out.mp4', { warnings: [] });
  assert.deepEqual(a.args, b.args, 'an empty map changes nothing');
  assert.equal(a.filterScript, b.filterScript);
  assert.ok(!/\bach\d/.test(a.filterScript), 'the legacy graph carries no chain label');
  // an unknown track id + an all-junk chain: silence, byte-identical
  const c = E.buildExportArgs(
    acbAudioKit({ audioChains: { ghost: [{ id: 'volume' }], mus: [{ id: 'bogus' }] } }),
    settings(), 'out.mp4', { warnings: [] });
  assert.equal(c.filterScript, a.filterScript, 'unusable entries emit nothing');
});

test('S40-B: exporter splice - junk chains repair silently; video tracks ride too', () => {
  // hand-edited junk: duplicate + unknown stage + a string param - the write
  // path's repair contract applies (first-wins dedupe, schema default), so
  // nothing invalid can reach the graph
  const p = project(
    [track('mus', 'audio', [clip('mu', 'm3', 0, 3)])],
    [media('m3', 'music.mp3', 'audio', 10)],
    { audioChains: { mus: [{ id: 'volume', params: { gain: 'abc' } }, { id: 'volume' }, { id: 'bogus' }] } }
  );
  const r = E.buildExportArgs(p, settings(), 'out.mp4', { warnings: [] });
  assert.ok(r.filterScript.includes('[ac0]volume=1[ach0]'),
    'repaired to the schema default, deduped first-wins');
  assert.ok(!r.filterScript.includes('bogus'));
  // a video track's embedded audio chains exactly like an audio track
  // (the store.js contract the splice honours)
  const p2 = project(
    [track('vt', 'video', [clip('a', 'm1', 0, 3)])],
    [media('m1', 'clip1.mp4', 'video', 10)],
    { audioChains: { vt: [{ id: 'volume', params: { gain: 0.5 } }] } }
  );
  const r2 = E.buildExportArgs(p2, settings(), 'out.mp4', { warnings: [] });
  assert.ok(r2.filterScript.includes('volume=0.5'), 'the video track chain rides its embedded audio');
});