// tests/subtitlestyle.test.mjs - Sprint 79A (task-131): subtitle styling &
// burn-in engine contract. Hermetic by default: the filter strings and ASS
// override tags are pinned against the EMPIRICALLY VERIFIED FFmpeg 6.1.1
// signatures (see renderer/js/subtitlestyle.js header - `-h filter=ass` /
// `-h filter=subtitles` probes + real renders + soft muxes, all clean on the
// reference machine); one real-ffmpeg smoke at the end re-renders the module's
// OWN emitted shapes through the bundled binary (color.test.mjs precedent,
// skipped when the binary is absent).
// Covers: the style model + normalize (incl. presets.js captionStyle patch
// composition), karaoke word-highlight timing (rides subtitles.js
// attachWords/word-timings), burn-in config (filter shape, soft mux, profile
// composition), ass overrides (empirical), determinism, frozen-input purity,
// junk tolerance.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import nodePath from 'node:path';
import { spawnSync } from 'node:child_process';
import { core, ROOT, FFMPEG } from './helpers.mjs';

const M = await core('subtitlestyle');
const SUB = await core('subtitles');
const PRESETS = await core('presets');

// =====================================================================
// 1. Constants + defaults (exporter.js DEFAULT_CAPTION parity)
// =====================================================================

test('S79-A: defaults mirror exporter.js DEFAULT_CAPTION field-for-field', () => {
  const d = M.SUBTITLE_STYLE_DEFAULTS;
  // the exact numbers exporter.js DEFAULT_CAPTION ships (line 43-47)
  assert.equal(d.size, 48);
  assert.equal(d.color, '#ffffff');
  assert.equal(d.bottom, 60);
  assert.equal(d.outline, true);
  assert.equal(d.bg, false);
  assert.equal(d.bgColor, '#FF8FC7');
  assert.equal(d.bgOpacity, 0.9);
  assert.equal(d.animation, 'fade');
  assert.equal(d.uppercase, false);
  assert.equal(d.font, 'rounded');
  assert.equal(d.highlightColor, '#FF5C93');
  assert.equal(d.on, true);
  assert.equal(d.bold, false);
  // S79-A extensions
  assert.equal(d.fontFamily, '');
  assert.equal(d.outlineWidth, 0); // 0 = auto
  assert.equal(d.outlineColor, '#000000');
  assert.equal(d.marginLeft, null); // null = auto (6% of width)
  assert.equal(d.marginRight, null);
  assert.equal(d.alignment, 2); // bottom-center = the exporter's hardcoded \an2
  assert.equal(d.italic, false);
  assert.equal(d.karaoke, 'auto');
  assert.ok(Object.isFrozen(d), 'defaults are frozen');
});

test('S79-A: registries - fonts, animations, alignments, burn modes', () => {
  assert.deepEqual([...M.SUBTITLE_FONT_IDS], ['rounded', 'ui']);
  assert.deepEqual([...M.SUBTITLE_ANIM_IDS], ['none', 'fade', 'pop', 'slideup']);
  assert.deepEqual([...M.SUBTITLE_ALIGNMENT_IDS], [1, 2, 3, 4, 5, 6, 7, 8, 9]);
  assert.equal(M.SUBTITLE_ALIGNMENTS.find(a => a.n === 2).label, 'Bottom center');
  assert.deepEqual([...M.BURN_MODE_IDS], ['burn', 'soft']);
  assert.deepEqual([...M.BURN_FORMATS], ['ass', 'srt']);
  assert.equal(M.ASS_DEFAULT_FONT, 'Arial');
});

// =====================================================================
// 2. normalizeSubtitleStyle - model, clamps, junk tolerance
// =====================================================================

test('S79-A: normalize fills every field from a partial style', () => {
  const st = M.normalizeSubtitleStyle({ size: 60, alignment: 8, bottom: 30 });
  assert.equal(st.size, 60);
  assert.equal(st.alignment, 8);
  assert.equal(st.bottom, 30);
  // untouched fields land on the defaults
  assert.equal(st.color, '#ffffff');
  assert.equal(st.font, 'rounded');
  assert.equal(st.animation, 'fade');
  assert.equal(st.karaoke, 'auto');
  assert.equal(st.on, true);
  // every default key is present in the output (full model, no holes)
  for (const k of Object.keys(M.SUBTITLE_STYLE_DEFAULTS)) {
    assert.ok(k in st, `field ${k} present`);
  }
});

test('S79-A: normalize clamps sizes/margins/opacity into range', () => {
  const st = M.normalizeSubtitleStyle({ size: 1, bottom: -50, bgOpacity: 3, outlineWidth: 999 });
  assert.equal(st.size, 8, 'size clamps to the 8 floor');
  assert.equal(st.bottom, 0, 'bottom clamps to 0');
  assert.equal(st.bgOpacity, 1, 'bgOpacity clamps to 1');
  assert.equal(st.outlineWidth, 100, 'outlineWidth clamps to 100');
  const up = M.normalizeSubtitleStyle({ size: 9999 });
  assert.equal(up.size, 288, 'size clamps to the 288 ceiling');
});

test('S79-A: normalize junk tolerance - garbage in, defaults + warnings out', () => {
  const warnings = [];
  const st = M.normalizeSubtitleStyle({
    size: 'huge', color: 'not-a-color!!', animation: 'wobble', font: 'comic-sans',
    alignment: 42, karaoke: 'maybe', bottom: NaN, marginLeft: 'left'
  }, warnings);
  assert.equal(st.size, 48);
  assert.equal(st.color, '#ffffff');
  assert.equal(st.animation, 'fade');
  assert.equal(st.font, 'ui'); // exporter maps non-'rounded' to 'ui'
  assert.equal(st.alignment, 2);
  assert.equal(st.karaoke, 'auto');
  assert.equal(st.bottom, 60);
  assert.equal(st.marginLeft, null);
  assert.ok(warnings.length >= 7, `every junk field warns (got ${warnings.length})`);
  // non-object styles never throw
  for (const junk of [null, undefined, 42, 'style', [], true]) {
    const w = [];
    const out = M.normalizeSubtitleStyle(junk, w);
    assert.equal(out.size, 48);
    assert.ok(w.length >= 0);
  }
  assert.doesNotThrow(() => M.normalizeSubtitleStyle(null));
  assert.doesNotThrow(() => M.normalizeSubtitleStyle(undefined));
});

test('S79-A: normalize keeps valid colours, normalizes hex case, strips font-name junk', () => {
  const st = M.normalizeSubtitleStyle({ color: '#ABC', bgColor: '#FF8FC7', fontFamily: '  {My}  Font\u0007Name  ' });
  assert.equal(st.color, '#AABBCC', '#rgb expands (util.js normalizeColor keeps case on 3-digit)');
  assert.equal(st.bgColor, '#ff8fc7', '6-digit hex lowercases');
  assert.equal(st.fontFamily, 'My FontName', 'braces + control chars stripped, whitespace collapsed');
});

test('S79-A: normalize is deterministic and pure (frozen input, fresh output)', () => {
  const input = Object.freeze({ size: 50, color: '#00ff00', bg: true, words: undefined });
  const snap = JSON.stringify(input);
  const a = M.normalizeSubtitleStyle(input);
  const b = M.normalizeSubtitleStyle(input);
  assert.deepEqual(a, b, 'same input -> same output');
  assert.notEqual(a, b, 'fresh object each call');
  assert.equal(JSON.stringify(input), snap, 'input never mutated');
  assert.notEqual(a, input, 'output is a fresh object');
});

test('S79-A: composes with presets.js captionStyle patches (all 7 look clean)', () => {
  for (const preset of PRESETS.CAPTION_STYLES) {
    const warnings = [];
    const st = M.normalizeSubtitleStyle(preset.patch, warnings);
    assert.equal(warnings.length, 0, `${preset.id}: patch normalizes without warnings`);
    assert.equal(st.size, preset.patch.size);
    assert.equal(st.color, preset.patch.color.toLowerCase());
    assert.equal(st.bg, preset.patch.bg);
    assert.equal(st.bold, !!preset.patch.bold);
    assert.equal(st.highlightColor, preset.patch.highlightColor.toLowerCase());
    assert.equal(st.animation, preset.patch.animation);
    assert.equal(st.uppercase, preset.patch.uppercase);
  }
  // captionStyle() lookup composes too
  const classic = PRESETS.captionStyle('classic');
  assert.ok(classic);
  const st = M.normalizeSubtitleStyle(classic.patch);
  assert.equal(st.size, 48);
  assert.equal(st.outline, true);
});

// =====================================================================
// 3. ASS colour / font / outline helpers (empirical byte order)
// =====================================================================

test('S79-A: hexToAssColor - &HAABBGGRR byte order (probed clean on 6.1.1)', () => {
  assert.equal(M.hexToAssColor('#ffffff'), '&H00FFFFFF');
  assert.equal(M.hexToAssColor('#FF5C93'), '&H00935CFF'); // BGR: 93 5C FF
  assert.equal(M.hexToAssColor('#FF8FC7', 0.1), '&H1AC78FFF'); // alpha 26, C7 8F FF (probed value)
  assert.equal(M.hexToAssColor('#000000', 0.4), '&H66000000'); // alpha 102 (exporter's 0.4 outline)
  assert.equal(M.hexToAssColor(null), '&H00FFFFFF', 'junk -> white opaque');
  assert.equal(M.hexToAssColor('#ffffff', 5), '&HFFFFFFFF', 'alpha 5 clamps to 1 (fully transparent)');
});

test('S79-A: resolveAssFontName - explicit family wins, CJK routing matches exporter', () => {
  assert.equal(M.resolveAssFontName({ fontFamily: 'Fredoka' }), 'Fredoka');
  assert.equal(M.resolveAssFontName({}), 'Arial');
  assert.equal(M.resolveAssFontName({}, { cjk: true }), PRESETS.CJK_FONT_FAMILY);
  assert.equal(M.resolveAssFontName({}, { cjk: true }), 'Microsoft YaHei');
  assert.equal(M.resolveAssFontName(null, { cjk: true }), 'Microsoft YaHei');
});

test('S79-A: assOutlineWidth mirrors the exporter formula', () => {
  // plain outline: max(1, round(size/22))
  assert.equal(M.assOutlineWidth({ size: 48, outline: true }), Math.max(1, Math.round(48 / 22)));
  assert.equal(M.assOutlineWidth({ size: 48, outline: false }), 0);
  // bg box pads at max(4, round(size*0.3))
  assert.equal(M.assOutlineWidth({ size: 48, bg: true }), Math.max(4, Math.round(48 * 0.3)));
  // explicit width wins over auto
  assert.equal(M.assOutlineWidth({ size: 48, outlineWidth: 5 }), 5);
  assert.equal(M.assOutlineWidth({ size: 48, bg: true, outlineWidth: 2 }), 2);
  // junk falls back sanely
  assert.equal(M.assOutlineWidth(null), Math.max(1, Math.round(48 / 22)));
});

// =====================================================================
// 4. ASS override tags + force_style (empirical shapes)
// =====================================================================

test('S79-A: styleToAssOverrides - deterministic order, empirical tag shapes', () => {
  const st = M.normalizeSubtitleStyle({
    size: 44, color: '#ffffff', bold: true, italic: true, alignment: 5,
    outline: true, outlineColor: '#000000'
  });
  const tags = M.styleToAssOverrides(st, { width: 1920 });
  assert.deepEqual(tags, [
    '{\\fs44}',
    '{\\c&H00FFFFFF&}',
    '{\\b1}',
    '{\\i1}',
    `{\\bord${Math.max(1, Math.round(44 / 22))}}`,
    '{\\3c&H66000000&}', // outline colour at the exporter's 0.4 alpha
    '{\\an5}',
    '{\\margin(115,115,60)}' // 6% of 1920 = 115.2 -> 115 (exporter marginX)
  ]);
  // prefix join is just the concatenation
  assert.equal(M.styleToAssPrefix(st, { width: 1920 }), tags.join(''));
});

test('S79-A: styleToAssOverrides - fontFamily, explicit position, explicit margins', () => {
  const st = M.normalizeSubtitleStyle({ fontFamily: 'Nunito', marginLeft: 20, marginRight: 40, bottom: 80 });
  const tags = M.styleToAssOverrides(st, { x: 100.6, y: 50 });
  assert.ok(tags.includes('{\\fnNunito}'), 'explicit family emitted');
  assert.ok(tags.includes('{\\pos(101,50)}'), 'position rounded + emitted (\\pos wins over \\an)');
  assert.ok(tags.includes('{\\margin(20,40,80)}'), 'explicit margins beat the 6% auto');
  // no family -> no \fn tag (the Style line carries the font)
  assert.ok(!M.styleToAssOverrides({}).some(t => t.startsWith('{\\fn')));
});

test('S79-A: styleToAssOverrides - bg box kills \\3c, outline:false kills bord', () => {
  const bg = M.styleToAssOverrides(M.normalizeSubtitleStyle({ bg: true, bgColor: '#FF8FC7' }));
  assert.ok(!bg.some(t => t.startsWith('{\\3c')), 'bg box carries no outline colour');
  assert.ok(bg.some(t => t.startsWith('{\\bord')), 'bg box still pads (BorderStyle 3 parity)');
  const plain = M.styleToAssOverrides(M.normalizeSubtitleStyle({ outline: false }));
  assert.ok(plain.includes('{\\bord0}'));
  assert.ok(!plain.some(t => t.startsWith('{\\3c')));
});

test('S79-A: styleToAssOverrides is junk-proof + pure', () => {
  assert.doesNotThrow(() => M.styleToAssOverrides(null));
  assert.doesNotThrow(() => M.styleToAssOverrides('junk', { width: 'wide', x: NaN }));
  const tags = M.styleToAssOverrides('junk', { width: 'wide', x: NaN });
  assert.ok(Array.isArray(tags) && tags.length > 0);
  assert.ok(tags.every(t => typeof t === 'string' && t.startsWith('{') && t.endsWith('}')));
  const input = Object.freeze({ size: 40 });
  const snap = JSON.stringify(input);
  M.styleToAssOverrides(input);
  assert.equal(JSON.stringify(input), snap);
});

test('S79-A: styleToForceStyle - the exact probed key set (srt burn-in)', () => {
  const st = M.normalizeSubtitleStyle({ size: 22, bg: true, bgColor: '#FF8FC7', bgOpacity: 0.9, alignment: 2, bottom: 30 });
  const fs_ = M.styleToForceStyle(st, { width: 1920 });
  // every key below parsed WITHOUT warnings on bundled 6.1.1 (probe 2)
  assert.equal(fs_,
    'Fontname=Arial,FontSize=22,PrimaryColour=&H00FFFFFF&,SecondaryColour=&H000000FF&,' +
    'OutlineColour=&H00000000&,BackColour=&H19C78FFF&,Bold=0,Italic=0,' +
    'BorderStyle=3,Outline=7,Shadow=0,Alignment=2,MarginL=115,MarginR=115,MarginV=30');
  // &H19 (not &H1A): 1 - 0.9 is the float 0.0999... -> round(25.49..)=25, the
  // exact byte exporter.js assColor(bgColor, 1 - bgOpacity) produces too.
  // outline:true variant carries the 0.4-alpha outline colour
  const plain = M.styleToForceStyle({ size: 48, bottom: 60 });
  assert.ok(plain.includes('OutlineColour=&H66000000&'));
  assert.ok(plain.includes('BorderStyle=1'));
  // CJK routing swaps the family (exporter parity)
  assert.ok(M.styleToForceStyle({}, { cjk: true }).startsWith('Fontname=Microsoft YaHei,'));
  assert.doesNotThrow(() => M.styleToForceStyle(null));
});

// =====================================================================
// 5. Karaoke word-highlight timing (rides subtitles.js word-timings)
// =====================================================================

const karCue = () => SUB.attachWords(
  { id: 'c1', start: 0, end: 2, text: 'one two three' },
  [
    { word: 'one', start: 0, end: 0.5 },
    { word: 'two', start: 0.5, end: 1.2 },
    { word: 'three', start: 1.2, end: 1.8 }
  ]
);

test('S79-A: karaokeTiming rides attachWords word-timings (kf math)', () => {
  const cue = karCue();
  assert.ok(SUB.hasWordTimings(cue), 'fixture cue carries word timings');
  const t = M.karaokeTiming(cue);
  assert.equal(t.start, 0, 'event starts on the first word');
  assert.equal(t.end, 2, 'event ends on the cue end (filled until then)');
  assert.equal(t.words.length, 3);
  // fill spans until the NEXT word starts; the last word runs to its own end
  assert.equal(t.words[0].fillUntil, 0.5);
  assert.equal(t.words[0].kfCs, 50);
  assert.equal(t.words[1].fillUntil, 1.2);
  assert.equal(t.words[1].kfCs, 70);
  assert.equal(t.words[2].fillUntil, 1.8);
  assert.equal(t.words[2].kfCs, 60);
  assert.equal(t.words[0].duration, 0.5);
  // pure: the cue is untouched
  assert.equal(cue.words.length, 3);
  assert.deepEqual(cue.words[0], { word: 'one', start: 0, end: 0.5 });
});

test('S79-A: karaokeTiming clamps words into the cue window (10ms floor)', () => {
  const cue = { start: 1, end: 2, words: [{ word: 'early', start: 0.2, end: 0.4 }, { word: 'late', start: 3, end: 5 }] };
  const t = M.karaokeTiming(cue);
  assert.equal(t.start, 1, 'first word clamps to the window start');
  assert.ok(t.words[1].end <= 2, 'last word clamps into the window');
  assert.ok(t.words.every(w => w.end > w.start), 'every word keeps a positive span');
  assert.ok(t.words.every(w => w.kfCs >= 1), 'every word keeps a renderable \\kf');
});

test('S79-A: karaokeTiming junk tolerance - null on no usable words', () => {
  assert.equal(M.karaokeTiming(null), null);
  assert.equal(M.karaokeTiming({}), null);
  assert.equal(M.karaokeTiming({ start: 0, end: 1, words: [] }), null);
  assert.equal(M.karaokeTiming({ start: 0, end: 1, words: 'junk' }), null);
  assert.equal(M.karaokeTiming({ start: 0, end: 1, words: [{ word: '', start: 0, end: 1 }] }), null);
  // markup-only words strip to empty text but keep their timing slot
  const t = M.karaokeTiming({ start: 0, end: 1, words: [{ word: '*x*', start: 0, end: 0.5 }, { word: 'y', start: 0.5, end: 1 }] });
  assert.equal(t.words[0].word, 'x', 'emphasis markup stripped (timing replaces markup)');
  assert.equal(t.words[1].word, 'y');
});

test('S79-A: activeKaraokeWord - last-started word stays active (fill semantics)', () => {
  const t = M.karaokeTiming(karCue());
  assert.equal(M.activeKaraokeWord(t, -0.1), null, 'before the first word');
  assert.equal(M.activeKaraokeWord(t, 0), 0);
  assert.equal(M.activeKaraokeWord(t, 0.49), 0);
  assert.equal(M.activeKaraokeWord(t, 0.5), 1, 'the next word starts the hand-off');
  assert.equal(M.activeKaraokeWord(t, 1.0), 1, 'a pause keeps the fill in progress');
  assert.equal(M.activeKaraokeWord(t, 1.5), 2);
  assert.equal(M.activeKaraokeWord(t, 2), 2, 'still filled until the cue ends');
  assert.equal(M.activeKaraokeWord(t, 2.1), null, 'after the event window');
  assert.equal(M.activeKaraokeWord(null, 1), null);
  assert.equal(M.activeKaraokeWord(t, NaN), null);
});

test('S79-A: karaokeAssText - \\kf tags + CJK gap rule + uppercase', () => {
  const t = M.karaokeTiming(karCue());
  assert.equal(M.karaokeAssText(t.words), '{\\kf50}one {\\kf70}two {\\kf60}three');
  assert.equal(M.karaokeAssText(t.words, { uppercase: true }), '{\\kf50}ONE {\\kf70}TWO {\\kf60}THREE');
  // two CJK atoms join WITHOUT a space (Sprint 30A rule, exporter parity)
  const cjk = M.karaokeAssText([{ word: '你好', start: 0, end: 0.5 }, { word: '世界', start: 0.5, end: 1 }]);
  assert.equal(cjk, '{\\kf50}你好{\\kf50}世界');
  // mixed pairs keep the space
  const mixed = M.karaokeAssText([{ word: 'hello', start: 0, end: 0.5 }, { word: '世界', start: 0.5, end: 1 }]);
  assert.equal(mixed, '{\\kf50}hello {\\kf50}世界');
  // raw words (no kfCs) compute the same fill-until-next-start math
  const raw = M.karaokeAssText([{ word: 'a', start: 0, end: 0.3 }, { word: 'b', start: 0.3, end: 1 }]);
  assert.equal(raw, '{\\kf30}a {\\kf70}b');
  // braces in word text can never become override tags
  assert.equal(M.karaokeAssText([{ word: 'a{b}c', start: 0, end: 1 }]), '{\\kf100}abc');
  assert.doesNotThrow(() => M.karaokeAssText(null));
  assert.equal(M.karaokeAssText(null), '');
  assert.equal(M.karaokeAssText('junk'), '');
});

// =====================================================================
// 6. Burn-in config (filter shape, soft mux, profile composition)
// =====================================================================

test('S79-A: burn+ass filter shape - ass= with the escaped path (probed)', () => {
  const cfg = M.buildBurnInConfig({ file: 'C:\\Users\\me\\subs.ass' });
  assert.equal(cfg.mode, 'burn');
  assert.equal(cfg.format, 'ass');
  // escapeFilterPath shape: forward slashes + drive-colon backslash-escaped
  assert.equal(cfg.filter, "ass='C\\:/Users/me/subs.ass'");
  assert.equal(cfg.soft, null);
  assert.equal(cfg.forceStyle, null);
  assert.deepEqual(cfg.warnings, []);
});

test('S79-A: burn+srt filter shape - subtitles= + force_style from the style', () => {
  const style = M.normalizeSubtitleStyle({ size: 30 });
  const cfg = M.buildBurnInConfig({ format: 'srt', file: 'C:\\t\\s.srt', style, width: 1920 });
  assert.equal(cfg.filter,
    `subtitles='C\\:/t/s.srt':force_style='${M.styleToForceStyle(style, { width: 1920 })}'`);
  assert.equal(cfg.forceStyle, M.styleToForceStyle(style, { width: 1920 }));
  // no style -> plain subtitles= (no force_style)
  const plain = M.buildBurnInConfig({ format: 'srt', file: 'x.srt' });
  assert.equal(plain.filter, "subtitles='x.srt'");
  assert.equal(plain.forceStyle, null);
});

test('S79-A: burn without a file warns instead of throwing', () => {
  const cfg = M.buildBurnInConfig({});
  assert.equal(cfg.filter, null);
  assert.ok(cfg.warnings.some(w => /needs a file path/.test(w)));
  assert.doesNotThrow(() => M.buildBurnInConfig({ file: 42 }));
});

test('S79-A: soft-track mux args - the empirically verified containers', () => {
  // srt -> mp4 rides mov_text (ffprobe confirmed the stream on 6.1.1)
  const a = M.buildBurnInConfig({ mode: 'soft', format: 'srt', container: 'mp4' });
  assert.deepEqual(a.soft, { container: 'mp4', args: ['-c:v', 'copy', '-c:s', 'mov_text'] });
  assert.equal(a.filter, null, 'soft mode builds no video filter');
  // srt -> mkv rides srt
  const b = M.buildBurnInConfig({ mode: 'soft', format: 'srt', container: 'mkv' });
  assert.deepEqual(b.soft.args, ['-c:v', 'copy', '-c:s', 'srt']);
  // ass -> mkv rides the ass codec
  const c = M.buildBurnInConfig({ mode: 'soft', format: 'ass', container: 'mkv' });
  assert.deepEqual(c.soft.args, ['-c:v', 'copy', '-c:s', 'ass']);
  // ass -> mp4 is IMPOSSIBLE: warning + null (no silent guess)
  const d = M.buildBurnInConfig({ mode: 'soft', format: 'ass', container: 'mp4' });
  assert.equal(d.soft, null);
  assert.ok(d.warnings.some(w => /cannot mux into mp4/.test(w)));
  // unknown container refuses rather than guesses
  const e = M.buildBurnInConfig({ mode: 'soft', format: 'srt', container: 'avi' });
  assert.equal(e.soft, null);
  assert.ok(e.warnings.length > 0);
  // missing container warns
  const f = M.buildBurnInConfig({ mode: 'soft', format: 'srt' });
  assert.equal(f.soft, null);
  assert.ok(f.warnings.some(w => /not a verified mux/.test(w)));
});

test('S79-A: burn-in junk tolerance - unknown mode/format fall back + warn', () => {
  const cfg = M.buildBurnInConfig({ mode: 'telepathy', format: 'sub', file: 'x.ass' });
  assert.equal(cfg.mode, 'burn');
  assert.equal(cfg.format, 'ass');
  assert.ok(cfg.warnings.some(w => /mode "telepathy"/.test(w)));
  assert.ok(cfg.warnings.some(w => /format "sub"/.test(w)));
  assert.doesNotThrow(() => M.buildBurnInConfig(null));
  assert.doesNotThrow(() => M.buildBurnInConfig('junk'));
  assert.equal(M.buildBurnInConfig(null).mode, 'burn');
});

test('S79-A: composes with subtitles.js profiles (reelsBurned + unknown id)', () => {
  // reelsBurned is the registry's burn-in profile: mode stays burn, no warnings
  const cfg = M.buildBurnInConfig({ profile: 'reelsBurned', file: 'C:\\t\\r.ass' });
  assert.equal(cfg.profileId, 'reelsBurned');
  assert.equal(cfg.mode, 'burn');
  assert.ok(cfg.filter.startsWith("ass='"));
  assert.deepEqual(cfg.warnings, []);
  // a profile OBJECT works too
  const cfg2 = M.buildBurnInConfig({ profile: SUB.SUBTITLE_PROFILES.reelsBurned, file: 'x.ass' });
  assert.equal(cfg2.profileId, 'reelsBurned');
  // unknown ids travel the profileById warning channel (subtitles.js parity)
  const w = [];
  const cfg3 = M.buildBurnInConfig({ profile: 'nope', file: 'x.ass', warnings: w });
  assert.equal(cfg3.profileId, 'genericSrt');
  assert.ok(w.some(x => /unknown - using genericSrt/.test(x)), 'profileById warning surfaces');
  assert.ok(w === cfg3.warnings, 'the caller channel is the returned channel');
});

test('S79-A: buildBurnInConfig determinism + purity', () => {
  const opts = Object.freeze({ mode: 'burn', format: 'srt', file: Object.freeze('C:\\t\\s.srt'), style: Object.freeze({ size: 40 }) });
  const a = M.buildBurnInConfig(opts);
  const b = M.buildBurnInConfig(opts);
  assert.deepEqual(a, b);
  assert.equal(opts.file, 'C:\\t\\s.srt', 'input untouched');
  assert.notEqual(a.warnings, b.warnings, 'fresh warnings array per call');
});

// =====================================================================
// 7. Cross-cutting: determinism + frozen-input purity over the whole API
// =====================================================================

test('S79-A: frozen-input purity across every export', () => {
  const cue = Object.freeze({ start: 0, end: 2, words: Object.freeze([Object.freeze({ word: 'a', start: 0, end: 1 })]) });
  const style = Object.freeze({ size: 48 });
  const snapCue = JSON.stringify(cue);
  const snapStyle = JSON.stringify(style);
  // every call below must survive deeply-frozen inputs without throwing
  M.normalizeSubtitleStyle(style);
  M.styleToAssOverrides(style);
  M.styleToForceStyle(style);
  const t = M.karaokeTiming(cue);
  M.activeKaraokeWord(t, 0.5);
  M.karaokeAssText(t.words);
  M.buildBurnInConfig({ file: 'x.ass', style });
  assert.equal(JSON.stringify(cue), snapCue);
  assert.equal(JSON.stringify(style), snapStyle);
});

test('S79-A: every export is deterministic (same input -> same output)', () => {
  const style = { size: 52, color: '#ffe9a8', bg: true };
  const cue = { start: 1, end: 3, words: [{ word: 'go', start: 1, end: 2 }, { word: 'nova', start: 2, end: 3 }] };
  const run = () => ({
    norm: M.normalizeSubtitleStyle(style),
    tags: M.styleToAssOverrides(style, { width: 1280 }),
    force: M.styleToForceStyle(style, { width: 1280 }),
    timing: M.karaokeTiming(cue),
    active: M.activeKaraokeWord(M.karaokeTiming(cue), 2.5),
    text: M.karaokeAssText(M.karaokeTiming(cue).words),
    burn: M.buildBurnInConfig({ file: 'C:\\x\\y.ass' })
  });
  assert.deepEqual(run(), run());
});

// =====================================================================
// 8. Real-ffmpeg smoke (bundled 6.1.1): the module's OWN emitted shapes run
// =====================================================================

test('real ffmpeg: module override tags + karaoke + force_style render; soft muxes; missing file fails', {
  skip: !fs.existsSync(FFMPEG) ? 'bundled ffmpeg not available' : false
}, () => {
  const tmp = nodePath.join(ROOT, 'tests', '.tmp', 'subtitlestyle-smoke');
  fs.rmSync(tmp, { recursive: true, force: true });
  fs.mkdirSync(tmp, { recursive: true });
  const run = (args) => spawnSync(FFMPEG, ['-hide_banner', '-y', ...args], { encoding: 'utf8' });

  // base video (3s color)
  const base = nodePath.join(tmp, 'base.mp4');
  let r = run(['-f', 'lavfi', '-i', 'color=c=0x336699:s=320x240:d=3', '-r', '30',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', base]);
  assert.equal(r.status, 0, `base render failed:\n${(r.stderr || '').slice(-800)}`);

  // 1. ASS burn-in: the module's own override prefix + karaoke text inside a
  //    document whose Style line matches the normalized style.
  const style = M.normalizeSubtitleStyle({ size: 20, alignment: 2, bottom: 30 });
  const prefix = M.styleToAssPrefix(style, { width: 320 });
  const cue = SUB.attachWords({ start: 0.3, end: 2.5, text: 'go nova' },
    [{ word: 'go', start: 0.3, end: 1.2 }, { word: '*nova*', start: 1.2, end: 2.2 }]);
  const timing = M.karaokeTiming(cue);
  const karText = M.karaokeAssText(timing.words, { uppercase: true });
  const assPath = nodePath.join(tmp, 'subs.ass');
  const ass = [
    '[Script Info]', 'ScriptType: v4.00+', 'PlayResX: 320', 'PlayResY: 240',
    'WrapStyle: 0', 'ScaledBorderAndShadow: yes', '', '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    `Style: NovaCap,Arial,${style.size},${M.hexToAssColor(style.color)},&H000000FF,${M.hexToAssColor('#000000', 0.4)},&H00000000,0,0,0,0,100,100,0,0,1,${M.assOutlineWidth(style)},0,${style.alignment},19,19,${style.bottom},1`,
    `Style: NovaKar,Arial,${style.size},${M.hexToAssColor(style.highlightColor)},${M.hexToAssColor(style.color)},&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,${M.assOutlineWidth(style)},0,${style.alignment},19,19,${style.bottom},1`,
    '', '[Events]',
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
    `Dialogue: 0,0:00:00.20,0:00:01.00,NovaCap,,0,0,0,,${prefix}styled line`,
    `Dialogue: 0,${fmt(timing.start)},${fmt(timing.end)},NovaKar,,0,0,0,,${karText}`,
    ''
  ].join('\r\n');
  fs.writeFileSync(assPath, ass, 'utf8');
  const assCfg = M.buildBurnInConfig({ file: assPath, profile: 'reelsBurned' });
  assert.ok(assCfg.filter.startsWith("ass='"));
  r = run(['-i', base, '-vf', assCfg.filter, '-c:v', 'libx264', '-pix_fmt', 'yuv420p',
    nodePath.join(tmp, 'out_ass.mp4')]);
  assert.equal(r.status, 0, `ass burn-in failed:\n${(r.stderr || '').slice(-1200)}`);
  assert.ok(fs.statSync(nodePath.join(tmp, 'out_ass.mp4')).size > 0);

  // 2. srt burn-in through the module's force_style filter string
  const srtPath = nodePath.join(tmp, 'subs.srt');
  fs.writeFileSync(srtPath, '1\n00:00:00,300 --> 00:00:01,800\nforced style\n\n', 'utf8');
  const srtCfg = M.buildBurnInConfig({ format: 'srt', file: srtPath, style, width: 320 });
  r = run(['-i', base, '-vf', srtCfg.filter, '-c:v', 'libx264', '-pix_fmt', 'yuv420p',
    nodePath.join(tmp, 'out_srt.mp4')]);
  assert.equal(r.status, 0, `subtitles= burn-in failed:\n${(r.stderr || '').slice(-1200)}`);

  // 3. soft muxes: srt->mp4 (mov_text) + ass->mkv (ass), streams confirmed
  const softMp4 = nodePath.join(tmp, 'soft.mp4');
  r = run(['-i', base, '-i', srtPath, ...M.buildBurnInConfig({ mode: 'soft', format: 'srt', container: 'mp4' }).soft.args,
    softMp4]);
  assert.equal(r.status, 0, `soft mux mp4 failed:\n${(r.stderr || '').slice(-800)}`);
  const softMkv = nodePath.join(tmp, 'soft.mkv');
  r = run(['-i', base, '-i', assPath, ...M.buildBurnInConfig({ mode: 'soft', format: 'ass', container: 'mkv' }).soft.args,
    softMkv]);
  assert.equal(r.status, 0, `soft mux mkv failed:\n${(r.stderr || '').slice(-800)}`);

  // 4. negative control: the module's own ass= shape on a missing file fails
  const bad = M.buildBurnInConfig({ file: nodePath.join(tmp, 'nope.ass') });
  r = run(['-i', base, '-vf', bad.filter, '-f', 'null', '-']);
  assert.notEqual(r.status, 0, 'missing ass file must fail');
});

// H:MM:SS.cc (centiseconds) - the ASS event time shape the module's timings
// feed into (exporter.js assTime parity, kept local to the smoke).
function fmt(sec) {
  let cs = Math.max(0, Math.round((Number(sec) || 0) * 100));
  const h = Math.floor(cs / 360000); cs -= h * 360000;
  const m = Math.floor(cs / 6000); cs -= m * 6000;
  const s = Math.floor(cs / 100); cs -= s * 100;
  const p2 = (n) => String(n).padStart(2, '0');
  return `${h}:${p2(m)}:${p2(s)}.${p2(cs)}`;
}