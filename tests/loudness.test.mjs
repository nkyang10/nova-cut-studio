// tests/loudness.test.mjs - Sprint 61A (task-103): the Per-Platform Loudness
// Targets engine contract. Hermetic: NO ffmpeg dependency (the filter strings
// are pinned against the EMPIRICALLY VERIFIED FFmpeg 6.1.1-essentials option
// signatures + live render probes - see renderer/js/loudness.js header - and
// a separate manual probe run proves the emitted strings run; the suite
// itself never spawns a process). Covers: the target registry + targetFor
// resolution/repair, the single-pass loudnormArgs shape (incl. byte-parity
// with the audiochain.js loudnorm stage), measure args + parseLoudnessMeasure
// against sample ebur128/astats/loudnorm-json output captured from the
// bundled 6.1.1 build, the two-pass composition, masterToTarget, and the
// determinism / frozen-input purity / junk-tolerance house contract.
import test from 'node:test';
import assert from 'node:assert/strict';
import { core } from './helpers.mjs';

const L = await core('loudness');
// audiochain.js is plain ESM and import-safe headlessly (audiochain.test.mjs
// precedent) - the parity test pins the loudnormArgs byte shape against the
// S40-B stage emitter instead of re-typing its filter string.
const A = await core('audiochain');

// ---- sample outputs captured LIVE from the bundled FFmpeg 6.1.1-essentials ----
// (sine=frequency=440 probes; see the module header for the probe commands)

// ebur128=peak=true: frame-log lines (wrapped) + the Summary block.
const EBUR_SAMPLE = `[Parsed_ebur128_0 @ 000002fd0e7bd640] t: 0.099998    TARGET:-23 LUFS    M:  -6.5 S:-120.7     I:  -21.8 LUFS       LRA:
 0.0 LU  FTPK: -18.1 dBFS  TPK: -18.1 dBFS
[Parsed_ebur128_0 @ 000002fd0e7bd640] t: 2.99998    TARGET:-23 LUFS    M: -21.8 S: -21.8     I: -21.8 LUFS       LRA:
20.0 LU  FTPK: -18.1 dBFS  TPK: -18.1 dBFS
[Parsed_ebur128_0 @ 000002fd0e7bd640] Summary:
  Integrated loudness:
    I:         -21.8 LUFS
    Threshold: -31.8 LUFS
  Loudness range:
    LRA:        20.0 LU
    Threshold: -41.8 LUFS
    LRA low:   -41.8 LUFS
    LRA high:  -21.8 LUFS
  True peak:
    Peak:      -18.1 dBFS`;

// ebur128 WITHOUT peak mode: no True peak block (parser must yield null).
const EBUR_NO_PEAK_SAMPLE = `[Parsed_ebur128_0 @ 000001cfef97d100] Summary:

  Integrated loudness:
    I:         -21.8 LUFS
    Threshold: -31.8 LUFS

  Loudness range:
    LRA:         0.0 LU
    Threshold:   0.0 LUFS
    LRA low:     0.0 LUFS
    LRA high:    0.0 LUFS`;

// Frame-log-only text (no Summary): the last running I: value is the estimate.
const EBUR_FRAMELOG_ONLY = `[Parsed_ebur128_0 @ 000001cfef97d100] t: 0.5    TARGET:-23 LUFS    M: -20.0 S:-120.7     I: -19.5 LUFS       LRA:
 0.0 LU  FTPK: -3.1 dBFS  TPK: -3.1 dBFS
[Parsed_ebur128_0 @ 000001cfef97d100] t: 1.0    TARGET:-23 LUFS    M: -20.0 S: -19.8     I: -19.9 LUFS       LRA:
 0.0 LU  FTPK: -3.1 dBFS  TPK: -3.1 dBFS`;

// astats: per-channel sections (values deliberately distinct from Overall to
// prove the Overall-section preference), then the final Overall block.
const ASTATS_SAMPLE = `[Parsed_astats_0 @ 000002297c06da40] Channel: 1
[Parsed_astats_0 @ 000002297c06da40] Peak level dB: -18.063656
[Parsed_astats_0 @ 000002297c06da40] RMS level dB: -21.073759
[Parsed_astats_0 @ 000002297c06da40] Overall
[Parsed_astats_0 @ 000002297c06da40] Peak level dB: -6.023656
[Parsed_astats_0 @ 000002297c06da40] RMS level dB: -9.073759`;

// loudnorm print_format=json first-pass measurement (verbatim probe output).
const LOUDNORM_JSON_SAMPLE = `[Parsed_loudnorm_0 @ 0000011e0f91da00]
{
\t"input_i" : "-21.75",
\t"input_tp" : "-18.06",
\t"input_lra" : "0.00",
\t"input_thresh" : "-31.75",
\t"output_i" : "-14.05",
\t"output_tp" : "-10.31",
\t"output_lra" : "0.00",
\t"output_thresh" : "-24.05",
\t"normalization_type" : "linear",
\t"target_offset" : "0.05"
}`;

// =====================================================================
// 1. Registry + constants
// =====================================================================

test('S61-A: LOUDNESS_TARGETS covers the seven ids with the spec values', () => {
  for (const id of ['youtube', 'appleMusic', 'podcast', 'spotify', 'tiktok', 'broadcast', 'custom']) {
    assert.ok(Object.hasOwn(L.LOUDNESS_TARGETS, id), `${id} present`);
  }
  // The research N37 spec stances, pinned.
  assert.equal(L.LOUDNESS_TARGETS.youtube.lufs, -14);
  assert.equal(L.LOUDNESS_TARGETS.youtube.tp, -1);
  assert.equal(L.LOUDNESS_TARGETS.youtube.policy, 'attenuate-only');
  assert.equal(L.LOUDNESS_TARGETS.appleMusic.lufs, -16);
  assert.equal(L.LOUDNESS_TARGETS.podcast.lufs, -16);
  assert.equal(L.LOUDNESS_TARGETS.spotify.lufs, -14);
  assert.equal(L.LOUDNESS_TARGETS.tiktok.lufs, -14);
  assert.equal(L.LOUDNESS_TARGETS.broadcast.lufs, -23);
  assert.equal(L.LOUDNESS_TARGETS.broadcast.tp, -1);
  assert.equal(L.LOUDNESS_TARGETS.broadcast.standard, 'EBU R128');
  assert.equal(L.LOUDNESS_TARGETS.custom.lufs, -16);
  // Every entry is schema-complete and inside the product ranges.
  for (const [id, t] of Object.entries(L.LOUDNESS_TARGETS)) {
    assert.ok(Number.isFinite(t.lufs) && t.lufs >= -40 && t.lufs <= -5, `${id}: lufs in product range`);
    assert.ok(Number.isFinite(t.tp) && t.tp >= -9 && t.tp <= 0, `${id}: tp in product range`);
    assert.ok(Number.isFinite(t.lra) && t.lra >= 1 && t.lra <= 20, `${id}: lra in product range`);
    assert.ok(L.LOUDNESS_POLICIES.includes(t.policy), `${id}: policy is a known stance`);
    assert.ok(typeof t.label === 'string' && t.label.length > 2, `${id}: has a label`);
    assert.ok(t.standard === null || typeof t.standard === 'string', `${id}: standard is null or a string`);
  }
  assert.deepEqual([...L.LOUDNESS_TARGET_IDS].sort(), Object.keys(L.LOUDNESS_TARGETS).sort());
});

test('S61-A: registry + constants are frozen engine constants', () => {
  assert.ok(Object.isFrozen(L.LOUDNESS_TARGETS));
  assert.ok(Object.isFrozen(L.LOUDNESS_TARGET_IDS));
  assert.ok(Object.isFrozen(L.LOUDNESS_POLICIES));
  assert.ok(Object.isFrozen(L.DEFAULT_LOUDNESS_TARGET));
  assert.ok(Object.isFrozen(L.LOUDNESS_MEASURE));
  assert.ok(Object.isFrozen(L.LOUDNESS_MEASURE.args));
  for (const entry of Object.values(L.LOUDNESS_TARGETS)) assert.ok(Object.isFrozen(entry));
  assert.throws(() => { L.LOUDNESS_TARGETS.youtube = null; }, TypeError);
  assert.throws(() => { L.LOUDNESS_TARGETS.youtube.lufs = -99; }, TypeError);
  assert.deepEqual([...L.LOUDNESS_POLICIES], ['attenuate-only', 'normalize']);
});

// =====================================================================
// 2. targetFor - resolution + repair
// =====================================================================

test('S61-A: targetFor resolves every registry id to its exact values', () => {
  for (const id of L.LOUDNESS_TARGET_IDS) {
    const t = L.targetFor(id);
    const entry = L.LOUDNESS_TARGETS[id];
    assert.equal(t.platform, id);
    assert.equal(t.label, entry.label);
    assert.equal(t.lufs, entry.lufs);
    assert.equal(t.tp, entry.tp);
    assert.equal(t.lra, entry.lra);
    assert.equal(t.policy, entry.policy);
    assert.equal(t.standard, entry.standard);
    assert.equal(t.linear, true);
    // canonical key order (deterministic JSON)
    assert.deepEqual(Object.keys(t), ['platform', 'label', 'lufs', 'tp', 'lra', 'policy', 'standard', 'linear']);
  }
  // surrounding whitespace is trimmed
  assert.equal(L.targetFor('  youtube  ').platform, 'youtube');
});

test('S61-A: targetFor results are fresh - the frozen registry never aliases', () => {
  const t = L.targetFor('youtube');
  t.lufs = -99;
  t.policy = 'bogus';
  assert.equal(L.LOUDNESS_TARGETS.youtube.lufs, -14);
  assert.equal(L.LOUDNESS_TARGETS.youtube.policy, 'attenuate-only');
  assert.notEqual(L.targetFor('youtube'), L.targetFor('youtube')); // fresh objects
});

test('S61-A: targetFor unknown platform -> documented default + warning', () => {
  const warnings = [];
  const t = L.targetFor('vimeo-ultra', { warnings });
  assert.equal(t.platform, 'default');
  assert.equal(t.lufs, -14); // the -14/-1 social consensus default
  assert.equal(t.tp, -1);
  assert.equal(t.policy, 'attenuate-only');
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /Unknown loudness target "vimeo-ultra"/);
  // 'YouTube' (wrong case) is NOT a canonical id -> default, not a hit
  const w2 = [];
  assert.equal(L.targetFor('YouTube', { warnings: w2 }).platform, 'default');
  assert.equal(w2.length, 1);
  // without a warnings array the repair is silent but never throws
  assert.doesNotThrow(() => L.targetFor('vimeo-ultra'));
});

test('S61-A: targetFor junk input -> documented default, never throws', () => {
  for (const junk of [null, undefined, 42, true, [], ['youtube'], () => {}, 'sym']) {
    const warnings = [];
    const t = L.targetFor(junk, { warnings });
    assert.equal(t.platform, 'default', `${String(junk)}: default target`);
    assert.equal(t.lufs, -14);
    assert.equal(warnings.length, 1);
  }
  // '__proto__' as an id is refused (FORBIDDEN guard), not a prototype hit
  const w = [];
  assert.equal(L.targetFor('__proto__', { warnings: w }).platform, 'default');
  assert.equal(w.length, 1);
});

test('S61-A: targetFor object input is a custom-target request, repaired', () => {
  // absent fields -> custom placeholder defaults, silently (audiochain
  // absent==default semantics)
  const t0 = L.targetFor({});
  assert.equal(t0.platform, 'custom');
  assert.equal(t0.lufs, -16);
  assert.equal(t0.tp, -1);
  assert.equal(t0.policy, 'normalize');
  assert.equal(t0.linear, true);
  // numeric strings are accepted and canonicalized (mediaorg rating precedent)
  const t1 = L.targetFor({ lufs: '-13.5', tp: '-2', lra: '9' });
  assert.equal(t1.lufs, -13.5);
  assert.equal(t1.tp, -2);
  assert.equal(t1.lra, 9);
  // out-of-range values clamp + warn (product ranges)
  const w = [];
  const t2 = L.targetFor({ lufs: -50, tp: 5, lra: 99 }, { warnings: w });
  assert.equal(t2.lufs, -40);
  assert.equal(t2.tp, 0);
  assert.equal(t2.lra, 20);
  assert.equal(w.length, 3);
  // non-finite values repair to the custom defaults + warn
  const w2 = [];
  const t3 = L.targetFor({ lufs: 'abc', tp: Infinity, lra: NaN }, { warnings: w2 });
  assert.equal(t3.lufs, -16);
  assert.equal(t3.tp, -1);
  assert.equal(t3.lra, 11);
  assert.equal(w2.length, 3);
  // policy stance: known values ride, junk repairs
  assert.equal(L.targetFor({ lufs: -14, policy: 'attenuate-only' }).policy, 'attenuate-only');
  const w3 = [];
  assert.equal(L.targetFor({ lufs: -14, policy: 'loud' }, { warnings: w3 }).policy, 'normalize');
  assert.equal(w3.length, 1);
  // linear: boolean rides, junk repairs to true
  assert.equal(L.targetFor({ lufs: -14, linear: false }).linear, false);
  const w4 = [];
  assert.equal(L.targetFor({ lufs: -14, linear: 'yes' }, { warnings: w4 }).linear, true);
  assert.equal(w4.length, 1);
});

test('S61-A: targetFor never mutates frozen inputs', () => {
  const input = Object.freeze({ lufs: -50, tp: -1, policy: 'normalize' });
  const snapshot = JSON.stringify(input);
  assert.doesNotThrow(() => L.targetFor(input));
  assert.equal(JSON.stringify(input), snapshot);
});

// =====================================================================
// 3. loudnormArgs - the empirically verified single-pass shape
// =====================================================================

test('S61-A: loudnormArgs emits the verified loudnorm filter shape per platform', () => {
  // The exact shapes the live 6.1.1 probes ran clean (module header).
  assert.equal(L.loudnormArgs('youtube'), 'loudnorm=I=-14:TP=-1:LRA=11:linear=true');
  assert.equal(L.loudnormArgs('spotify'), 'loudnorm=I=-14:TP=-1:LRA=11:linear=true');
  assert.equal(L.loudnormArgs('tiktok'), 'loudnorm=I=-14:TP=-1:LRA=11:linear=true');
  assert.equal(L.loudnormArgs('appleMusic'), 'loudnorm=I=-16:TP=-1:LRA=11:linear=true');
  assert.equal(L.loudnormArgs('podcast'), 'loudnorm=I=-16:TP=-1:LRA=11:linear=true');
  assert.equal(L.loudnormArgs('broadcast'), 'loudnorm=I=-23:TP=-1:LRA=11:linear=true');
  assert.equal(L.loudnormArgs('custom'), 'loudnorm=I=-16:TP=-1:LRA=11:linear=true');
  // object targets + linear override
  assert.equal(L.loudnormArgs({ lufs: -14, tp: -1.5, lra: 11 }), 'loudnorm=I=-14:TP=-1.5:LRA=11:linear=true');
  assert.equal(L.loudnormArgs({ lufs: -14, tp: -1, linear: false }), 'loudnorm=I=-14:TP=-1:LRA=11:linear=false');
  // platform id string and its resolved object are the same command
  assert.equal(L.loudnormArgs('broadcast'), L.loudnormArgs(L.targetFor('broadcast')));
});

test('S61-A: loudnormArgs byte-parity with the audiochain.js loudnorm stage', () => {
  // The S40-B stage emitter and this engine must never drift: the same
  // numbers produce the same string through both paths.
  const stage = (params) => A.stageFilter({ id: 'loudnorm', params });
  assert.equal(
    stage({ targetLufs: -14, truePeakDb: -1, lra: 11, linear: true }),
    L.loudnormArgs('youtube')
  );
  assert.equal(
    stage({ targetLufs: -14, truePeakDb: -1.5, lra: 11, linear: true }),
    L.loudnormArgs({ lufs: -14, tp: -1.5 })
  );
  // the exporter final-mix string (exporter.js: loudnorm=I=-14:TP=-1.5:LRA=11:linear=true)
  assert.equal(
    L.loudnormArgs({ lufs: -14, tp: -1.5 }),
    'loudnorm=I=-14:TP=-1.5:LRA=11:linear=true'
  );
  assert.equal(stage({ targetLufs: -23, truePeakDb: -1, lra: 11, linear: true }), L.loudnormArgs('broadcast'));
  assert.equal(stage({ targetLufs: -16, truePeakDb: -1, lra: 11, linear: false }), L.loudnormArgs({ lufs: -16, tp: -1, linear: false }));
});

test('S61-A: loudnormArgs formatting is deterministic (fmtNum contract)', () => {
  // integers never carry decimals, trailing zeros are trimmed, 6-decimal
  // precision is kept (audiochain fmtNum parity)
  assert.equal(L.loudnormArgs({ lufs: -14.0, tp: -1.00, lra: 11.0 }), 'loudnorm=I=-14:TP=-1:LRA=11:linear=true');
  assert.equal(L.loudnormArgs({ lufs: -18.063656, tp: -1.1234565 }), 'loudnorm=I=-18.063656:TP=-1.123456:LRA=11:linear=true');
  // junk -> documented default string + warning, never throws
  const warnings = [];
  assert.equal(L.loudnormArgs(null, { warnings }), 'loudnorm=I=-14:TP=-1:LRA=11:linear=true');
  assert.equal(warnings.length, 1);
  // determinism: identical input -> byte-identical output
  const a = L.loudnormArgs({ lufs: -14, tp: -1 });
  const b = L.loudnormArgs({ lufs: -14, tp: -1 });
  assert.equal(a, b);
});

// =====================================================================
// 4. measureLoudnessArgs + parseLoudnessMeasure
// =====================================================================

test('S61-A: measureLoudnessArgs is the frozen ebur128 measure contract', () => {
  const m = L.measureLoudnessArgs();
  assert.equal(m.filter, 'ebur128=peak=true'); // peak mode = true-peak meter
  assert.deepEqual(m.args, ['-af', 'ebur128=peak=true']); // autocut argv-fragment shape
  assert.equal(m.crossCheckFilter, 'astats=measure_overall=RMS_level+Peak_level');
  // same frozen object every call (deterministic by construction)
  assert.equal(L.measureLoudnessArgs(), m);
  assert.equal(L.measureLoudnessArgs(), L.LOUDNESS_MEASURE);
});

test('S61-A: parseLoudnessMeasure reads the ebur128 Summary (frame logs + true peak)', () => {
  const r = L.parseLoudnessMeasure(EBUR_SAMPLE);
  assert.equal(r.integratedLufs, -21.8);   // Summary I wins over frame logs
  assert.equal(r.truePeak, -18.1);         // peak=true block (dBTP despite the dBFS label)
  assert.equal(r.loudnessRangeLu, 20);     // Summary LRA
  assert.equal(r.threshold, -31.8);        // FIRST Threshold line (Integrated loudness)
  assert.equal(r.samplePeakDb, null);
  assert.equal(r.rmsLevelDb, null);
  assert.equal(r.source, 'ebur128');
});

test('S61-A: parseLoudnessMeasure tolerates a missing True-peak block (peak mode off)', () => {
  const r = L.parseLoudnessMeasure(EBUR_NO_PEAK_SAMPLE);
  assert.equal(r.integratedLufs, -21.8);
  assert.equal(r.truePeak, null); // no True peak section -> null, not 0
  assert.equal(r.loudnessRangeLu, 0);
  assert.equal(r.threshold, -31.8);
  assert.equal(r.source, 'ebur128');
});

test('S61-A: parseLoudnessMeasure frame-log fallback (no Summary) takes the LAST running I', () => {
  const r = L.parseLoudnessMeasure(EBUR_FRAMELOG_ONLY);
  assert.equal(r.integratedLufs, -19.9); // last frame log wins (chronological)
  assert.equal(r.truePeak, null);        // TPK lines are not the true-peak contract
  assert.equal(r.source, 'ebur128');
});

test('S61-A: parseLoudnessMeasure reads astats OVERALL (not the per-channel sections)', () => {
  const r = L.parseLoudnessMeasure(ASTATS_SAMPLE);
  assert.equal(r.samplePeakDb, -6.023656);  // Overall block, not -18.063656
  assert.equal(r.rmsLevelDb, -9.073759);    // Overall block, not -21.073759
  assert.equal(r.integratedLufs, null);     // astats measures no LUFS
  assert.equal(r.truePeak, null);           // sample peak NEVER fills truePeak
  assert.equal(r.source, 'astats');
});

test('S61-A: parseLoudnessMeasure reads loudnorm print_format=json (input_*, not output_*)', () => {
  const r = L.parseLoudnessMeasure(LOUDNORM_JSON_SAMPLE);
  assert.equal(r.integratedLufs, -21.75); // input_i, NOT output_i -14.05
  assert.equal(r.truePeak, -18.06);       // input_tp
  assert.equal(r.loudnessRangeLu, 0);
  assert.equal(r.threshold, -31.75);
  assert.equal(r.source, 'loudnorm-json');
});

test('S61-A: parseLoudnessMeasure merges sources with a fixed priority', () => {
  // ebur128 + astats: both field sets ride; source order is the fixed
  // parse order (loudnorm-json > ebur128 > astats)
  const mixed = L.parseLoudnessMeasure(`${EBUR_SAMPLE}\n${ASTATS_SAMPLE}`);
  assert.equal(mixed.integratedLufs, -21.8);
  assert.equal(mixed.truePeak, -18.1);
  assert.equal(mixed.samplePeakDb, -6.023656);
  assert.equal(mixed.rmsLevelDb, -9.073759);
  assert.equal(mixed.source, 'ebur128+astats');
  // loudnorm-json outranks ebur128 for the same field (first-wins)
  const both = L.parseLoudnessMeasure(`${LOUDNORM_JSON_SAMPLE}\n${EBUR_SAMPLE}`);
  assert.equal(both.integratedLufs, -21.75); // json wins over -21.8
  assert.equal(both.truePeak, -18.06);       // json wins over -18.1
  assert.equal(both.source, 'loudnorm-json+ebur128');
});

test('S61-A: parseLoudnessMeasure junk tolerance - nulls, never throws', () => {
  const nulls = {
    integratedLufs: null, truePeak: null, loudnessRangeLu: null,
    threshold: null, samplePeakDb: null, rmsLevelDb: null, source: null
  };
  for (const junk of ['', '   ', null, undefined, 42, {}, [], 'no measurements here', '{broken', 'I: LUFS']) {
    const warnings = [];
    const r = L.parseLoudnessMeasure(junk, { warnings });
    assert.deepEqual(r, nulls, `${String(junk)}: all-null result`);
    assert.ok(warnings.length >= 0); // silent for empty string, warned for junk
  }
  // empty string is silent; genuine junk warns
  const wEmpty = [];
  L.parseLoudnessMeasure('', { warnings: wEmpty });
  assert.equal(wEmpty.length, 0);
  const wJunk = [];
  L.parseLoudnessMeasure('totally not ffmpeg output', { warnings: wJunk });
  assert.equal(wJunk.length, 1);
  const wType = [];
  L.parseLoudnessMeasure(null, { warnings: wType });
  assert.equal(wType.length, 1);
});

test('S61-A: parseLoudnessMeasure is deterministic', () => {
  const a = L.parseLoudnessMeasure(EBUR_SAMPLE);
  const b = L.parseLoudnessMeasure(EBUR_SAMPLE);
  assert.deepEqual(a, b);
});

// =====================================================================
// 5. twoPassLoudnormArgs + masterToTarget
// =====================================================================

test('S61-A: twoPassLoudnormArgs composes the verified measured_* shape', () => {
  const measured = { integratedLufs: -21.75, truePeak: -18.06, loudnessRangeLu: 0, threshold: -31.75 };
  // canonical order: I, TP, LRA, measured_I, measured_TP, measured_LRA, measured_thresh, linear
  assert.equal(
    L.twoPassLoudnormArgs(measured, 'youtube'),
    'loudnorm=I=-14:TP=-1:LRA=11:measured_I=-21.75:measured_TP=-18.06:measured_LRA=0:measured_thresh=-31.75:linear=true'
  );
  // broadcast target composes the same way
  assert.equal(
    L.twoPassLoudnormArgs(measured, 'broadcast'),
    'loudnorm=I=-23:TP=-1:LRA=11:measured_I=-21.75:measured_TP=-18.06:measured_LRA=0:measured_thresh=-31.75:linear=true'
  );
  // minimal measurement (I + TP only): LRA/thresh omitted + warned (the
  // minimal two-pass was verified to run clean - native defaults apply)
  const warnings = [];
  assert.equal(
    L.twoPassLoudnormArgs({ integratedLufs: -21.75, truePeak: -18.06 }, 'youtube', { warnings }),
    'loudnorm=I=-14:TP=-1:LRA=11:measured_I=-21.75:measured_TP=-18.06:linear=true'
  );
  assert.equal(warnings.length, 2);
  assert.match(warnings[0], /loudnessRangeLu/);
  assert.match(warnings[1], /threshold/);
  // unusable measurement -> single-pass fallback + warning, never throws
  for (const bad of [null, 42, {}, { integratedLufs: 'x', truePeak: -18 }, { truePeak: -18 }]) {
    const w = [];
    const s = L.twoPassLoudnormArgs(bad, 'youtube', { warnings: w });
    assert.equal(s, 'loudnorm=I=-14:TP=-1:LRA=11:linear=true');
    assert.ok(w.length >= 1);
  }
  // determinism
  assert.equal(
    L.twoPassLoudnormArgs(measured, 'youtube'),
    L.twoPassLoudnormArgs(measured, 'youtube')
  );
});

test('S61-A: masterToTarget single-pass by default, two-pass with a measurement', () => {
  // single-pass: platform id only
  const r1 = L.masterToTarget('youtube');
  assert.equal(r1.mode, 'single-pass');
  assert.equal(r1.filter, 'loudnorm=I=-14:TP=-1:LRA=11:linear=true');
  assert.equal(r1.target.platform, 'youtube');
  assert.deepEqual(r1.warnings, []);
  // two-pass: measurement object with usable I + TP
  const r2 = L.masterToTarget('youtube', {
    measurement: { integratedLufs: -21.75, truePeak: -18.06, loudnessRangeLu: 0, threshold: -31.75 }
  });
  assert.equal(r2.mode, 'two-pass');
  assert.equal(
    r2.filter,
    'loudnorm=I=-14:TP=-1:LRA=11:measured_I=-21.75:measured_TP=-18.06:measured_LRA=0:measured_thresh=-31.75:linear=true'
  );
  // measurement as raw ffmpeg output text (parsed through parseLoudnessMeasure)
  const r3 = L.masterToTarget('podcast', { measurement: EBUR_SAMPLE });
  assert.equal(r3.mode, 'two-pass');
  assert.match(r3.filter, /^loudnorm=I=-16:TP=-1:LRA=11:measured_I=-21\.8:measured_TP=-18\.1/);
  assert.equal(r3.target.platform, 'podcast');
  // unusable measurement -> single-pass + warning
  const r4 = L.masterToTarget('spotify', { measurement: { integratedLufs: 'loud' } });
  assert.equal(r4.mode, 'single-pass');
  assert.equal(r4.filter, 'loudnorm=I=-14:TP=-1:LRA=11:linear=true');
  assert.ok(r4.warnings.length >= 1);
  // unknown platform -> documented default target, warned in the result
  const r5 = L.masterToTarget('some-new-platform');
  assert.equal(r5.target.platform, 'default');
  assert.equal(r5.target.lufs, -14);
  assert.equal(r5.warnings.length, 1);
  // junk input never throws; result shape is stable
  const r6 = L.masterToTarget(null);
  assert.deepEqual(Object.keys(r6).sort(), ['filter', 'mode', 'target', 'warnings']);
  assert.equal(r6.mode, 'single-pass');
  assert.ok(Array.isArray(r6.warnings));
});

test('S61-A: masterToTarget result target is fresh + inputs are never mutated', () => {
  const input = Object.freeze({ lufs: -14, tp: -1 });
  const measurement = Object.freeze({ integratedLufs: -21.75, truePeak: -18.06 });
  const snapshot = JSON.stringify(input) + JSON.stringify(measurement);
  const r = L.masterToTarget(input, { measurement });
  assert.equal(r.mode, 'two-pass');
  r.target.lufs = -99; // mutating the result must not touch the input or registry
  assert.equal(input.lufs, -14);
  assert.equal(measurement.integratedLufs, -21.75);
  assert.equal(L.LOUDNESS_TARGETS.custom.lufs, -16);
  assert.equal(JSON.stringify(input) + JSON.stringify(measurement), snapshot);
});

// =====================================================================
// 6. House contract: purity + determinism sweep
// =====================================================================

test('S61-A: every public function is pure over frozen inputs and byte-stable', () => {
  const registrySnapshot = JSON.stringify(L.LOUDNESS_TARGETS);
  const defaultSnapshot = JSON.stringify(L.DEFAULT_LOUDNESS_TARGET);
  const frozenTarget = Object.freeze({ lufs: -16, tp: -1.5, lra: 11 });
  const frozenMeasurement = Object.freeze({ integratedLufs: -21.75, truePeak: -18.06, loudnessRangeLu: 0, threshold: -31.75 });
  const calls = [
    () => L.targetFor('broadcast'),
    () => L.targetFor(frozenTarget),
    () => L.targetFor('nope'),
    () => L.loudnormArgs(frozenTarget),
    () => L.loudnormArgs('appleMusic'),
    () => L.measureLoudnessArgs(),
    () => L.parseLoudnessMeasure(EBUR_SAMPLE),
    () => L.parseLoudnessMeasure(ASTATS_SAMPLE),
    () => L.parseLoudnessMeasure(LOUDNORM_JSON_SAMPLE),
    () => L.twoPassLoudnormArgs(frozenMeasurement, frozenTarget),
    () => L.masterToTarget('youtube', { measurement: frozenMeasurement }),
    () => L.masterToTarget(frozenTarget)
  ];
  // pass 1 + pass 2: identical inputs -> byte-identical outputs
  const pass1 = calls.map(fn => fn());
  const pass2 = calls.map(fn => fn());
  assert.deepEqual(pass1, pass2);
  // the frozen inputs + the registries survived every call untouched
  assert.equal(frozenTarget.lufs, -16);
  assert.equal(frozenTarget.tp, -1.5);
  assert.equal(frozenMeasurement.integratedLufs, -21.75);
  assert.equal(JSON.stringify(L.LOUDNESS_TARGETS), registrySnapshot);
  assert.equal(JSON.stringify(L.DEFAULT_LOUDNESS_TARGET), defaultSnapshot);
  // results are JSON-serializable (no functions/cycles leaked into outputs)
  for (const r of pass1) assert.doesNotThrow(() => JSON.stringify(r));
});