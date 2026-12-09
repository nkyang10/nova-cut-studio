// tests/metering.test.mjs - Sprint 65A (task-106): the Audio Metering engine
// contract. Hermetic: NO ffmpeg dependency - every sample below is a VERBATIM
// excerpt of stderr captured from the bundled FFmpeg 6.1.1-essentials build
// (node_modules/ffmpeg-static) run against testmedia/clip1.mp4 (aac mono
// 44.1 kHz) with the house analysis arg shape
//   ffmpeg -hide_banner -i <src> -af <filter> -f null -
// (pointer addresses reprinted consistently; the two-channel astats variant
// and the -inf/silence variants are clearly-marked synthetic derivations).
// The suite itself never spawns a process. Covers: each parser on real
// output, partial/junk tolerance with the documented fallbacks, the
// readMeter meter-state contract, meterArgs shaping, determinism and
// frozen-input purity.
import test from 'node:test';
import assert from 'node:assert/strict';
import { core } from './helpers.mjs';

const M = await core('metering');

// ---------- captured samples (real ffmpeg stderr, trimmed) ----------------

// ebur128=peak=true on clip1.mp4: warm-up frames ("M:-120.7", no space after
// the colon), the transition frame, the tail frames and the full Summary
// (Integrated loudness / Loudness range / True peak).
const EBUR_PEAK = [
  '[Parsed_ebur128_0 @ 000001b0d93aee80] t: 0.0999773  TARGET:-23 LUFS    M:-120.7 S:-120.7     I: -70.0 LUFS       LRA:   0.0 LU  FTPK: -17.8 dBFS  TPK: -17.8 dBFS',
  '[Parsed_ebur128_0 @ 000001b0d93aee80] t: 0.199977   TARGET:-23 LUFS    M:-120.7 S:-120.7     I: -70.0 LUFS       LRA:   0.0 LU  FTPK: -17.7 dBFS  TPK: -17.7 dBFS',
  '[Parsed_ebur128_0 @ 000001b0d93aee80] t: 0.299977   TARGET:-23 LUFS    M:-120.7 S:-120.7     I: -70.0 LUFS       LRA:   0.0 LU  FTPK: -17.7 dBFS  TPK: -17.7 dBFS',
  '[Parsed_ebur128_0 @ 000001b0d93aee80] t: 0.399977   TARGET:-23 LUFS    M: -21.8 S:-120.7     I: -21.8 LUFS       LRA:   0.0 LU  FTPK: -17.9 dBFS  TPK: -17.7 dBFS',
  '[Parsed_ebur128_0 @ 000001b0d93aee80] t: 9.79998    TARGET:-23 LUFS    M: -21.8 S: -21.8     I: -21.8 LUFS       LRA:   0.0 LU  FTPK: -17.9 dBFS  TPK: -17.7 dBFS',
  '[Parsed_ebur128_0 @ 000001b0d93aee80] t: 9.89998    TARGET:-23 LUFS    M: -21.8 S: -21.8     I: -21.8 LUFS       LRA:   0.0 LU  FTPK: -17.9 dBFS  TPK: -17.7 dBFS',
  '[Parsed_ebur128_0 @ 000001b0d93aee80] t: 9.99998    TARGET:-23 LUFS    M: -21.3 S: -21.7     I: -21.8 LUFS       LRA:   0.0 LU  FTPK: -12.0 dBFS  TPK: -12.0 dBFS',
  '[Parsed_ebur128_0 @ 000001b0d93aee80] Summary:',
  '',
  '  Integrated loudness:',
  '    I:         -21.8 LUFS',
  '    Threshold: -31.8 LUFS',
  '',
  '  Loudness range:',
  '    LRA:         0.0 LU',
  '    Threshold: -41.8 LUFS',
  '    LRA low:   -21.8 LUFS',
  '    LRA high:  -21.8 LUFS',
  '',
  '  True peak:',
  '    Peak:      -12.0 dBFS'
].join('\n');

// ebur128 WITHOUT peak=true: per-frame lines lose FTPK/TPK and the Summary
// has no True peak entry (verified against the bundled build).
const EBUR_NOPK = [
  '[Parsed_ebur128_0 @ 000001a096b3afc0] t: 0.0999773  TARGET:-23 LUFS    M:-120.7 S:-120.7     I: -70.0 LUFS       LRA:   0.0 LU',
  '[Parsed_ebur128_0 @ 000001a096b3afc0] t: 0.199977   TARGET:-23 LUFS    M:-120.7 S:-120.7     I: -70.0 LUFS       LRA:   0.0 LU',
  '[Parsed_ebur128_0 @ 000001a096b3afc0] t: 9.99998    TARGET:-23 LUFS    M: -21.3 S: -21.7     I: -21.8 LUFS       LRA:   0.0 LU',
  '[Parsed_ebur128_0 @ 000001a096b3afc0] Summary:',
  '',
  '  Integrated loudness:',
  '    I:         -21.8 LUFS',
  '    Threshold: -31.8 LUFS',
  '',
  '  Loudness range:',
  '    LRA:         0.0 LU',
  '    Threshold: -41.8 LUFS',
  '    LRA low:   -21.8 LUFS',
  '    LRA high:  -21.8 LUFS'
].join('\n');

// astats on clip1.mp4: full Channel: 1 block + Overall block (verbatim; the
// per-channel block ends at "Number of Infs", Overall adds Number of samples).
const ASTATS_MONO = [
  '[Parsed_astats_0 @ 00000245b73cadc0] Channel: 1',
  '[Parsed_astats_0 @ 00000245b73cadc0] DC offset: -0.000003',
  '[Parsed_astats_0 @ 00000245b73cadc0] Min level: -0.251540',
  '[Parsed_astats_0 @ 00000245b73cadc0] Max level: 0.249160',
  '[Parsed_astats_0 @ 00000245b73cadc0] Min difference: 0.000000',
  '[Parsed_astats_0 @ 00000245b73cadc0] Max difference: 0.015671',
  '[Parsed_astats_0 @ 00000245b73cadc0] Mean difference: 0.004988',
  '[Parsed_astats_0 @ 00000245b73cadc0] RMS difference: 0.005546',
  '[Parsed_astats_0 @ 00000245b73cadc0] Peak level dB: -11.987863',
  '[Parsed_astats_0 @ 00000245b73cadc0] RMS level dB: -21.063161',
  '[Parsed_astats_0 @ 00000245b73cadc0] RMS peak dB: -18.706842',
  '[Parsed_astats_0 @ 00000245b73cadc0] RMS trough dB: -23.138786',
  '[Parsed_astats_0 @ 00000245b73cadc0] Crest factor: 2.842922',
  '[Parsed_astats_0 @ 00000245b73cadc0] Flat factor: 0.000000',
  '[Parsed_astats_0 @ 00000245b73cadc0] Peak count: 2',
  '[Parsed_astats_0 @ 00000245b73cadc0] Abs Peak count: 1',
  '[Parsed_astats_0 @ 00000245b73cadc0] Noise floor dB: -18.123464',
  '[Parsed_astats_0 @ 00000245b73cadc0] Noise floor count: 49',
  '[Parsed_astats_0 @ 00000245b73cadc0] Entropy: 0.756931',
  '[Parsed_astats_0 @ 00000245b73cadc0] Bit depth: 30/32/32/32',
  '[Parsed_astats_0 @ 00000245b73cadc0] Dynamic range: 174.650735',
  '[Parsed_astats_0 @ 00000245b73cadc0] Zero crossings: 8810',
  '[Parsed_astats_0 @ 00000245b73cadc0] Zero crossings rate: 0.019962',
  '[Parsed_astats_0 @ 00000245b73cadc0] Number of NaNs: 0',
  '[Parsed_astats_0 @ 00000245b73cadc0] Number of Infs: 0',
  '[Parsed_astats_0 @ 00000245b73cadc0] Number of denormals: 0',
  '[Parsed_astats_0 @ 00000245b73cadc0] Overall',
  '[Parsed_astats_0 @ 00000245b73cadc0] DC offset: -0.000003',
  '[Parsed_astats_0 @ 00000245b73cadc0] Peak level dB: -11.987863',
  '[Parsed_astats_0 @ 00000245b73cadc0] RMS level dB: -21.063161',
  '[Parsed_astats_0 @ 00000245b73cadc0] RMS peak dB: -18.706842',
  '[Parsed_astats_0 @ 00000245b73cadc0] RMS trough dB: -23.138786',
  '[Parsed_astats_0 @ 00000245b73cadc0] Number of samples: 441344'
].join('\n');

// SYNTHETIC (documented): the real mono capture re-stamped as a 2-channel
// stream to exercise the multi-channel path - Channel 2 keeps the real
// numbers, Channel 3 gets louder ones so the channel-order logic is visible.
const ASTATS_MULTI = [
  '[Parsed_astats_0 @ 00000245b73cadc0] Channel: 1',
  '[Parsed_astats_0 @ 00000245b73cadc0] DC offset: -0.000003',
  '[Parsed_astats_0 @ 00000245b73cadc0] Peak level dB: -11.987863',
  '[Parsed_astats_0 @ 00000245b73cadc0] RMS level dB: -21.063161',
  '[Parsed_astats_0 @ 00000245b73cadc0] RMS peak dB: -18.706842',
  '[Parsed_astats_0 @ 00000245b73cadc0] Channel: 2',
  '[Parsed_astats_0 @ 00000245b73cadc0] DC offset: 0.000001',
  '[Parsed_astats_0 @ 00000245b73cadc0] Peak level dB: -9.500000',
  '[Parsed_astats_0 @ 00000245b73cadc0] RMS level dB: -19.000000',
  '[Parsed_astats_0 @ 00000245b73cadc0] RMS peak dB: -16.250000',
  '[Parsed_astats_0 @ 00000245b73cadc0] Overall',
  '[Parsed_astats_0 @ 00000245b73cadc0] DC offset: -0.000001',
  '[Parsed_astats_0 @ 00000245b73cadc0] Peak level dB: -9.123456',
  '[Parsed_astats_0 @ 00000245b73cadc0] RMS level dB: -18.500000',
  '[Parsed_astats_0 @ 00000245b73cadc0] Number of samples: 882688'
].join('\n');

// volumedetect on clip1.mp4: the stream-side "n_samples: 0" artifact BEFORE
// the audio measurement (observed on the bundled build - last-wins parsing
// is the documented contract), then mean/max and histogram lines.
const VOLUMEDETECT = [
  '[Parsed_volumedetect_0 @ 000001c89d34b4c0] n_samples: 0',
  '[Parsed_volumedetect_0 @ 000001c89d57ef00] n_samples: 441344',
  '[Parsed_volumedetect_0 @ 000001c89d57ef00] mean_volume: -21.1 dB',
  '[Parsed_volumedetect_0 @ 000001c89d57ef00] max_volume: -12.0 dB',
  '[Parsed_volumedetect_0 @ 000001c89d57ef00] histogram_11db: 2',
  '[Parsed_volumedetect_0 @ 000001c89d57ef00] histogram_12db: 100',
  '[Parsed_volumedetect_0 @ 000001c89d57ef00] histogram_13db: 90'
].join('\n');

// ---------- constants ------------------------------------------------------

test('METER_KINDS and METER_FILTERS are frozen with the expected shape', () => {
  assert.ok(Object.isFrozen(M.METER_KINDS));
  assert.ok(Object.isFrozen(M.METER_FILTERS));
  assert.deepEqual([...M.METER_KINDS], ['ebur128', 'astats', 'volumedetect']);
  assert.equal(M.METER_FILTERS.ebur128, 'ebur128=peak=true', 'peak=true is required for true-peak readings');
  assert.equal(M.METER_FILTERS.astats, 'astats');
  assert.equal(M.METER_FILTERS.volumedetect, 'volumedetect');
});

// ---------- parseEbur128 ---------------------------------------------------

test('parseEbur128: real peak=true capture (integrated/short-term/true-peak)', () => {
  const r = M.parseEbur128(EBUR_PEAK);
  assert.equal(r.integratedLufs, -21.8, 'Summary I wins');
  assert.deepEqual(r.shortTermLufs, [-120.7, -120.7, -120.7, -120.7, -21.8, -21.8, -21.7],
    'every finite per-frame S value in log order');
  assert.equal(r.truePeak, -12.0, 'Summary True peak Peak wins');
  assert.equal(r.lastMomentaryLufs, -21.3, 'last finite per-frame M');
  assert.equal(r.lraLufs, 0.0, 'Summary LRA');
  assert.ok(Object.isFrozen(r) && Object.isFrozen(r.shortTermLufs));
});

test('parseEbur128: no peak=true -> truePeak null, but frame values still parse', () => {
  const r = M.parseEbur128(EBUR_NOPK);
  assert.equal(r.integratedLufs, -21.8);
  assert.deepEqual(r.shortTermLufs, [-120.7, -120.7, -21.7]);
  assert.equal(r.truePeak, null, 'no TPK lines and no Summary True peak -> documented null');
});

test('parseEbur128: Summary-less partial run falls back to per-frame values', () => {
  // A killed run leaves only frame lines: integrated = last finite I,
  // true peak = max finite TPK (documented fallback).
  const partial = [
    '[Parsed_ebur128_0 @ 000001b0d93aee80] t: 0.399977   TARGET:-23 LUFS    M: -21.8 S:-120.7     I: -21.8 LUFS       LRA:   0.0 LU  FTPK: -17.9 dBFS  TPK: -17.7 dBFS',
    '[Parsed_ebur128_0 @ 000001b0d93aee80] t: 9.99998    TARGET:-23 LUFS    M: -21.3 S: -21.7     I: -19.5 LUFS       LRA:   0.0 LU  FTPK: -12.0 dBFS  TPK: -12.0 dBFS'
  ].join('\n');
  const r = M.parseEbur128(partial);
  assert.equal(r.integratedLufs, -19.5, 'last finite per-frame I');
  assert.equal(r.truePeak, -12.0, 'max finite per-frame TPK');
});

test('parseEbur128: -inf tokens are skipped, never leaked', () => {
  const inf = [
    '[Parsed_ebur128_0 @ 000001b0d93aee80] t: 0.0999773  TARGET:-23 LUFS    M: -inf S: -inf     I: -inf LUFS       LRA:   0.0 LU',
    '[Parsed_ebur128_0 @ 000001b0d93aee80] t: 0.199977   TARGET:-23 LUFS    M: -21.8 S: -21.7     I: -21.8 LUFS       LRA:   0.0 LU'
  ].join('\n');
  const r = M.parseEbur128(inf);
  assert.deepEqual(r.shortTermLufs, [-21.7], '-inf warm-up frame skipped');
  assert.equal(r.lastMomentaryLufs, -21.8);
  assert.equal(r.integratedLufs, -21.8);
});

test('parseEbur128: junk/empty/null text -> documented fallback, never throws', () => {
  for (const junk of ['', 'total garbage\nnot ffmpeg output at all\n', null, undefined, 42, {}]) {
    const r = M.parseEbur128(junk);
    assert.equal(r.integratedLufs, null);
    assert.deepEqual(r.shortTermLufs, []);
    assert.equal(r.truePeak, null);
    assert.equal(r.lastMomentaryLufs, null);
    assert.equal(r.lraLufs, null);
  }
});

// ---------- parseAstats ----------------------------------------------------

test('parseAstats: real mono capture (Overall block wins)', () => {
  const r = M.parseAstats(ASTATS_MONO);
  assert.equal(r.peakLevel, -11.987863);
  assert.equal(r.rmsLevel, -21.063161);
  assert.equal(r.rmsPeak, -18.706842, 'astats RMS peak dB maps to the spec rmsPeak');
  assert.equal(r.rmsTrough, -23.138786);
  assert.equal(r.dcOffset, -0.000003);
  assert.equal(r.numberOfSamples, 441344);
  assert.equal(r.channels.length, 1);
  assert.deepEqual(r.channels[0], {
    index: 1, peakLevel: -11.987863, rmsLevel: -21.063161, rmsPeak: -18.706842, dcOffset: -0.000003
  });
  assert.ok(Object.isFrozen(r) && Object.isFrozen(r.channels));
});

test('parseAstats: multi-channel synthetic - channels collected, Overall wins', () => {
  const r = M.parseAstats(ASTATS_MULTI);
  assert.equal(r.channels.length, 2);
  assert.equal(r.channels[1].index, 2);
  assert.equal(r.channels[1].peakLevel, -9.5);
  assert.equal(r.peakLevel, -9.123456, 'Overall Peak level dB wins over per-channel maxima');
  assert.equal(r.rmsLevel, -18.5);
  assert.equal(r.numberOfSamples, 882688);
});

test('parseAstats: no Overall block -> documented channel aggregation', () => {
  const lines = ASTATS_MULTI.split('\n');
  const cut = lines.findIndex(l => /Overall/.test(l));
  assert.ok(cut > 0, 'sample sanity: the Overall line exists');
  const noOverall = lines.slice(0, cut).join('\n');
  const r = M.parseAstats(noOverall);
  assert.equal(r.numberOfSamples, null, 'Number of samples is Overall-only');
  assert.equal(r.peakLevel, -9.5, 'max of per-channel Peak level dB');
  assert.equal(r.rmsLevel, -19.0, 'max of per-channel RMS level dB');
  assert.equal(r.rmsPeak, -16.25, 'max of per-channel RMS peak dB');
  assert.equal(r.dcOffset, -0.000003, 'first channel DC offset');
});

test('parseAstats: metric lines before any block marker are ignored', () => {
  const early = [
    '[Parsed_astats_0 @ 00000245b73cadc0] Peak level dB: -99.000000',
    '[Parsed_astats_0 @ 00000245b73cadc0] Channel: 1',
    '[Parsed_astats_0 @ 00000245b73cadc0] Peak level dB: -11.987863'
  ].join('\n');
  const r = M.parseAstats(early);
  // No Overall block -> the channel aggregation runs; the pre-marker -99
  // line is ignored (current === null), so only the channel value remains.
  assert.equal(r.peakLevel, -11.987863);
  assert.equal(r.channels[0].peakLevel, -11.987863);
});

test('parseAstats: junk/empty/null text -> documented fallback, never throws', () => {
  for (const junk of ['', 'garbage', null, undefined, 7]) {
    const r = M.parseAstats(junk);
    assert.equal(r.peakLevel, null);
    assert.equal(r.rmsLevel, null);
    assert.equal(r.rmsPeak, null);
    assert.deepEqual(r.channels, []);
    assert.equal(r.numberOfSamples, null);
  }
});

// ---------- parseVolumedetect ----------------------------------------------

test('parseVolumedetect: real capture (last-wins over the n_samples artifact)', () => {
  const r = M.parseVolumedetect(VOLUMEDETECT);
  assert.equal(r.maxVolume, -12.0);
  assert.equal(r.meanVolume, -21.1);
  assert.equal(r.nSamples, 441344, 'last n_samples wins over the stream-side 0 artifact');
  assert.ok(Object.isFrozen(r));
});

test('parseVolumedetect: partial output (max only) and -inf silence', () => {
  const partial = '[Parsed_volumedetect_0 @ 000001c89d57ef00] max_volume: -3.5 dB';
  const r1 = M.parseVolumedetect(partial);
  assert.equal(r1.maxVolume, -3.5);
  assert.equal(r1.meanVolume, null);
  assert.equal(r1.nSamples, null);
  const silent = '[Parsed_volumedetect_0 @ 000001c89d57ef00] mean_volume: -inf dB\n[Parsed_volumedetect_0 @ 000001c89d57ef00] max_volume: -inf dB';
  const r2 = M.parseVolumedetect(silent);
  assert.equal(r2.meanVolume, null, '-inf normalizes to null (meter clamps)');
  assert.equal(r2.maxVolume, null);
});

test('parseVolumedetect: junk/empty/null text -> documented fallback, never throws', () => {
  for (const junk of ['', 'noise', null, undefined, []]) {
    const r = M.parseVolumedetect(junk);
    assert.equal(r.maxVolume, null);
    assert.equal(r.meanVolume, null);
    assert.equal(r.nSamples, null);
  }
});

// ---------- readMeter meter-state contract ---------------------------------

test('readMeter: ebur128 normalizes to {lufs, peak, rms:null}', () => {
  const m = M.readMeter('ebur128', EBUR_PEAK);
  assert.deepEqual(m, { kind: 'ebur128', lufs: -21.8, peak: -12.0, rms: null },
    'ebur128 has no RMS reading - documented null, never a fake');
  assert.ok(Object.isFrozen(m));
});

test('readMeter: ebur128 fallback chain integrated -> short-term -> momentary', () => {
  // No Summary: last short-term (-21.7) is used.
  const framesOnly = [
    '[Parsed_ebur128_0 @ 000001b0d93aee80] t: 0.399977   TARGET:-23 LUFS    M: -21.8 S: -21.7     I: -70.0 LUFS       LRA:   0.0 LU',
    '[Parsed_ebur128_0 @ 000001b0d93aee80] t: 9.99998    TARGET:-23 LUFS    M: -21.3 S: -20.9     I: -70.0 LUFS       LRA:   0.0 LU'
  ].join('\n');
  // NOTE: I: -70.0 IS a finite reading, so integrated wins the chain - the
  // short-term branch only triggers when integrated is null.
  assert.equal(M.readMeter('ebur128', framesOnly).lufs, -70.0);
  // Force the short-term branch: integrated token is -inf (not measured yet).
  const noI = '[Parsed_ebur128_0 @ 000001b0d93aee80] t: 9.99998    TARGET:-23 LUFS    M: -21.3 S: -20.9     I: -inf LUFS       LRA:   0.0 LU';
  assert.equal(M.readMeter('ebur128', noI).lufs, -20.9, 'last short-term');
  // Force the momentary branch: no S readings at all.
  const noS = '[Parsed_ebur128_0 @ 000001b0d93aee80] t: 9.99998    TARGET:-23 LUFS    M: -21.3 S: -inf     I: -inf LUFS       LRA:   0.0 LU';
  assert.equal(M.readMeter('ebur128', noS).lufs, -21.3, 'last momentary');
});

test('readMeter: astats normalizes to {lufs:null, peak, rms}', () => {
  const m = M.readMeter('astats', ASTATS_MONO);
  assert.deepEqual(m, { kind: 'astats', lufs: null, peak: -11.987863, rms: -21.063161 },
    'astats is raw dBFS - lufs stays null, never a fake LUFS');
});

test('readMeter: volumedetect normalizes to {lufs:null, peak, rms(mean_volume)}', () => {
  const m = M.readMeter('volumedetect', VOLUMEDETECT);
  assert.deepEqual(m, { kind: 'volumedetect', lufs: null, peak: -12.0, rms: -21.1 },
    'mean_volume is the documented RMS-like surrogate');
});

test('readMeter: junk text degrades to all-null per kind, never throws', () => {
  for (const kind of M.METER_KINDS) {
    for (const junk of ['', 'garbage output', null, undefined]) {
      const m = M.readMeter(kind, junk);
      assert.equal(m.lufs, null);
      assert.equal(m.peak, null);
      assert.equal(m.rms, null);
      assert.equal(m.kind, kind);
    }
  }
});

test('readMeter: unknown kind is a programming error and throws', () => {
  assert.throws(() => M.readMeter('loudness', 'x'), /unknown meter kind/);
  assert.throws(() => M.readMeter(null, 'x'), /unknown meter kind/);
});

// ---------- meterArgs ------------------------------------------------------

test('meterArgs: full argv with src matches the house analysis arg shape', () => {
  const a = M.meterArgs('ebur128', 'C:\\med\\a.mp4');
  assert.deepEqual(a, ['-hide_banner', '-i', 'C:\\med\\a.mp4', '-af', 'ebur128=peak=true', '-f', 'null', '-']);
  assert.ok(Object.isFrozen(a), 'argv is frozen');
  assert.deepEqual(M.meterArgs('astats', 'in.wav'), ['-hide_banner', '-i', 'in.wav', '-af', 'astats', '-f', 'null', '-']);
  assert.deepEqual(M.meterArgs('volumedetect', 'in.wav'), ['-hide_banner', '-i', 'in.wav', '-af', 'volumedetect', '-f', 'null', '-']);
});

test('meterArgs: src omitted -> argv minus the input pair (caller prepends -i)', () => {
  assert.deepEqual(M.meterArgs('ebur128'), ['-hide_banner', '-af', 'ebur128=peak=true', '-f', 'null', '-']);
  assert.deepEqual(M.meterArgs('astats'), ['-hide_banner', '-af', 'astats', '-f', 'null', '-']);
});

test('meterArgs: unknown kind / bad src throw', () => {
  assert.throws(() => M.meterArgs('nope'), /unknown meter kind/);
  assert.throws(() => M.meterArgs('ebur128', '   '), /non-empty string/);
  assert.throws(() => M.meterArgs('ebur128', 42), /non-empty string/);
});

test('meterArgs: every kind emits a filter string the parsers accept (round-trip shape)', () => {
  for (const kind of M.METER_KINDS) {
    const a = M.meterArgs(kind, 'x.wav');
    const afIdx = a.indexOf('-af');
    assert.ok(afIdx >= 0);
    assert.equal(a[afIdx + 1], M.METER_FILTERS[kind]);
    assert.equal(a[a.length - 1], '-', 'stats land on the null-muxer stdout... ');
    assert.equal(a[a.length - 2], 'null', '... via -f null (house pattern; filters log to stderr)');
  }
});

// ---------- determinism + purity -------------------------------------------

test('determinism: repeated parses of the same text are deep-equal', () => {
  const cases = [
    ['parseEbur128', EBUR_PEAK], ['parseEbur128', EBUR_NOPK],
    ['parseAstats', ASTATS_MONO], ['parseAstats', ASTATS_MULTI],
    ['parseVolumedetect', VOLUMEDETECT]
  ];
  for (const [fn, text] of cases) {
    const a = M[fn](text);
    const b = M[fn](text);
    assert.deepEqual(a, b, `${fn} must be deterministic`);
  }
  for (const kind of M.METER_KINDS) {
    const text = kind === 'ebur128' ? EBUR_PEAK : (kind === 'astats' ? ASTATS_MONO : VOLUMEDETECT);
    assert.deepEqual(M.readMeter(kind, text), M.readMeter(kind, text));
    assert.deepEqual(M.meterArgs(kind, 'x'), M.meterArgs(kind, 'x'));
  }
});

test('purity: parsers mutate nothing and return frozen results', () => {
  // Frozen input objects (String() coercion reads them; nothing writes back).
  const frozenText = Object.freeze(EBUR_PEAK);
  const r1 = M.parseEbur128(frozenText);
  assert.equal(frozenText, EBUR_PEAK);
  assert.ok(Object.isFrozen(r1));
  // The returned objects are immutable: attempting mutation throws in strict
  // mode (ESM) instead of corrupting a later read.
  assert.throws(() => { r1.integratedLufs = 0; }, TypeError);
  const m = M.readMeter('astats', ASTATS_MONO);
  assert.throws(() => { m.peak = 0; }, TypeError);
  const a = M.meterArgs('astats', 'x');
  assert.throws(() => { a.push('-y'); }, TypeError);
});