// subtitlestyle.js - Sprint 79A (task-131): subtitle STYLING & burn-in engine.
// Pure ESM, deterministic, junk-tolerant. This module is ADDITIVE: it does not
// modify subtitles.js / presets.js / exporter.js (read-only shared engines).
// It composes with them instead:
//   - the style shape mirrors exporter.js DEFAULT_CAPTION (size/color/bottom/
//     outline/bg/bgColor/bgOpacity/animation/uppercase/font/highlightColor/
//     bold/on) and extends it with font family, outline width/colour, side
//     margins, alignment, italic and the karaoke switch;
//   - the karaoke model rides subtitles.js word-timings verbatim
//     (sanitizeWordTimings/stripEmphasis - the attachWords/hasWordTimings
//     shape produced by wordtiming.js), including its CJK inter-word gap rule
//     (isCjkChar) and its \kf centisecond math;
//   - presets.js captionStyle patches (CAPTION_STYLES[].patch) feed
//     normalizeSubtitleStyle unchanged, and CJK_FONT_FAMILY resolves the ASS
//     burn-in font for CJK events;
//   - subtitles.js SUBTITLE_PROFILES feed buildBurnInConfig (profile.burnIn
//     confirms the burn-in default; unknown ids travel the profileById
//     warning channel).
//
// EMPIRICAL FILTER VERIFICATION (house pattern; bundled FFmpeg 6.1.1-essentials
// via node_modules/ffmpeg-static, probed 2026-12-10 on the reference Windows
// machine - every shape below ran CLEAN, zero libass warnings on stderr):
//   - `ffmpeg -h filter=ass` (6.1.1): options filename/f, original_size,
//     fontsdir, alpha (bool), shaping (-1..1, default auto). Filter renders
//     ASS through libass.
//   - `ffmpeg -h filter=subtitles` (6.1.1): same core + charenc,
//     stream_index/si (-1..INT_MAX, default -1), force_style, wrap_unicode.
//   - real renders (all exit 0, frames verified to change = text painted):
//       ass='<escaped path>'                       (style + override tags)
//       subtitles='<escaped path>:force_style=...' (srt burn-in)
//       ass='<escaped path>' with {\fad \fn \fs \c \an8 \bord \shad \margin
//         \pos \b1 \i1 \3c&H..&} + {\kf<cs>} karaoke events
//       subtitles=...:force_style='Fontname=Arial,FontSize=22,
//         PrimaryColour=&H00FFFF&,SecondaryColour=&H000000FF&,
//         OutlineColour=&H66000000&,BackColour=&H1AC78FFF&,Bold=0,Italic=0,
//         BorderStyle=1,Outline=2,Shadow=0,Alignment=2,MarginL=20,MarginR=20,
//         MarginV=30'   (every key parsed - no warnings; BorderStyle=3 box
//         variant rendered too)
//   - soft-track muxes (exit 0, ffprobe confirms the subtitle stream):
//       -i video -i subs.srt -c:v copy -c:s mov_text  out.mp4   -> mov_text
//       -i video -i subs.ass -c:v copy -c:s ass       out.mkv   -> ass
//   - negative control: ass= on a missing file FAILS (non-zero exit).
//   - path escaping: filter paths go through escapeFilterPath (forward
//     slashes + drive-colon backslash-escape), the exact shape the probes ran.
//
// ASS colour convention (exporter.js parity): &HAABBGGRR - alpha byte first
// (00 opaque .. FF transparent), then BLUE, GREEN, RED. Override tags need
// BOTH ampersands ({\c&HBBGGRR&}); Style-line/force_style fields are probed
// with the trailing ampersand too (clean on 6.1.1).

import { clamp, normalizeColor, hexToRgb, escapeFilterPath } from './util.js';
import {
  sanitizeWordTimings, stripEmphasis, isCjkChar, profileById
} from './subtitles.js';
import { CJK_FONT_FAMILY } from './presets.js';

// ---------- style model ----------
// Mirrors exporter.js DEFAULT_CAPTION field-for-field (a project style that
// predates this module normalizes to the SAME numbers the drawtext/ASS paths
// use today), plus the S79-A extensions marked [+].
export const SUBTITLE_STYLE_DEFAULTS = Object.freeze({
  on: true,                 // exporter gate: only an explicit false turns off
  font: 'rounded',          // 'rounded' | 'ui' (drawtext-side families)
  fontFamily: '',           // [+] explicit family name (ASS \fn); '' = engine default
  size: 48,
  color: '#ffffff',
  highlightColor: '#FF5C93', // emphasis + karaoke fill accent (Sprint 2 shape)
  outline: true,
  outlineWidth: 0,          // [+] 0 = auto (exporter formula, see assOutlineWidth)
  outlineColor: '#000000',  // [+] ASS \3c colour (exporter hardcodes this)
  bg: false,
  bgColor: '#FF8FC7',
  bgOpacity: 0.9,
  bottom: 60,               // bottom margin, px at PlayRes height
  marginLeft: null,         // [+] null = auto (6% of width, exporter marginX)
  marginRight: null,        // [+]
  alignment: 2,             // [+] ASS \an1..9; 2 = bottom-center (exporter default)
  bold: false,
  italic: false,            // [+]
  uppercase: false,
  animation: 'fade',        // none | fade | pop | slideup (TITLE_ANIM_IDS parity)
  karaoke: 'auto'           // [+] 'auto' = word-timed cues burn as \kf karaoke
});                          //               (exporter behaviour); 'off' ignores words

export const SUBTITLE_FONT_IDS = Object.freeze(['rounded', 'ui']);
export const SUBTITLE_ANIM_IDS = Object.freeze(['none', 'fade', 'pop', 'slideup']);

// ASS alignment codes \an1..\an9 (3x3 grid, 1=bottom-left .. 9=top-right).
export const SUBTITLE_ALIGNMENTS = Object.freeze([
  { n: 1, label: 'Bottom left' }, { n: 2, label: 'Bottom center' }, { n: 3, label: 'Bottom right' },
  { n: 4, label: 'Middle left' }, { n: 5, label: 'Middle center' }, { n: 6, label: 'Middle right' },
  { n: 7, label: 'Top left' }, { n: 8, label: 'Top center' }, { n: 9, label: 'Top right' }
]);
export const SUBTITLE_ALIGNMENT_IDS = Object.freeze(SUBTITLE_ALIGNMENTS.map(a => a.n));

// ---------- burn-in model ----------
// burn  = the pixels are part of the video (ass=/subtitles= filter in the
//         render graph - what the app does today);
// soft  = a separate subtitle STREAM muxed beside the video (player-chosen,
//         editable; container-constrained - see softTrackArgs).
export const BURN_MODES = Object.freeze(['burn', 'soft']);
export const BURN_MODE_IDS = Object.freeze(['burn', 'soft']);
export const BURN_FORMATS = Object.freeze(['ass', 'srt']);
export const ASS_DEFAULT_FONT = 'Arial'; // exporter's ASS Style Fontname default

const clampNum = (v, lo, hi, fallback) => {
  const n = Number(v);
  if (!Number.isFinite(n)) return { value: fallback, junk: v != null && v !== '' };
  return { value: clamp(n, lo, hi), junk: false };
};

// Colour channel mirroring util.js normalizeColor + exporter.js colorOf:
// valid -> normalised string; invalid non-empty -> fallback + warning.
function colorField(raw, fallback, label, warnings) {
  const s = String(raw == null ? '' : raw).trim();
  if (!s) return fallback;
  if (/^#[0-9a-fA-F]{3}$/.test(s) || /^#[0-9a-fA-F]{6}$/.test(s) ||
      /^#[0-9a-fA-F]{8}$/.test(s) || /^[a-zA-Z]{3,20}$/.test(s)) {
    return normalizeColor(s, fallback);
  }
  warnings.push(`subtitle style: ${label}: ignoring invalid colour ${JSON.stringify(String(raw))}`);
  return fallback;
}

function boolField(raw, fallback) {
  if (raw === undefined || raw === null) return fallback;
  return !!raw;
}

// Normalise a subtitle style (project.subtitleStyle, a CAPTION_STYLES patch,
// or junk) into the full model. PURE: returns a NEW object, never mutates the
// input; junk values fall back to the defaults and push onto the optional
// `warnings` array (the codebase's established warning channel, cf.
// profileById/colorOf). Deterministic: same input -> same output.
export function normalizeSubtitleStyle(style, warnings) {
  const warn = Array.isArray(warnings) ? warnings : [];
  const s = style && typeof style === 'object' && !Array.isArray(style) ? style : {};
  if (style != null && (typeof style !== 'object' || Array.isArray(style))) {
    warn.push(`subtitle style: ignoring non-object style ${JSON.stringify(String(style))}`);
  }
  const d = SUBTITLE_STYLE_DEFAULTS;

  // font preset: exporter maps anything that is not 'rounded' to 'ui'; we keep
  // that mapping but flag genuine junk.
  let font = d.font;
  if (typeof s.font === 'string' && s.font.trim()) {
    const f = s.font.trim().toLowerCase();
    if (f === 'rounded') font = 'rounded';
    else if (f === 'ui') font = 'ui';
    else { warn.push(`subtitle style: font "${f.slice(0, 40)}" is unknown - using ui`); font = 'ui'; }
  }

  // explicit family name: braces would be parsed as override tags by libass,
  // control characters never belong in a font name.
  let fontFamily = '';
  if (typeof s.fontFamily === 'string') {
    fontFamily = s.fontFamily
      .replace(/[{}]/g, '')
      .replace(/[\u0000-\u001F\u007F]/g, '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 64);
  }

  const sizeR = clampNum(s.size, 8, 288, d.size);
  if (sizeR.junk && s.size != null) warn.push(`subtitle style: size ${JSON.stringify(String(s.size))} is not a number - using ${d.size}`);
  const size = Math.round(sizeR.value);

  const bottomR = clampNum(s.bottom, 0, 100000, d.bottom);
  if (bottomR.junk && s.bottom != null) warn.push(`subtitle style: bottom ${JSON.stringify(String(s.bottom))} is not a number - using ${d.bottom}`);

  const bgOpacityR = clampNum(s.bgOpacity, 0, 1, d.bgOpacity);
  if (bgOpacityR.junk && s.bgOpacity != null) warn.push(`subtitle style: bgOpacity ${JSON.stringify(String(s.bgOpacity))} out of range - using ${d.bgOpacity}`);

  const outlineWidthR = clampNum(s.outlineWidth, 0, 100, 0);
  if (outlineWidthR.junk && s.outlineWidth != null) warn.push(`subtitle style: outlineWidth ${JSON.stringify(String(s.outlineWidth))} is not a number - using auto`);

  // side margins: absent/null/junk -> null (auto = 6% of width, exporter marginX)
  const marginField = (raw, label) => {
    if (raw == null || raw === '') return null;
    const n = Number(raw);
    if (!Number.isFinite(n) || n < 0) {
      warn.push(`subtitle style: ${label} ${JSON.stringify(String(raw))} is invalid - using auto`);
      return null;
    }
    return Math.round(n);
  };

  let alignment = d.alignment;
  if (s.alignment != null && s.alignment !== '') {
    const a = Math.floor(Number(s.alignment));
    if (Number.isFinite(a) && a >= 1 && a <= 9) alignment = a;
    else warn.push(`subtitle style: alignment ${JSON.stringify(String(s.alignment))} is not 1-9 - using 2`);
  }

  let karaoke = d.karaoke;
  if (typeof s.karaoke === 'string' && s.karaoke.trim()) {
    const k = s.karaoke.trim().toLowerCase();
    if (k === 'auto' || k === 'off') karaoke = k;
    else { warn.push(`subtitle style: karaoke "${k.slice(0, 40)}" is unknown - using auto`); }
  }

  let animation = d.animation;
  if (typeof s.animation === 'string' && s.animation.trim()) {
    const a = s.animation.trim();
    if (SUBTITLE_ANIM_IDS.includes(a)) animation = a;
    else warn.push(`subtitle style: animation "${a.slice(0, 40)}" is unknown - using fade`);
  }

  return {
    on: s.on === false ? false : true, // exporter gate: only an explicit false disables
    font,
    fontFamily,
    size,
    color: colorField(s.color, d.color, 'color', warn),
    highlightColor: colorField(s.highlightColor, d.highlightColor, 'highlightColor', warn),
    outline: s.outline === false ? false : true, // exporter: outline !== false
    outlineWidth: Math.round(outlineWidthR.value),
    outlineColor: colorField(s.outlineColor, d.outlineColor, 'outlineColor', warn),
    bg: boolField(s.bg, d.bg),
    bgColor: colorField(s.bgColor, d.bgColor, 'bgColor', warn),
    bgOpacity: Math.round(bgOpacityR.value * 1000) / 1000,
    bottom: Math.round(bottomR.value),
    marginLeft: marginField(s.marginLeft, 'marginLeft'),
    marginRight: marginField(s.marginRight, 'marginRight'),
    alignment,
    bold: boolField(s.bold, d.bold),
    italic: boolField(s.italic, d.italic),
    uppercase: boolField(s.uppercase, d.uppercase),
    animation,
    karaoke
  };
}

// ---------- ASS colour + font helpers (exporter.js parity) ----------
const p2hex = (n) => {
  const v = Math.max(0, Math.min(255, Math.round(Number(n) || 0)));
  return v.toString(16).padStart(2, '0').toUpperCase();
};

// &HAABBGGRR (alpha 00 opaque .. FF transparent), then B, G, R - the exact
// byte order exporter.js assColor emits and the 6.1.1 probes consumed.
export function hexToAssColor(hex, alpha = 0) {
  const { r, g, b } = hexToRgb(hex); // hexToRgb normalises + falls back to white
  const a = Math.round(clamp(Number(alpha) || 0, 0, 1) * 255);
  return `&H${p2hex(a)}${p2hex(b)}${p2hex(g)}${p2hex(r)}`;
}

// ASS Fontname resolution: an explicit style fontFamily wins; otherwise the
// exporter's per-script routing (CJK events burn with CJK_FONT_FAMILY = the
// first entry of subtitles.js CJK_FONT_FALLBACK, Latin with Arial).
export function resolveAssFontName(style, opts = {}) {
  const st = style && typeof style === 'object' ? style : {};
  if (typeof st.fontFamily === 'string' && st.fontFamily.trim()) return st.fontFamily.trim();
  return opts.cjk ? CJK_FONT_FAMILY : ASS_DEFAULT_FONT;
}

// Outline width, exporter.js formula: the bg box pads at max(4, size*0.3),
// a plain outline is max(1, size/22), outline:false kills the border.
export function assOutlineWidth(style) {
  const st = style && typeof style === 'object' ? style : SUBTITLE_STYLE_DEFAULTS;
  const size = Math.max(8, Math.round(Number(st.size) || SUBTITLE_STYLE_DEFAULTS.size));
  const explicit = Math.round(Number(st.outlineWidth) || 0);
  if (explicit > 0) return Math.min(100, explicit);
  if (st.bg) return Math.max(4, Math.round(size * 0.3));
  return st.outline === false ? 0 : Math.max(1, Math.round(size / 22));
}

// ---------- ASS override tags (styleToAssOverrides) ----------
// Deterministic tag order: font, size, colour, bold, italic, border, outline
// colour, alignment, position, margins. Each tag is a complete {...} block
// (libass accepts separate blocks - probed). Only values the style actually
// carries are emitted, so a default style produces a minimal prefix.
export function styleToAssOverrides(style, opts = {}) {
  const st = normalizeSubtitleStyle(style);
  const tags = [];
  if (st.fontFamily) tags.push(`{\\fn${st.fontFamily}}`);
  tags.push(`{\\fs${st.size}}`);
  tags.push(`{\\c${hexToAssColor(st.color)}&}`);
  if (st.bold) tags.push('{\\b1}');
  if (st.italic) tags.push('{\\i1}');
  const bord = assOutlineWidth(st);
  tags.push(`{\\bord${bord}}`);
  // \3c only when a border is actually painted; the exporter's 0.4 alpha on
  // the outline colour is the probed look (bg boxes carry no outline colour).
  if (bord > 0 && !st.bg) {
    tags.push(`{\\3c${hexToAssColor(st.outlineColor, 0.4)}&}`);
  }
  tags.push(`{\\an${st.alignment}}`);
  // explicit position wins over alignment (libass: \pos overrides \an)
  const x = Number(opts.x), y = Number(opts.y);
  if (Number.isFinite(x) && Number.isFinite(y)) {
    tags.push(`{\\pos(${Math.round(x)},${Math.round(y)})}`);
  }
  // margins: explicit values, else the exporter's 6%-of-width auto (needs width)
  const W = Number(opts.width);
  const auto = Number.isFinite(W) && W > 0 ? Math.round(W * 0.06) : 0;
  const ml = st.marginLeft != null ? st.marginLeft : auto;
  const mr = st.marginRight != null ? st.marginRight : auto;
  tags.push(`{\\margin(${ml},${mr},${st.bottom})}`);
  return tags;
}

// Convenience: the overrides joined into one embeddable prefix string.
export function styleToAssPrefix(style, opts = {}) {
  return styleToAssOverrides(style, opts).join('');
}

// force_style for the subtitles= filter (srt burn-in). Key set + value shapes
// probed clean on 6.1.1 (header): every key below parsed without warnings.
// Mirrors the exporter's Style-line derivations (BorderStyle 3 for the bg
// box, outline formula, BackColour = bgColor at 1-bgOpacity opacity).
export function styleToForceStyle(style, opts = {}) {
  const st = normalizeSubtitleStyle(style);
  const W = Number(opts.width);
  const auto = Number.isFinite(W) && W > 0 ? Math.round(W * 0.06) : 0;
  const ml = st.marginLeft != null ? st.marginLeft : auto;
  const mr = st.marginRight != null ? st.marginRight : auto;
  const bord = assOutlineWidth(st);
  const borderStyle = st.bg ? 3 : 1;
  const outlineColor = (bord > 0 && !st.bg) ? hexToAssColor(st.outlineColor, 0.4) : '&H00000000';
  const backColor = hexToAssColor(st.bgColor, 1 - clamp(st.bgOpacity, 0, 1));
  const parts = [
    `Fontname=${resolveAssFontName(st, { cjk: !!opts.cjk })}`,
    `FontSize=${st.size}`,
    `PrimaryColour=${hexToAssColor(st.color)}&`,
    `SecondaryColour=&H000000FF&`, // unused by non-karaoke srt; NovaCap parity
    `OutlineColour=${outlineColor}&`,
    `BackColour=${backColor}&`,
    `Bold=${st.bold ? 1 : 0}`,
    `Italic=${st.italic ? 1 : 0}`,
    `BorderStyle=${borderStyle}`,
    `Outline=${bord}`,
    `Shadow=0`,
    `Alignment=${st.alignment}`,
    `MarginL=${ml}`,
    `MarginR=${mr}`,
    `MarginV=${st.bottom}`
  ];
  return parts.join(',');
}

// ---------- karaoke word-highlight timing model ----------
// Rides subtitles.js word-timings (cue.words = [{word, start, end}] in
// timeline seconds - the attachWords/hasWordTimings shape). Timing is PURE:
// no clocks, no rendering, no mutation. Semantics mirror exporter.js
// assKaraokeDialogue/clampWordsToWindow:
//   - word times clamp into the cue window; a clamped-to-zero span gets a
//     10ms floor so every word keeps a renderable \kf duration;
//   - word i's fill spans until word i+1 STARTS (the last word: until its own
//     end), so every fill boundary lands exactly on the next word's start
//     while a pause leaves the previous word's fill in progress;
//   - the event window is [first word start, max(cue end, first start + 0.01)]
//     - the caption stays fully filled from the last word's end until the cue
//     ends;
//   - *emphasis* markup inside word atoms is stripped (the timing highlight
//     REPLACES markup emphasis on word-timed cues - exporter precedence).
const KARAOKE_MIN_SPAN = 0.01; // 10ms floor (exporter clampWordsToWindow parity)

export function karaokeTiming(cue) {
  const c = cue && typeof cue === 'object' ? cue : null;
  if (!c) return null;
  let start = Number(c.start);
  let end = Number(c.end);
  if (!Number.isFinite(start) || start < 0) start = 0;
  if (!Number.isFinite(end) || end <= start) end = start + 1;
  const words = sanitizeWordTimings(c.words); // subtitles.js: junk-proof, capped
  if (!words.length) return null;
  // clamp into the cue window (exporter clampWordsToWindow parity)
  const clamped = [];
  for (const w of words) {
    let s = clamp(w.start, start, end);
    let e = clamp(w.end, start, end);
    if (e - s < KARAOKE_MIN_SPAN) e = Math.min(end, s + KARAOKE_MIN_SPAN);
    if (e <= s) { s = Math.max(start, end - KARAOKE_MIN_SPAN); e = end; }
    clamped.push({ word: w.word, start: s, end: e });
  }
  const out = [];
  for (let i = 0; i < clamped.length; i++) {
    const w = clamped[i];
    const text = stripEmphasis(w.word); // markup stripped (exporter precedence)
    const fillUntil = i + 1 < clamped.length ? clamped[i + 1].start : w.end;
    const kfCs = Math.max(1, Math.round((fillUntil - w.start) * 100));
    out.push({
      word: text,
      start: w.start,
      end: w.end,
      fillUntil,
      kfCs,
      duration: Math.round((w.end - w.start) * 1000) / 1000
    });
  }
  const evStart = out[0].start;
  const evEnd = Math.max(end, evStart + KARAOKE_MIN_SPAN);
  return { start: evStart, end: evEnd, words: out };
}

// Which word is active at timeline second t (null outside the event window).
// Karaoke fill semantics: the LAST word that has started stays active until
// the next one starts (a pause keeps its fill in progress); before the first
// word or after the event window nothing is active.
export function activeKaraokeWord(timing, t) {
  if (!timing || !Array.isArray(timing.words) || !timing.words.length) return null;
  const time = Number(t);
  if (!Number.isFinite(time)) return null;
  if (time < timing.start || time > timing.end) return null;
  let idx = null;
  for (let i = 0; i < timing.words.length; i++) {
    if (timing.words[i].start <= time) idx = i;
    else break;
  }
  return idx;
}

// libass reads {...} as override tags, so user text may never contribute
// braces; control characters (other than the \N hard breaks we add ourselves)
// are stripped as well - exporter.js assTextSafe parity.
function assTextSafe(t) {
  return String(t == null ? '' : t)
    .replace(/[{}]/g, '')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .trim();
}

// Karaoke event text: every word wrapped in {\kf<centiseconds>}, libass fills
// it from SecondaryColour (unfilled) to PrimaryColour (fill progress). The
// inter-word gap follows the Sprint 30A CJK rule: a space is kept UNLESS both
// neighbours are CJK atoms (CJK scripts carry no inter-word spaces) -
// exporter.js assKaraokeDialogue parity. Accepts karaokeTiming().words (uses
// the precomputed kfCs) or raw [{word, start, end}] (computes the same math).
export function karaokeAssText(words, opts = {}) {
  const list = Array.isArray(words) ? words : [];
  const uppercase = !!opts.uppercase;
  let out = '';
  let lastText = '';
  for (let i = 0; i < list.length; i++) {
    const w = list[i];
    if (!w || typeof w !== 'object') continue;
    let t = assTextSafe(w.word);
    if (uppercase) t = t.toUpperCase();
    if (!t) continue;
    if (lastText) {
      const prevCh = [...lastText].pop();
      const nextCh = [...t][0];
      const cjkPair = prevCh != null && nextCh != null && isCjkChar(prevCh) && isCjkChar(nextCh);
      if (!cjkPair) out += ' ';
    }
    lastText = t;
    let cs = Math.round(Number(w.kfCs));
    if (!Number.isFinite(cs) || cs < 1) {
      // raw words: same fill-until-next-start math as karaokeTiming
      let start = Number(w.start), end = Number(w.end);
      if (!Number.isFinite(start)) start = 0;
      if (!Number.isFinite(end) || end <= start) end = start + KARAOKE_MIN_SPAN;
      const next = i + 1 < list.length && Number.isFinite(Number(list[i + 1].start))
        ? Number(list[i + 1].start) : end;
      cs = Math.max(1, Math.round((Math.max(next, start) - start) * 100));
    }
    out += `{\\kf${cs}}${t}`;
  }
  return out;
}

// ---------- burn-in config ----------
// Soft-track mux args per (format, container). Empirically verified on the
// bundled 6.1.1 (header): srt->mp4 rides mov_text, ass->mkv rides the ass
// codec; mp4 CANNOT carry an ASS stream (warning + null). Containers other
// than the verified set are refused rather than guessed.
export function softTrackArgs(format, container, warnings) {
  const warn = Array.isArray(warnings) ? warnings : [];
  const fmt = format === 'srt' ? 'srt' : 'ass';
  const c = String(container == null ? '' : container).toLowerCase().replace(/^\./, '');
  if (fmt === 'srt') {
    if (c === 'mp4' || c === 'mov' || c === 'm4v') {
      return { container: c, args: ['-c:v', 'copy', '-c:s', 'mov_text'] };
    }
    if (c === 'mkv') {
      return { container: c, args: ['-c:v', 'copy', '-c:s', 'srt'] };
    }
    warn.push(`subtitle soft track: srt into ".${c || '?'}" is not a verified mux - use mp4/mov/m4v (mov_text) or mkv (srt)`);
    return null;
  }
  // ass
  if (c === 'mkv') {
    return { container: c, args: ['-c:v', 'copy', '-c:s', 'ass'] };
  }
  if (c === 'mp4' || c === 'mov' || c === 'm4v') {
    warn.push('subtitle soft track: an ASS stream cannot mux into mp4/mov/m4v - use an mkv container or burn in');
    return null;
  }
  warn.push(`subtitle soft track: ass into ".${c || '?'}" is not a verified mux - use mkv (ass codec)`);
  return null;
}

// Build the burn-in configuration. PURE string/object generation - it never
// spawns ffmpeg; the caller (export path) feeds `filter` into the render
// graph or `soft.args` into the mux. Deterministic; junk-tolerant through the
// warnings channel (opts.warnings, or the returned config.warnings).
//   opts: { mode = 'burn', format = 'ass', file, style, width, height,
//           container, profile, warnings }
//     mode    'burn' (ass=/subtitles= filter) | 'soft' (subtitle stream mux)
//     format  'ass' | 'srt' (burn: ass filter needs .ass, srt goes through
//             subtitles= + force_style; soft: container-constrained)
//     file    the subtitle file path (burn requires it; soft infers container)
//     style   a style (raw or normalized) - srt burn builds force_style from it
//     width   frame width px - auto side margins (6%) when style margins are null
//     container  soft-track OUTPUT container ('mp4'/'mkv'/...; required in
//             soft mode - the subtitle file's own extension is not it)
//     profile subtitles.js profile id/object - composition point: a profile
//             carrying burnIn:true confirms the burn-in default; unknown ids
//             travel the profileById warning channel
export function buildBurnInConfig(opts = {}) {
  const o = opts && typeof opts === 'object' ? opts : {};
  const warnings = Array.isArray(o.warnings) ? o.warnings : [];

  let mode = typeof o.mode === 'string' ? o.mode.trim().toLowerCase() : '';
  if (!mode) mode = 'burn';
  else if (!BURN_MODE_IDS.includes(mode)) {
    warnings.push(`subtitle burn-in: mode "${mode.slice(0, 40)}" is unknown - using burn`);
    mode = 'burn';
  }

  let format = typeof o.format === 'string' ? o.format.trim().toLowerCase() : '';
  if (!format) format = 'ass';
  else if (!BURN_FORMATS.includes(format)) {
    warnings.push(`subtitle burn-in: format "${format.slice(0, 40)}" is unknown - using ass`);
    format = 'ass';
  }

  // profile composition (subtitles.js SUBTITLE_PROFILES): resolves + warns on
  // unknown ids; profile.burnIn === true is the registry's own confirmation
  // that this profile burns (reelsBurned) - the default mode already agrees,
  // so nothing is overridden, the profile is simply recorded.
  let profileId = '';
  if (o.profile != null && o.profile !== '') {
    const p = profileById(
      typeof o.profile === 'string' ? o.profile : (o.profile && typeof o.profile.id === 'string' ? o.profile.id : ''),
      warnings
    );
    profileId = p.id;
  }

  const file = typeof o.file === 'string' ? o.file.trim() : '';
  let filter = null;
  let forceStyle = null;
  let soft = null;

  if (mode === 'burn') {
    if (!file) {
      warnings.push('subtitle burn-in: mode "burn" needs a file path - no filter built');
    } else {
      const escPath = escapeFilterPath(file); // forward slashes + \: drive colon
      if (format === 'ass') {
        filter = `ass='${escPath}'`;
      } else {
        // srt burn-in: subtitles= carries the style via force_style when a
        // style is supplied (the exact probed shape, header).
        filter = `subtitles='${escPath}'`;
        if (o.style != null) {
          forceStyle = styleToForceStyle(o.style, { width: o.width, cjk: !!o.cjk });
          filter += `:force_style='${forceStyle}'`;
        }
      }
    }
  } else {
    // The container is the OUTPUT video container (opts.container), never the
    // subtitle file's own extension - an mp4 soft track is chosen by where the
    // mux lands, not by the .srt/.ass name.
    const container = typeof o.container === 'string' ? o.container.trim().toLowerCase().replace(/^\./, '') : '';
    soft = softTrackArgs(format, container, warnings);
  }

  return {
    mode,
    format,
    file,
    profileId,
    filter,        // burn-in filter fragment for the render graph (null in soft mode)
    forceStyle,    // srt burn-in force_style value (null otherwise)
    soft,          // { container, args } soft-track mux (null in burn mode)
    warnings
  };
}