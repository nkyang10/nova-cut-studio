// tests/audiocleanup.test.mjs - Sprint 66A (task-109): the Guided
// Audio-Cleanup engine contract. Hermetic: NO ffmpeg dependency (the filter
// strings are the S63 empirically-verified shapes composed through
// audiorepair composeRepairChains - the suite pins the COMPOSITION, not the
// filter knowledge; see renderer/js/audiorepair.js header for the probe log
// and renderer/js/audiocleanup.js header for the rule/threshold docs).
// Covers: rules registry + frozen thresholds, per-condition suggestion rules
// (thresholds + linear severity ramps + reasons), cleanup plan shape +
// canonical order + composition parity, the astats floor derivation (raw
// text "Noise floor dB" + parseAstats rmsTrough surrogate + precedence),
// opts rules subsets, junk tolerance + documented fallbacks, determinism,
// frozen-input purity, and the one-undo-step contract (the plan is data).
import test from 'node:test';
import assert from 'node:assert/strict';
import { core } from './helpers.mjs';

const A = await core('audiocleanup');
const R = await core('audiorepair');
const M = await core('metering');

// A reduced verbatim excerpt of the real astats capture used by the metering
// suite (the "Noise floor dB" line the cleanup engine reads from raw text;
// the Overall block trails the channel blocks - the last-wins precedent).
const ASTATS_TEXT = [
  '[Parsed_astats_0 @ 00000245b73cadc0] Channel: 1',
  '[Parsed_astats_0 @ 00000245b73cadc0] Noise floor dB: -18.123464',
  '[Parsed_astats_0 @ 00000245b73cadc0] RMS trough dB: -23.138786',
  '[Parsed_astats_0 @ 00000245b73cadc0] Overall',
  '[Parsed_astats_0 @ 00000245b73cadc0] RMS trough dB: -23.138786'
].join('\n');

// Every condition bad at once -> all four rules fire.
const ALL_MEAS = { noiseFloorDb: -42, hum: { freq: 60 }, sibilanceDb: -28, clickCount: 12 };
// The composed plan filter for ALL_MEAS, hand-computed from the documented
// ramps: deClick intensity 0.696 -> t=3; deHum 60 Hz three notches;
// denoise nf=-42, reduction 12+round(12*8/30)=15; deEss maxReductionDb
// 6+round(18*7/15)=14 -> m=1-14/48=0.708333.
const ALL_PLAN_FILTER = 'adeclick=w=55:o=75:a=2:t=3:b=2:m=add,'
  + 'equalizer=g=-40:f=60:width_type=q:w=30,equalizer=g=-40:f=120:width_type=q:w=30,equalizer=g=-40:f=180:width_type=q:w=30,'
  + 'afftdn=nf=-42:nr=15:tn=true:nt=white,'
  + 'deesser=i=0.7:m=0.708333:f=0.5:s=1';

// =====================================================================
// 1. Rules registry + frozen thresholds
// =====================================================================

test('S66-A: CLEANUP_RULES is 1:1 onto the four S63 repair presets', () => {
  assert.deepEqual([...A.CLEANUP_RULE_IDS], ['noiseFloor', 'hum', 'sibilance', 'impulses']);
  assert.ok(Object.isFrozen(A.CLEANUP_RULE_IDS));
  assert.ok(Object.isFrozen(A.CLEANUP_RULES));
  assert.ok(Object.isFrozen(A.CLEANUP_THRESHOLDS));
  for (const id of A.CLEANUP_RULE_IDS) {
    const rule = A.CLEANUP_RULES[id];
    assert.equal(rule.id, id);
    assert.ok(Object.hasOwn(R.REPAIR_PRESETS, rule.presetId), `${id}: maps onto a known S63 preset`);
    assert.ok(typeof rule.input === 'string' && rule.input.length > 2, `${id}: names its input field`);
    assert.ok(typeof rule.doc === 'string' && rule.doc.length > 20, `${id}: documented`);
  }
  // the coverage is exactly the S63 preset set (no preset left without a rule)
  assert.deepEqual(
    Object.values(A.CLEANUP_RULES).map((r) => r.presetId).sort(),
    [...R.REPAIR_PRESET_IDS].sort()
  );
});

test('S66-A: the documented thresholds + ramps are frozen constants', () => {
  assert.equal(A.CLEANUP_THRESHOLDS.noiseFloorDb, -50);
  assert.equal(A.CLEANUP_THRESHOLDS.sibilanceDb, -35);
  assert.equal(A.CLEANUP_THRESHOLDS.clickMinCount, 1);
  assert.deepEqual([...A.CLEANUP_THRESHOLDS.humFrequencies], [50, 60]);
  assert.equal(A.CLEANUP_THRESHOLDS.noiseFloorTopDb, -20);
  assert.equal(A.CLEANUP_THRESHOLDS.sibilanceTopDb, -20);
  assert.deepEqual({ ...A.CLEANUP_THRESHOLDS.denoiseReductionDb }, { min: 12, max: 24 });
  assert.deepEqual({ ...A.CLEANUP_THRESHOLDS.deEssReductionDb }, { min: 6, max: 24 });
  assert.deepEqual({ ...A.CLEANUP_THRESHOLDS.deClickIntensity }, { base: 0.6, fullAtCount: 50 });
  assert.throws(() => { A.CLEANUP_THRESHOLDS.noiseFloorDb = 0; }, TypeError);
});

// =====================================================================
// 2. Suggestion rules per measured condition
//    (thresholds are STRICTLY-above for the dB fields; ramps are the
//    documented linear maps - see the module header)
// =====================================================================

test('S66-A: clean measurements suggest nothing (no warnings)', () => {
  const clean = { noiseFloorDb: -60, hum: false, sibilanceDb: -40, clickCount: 0 };
  const s = A.suggestRepairs(clean);
  assert.deepEqual(s.suggestions, []);
  assert.deepEqual(s.warnings, []);
  // a valid EMPTY object = nothing measured / nothing wrong: empty plan, no warning
  const empty = A.buildCleanupPlan({});
  assert.deepEqual(empty.presets, []);
  assert.equal(empty.filter, '');
  assert.deepEqual(empty.warnings, []);
});

test('S66-A: noise-floor rule - fires strictly above -50 dBFS, reduction ramps 12..24', () => {
  // boundary: AT the threshold is the clean reference -> no suggestion
  assert.deepEqual(A.suggestRepairs({ noiseFloorDb: -50 }).suggestions, []);
  // just above -> fires at the ramp floor (12 dB = S5 parity)
  const near = A.suggestRepairs({ noiseFloorDb: -49.9 }).suggestions;
  assert.equal(near.length, 1);
  assert.equal(near[0].presetId, 'denoise');
  assert.equal(near[0].params.reductionDb, 12);
  // documented ramp points: -35 -> 18, -20 -> 24, above -20 -> 24 (clamped)
  assert.equal(A.suggestRepairs({ noiseFloorDb: -35 }).suggestions[0].params.reductionDb, 18);
  assert.equal(A.suggestRepairs({ noiseFloorDb: -20 }).suggestions[0].params.reductionDb, 24);
  assert.equal(A.suggestRepairs({ noiseFloorDb: -10 }).suggestions[0].params.reductionDb, 24);
  // nf param clamps into the afftdn band (-80..-20); -42 -> nf=-42
  assert.equal(A.suggestRepairs({ noiseFloorDb: -42 }).suggestions[0].params.noiseFloorDb, -42);
  assert.equal(A.suggestRepairs({ noiseFloorDb: -10 }).suggestions[0].params.noiseFloorDb, -20);
  // the denoise params are the FULL normalized S63 set (parity defaults ride)
  const p = A.suggestRepairs({ noiseFloorDb: -42 }).suggestions[0].params;
  assert.deepEqual(Object.keys(p), Object.keys(R.REPAIR_PRESETS.denoise.params));
  assert.equal(p.trackNoise, true);
  assert.equal(p.noiseType, 'white');
});

test('S66-A: hum rule - detection maps onto deHum{freq}; junk falls back to 50 Hz warned', () => {
  assert.equal(A.suggestRepairs({ hum: { freq: 60 } }).suggestions[0].params.freq, 60);
  assert.equal(A.suggestRepairs({ hum: { freq: '50' } }).suggestions[0].params.freq, 50);
  assert.equal(A.suggestRepairs({ hum: 60 }).suggestions[0].params.freq, 60);
  // true / missing freq / junk freq -> the 50 Hz default + a warning
  for (const hum of [true, {}, { freq: 55 }, { freq: 'loud' }, 55]) {
    const s = A.suggestRepairs({ hum });
    assert.equal(s.suggestions.length, 1, `hum ${JSON.stringify(hum)} still detected`);
    assert.equal(s.suggestions[0].params.freq, 50);
    assert.ok(s.warnings.length >= 1, `hum ${JSON.stringify(hum)} warned`);
  }
  // extra measurement context on the hum object is ignored silently
  const ctx = A.suggestRepairs({ hum: { freq: 60, levelDb: -25 } });
  assert.deepEqual(ctx.warnings, []);
  assert.equal(ctx.suggestions[0].params.freq, 60);
  // false / absent -> nothing
  assert.deepEqual(A.suggestRepairs({ hum: false }).suggestions, []);
  assert.deepEqual(A.suggestRepairs({}).suggestions, []);
  // the deHum params are the FULL normalized set at the probe-verified defaults
  const p = A.suggestRepairs({ hum: { freq: 60 } }).suggestions[0].params;
  assert.deepEqual(Object.keys(p), Object.keys(R.REPAIR_PRESETS.deHum.params));
  assert.equal(p.depthDb, -40);
  assert.equal(p.q, 30);
  assert.equal(p.harmonics, true);
});

test('S66-A: sibilance rule - fires strictly above -35 dBFS, max reduction ramps 6..24', () => {
  assert.deepEqual(A.suggestRepairs({ sibilanceDb: -35 }).suggestions, []);
  const near = A.suggestRepairs({ sibilanceDb: -34.9 }).suggestions;
  assert.equal(near.length, 1);
  assert.equal(near[0].presetId, 'deEss');
  assert.equal(near[0].params.maxReductionDb, 6);
  // documented ramp points: -27.5 -> 15, -20 -> 24, above -> 24 (clamped)
  assert.equal(A.suggestRepairs({ sibilanceDb: -27.5 }).suggestions[0].params.maxReductionDb, 15);
  assert.equal(A.suggestRepairs({ sibilanceDb: -20 }).suggestions[0].params.maxReductionDb, 24);
  assert.equal(A.suggestRepairs({ sibilanceDb: 0 }).suggestions[0].params.maxReductionDb, 24);
  // intensity stays at the 0.7 default ON PURPOSE (pow(i,5) saturation)
  assert.equal(A.suggestRepairs({ sibilanceDb: -28 }).suggestions[0].params.intensity, 0.7);
});

test('S66-A: impulse rule - fires at >= 1 click, intensity ramps 0.6..1.0 with the count', () => {
  assert.deepEqual(A.suggestRepairs({ clickCount: 0 }).suggestions, []);
  assert.equal(A.suggestRepairs({ clickCount: 1 }).suggestions[0].params.intensity, 0.608);
  assert.equal(A.suggestRepairs({ clickCount: 12 }).suggestions[0].params.intensity, 0.696);
  assert.equal(A.suggestRepairs({ clickCount: 50 }).suggestions[0].params.intensity, 1);
  assert.equal(A.suggestRepairs({ clickCount: 100 }).suggestions[0].params.intensity, 1);
  // fractional counts round; the measured value is the rounded count
  const rc = A.suggestRepairs({ clickCount: 2.6 });
  assert.deepEqual(rc.suggestions[0].measured, { clickCount: 3 });
  // numeric strings canonicalize (house precedent)
  assert.equal(A.suggestRepairs({ clickCount: '12' }).suggestions[0].params.intensity, 0.696);
  assert.equal(A.suggestRepairs({ noiseFloorDb: '-42' }).suggestions[0].params.noiseFloorDb, -42);
});

test('S66-A: every suggestion carries ruleId, presetId, full params, reason + measured', () => {
  const s = A.suggestRepairs(ALL_MEAS);
  assert.deepEqual(s.warnings, []);
  assert.deepEqual(s.suggestions.map((x) => x.presetId), ['deClick', 'deHum', 'denoise', 'deEss']);
  const byPreset = Object.fromEntries(s.suggestions.map((x) => [x.presetId, x]));
  // the REASON quotes the measured value (the "why suggested" contract)
  assert.ok(byPreset.denoise.reason.includes('-42'), 'denoise reason quotes the floor');
  assert.ok(byPreset.deHum.reason.includes('60 Hz'), 'deHum reason quotes the frequency');
  assert.ok(byPreset.deEss.reason.includes('-28'), 'deEss reason quotes the level');
  assert.ok(byPreset.deClick.reason.includes('12 impulsive'), 'deClick reason quotes the count');
  assert.ok(byPreset.denoise.reason.includes('-50'), 'denoise reason quotes the threshold');
  // measured carries the triggering reading
  assert.deepEqual(byPreset.denoise.measured, { noiseFloorDb: -42 });
  assert.deepEqual(byPreset.deHum.measured, { freq: 60 });
  assert.deepEqual(byPreset.deEss.measured, { sibilanceDb: -28 });
  assert.deepEqual(byPreset.deClick.measured, { clickCount: 12 });
  // round2 display in reasons (readable, still deterministic)
  const r = A.suggestRepairs({ noiseFloorDb: -42.456 }).suggestions[0].reason;
  assert.ok(r.includes('-42.46'), `reason rounds for display: ${r}`);
});

// =====================================================================
// 3. Cleanup plan shape + canonical order + composition parity
// =====================================================================

test('S66-A: buildCleanupPlan shape - {presets:[{presetId, params, reason}], filter, warnings}', () => {
  const plan = A.buildCleanupPlan(ALL_MEAS);
  assert.deepEqual(Object.keys(plan).sort(), ['filter', 'presets', 'warnings']);
  assert.deepEqual(plan.warnings, []);
  // canonical S63 order regardless of the measurement key order
  assert.deepEqual(plan.presets.map((p) => p.presetId), [...R.REPAIR_CANONICAL_ORDER]);
  for (const p of plan.presets) {
    assert.deepEqual(Object.keys(p), ['presetId', 'params', 'reason']);
    assert.ok(typeof p.reason === 'string' && p.reason.length > 10, `${p.presetId}: has a reason`);
    assert.deepEqual(Object.keys(p.params), Object.keys(R.REPAIR_PRESETS[p.presetId].params),
      `${p.presetId}: full normalized params (schema key order)`);
  }
  // the filter is EXACTLY the S63 composition for the keyed params
  assert.equal(plan.filter, ALL_PLAN_FILTER);
  assert.ok(!/\s/.test(plan.filter), 'no whitespace can reach the graph');
});

test('S66-A: single-condition plans emit the S63 verified filter shapes at the keyed params', () => {
  assert.equal(A.buildCleanupPlan({ noiseFloorDb: -42 }).filter, 'afftdn=nf=-42:nr=15:tn=true:nt=white');
  assert.equal(A.buildCleanupPlan({ hum: { freq: 60 } }).filter,
    'equalizer=g=-40:f=60:width_type=q:w=30,equalizer=g=-40:f=120:width_type=q:w=30,equalizer=g=-40:f=180:width_type=q:w=30');
  assert.equal(A.buildCleanupPlan({ sibilanceDb: -28 }).filter, 'deesser=i=0.7:m=0.708333:f=0.5:s=1');
  assert.equal(A.buildCleanupPlan({ clickCount: 12 }).filter, 'adeclick=w=55:o=75:a=2:t=3:b=2:m=add');
  // nothing fires -> the empty plan (documented fallback shape)
  const none = A.buildCleanupPlan({ noiseFloorDb: -60 });
  assert.deepEqual(none.presets, []);
  assert.equal(none.filter, '');
  assert.deepEqual(none.warnings, []);
});

test('S66-A: the plan filter equals composeRepairChains over the plan data (atomicity)', () => {
  const plan = A.buildCleanupPlan(ALL_MEAS);
  const ids = plan.presets.map((p) => p.presetId);
  const paramsById = {};
  for (const p of plan.presets) paramsById[p.presetId] = p.params;
  const composed = R.composeRepairChains(ids, paramsById);
  assert.equal(plan.filter, composed.filter, 'plan.filter IS the S63 composition of the plan presets');
  assert.deepEqual(composed.warnings, [], 'curated params compose warning-free');
});

// =====================================================================
// 4. astats floor derivation (raw text + parseAstats object + precedence)
// =====================================================================

test('S66-A: noise floor derives from raw astats text ("Noise floor dB", last-wins)', () => {
  // the real capture line is -18.123464 -> nf clamps to -20, ramp saturates at 24
  const plan = A.buildCleanupPlan({ astats: ASTATS_TEXT });
  assert.equal(plan.filter, 'afftdn=nf=-20:nr=24:tn=true:nt=white');
  assert.ok(plan.presets[0].reason.includes('-18.12'), 'reason quotes the raw floor');
  const sug = A.suggestRepairs({ astats: ASTATS_TEXT }).suggestions[0];
  assert.deepEqual(sug.measured, { noiseFloorDb: -18.123464 });
  // -inf (the digital-silence marker) is NOT a reading (metering dbNum precedent)
  assert.equal(A.buildCleanupPlan({ astats: 'Noise floor dB: -inf' }).filter, '');
  // a text with no floor line: absent -> silent null, no warning
  const silent = A.suggestRepairs({ astats: '[Parsed_astats_0 @ x] Peak level dB: -3' });
  assert.deepEqual(silent.suggestions, []);
  assert.deepEqual(silent.warnings, []);
});

test('S66-A: noise floor derives from a parseAstats result (rmsTrough surrogate)', () => {
  const parsed = M.parseAstats(ASTATS_TEXT);
  assert.equal(parsed.rmsTrough, -23.138786, 'sample sanity');
  // rmsTrough -23.138786 -> f=(50-23.138786)/30=0.8954 -> 12+round(10.74)=23
  const plan = A.buildCleanupPlan({ astats: parsed });
  assert.equal(plan.filter, 'afftdn=nf=-23.138786:nr=23:tn=true:nt=white');
  // below the threshold -> silent
  assert.equal(A.buildCleanupPlan({ astats: { rmsTrough: -60 } }).filter, '');
  // an explicit noiseFloorDb ALWAYS wins over the derivation
  assert.equal(A.buildCleanupPlan({ noiseFloorDb: -42, astats: ASTATS_TEXT }).filter,
    'afftdn=nf=-42:nr=15:tn=true:nt=white');
  // junk derivation sources degrade with warnings (house pattern)
  assert.ok(A.suggestRepairs({ astats: 42 }).warnings.some((w) => w.includes('not a string or object')));
  assert.ok(A.suggestRepairs({ astats: { rmsTrough: 'loud' } }).warnings.some((w) => w.includes('rmsTrough')));
  // junk on the EXPLICIT field warns + skips (no silent fallback to astats)
  const jk = A.suggestRepairs({ noiseFloorDb: 'loud', astats: ASTATS_TEXT });
  assert.deepEqual(jk.suggestions, []);
  assert.ok(jk.warnings.some((w) => w.includes('noise-floor rule is skipped')));
});

// =====================================================================
// 5. opts rules subsets
// =====================================================================

test('S66-A: opts.rules restricts the suggestion set (canonical order kept)', () => {
  const only = A.suggestRepairs(ALL_MEAS, { rules: ['hum', 'noiseFloor'] });
  assert.deepEqual(only.suggestions.map((x) => x.presetId), ['deHum', 'denoise']);
  assert.deepEqual(only.warnings, []);
  // an explicit empty array is a deliberate opt-out: empty plan, no warning
  const optOut = A.suggestRepairs(ALL_MEAS, { rules: [] });
  assert.deepEqual(optOut.suggestions, []);
  assert.deepEqual(optOut.warnings, []);
  assert.equal(A.buildCleanupPlan(ALL_MEAS, { rules: [] }).filter, '');
  // unknown / junk rule entries drop with warnings; the valid ones ride
  const s2 = A.suggestRepairs(ALL_MEAS, { rules: ['nope', '__proto__', 42, 'hum'] });
  assert.ok(s2.warnings.some((w) => w.includes('Unknown cleanup rule "nope"')));
  assert.ok(s2.warnings.length >= 3, `junk entries warned (${s2.warnings.length})`);
  assert.deepEqual(s2.suggestions.map((x) => x.presetId), ['deHum']);
  // junk opts shapes fall back to every rule WITH a warning
  const s3 = A.suggestRepairs({ hum: 60 }, { rules: 'all' });
  assert.ok(s3.warnings.some((w) => w.includes('not an array')));
  assert.equal(s3.suggestions.length, 1);
  const s4 = A.suggestRepairs({ hum: 60 }, 'loud');
  assert.ok(s4.warnings.some((w) => w.includes('not an object')));
  assert.equal(s4.suggestions.length, 1);
  // absent opts == every rule
  const s5 = A.suggestRepairs({ hum: 60 });
  assert.deepEqual(s5.warnings, []);
  assert.equal(s5.suggestions.length, 1);
});

// =====================================================================
// 6. Junk tolerance + documented fallbacks
// =====================================================================

test('S66-A: missing/junk measurements -> empty plan + warnings, never a throw', () => {
  for (const junk of [null, undefined, 'loud', 42, ['noiseFloorDb'], true, () => {}]) {
    const s = A.suggestRepairs(junk);
    assert.deepEqual(s.suggestions, [], `${JSON.stringify(String(junk))}: no suggestions`);
    assert.ok(s.warnings.length >= 1, `${JSON.stringify(String(junk))}: warned`);
    const p = A.buildCleanupPlan(junk);
    assert.deepEqual(p.presets, []);
    assert.equal(p.filter, '');
    assert.ok(p.warnings.length >= 1);
  }
});

test('S66-A: junk per field skips only that rule, with warnings', () => {
  const j = A.suggestRepairs({ noiseFloorDb: 'loud', sibilanceDb: NaN, clickCount: -5, hum: { freq: 55 } });
  // only the hum rule survives (junk freq -> the documented 50 Hz fallback)
  assert.deepEqual(j.suggestions.map((x) => x.presetId), ['deHum']);
  assert.equal(j.suggestions[0].params.freq, 50);
  assert.ok(j.warnings.length >= 4, `every junk field warned (${j.warnings.length})`);
  assert.ok(j.warnings.some((w) => w.includes('"noiseFloorDb"')));
  assert.ok(j.warnings.some((w) => w.includes('"sibilanceDb"')));
  assert.ok(j.warnings.some((w) => w.includes('"clickCount"')));
  // negative click count clamps to 0 -> no de-click suggestion
  assert.deepEqual(A.suggestRepairs({ clickCount: -5 }).suggestions, []);
  assert.ok(A.suggestRepairs({ clickCount: -5 }).warnings.length >= 1);
  // Infinity is junk too (the metering parsers null it, but the GUI can pass it)
  assert.ok(A.suggestRepairs({ sibilanceDb: Infinity }).warnings.length >= 1);
  assert.deepEqual(A.suggestRepairs({ sibilanceDb: Infinity }).suggestions, []);
  // a plan with SOME valid conditions still composes (partial junk, partial plan)
  const p = A.buildCleanupPlan({ noiseFloorDb: 'loud', hum: 50, clickCount: 4 });
  assert.deepEqual(p.presets.map((x) => x.presetId), ['deClick', 'deHum']);
  assert.ok(p.warnings.length >= 1);
});

// =====================================================================
// 7. Determinism + frozen-input purity + the one-undo-step contract
// =====================================================================

test('S66-A: suggestions + plans are deterministic and key-order independent', () => {
  const a1 = A.suggestRepairs(ALL_MEAS);
  const a2 = A.suggestRepairs(ALL_MEAS);
  assert.equal(JSON.stringify(a1), JSON.stringify(a2));
  const reordered = { clickCount: 12, sibilanceDb: -28, hum: { freq: 60 }, noiseFloorDb: -42 };
  assert.equal(JSON.stringify(A.suggestRepairs(reordered)), JSON.stringify(a1),
    'input key order cannot change the output');
  const p1 = A.buildCleanupPlan(ALL_MEAS);
  const p2 = A.buildCleanupPlan(reordered);
  assert.equal(p1.filter, p2.filter);
  assert.equal(JSON.stringify(p1.presets), JSON.stringify(p2.presets));
});

test('S66-A: frozen-input purity - inputs never mutated, outputs frozen', () => {
  const meas = { noiseFloorDb: -42, hum: { freq: 60 }, sibilanceDb: -28, clickCount: 12 };
  const freezeDeep = (o) => {
    for (const v of Object.values(o)) {
      if (v && typeof v === 'object') freezeDeep(v);
    }
    return Object.freeze(o);
  };
  freezeDeep(meas);
  const before = JSON.stringify(meas);
  const s = A.suggestRepairs(meas, { rules: ['hum', 'noiseFloor'] });
  const p = A.buildCleanupPlan(meas);
  assert.equal(JSON.stringify(meas), before, 'measurements untouched');
  // outputs are frozen all the way down
  assert.ok(Object.isFrozen(s) && Object.isFrozen(s.suggestions));
  assert.ok(Object.isFrozen(p) && Object.isFrozen(p.presets));
  for (const sug of s.suggestions) {
    assert.ok(Object.isFrozen(sug) && Object.isFrozen(sug.params) && Object.isFrozen(sug.measured));
  }
  for (const preset of p.presets) assert.ok(Object.isFrozen(preset) && Object.isFrozen(preset.params));
  assert.throws(() => { s.suggestions.push(1); }, TypeError);
  assert.throws(() => { p.presets[0].presetId = 'nope'; }, TypeError);
});

test('S66-A: the one-undo-step contract - the plan is pure data, one filter string', () => {
  const plan = A.buildCleanupPlan(ALL_MEAS);
  // JSON round-trip identical: the plan serializes into history as-is
  assert.deepEqual(JSON.parse(JSON.stringify(plan)), plan);
  // no functions/symbols anywhere: a plan entry can never carry behavior
  const walk = (v, path) => {
    const t = typeof v;
    assert.notEqual(t, 'function', `${path}: data-only`);
    assert.notEqual(t, 'symbol', `${path}: data-only`);
    if (v && typeof v === 'object') {
      for (const [k, val] of Object.entries(v)) walk(val, `${path}.${k}`);
    }
  };
  walk(plan, 'plan');
  // ONE atomic filtergraph string: applying the plan replaces the track's
  // cleanup filter with plan.filter in a single mutation (one pushHistory -
  // the GUI half of the contract, documented on the module header).
  assert.equal(typeof plan.filter, 'string');
  assert.equal(plan.filter, ALL_PLAN_FILTER);
  // the presets list and the filter can never disagree (same source data)
  const composed = R.composeRepairChains(plan.presets.map((p) => p.presetId),
    Object.fromEntries(plan.presets.map((p) => [p.presetId, p.params])));
  assert.equal(plan.filter, composed.filter);
});