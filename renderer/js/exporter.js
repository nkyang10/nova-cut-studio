// exporter.js - builds the ffmpeg filter graph and runs the export.
// DOM-free except runExport(): the CLI imports the graph builder directly.
import { state, clipEnd } from './store.js';
import {
  escapeFilterPath, fontFor, TRANSITION_LIST, FIT_IDS,
  TITLE_ANIM_IDS, clamp, normalizeColor, hexToRgb
} from './util.js';
import {
  wrapSubText, parseEmphasis, hasEmphasis, stripEmphasis, wrapSubRuns,
  hasWordTimings, sanitizeWordTimings, hasCjk,
  // Sprint 30A (task-61): CJK-aware wrapping + export profiles
  wrapSubRunsCjk, breakCjkLine, isCjkChar, profileById, profileMaxLineChars
} from './subtitles.js';
import { VOICE_PRESETS } from './validate.js';
// Sprint 40B (task-79): the S40-A audio chain engine (commit 744994b) emits
// the per-track filter strings the 🎛 Audio chain card edits. audiochain.js
// is dependency-free by contract (it imports nothing), so this import cannot
// create a cycle; chainToFilters normalizes internally, so a hand-edited
// junk entry can never leak an invalid option into the graph.
import { chainToFilters } from './audiochain.js';
// Sprint 19A (task-43): the CJK caption family for the ASS burn-in path (the
// drawtext side routes through util.js fontFor, which already maps CJK text
// to the Microsoft YaHei font file). presets.js is pure data - no cycle.
import { CJK_FONT_FAMILY } from './presets.js';
import { keyframeExpr } from './keyframes.js';
import { buildColorFilters, lutById } from './color.js';
// Sprint 15B (task-32): encoder argv shapes come from the shipped engine, not
// from this module - encoderArgs() is the single source of truth for the
// per-vendor fragments (its header documents the flag choices). Sprint 15D
// (task-38): the runtime-fallback check uses HW_PREFERENCE_ALL (the frozen
// H.264 list + the HEVC/AV1 hardware variants) so a failed hevc_nvenc /
// av1_nvenc / hevc_qsv / av1_qsv retries with libx264 exactly like the H.264
// families. exporter.js is already an ESM renderer module importing sibling
// engines, so the import is direct (no mirror needed here; main.js's CJS
// probe mirror is separate).
import { encoderArgs, HW_PREFERENCE_ALL } from './encoders.js';
// Sprint 77B (task-132): the S77-A kinetic-typography engine (kinetictext.js
// - READ-ONLY). The ADDITIVE titleFilter cases delegate the NEW kinetic ids
// to the engine's generators (the engine header's documented wiring):
// animationSpecToDrawtext shapes the single-filter alpha/x/y/fontsize
// expressions, typewriterSteps/staggerSteps shape the chained per-step
// drawtext filters. kinetictext.js imports nothing (pure ESM), so this import
// cannot create a cycle. LEGACY ids (none/fade/pop/slideup) never ride it -
// they keep the animationExprs() path byte-identically, and unknown ids keep
// falling back to 'fade' exactly like TITLE_ANIM_IDS does today.
import {
  KINETIC_ANIMATIONS, KINETIC_LEGACY_IDS, KINETIC_DEFAULTS,
  animationSpecToDrawtext, typewriterSteps, staggerSteps
} from './kinetictext.js';
// Sprint 81B (task-139): the S81-A text-effects engine (texteffects.js -
// READ-ONLY, commit 7189435). The ADDITIVE title cases ride the engine's
// generators exactly as its header's "additive exporter wiring" section
// documents: effectToDrawtext() shapes the shadow/stroke/rectangular-box
// option fragments, the rounded background detours through
// effectToAssOverrides()'s \p1 vector drawing (its own ass= stage BELOW the
// text - drawtext's box is rectangular), and the gradient fill rides the
// gradientTextGraph() composite (gradients source + white-on-black mask +
// alphamerge + overlay - drawtext takes ONE colour and libass has no
// gradient tag, so the composite is the verified path). texteffects.js
// imports only util.js + subtitlestyle.js (both already imported here), so
// this import cannot create a cycle. A clip WITHOUT the additive
// clip.title.effects carrier normalizes to every slot off (or carries no
// carrier at all), so the title filter/command stays BYTE-IDENTICAL to
// today's graph (the S77-B additive precedent).
import {
  normalizeTextEffects, effectToDrawtext, effectToAssOverrides
} from './texteffects.js';

const DEFAULT_TITLE = {
  on: false, text: '', x: 960, y: 540, size: 64, color: '#ffffff',
  animation: 'fade', bg: false, bgColor: '#FF8FC7', bgOpacity: 0.9, uppercase: false, font: 'rounded'
};
const COLOR_RE = /^(#[0-9a-fA-F]{3,8}|[a-zA-Z]{3,20})(@[0-9]*\.?[0-9]+)?$/;
const DEFAULT_CAPTION = {
  size: 48, color: '#ffffff', bottom: 60, outline: true, bg: false,
  bgColor: '#FF8FC7', bgOpacity: 0.9, animation: 'fade', uppercase: false,
  font: 'rounded', highlightColor: '#FF5C93'
};

function num(v, fallback) {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

// keep user colours from injecting extra filter options
function colorOf(v, fallback, warnings, label) {
  const s = String(v == null ? '' : v).trim();
  if (COLOR_RE.test(s)) return s;
  if (s) warnings.push(`${label}: ignoring invalid colour ${JSON.stringify(String(v))}`);
  return fallback;
}

function mediaFor(project, id) {
  return (project.media || []).find(m => m && m.id === id) || null;
}

function sortedClips(track) {
  return [...(track.clips || [])].sort((a, b) => a.start - b.start);
}

const round2 = (n) => Math.round(n * 100) / 100;
const round3 = (n) => Math.round(n * 1000) / 1000;

// ffmpeg atempo accepts 0.5..2.0 per instance; chain for extremes.
// Throws for non-finite / non-positive speeds so the caller can skip the clip
// instead of spinning forever (review R10).
function atempoChain(speed) {
  const s0 = Number(speed);
  if (!Number.isFinite(s0) || s0 <= 0) throw new Error(`invalid speed ${speed}`);
  const parts = [];
  let s = s0;
  while (s > 2) { parts.push(2); s /= 2; if (parts.length > 60) throw new Error(`speed ${speed} out of range`); }
  while (s < 0.5) { parts.push(0.5); s /= 0.5; if (parts.length > 60) throw new Error(`speed ${speed} out of range`); }
  parts.push(Math.round(s * 1000) / 1000);
  return parts.map(p => `atempo=${p}`).join(',');
}

// ---------- text preparation (shared by collectTexts and the graph) ----------
// Font-family resolution shared with the preview (WYSIWYG): both sides merge
// these defaults and compare the same way, so a style/title without an
// explicit `font` lands on the same face in preview and export.
export function captionFontFamily(style) {
  const st = Object.assign({}, DEFAULT_CAPTION, style || {});
  return st.font === 'rounded' ? 'rounded' : 'ui';
}

export function titleFontFamily(title) {
  const t = Object.assign({}, DEFAULT_TITLE, title || {});
  return t.font === 'rounded' ? 'rounded' : 'ui';
}

function charsPerLine(width, size) {
  const w = Math.max(64, num(width, 1920));
  const s = Math.max(8, num(size, 48));
  return clamp(Math.floor(w / (s * 0.55)), 14, 72);
}

// Sprint 30A (task-61): resolve a profile reference (registry id string or
// profile object) to a registry entry. Absent/blank -> null (pre-30A
// behaviour, byte-identical output). Unknown ids fall back to genericSrt
// silently here - the warnings channel lives at the call sites that have one
// (cuesToSrtProfiled via profileById).
function resolveProfile(profile) {
  if (!profile) return null;
  const id = typeof profile === 'string'
    ? profile.trim()
    : (typeof profile.id === 'string' ? profile.id.trim() : '');
  if (!id) return null;
  return profileById(id);
}

export function captionText(cue, style = {}, width = 1920, profile = null) {
  let raw = String((cue && cue.text) == null ? '' : cue.text);
  // drawtext cannot express per-word colour: markup is stripped for the plain
  // path (marked cues are burned via the ASS document instead, see
  // buildAssSubtitleFile). Literal stray asterisks stay - they are real text.
  if (raw.includes('*')) raw = stripEmphasis(raw);
  const text = style.uppercase ? raw.toUpperCase() : raw;
  // Sprint 30A: with a profile active, CJK cue text wraps through the
  // CJK-aware breaker at the profile's per-script limit (kinsoku enforced).
  // Latin text keeps the geometric wrapSubText path byte-identically.
  const prof = resolveProfile(profile);
  if (prof && hasCjk(text)) {
    return breakCjkLine(text, profileMaxLineChars(prof, text)).join('\n');
  }
  return wrapSubText(text, charsPerLine(width, style.size));
}

export function titleText(clip, width = 1920) {
  const t = (clip && clip.title) || {};
  const raw = String(t.text == null ? '' : t.text);
  const text = t.uppercase ? raw.toUpperCase() : raw;
  return wrapSubText(text, charsPerLine(width, t.size));
}

// Text and pixel geometry authored in project pixels must travel into the
// export frame exactly like clip geometry. The GUI/CLI render paths scale a
// project CLONE's frame-authored values per job (leaving the live project and
// the exporter's byte-identical direct contract untouched):
//   - title anchor (x/y), font size, shadow offsets, stroke width, rounded-bg
//     radius, subtitle size/bottom, brand margin;
//   - clip transform pan (x/y) and every keyframe pan value;
// and pass the same text scale back for animation offsets. The name is
// historical (the D0 text seam shipped first); the clone is the app-side seam
// for custom sizes and batch targets.
export function exportTextMetrics(project, settings = {}) {
  const W = Math.max(2, Math.round(num(settings.width, num(project.width, 1920))));
  const H = Math.max(2, Math.round(num(settings.height, num(project.height, 1080))));
  const projectW = Math.max(2, Math.round(num(project.width, W)));
  const projectH = Math.max(2, Math.round(num(project.height, H)));
  const scaleX = W / projectW, scaleY = H / projectH;
  return { W, H, projectW, projectH, scaleX, scaleY, textScale: Math.min(scaleX, scaleY) };
}

export function scaleTextForExport(project, metrics) {
  if (!project || !metrics) return project;
  const { scaleX = 1, scaleY = 1, textScale = 1 } = metrics;
  if (Math.abs(scaleX - 1) < 1e-9 && Math.abs(scaleY - 1) < 1e-9) return project;
  const p = JSON.parse(JSON.stringify(project));
  const scalePx = (v, s, lo, hi) => clamp(Math.round(num(v, 0) * s), lo, hi);
  for (const track of p.tracks || []) {
    for (const clip of track.clips || []) {
      const t = clip && clip.title;
      if (t && typeof t === 'object') {
        if (Number.isFinite(Number(t.x))) t.x = Math.round(Number(t.x) * scaleX);
        if (Number.isFinite(Number(t.y))) t.y = Math.round(Number(t.y) * scaleY);
        t.size = Number.isFinite(Number(t.size))
          ? Math.max(8, Math.round(Number(t.size) * textScale))
          : Math.max(8, Math.round(64 * textScale));
        // text-effects pixel values (shadow offsets ±64, stroke 0..64,
        // rounded-bg radius 0..256) scale with the font so the dressing keeps
        // its proportion at any export size.
        const fx = t.effects;
        if (fx && typeof fx === 'object' && !Array.isArray(fx)) {
          for (const slot of ['shadow', 'stroke', 'background']) {
            const v = fx[slot];
            if (!v || typeof v !== 'object' || Array.isArray(v)) continue;
            if (slot === 'shadow') {
              v.x = scalePx(v.x, textScale, -64, 64);
              v.y = scalePx(v.y, textScale, -64, 64);
            } else if (slot === 'stroke') {
              v.width = scalePx(v.width, textScale, 0, 64);
            } else {
              v.radius = scalePx(v.radius, textScale, 0, 256);
            }
          }
        }
      }
      const tf = clip && clip.transform;
      if (tf && typeof tf === 'object') {
        if (Number.isFinite(Number(tf.x))) tf.x = Math.round(Number(tf.x) * scaleX);
        if (Number.isFinite(Number(tf.y))) tf.y = Math.round(Number(tf.y) * scaleY);
      }
      // Keyframed pan values are project pixels too (resolveTransform feeds
      // them straight into the same fit geometry); static transform neutralises
      // itself when a property is keyed, so both need the same scale.
      if (clip && Array.isArray(clip.keyframes)) {
        for (const k of clip.keyframes) {
          if (!k || typeof k !== 'object') continue;
          const v = Number(k.value);
          if (!Number.isFinite(v)) continue;
          if (k.prop === 'x') k.value = Math.round(v * scaleX);
          else if (k.prop === 'y') k.value = Math.round(v * scaleY);
        }
      }
    }
  }
  const st = p.subtitleStyle;
  if (st && typeof st === 'object') {
    st.size = Number.isFinite(Number(st.size))
      ? Math.max(8, Math.round(Number(st.size) * textScale))
      : Math.max(8, Math.round(48 * textScale));
    st.bottom = Number.isFinite(Number(st.bottom))
      ? Math.max(0, Math.round(Number(st.bottom) * scaleY))
      : Math.max(0, Math.round(60 * scaleY));
  }
  if (p.brand && typeof p.brand === 'object' && Number.isFinite(Number(p.brand.margin))) {
    p.brand.margin = Math.max(0, Math.round(Number(p.brand.margin) * textScale));
  }
  return p;
}

// ---------- emphasis burn-in: one ASS document for marked-up cues ----------
// Cues whose text carries *emphasis* markup are burned through a generated
// ASS document: per-word {\c&HBBGGRR&} colour overrides around the keywords,
// consumed by ffmpeg's ass= filter. The document travels through the same
// textfile temp-file IPC as drawtext text (collectTexts -> prepareTexts ->
// textFiles), so user text is never interpolated into a filter string. Cues
// without markup keep the classic drawtext path untouched.
export const ASS_TEXT_ID = 'ass:cues';

// ASS colours are &HAABBGGRR (alpha byte: 00 opaque .. FF transparent).
function p2hex(n) {
  const v = Math.max(0, Math.min(255, Math.round(Number(n) || 0)));
  return v.toString(16).padStart(2, '0').toUpperCase();
}
function assColor(hex, alpha = 0) {
  const { r, g, b } = hexToRgb(hex); // hexToRgb normalises + falls back to white
  const a = Math.round(clamp(Number(alpha) || 0, 0, 1) * 255);
  return `&H${p2hex(a)}${p2hex(b)}${p2hex(g)}${p2hex(r)}`;
}

// ASS event times are H:MM:SS.cc (centiseconds); the cs carry is handled by
// working on the whole value in centiseconds.
function assTime(sec) {
  let cs = Math.max(0, Math.round((Number(sec) || 0) * 100));
  const h = Math.floor(cs / 360000); cs -= h * 360000;
  const m = Math.floor(cs / 6000); cs -= m * 6000;
  const s = Math.floor(cs / 100); cs -= s * 100;
  const p2 = (n) => String(n).padStart(2, '0');
  return `${h}:${p2(m)}:${p2(s)}.${p2(cs)}`;
}

// libass reads {...} as override tags, so user text may never contribute
// braces; control characters (other than the \N hard breaks we add ourselves)
// are stripped as well.
function assTextSafe(t) {
  return String(t == null ? '' : t)
    .replace(/[{}]/g, '')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .trim();
}

// One wrapped line -> ASS text with colour-override tags around the
// emphasized words (and an explicit reset back to the cue colour after them).
// wrapSubRuns tokens carry no whitespace, so tokens are joined with single
// spaces here; the space stays inside a highlight span for phrases.
// Sprint 30A gap rule: a source whitespace gap (tk.wsBefore) is kept UNLESS
// both neighbours are CJK atoms - CJK scripts carry no inter-word spaces.
// Legacy tokens (wrapSubRuns) have no wsBefore field -> the gap is kept, so
// Latin documents stay byte-identical.
// Override tags need BOTH ampersands: {\c&HBBGGRR&} (the Style-line colour
// fields are plain &HAABBGGRR values without the trailing ampersand).
function assDialogueText(tokens, primary, highlight) {
  let out = '';
  let inHl = false;
  let first = true;
  let lastText = ''; // text of the last emitted token (gap rule above)
  for (const tk of tokens) {
    const t = assTextSafe(tk.text);
    if (!t) continue;
    if (!first) {
      const prevCh = lastText ? [...lastText].pop() : null;
      const nextCh = [...t][0];
      const cjkPair = prevCh != null && nextCh != null && isCjkChar(prevCh) && isCjkChar(nextCh);
      if (tk.wsBefore !== false && !cjkPair) out += ' ';
    }
    first = false;
    lastText = t;
    if (tk.emphasized) {
      if (!inHl) { out += `{\\c${highlight}&}`; inHl = true; }
      out += t;
    } else {
      if (inHl) { out += `{\\c${primary}&}`; inHl = false; }
      out += t;
    }
  }
  if (inHl) out += `{\\c${primary}&}`;
  return out;
}

// Karaoke fade tag shared by the emphasis and karaoke event paths: mirrors
// the drawtext alpha envelope (linear in/out ramps) with \fad, anchored on
// the event window [start, end]. pop/slideup keep their y offsets only on
// the drawtext path (plain cues), which libass cannot express here.
function assFadTag(start, end, anim) {
  if (anim === 'none') return '';
  const dur = end - start;
  const entrance = Math.min(0.5, Math.max(0.12, dur * 0.25));
  const fadeOut = Math.min(entrance, dur / 2);
  return `{\\fad(${Math.round(entrance * 1000)},${Math.round(fadeOut * 1000)})}`;
}

// ---------- karaoke events (Sprint 11A: word-timed captions) ----------
// A cue carrying cue.words burns through ASS KARAOKE instead of the emphasis
// path: every word gets a {\kf<centiseconds>} tag and libass fills it from
// SecondaryColour (unfilled) to PrimaryColour (fill progress). The NovaKar
// style maps secondary = the cue colour, primary = the Sprint-2 accent
// (highlightColor), so the fill reads as the same highlight the emphasis
// path uses. Word i's duration spans until word i+1 STARTS (the last word:
// until its own end), which makes every fill boundary land exactly on the
// next word's start while a pause leaves the previous word's fill in
// progress - continuous karaoke flow. PRECEDENCE: on word-timed cues the
// timing highlight REPLACES *markup* emphasis (word texts are stripped of
// markup here); the preview applies the same rule.
function assKaraokeDialogue(words, uppercase) {
  let out = '';
  let first = true;
  let lastText = '';
  for (let i = 0; i < words.length; i++) {
    let t = assTextSafe(stripEmphasis(words[i].word));
    if (uppercase) t = t.toUpperCase();
    if (!t) continue;
    const next = i + 1 < words.length ? words[i + 1].start : words[i].end;
    const cs = Math.max(1, Math.round((next - words[i].start) * 100));
    if (!first) {
      // Sprint 30A gap rule (same as assDialogueText): two CJK atoms join
      // without a space; every other pair keeps the single-space join, so
      // Latin karaoke documents stay byte-identical.
      const prevCh = lastText ? [...lastText].pop() : null;
      const nextCh = [...t][0];
      const cjkPair = prevCh != null && nextCh != null && isCjkChar(prevCh) && isCjkChar(nextCh);
      if (!cjkPair) out += ' ';
    }
    first = false;
    lastText = t;
    out += `{\\kf${cs}}${t}`;
  }
  return out;
}

// Word timings outside the cue window clamp into it; a clamped-to-zero span
// gets a 10ms floor so every word keeps a renderable \kf duration.
function clampWordsToWindow(words, winStart, winEnd) {
  const out = [];
  for (const w of words) {
    let s = clamp(w.start, winStart, winEnd);
    let e = clamp(w.end, winStart, winEnd);
    if (e - s < 0.01) e = Math.min(winEnd, s + 0.01);
    if (e <= s) { s = Math.max(winStart, winEnd - 0.01); e = winEnd; }
    out.push({ word: w.word, start: s, end: e });
  }
  return out;
}

// Builds the ASS document for every cue of the project that carries emphasis
// markup or word timings. Returns null when there is nothing to burn (style
// off / no marked or timed cues). Style mirrors DEFAULT_CAPTION like the
// drawtext path does. Emphasis-only projects produce a byte-identical
// document to the Sprint 2 builder (the NovaKar style line only appears when
// at least one karaoke event exists).
// Sprint 30A (task-61): the optional 5th `profile` argument (registry id
// string or profile object, see subtitles.js SUBTITLE_PROFILES) makes the
// burn-in profile-aware:
//   - wrap limit: CJK events wrap at the profile's cjkMaxLineChars, Latin
//     events at maxLineChars (absent profile -> the geometric charsPerLine
//     limit, byte-identical to Sprint 2);
//   - CJK events wrap through wrapSubRunsCjk (CJK-aware token breaking);
//     Latin events keep wrapSubRuns untouched;
//   - Fontname: the decision stays the S19-A per-style hasCjk routing (a
//     profile does not add a font knob - libass Style Fontname takes one
//     family; CJK events burn with CJK_FONT_FAMILY = CJK_FONT_FALLBACK[0]).
export function buildAssSubtitleFile(project, W = 1920, H = 1080, style = null, profile = null) {
  const st = Object.assign({}, DEFAULT_CAPTION, (project && project.subtitleStyle) || {}, style || {});
  if (st.on === false) return null;
  const cues = ((project && project.subtitles) || []).filter(
    c => c && typeof c.text === 'string' && c.text.length && (hasEmphasis(c.text) || hasWordTimings(c)));
  if (!cues.length) return null;
  const prof = resolveProfile(profile);
  const Wn = Math.max(2, Math.round(num(W, 1920)));
  const Hn = Math.max(2, Math.round(num(H, 1080)));
  const size = Math.max(8, Math.round(num(st.size, 48)));
  const primary = assColor(st.color);
  const highlight = assColor(normalizeColor(st.highlightColor, '#FF5C93'));
  const bottom = Math.max(0, Math.round(num(st.bottom, 60)));
  const marginX = Math.round(Wn * 0.06);
  const cpl = charsPerLine(Wn, size);
  // drawtext mirrors: box=1 -> BorderStyle 3, outline borderw -> Outline
  const borderStyle = st.bg ? 3 : 1;
  const outline = st.bg
    ? Math.max(4, Math.round(size * 0.3))
    : (st.outline !== false ? Math.max(1, Math.round(size / 22)) : 0);
  const outlineColor = (!st.bg && st.outline !== false) ? assColor('#000000', 0.4) : '&H00000000';
  const backColor = assColor(st.bgColor, 1 - clamp(num(st.bgOpacity, 0.9), 0, 1));
  const bold = st.bold ? -1 : 0;

  const anim = TITLE_ANIM_IDS.includes(st.animation) ? st.animation : 'fade';

  const emphEvents = [];
  const karEvents = [];
  // Sprint 19A: per-style CJK detection - a style's Fontname only swaps to
  // the CJK family when one of ITS events carries CJK code points, so a
  // purely Latin burn-in stays byte-identical to the Sprint 2 document
  // (Arial), and mixed projects keep Arial for their Latin events.
  // Sprint 30A (task-61): unchanged by profiles - the Fontname routing stays
  // per-style hasCjk detection (CJK events burn with CJK_FONT_FAMILY, the
  // first entry of subtitles.js CJK_FONT_FALLBACK); profiles drive the wrap
  // limits instead (see the per-event logic below).
  let emphHasCjk = false;
  let karHasCjk = false;
  for (const cue of cues) {
    const start = Math.max(0, num(cue.start, 0));
    const end = Math.max(start + 0.05, num(cue.end, start + 1));
    if (hasWordTimings(cue)) {
      // karaoke event: window [first word start, cue end] - the caption stays
      // fully filled from the last word's end until the cue ends. (With a
      // lead-in silence the fade anchors on the first word instead of the cue
      // start; \fad cannot express a delayed start.)
      const words = clampWordsToWindow(sanitizeWordTimings(cue.words), start, end);
      if (!words.length) continue;
      const text = assKaraokeDialogue(words, !!st.uppercase);
      if (!text) continue;
      if (hasCjk(text)) karHasCjk = true;
      const evStart = words[0].start;
      const evEnd = Math.max(end, evStart + 0.01);
      karEvents.push(`Dialogue: 0,${assTime(evStart)},${assTime(evEnd)},NovaKar,,0,0,0,,${assFadTag(evStart, evEnd, anim)}${text}`);
      continue;
    }
    const raw = String(cue.text);
    const runs = parseEmphasis(st.uppercase ? raw.toUpperCase() : raw);
    // Sprint 30A: per-event script detection drives both the wrap limit
    // (profile CJK vs Latin caps) and the wrapper (CJK-aware token breaking
    // vs the untouched wrapSubRuns). No profile -> the geometric limit and
    // wrapSubRuns for every event (byte-identical to Sprint 2).
    const eventCjk = hasCjk(raw);
    const limit = prof
      ? Math.max(4, eventCjk ? prof.cjkMaxLineChars : prof.maxLineChars)
      : cpl;
    const text = (eventCjk ? wrapSubRunsCjk(runs, limit) : wrapSubRuns(runs, limit))
      .map(line => assDialogueText(line, primary, highlight))
      .filter(t => t.length)
      .join('\\N');
    if (!text) continue;
    if (hasCjk(text)) emphHasCjk = true;
    emphEvents.push(`Dialogue: 0,${assTime(start)},${assTime(end)},NovaCap,,0,0,0,,${assFadTag(start, end, anim)}${text}`);
  }
  if (!emphEvents.length && !karEvents.length) return null;

  const styleFormat = 'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding';
  const styleFields = (name, pc, sc, font) =>
    `Style: ${name},${font || 'Arial'},${size},${pc},${sc},${outlineColor},${backColor},${bold},0,0,0,100,100,0,0,${borderStyle},${outline},0,2,${marginX},${marginX},${bottom},1`;
  const styleLines = [styleFormat];
  if (emphEvents.length) styleLines.push(styleFields('NovaCap', primary, '&H000000FF', emphHasCjk ? CJK_FONT_FAMILY : 'Arial'));
  // Karaoke style: libass fills \kf words SecondaryColour -> PrimaryColour,
  // so unfilled = cue colour, fill progress = the Sprint-2 accent.
  if (karEvents.length) styleLines.push(styleFields('NovaKar', highlight, primary, karHasCjk ? CJK_FONT_FAMILY : 'Arial'));

  return [
    '[Script Info]',
    '; Generated by NovaCut Studio - keyword-emphasis caption burn-in',
    'ScriptType: v4.00+',
    `PlayResX: ${Wn}`,
    `PlayResY: ${Hn}`,
    'WrapStyle: 0',
    'ScaledBorderAndShadow: yes',
    '',
    '[V4+ Styles]',
    ...styleLines,
    '',
    '[Events]',
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
    ...emphEvents,
    ...karEvents,
    ''
  ].join('\r\n');
}

// every user-visible text that needs a textfile (apostrophe-safe rendering)
export function collectTexts(project, opts = {}) {
  const out = [];
  if (!project) return out;
  const W = num(opts.width, num(project.width, 1920));
  const H = num(opts.height, num(project.height, 1080));
  const pixelScale = Math.max(0.01, num(opts.textScale, 1));
  const st = project.subtitleStyle || {};
  // Sprint 30A (task-61): an optional project-level profile id drives the
  // caption wrap limits (plain CJK drawtext cues + the ASS burn-in document).
  // Absent -> every path keeps its pre-30A behaviour byte-identically.
  const profId = typeof project.subtitleProfile === 'string' ? project.subtitleProfile : null;
  for (const track of project.tracks || []) {
    if (!track || track.visible === false) continue;
    if (track.kind !== 'video') continue; // titles only belong on video tracks
    for (const clip of track.clips || []) {
      const t = clip && clip.title;
      if (t && t.on && typeof t.text === 'string' && t.text.length) {
        out.push({ id: 't:' + clip.id, text: titleText(clip, W) });
        // Sprint 81B (task-139): a rounded-background title rides its OWN
        // ass document through the same temp-file channel (the ass:cues
        // precedent) - the \p1 vector drawing is what drawtext's
        // rectangular box cannot express (the engine header step 3). The
        // document is built at the PROJECT frame exactly like the subtitle
        // ASS document; the exporter consumes it through the 'tbg:<id>'
        // textfile. Kinetic-gated / inactive carriers emit NOTHING (the
        // exporter's plan warns on the drop); the warnings sink here is
        // throwaway - buildExportArgs re-plans with the live channel.
        const effPlan = titleEffectsPlan(clip, W, H, 30, '', [], pixelScale);
        if (effPlan && effPlan.roundedActive && effPlan.assDrawing) {
          const doc = buildTitleBgAssFile(clip, effPlan, W, H);
          if (doc) out.push({ id: 'tbg:' + clip.id, text: doc });
        }
      }
    }
  }
  // Sprint 10 (Color Studio): pack LUTs ride the same temp-file channel as
  // drawtext text. One DEDUPLICATED entry per active pack LUT id - ffmpeg's
  // lut3d picks its parser from the FILE EXTENSION (.cube/.dat/.3dl/.m3d/.csp
  // only, verified on the bundled 6.1.1), so the channel writers (main.js
  // prepareTexts / cli.mjs prepareTextFiles) keep a .cube suffix for lut: ids
  // and buildExportArgs refuses to wire anything else. Custom .cube paths are
  // user files on disk and travel via escapeFilterPath directly (no temp copy).
  const lutIds = new Set();
  for (const track of project.tracks || []) {
    if (!track || track.visible === false) continue;
    if (track.kind !== 'video') continue; // grading belongs to visible video tracks
    for (const clip of track.clips || []) {
      const col = clip && clip.color;
      if (!col || typeof col !== 'object' || col.on !== true) continue;
      const lut = col.lut;
      if (typeof lut === 'string' && lut !== 'none' && lutById(lut)) lutIds.add(lut);
    }
  }
  for (const id of lutIds) out.push({ id: 'lut:' + id, text: lutById(id).cubeText() });
  if (st.on !== false) {
    let hasAss = false;
    for (const cue of project.subtitles || []) {
      if (!cue || typeof cue.text !== 'string' || !cue.text.length) continue;
      // Sprint 11A: marked OR word-timed cues burn through the ASS document
      // (emphasis {\c} overrides / karaoke {\kf}), never through drawtext.
      if (hasEmphasis(cue.text) || hasWordTimings(cue)) { hasAss = true; continue; }
      out.push({ id: 's:' + cue.id, text: captionText(cue, st, W, profId) });
    }
    if (hasAss) {
      const doc = buildAssSubtitleFile(project, W, H, st, profId);
      if (doc) out.push({ id: ASS_TEXT_ID, text: doc });
    }
  }
  return out;
}

function textOption(id, text, textFiles, warnings) {
  const p = textFiles[id];
  if (p) return `textfile='${escapeFilterPath(p)}'`;
  warnings.push(`Text ${id}: no text file available - falling back to drawtext text= (newlines collapsed, quotes normalised)`);
  // Literal fallback: the value is single-quoted, so only a quote can end it.
  // drawtext runs with expansion=none, so % and backslashes stay literal.
  const literal = String(text == null ? '' : text)
    .replace(/\r/g, '')
    .replace(/\n/g, ' ')
    .replace(/'/g, '\u2019');
  return `text='${literal}'`;
}

// ---------- geometry: how a clip is placed inside the project frame ----------
// Pure destination-rect math shared by fitGeometry (ffmpeg filters) and the
// canvas preview (paintClip): where a mw×mh source lands inside the W×H
// frame, with the exporter's clamping rules - cover never shrinks below the
// frame and pan offsets are clamped into the visible overflow, so a pan the
// export discards cannot move the preview.
export function fitRect(opts = {}) {
  const W = Math.max(2, Math.round(num(opts.W, 1920)));
  const H = Math.max(2, Math.round(num(opts.H, 1080)));
  const mw = num(opts.mw, 0), mh = num(opts.mh, 0);
  const fit = FIT_IDS.includes(opts.fit) ? opts.fit : 'contain';
  const scale = Math.max(0.01, num(opts.scale, 1));
  const tx = Math.round(num(opts.tx, 0));
  const ty = Math.round(num(opts.ty, 0));
  if (!(mw > 0 && mh > 0)) {
    // unknown source size: the exporter letterboxes the frame; ignore offsets
    return { dw: W, dh: H, x: 0, y: 0 };
  }
  if (fit === 'stretch') return { dw: W, dh: H, x: tx, y: ty };
  if (fit === 'cover') {
    const fill = Math.max(W / mw, H / mh) * scale;
    const dw = Math.max(W, Math.round(mw * fill));
    const dh = Math.max(H, Math.round(mh * fill));
    const cx = clamp(Math.round((dw - W) / 2 + tx), 0, Math.max(0, dw - W));
    const cy = clamp(Math.round((dh - H) / 2 + ty), 0, Math.max(0, dh - H));
    // x/y are the media's top-left inside the frame (the crop window origin)
    return { dw, dh, x: -cx, y: -cy };
  }
  // contain (default, also the blur-fill foreground): fit inside, offsets via pad
  const fitScale = Math.min(W / mw, H / mh) * scale;
  const dw = Math.max(2, Math.round(mw * fitScale));
  const dh = Math.max(2, Math.round(mh * fitScale));
  const pw = Math.max(W, dw), ph = Math.max(H, dh);
  const px = clamp(Math.round((pw - dw) / 2 + tx), 0, pw - dw);
  const py = clamp(Math.round((ph - dh) / 2 + ty), 0, ph - dh);
  return { dw, dh, x: px - Math.round((pw - W) / 2), y: py - Math.round((ph - H) / 2) };
}

export function fitGeometry(opts = {}) {
  const W = Math.max(2, Math.round(num(opts.W, 1920)));
  const H = Math.max(2, Math.round(num(opts.H, 1080)));
  const mw = num(opts.mw, 0), mh = num(opts.mh, 0);
  const fit = FIT_IDS.includes(opts.fit) ? opts.fit : 'contain';
  const scale = Math.max(0.01, num(opts.scale, 1));
  const tx = Math.round(num(opts.tx, 0));
  const ty = Math.round(num(opts.ty, 0));
  const parts = [];
  if (!(mw > 0 && mh > 0)) {
    // unknown source size: letterbox the frame, ignore offsets
    parts.push(`scale=${W}:${H}:force_original_aspect_ratio=decrease`);
    parts.push(`pad=${W}:${H}:(ow-iw)/2:(oh-ih)/2:color=0x00000000`);
    parts.push('setsar=1');
    return parts;
  }
  if (fit === 'stretch') {
    parts.push(`scale=${W}:${H}`);
    parts.push('setsar=1');
    if (tx || ty) {
      const pw = W + 2 * Math.abs(tx), ph = H + 2 * Math.abs(ty);
      const px = clamp(Math.round((pw - W) / 2 + tx), 0, pw - W);
      const py = clamp(Math.round((ph - H) / 2 + ty), 0, ph - H);
      parts.push(`pad=${pw}:${ph}:${px}:${py}:color=0x00000000`);
      parts.push(`crop=${W}:${H}:${Math.round((pw - W) / 2)}:${Math.round((ph - H) / 2)}`);
    }
    return parts;
  }
  if (fit === 'cover') {
    // crop window = fitRect's media top-left negated; keep both in sync
    const r = fitRect(opts);
    parts.push(`scale=${r.dw}:${r.dh}`);
    parts.push('setsar=1');
    parts.push(`crop=${W}:${H}:${-r.x}:${-r.y}`);
    return parts;
  }
  // contain (default): whole frame visible, transparent bars, offsets via pad
  const r = fitRect(opts);
  const pw = Math.max(W, r.dw), ph = Math.max(H, r.dh);
  // pad offset = media top-left plus the crop window's origin inside the pad
  const px = r.x + Math.round((pw - W) / 2);
  const py = r.y + Math.round((ph - H) / 2);
  parts.push(`scale=${r.dw}:${r.dh}`);
  parts.push('setsar=1');
  parts.push(`pad=${pw}:${ph}:${px}:${py}:color=0x00000000`);
  parts.push(`crop=${W}:${H}:${Math.round((pw - W) / 2)}:${Math.round((ph - H) / 2)}`);
  return parts;
}

// Blurred background used by the "Blur fill" mode for vertical/social crops.
export function blurBackgroundFilters(W, H) {
  return [
    'format=yuv420p',
    `scale=${Math.round(W)}:${Math.round(H)}:force_original_aspect_ratio=increase`,
    `crop=${Math.round(W)}:${Math.round(H)}`,
    'boxblur=26:2',
    'eq=brightness=-0.05:saturation=0.9'
  ];
}

// ---------- chroma key (per-clip green screen, Sprint 4) ----------
// Validated view of clip.chroma for the filter graph, or null when the clip is
// not keyed. The key colour must be a hex literal (ffmpeg chromakey takes
// 0xRRGGBB); junk falls back to the default green with a warning so user text
// can never reach the filter string. NOTE: video backgrounds are OUT of scope
// for v1 - validate.js rejects bg.type 'video', and any unknown bg type is
// ignored here (only 'color' and 'image' composite a background).
function chromaSettings(clip, warnings) {
  const ch = clip && clip.chroma;
  if (!ch || typeof ch !== 'object' || !ch.on) return null;
  const hexOf = (v) => {
    let s = String(v == null ? '' : v).trim().toLowerCase();
    if (/^#[0-9a-f]{8}$/.test(s)) s = s.slice(0, 7); // drop any alpha bytes
    return /^#[0-9a-f]{6}$/.test(s) ? s : null;
  };
  const color = hexOf(ch.color);
  if (!color) {
    warnings.push(`Clip ${clip.id}: chroma key colour ${JSON.stringify(String(ch.color == null ? '' : ch.color).slice(0, 30))} is not #RRGGBB - using #00ff00`);
  }
  let bg = null;
  const bgSrc = ch.bg && typeof ch.bg === 'object' ? ch.bg : null;
  if (bgSrc && bgSrc.type === 'color') {
    const c = hexOf(bgSrc.color);
    if (c) bg = { type: 'color', color: c };
    else warnings.push(`Clip ${clip.id}: chroma background colour ${JSON.stringify(String(bgSrc.color == null ? '' : bgSrc.color).slice(0, 30))} is not #RRGGBB - background skipped`);
  } else if (bgSrc && bgSrc.type === 'image') {
    bg = { type: 'image', mediaId: typeof bgSrc.mediaId === 'string' ? bgSrc.mediaId : null };
  }
  return {
    color0x: '0x' + (color ? color.slice(1) : '00ff00'),
    similarity: round3(clamp(num(ch.similarity, 0.3), 0, 1)),
    blend: round3(clamp(num(ch.blend, 0.1), 0, 1)),
    bg
  };
}

// ---------- title overlays (animated, boxed, mirrored by the preview) ----------
function animationExprs(anim, entrance, dur, pixelScale = 1) {
  // returns { alpha, y } expression strings (or null). The y strings carry a
  // CENTER_Y placeholder that titleFilter replaces with the text's vertical
  // anchor (y - text_h/2), so animated titles share the fade titles' anchor
  // instead of sitting text_h/2 lower. The pixel offsets scale with the
  // export frame so a pop/slide at 720p matches the project-space preview.
  // NOTE: ffmpeg's expression evaluator only takes 2-argument min()/max() and
  // has no Math.* helpers - keep these expressions plain.
  const e = Math.max(0.16, Math.min(1.2, Number(entrance) || 0.4));
  const d = Math.max(0.2, Number(dur) || 1);
  const fadeOut = Math.min(e, d / 2);
  const alphaIn = `max(0,t/${round3(e)})`;
  const alphaOut = `max(0,(${round3(d)}-t)/${round3(fadeOut)})`;
  const alphaAll = `min(1,min(${alphaIn},${alphaOut}))`;
  const px = Math.max(0.01, Number(pixelScale) || 1);
  if (anim === 'pop') {
    return {
      alpha: alphaAll,
      y: `CENTER_Y+${round3(46 * px)}*pow(max(0,1-min(1,t/${round3(e)})),2)`
    };
  }
  if (anim === 'slideup') {
    return {
      alpha: alphaAll,
      y: `CENTER_Y+${round3(70 * px)}*max(0,1-min(1,t/${round3(e)}))`
    };
  }
  if (anim === 'none') return { alpha: null, y: null };
  return { alpha: alphaAll, y: null }; // fade
}

// ---------- S77-B (task-132): additive kinetic-typography title path ----------
// The kinetic id gate: a KNOWN non-legacy kinetic id routes to the additive
// path below; legacy ids (none/fade/pop/slideup) and unknown values keep the
// pre-S77-B titleFilter path byte-identically (unknown ids fall back to
// 'fade' exactly like TITLE_ANIM_IDS does today - the engine header's
// additive-only contract). title.kinetic is a CARRIER key validate.js passes
// through untouched (it whitelists title.animation only - the keyframes /
// color absent-stays-absent precedent); legacy projects never carry it.
const KINETIC_NEW_IDS = new Set(
  KINETIC_ANIMATIONS.filter(a => !KINETIC_LEGACY_IDS.includes(a.id)).map(a => a.id)
);

function kineticTitleId(v) {
  return typeof v === 'string' && KINETIC_NEW_IDS.has(v) ? v : null;
}

// The steps kinds draw per-step text inline: the textfile channel is keyed
// per-clip (collectTexts's 't:<id>' entry - outside this sprint's write
// scope), so each step's prefix rides the textOption fallback's literal
// shape (the documented normalization: \r dropped, \n collapsed to a space,
// apostrophes normalised - expansion=none keeps % literal). The collapse is
// 1:1 per character, so the canvas mirror's char counts stay exact.
function kineticLiteralText(s) {
  return String(s == null ? '' : s)
    .replace(/\r/g, '')
    .replace(/\n/g, ' ')
    .replace(/'/g, '\u2019');
}

// Builds ONE kinetic title as drawtext filter(s) - the engine header's
// documented additive wiring:
//   * single-filter kinds: animationSpecToDrawtext()'s alpha/x/y/fontsize
//     options push onto the legacy option shape; titleFilter's CENTER_Y
//     substitution extends to CENTER_X (x base = `x-text_w/2`) for the
//     centered slides; a scalebounce/zoomin fontsize expression REPLACES the
//     static `fontsize=${size}` option (probed per-frame evaluated).
//   * steps kinds (typewriter / wordstagger / linestagger): the engine's
//     step builders run at build time and ONE chained drawtext filter is
//     emitted per step (joined with ','), each carrying its own text=,
//     enable= and alpha= plus the shared x/y/fontsize base. The stagger x
//     offsets ride the engine's 0.55*size/char advance heuristic (the
//     documented exporter-side approximation - the alpha ramps, the visible
//     effect, are exact); linestagger stacks the lines on the house 1.22
//     line height instead (the canvas mirror measures real text).
function kineticTitleFilter(clip, title, kinId, W, H, textFiles, warnings, opts = {}) {
  const text = titleText(clip, W);
  if (!text) return null;
  const fontDir = opts.fontDir || '';
  const font = fontFor(text, { fontDir, family: titleFontFamily(clip.title) });
  const size = Math.max(1, Math.round(num(title.size, DEFAULT_TITLE.size)));
  const color = colorOf(title.color, DEFAULT_TITLE.color, warnings, `Title ${clip.id}`);
  const x = Math.round(num(title.x, W / 2));
  const y = Math.round(num(title.y, H / 2));
  const dur = Math.max(0.2, num(clip.duration, 1));
  // entrance stays DERIVED: the engine's normalizeKineticSpec mirrors
  // titleFilter's min(0.8, max(0.22, dur*0.28)) clamp exactly; duration
  // rides the clip like the legacy path's animationExprs.
  const spec = { animation: kinId, duration: dur };
  const dt = animationSpecToDrawtext(spec, { width: W, height: H, fontSize: size, pixelScale: opts && opts.pixelScale });
  for (const w of dt.warnings) warnings.push(`Title ${clip.id}: ${w}`);
  const xBase = `${x}-text_w/2`;
  const yBase = `${y}-text_h/2`;
  const boxParts = [];
  if (title.bg) {
    const bgColor = colorOf(title.bgColor, '#FF8FC7', warnings, `Title ${clip.id} background`);
    const a = clamp(num(title.bgOpacity, 0.9), 0, 1);
    boxParts.push('box=1', `boxcolor=${bgColor}@${round2(a)}`, `boxborderw=${Math.max(4, Math.round(size * 0.35))}`);
  }
  const mkFilter = (textOpt, fontsize, extra) => [
    `drawtext=fontfile='${font}'`,
    textOpt,
    'expansion=none',
    `fontsize=${fontsize}`,
    `fontcolor=${color}`,
    'borderw=2',
    'bordercolor=black@0.45',
    ...boxParts,
    ...extra
  ].join(':');
  if (dt.kind === 'single') {
    const extra = [];
    // CENTER_X extends the legacy CENTER_Y substitution to the x base
    extra.push(dt.x ? `x='${dt.x.replace('CENTER_X', xBase)}'` : `x=${xBase}`);
    extra.push(dt.y ? `y='${dt.y.replace('CENTER_Y', yBase)}'` : `y=${yBase}`);
    if (dt.alpha) extra.push(`alpha='${dt.alpha}'`);
    return mkFilter(
      textOption('t:' + clip.id, text, textFiles, warnings),
      dt.fontsize ? `'${dt.fontsize}'` : size,
      extra
    );
  }
  if (kinId === 'typewriter') {
    const tw = typewriterSteps(text, spec);
    if (!tw.steps.length) return null; // defensive: non-empty text always steps
    return tw.steps.map((st) => mkFilter(
      `text='${kineticLiteralText(st.text)}'`,
      size,
      [`x=${xBase}`, `y=${yBase}`, `alpha='${st.alpha}'`, `enable='${st.enable}'`]
    )).join(',');
  }
  // wordstagger / linestagger
  const units = kinId === 'linestagger'
    ? text.split('\n').filter(l => l.trim())
    : text.split(/\s+/).filter(Boolean);
  const sg = staggerSteps(units, spec, { fontSize: size });
  if (!sg.steps.length) return null; // defensive: non-empty text always steps
  const n = sg.steps.length;
  if (kinId === 'wordstagger') {
    // one staggered line: each word left-anchored at the line's centre minus
    // its offset (the engine's 0.55*size/char + 0.3*size gap advance
    // heuristic - documented approximation; the alpha ramps are exact). The
    // centre offset uses the FULL accumulated width (the last step's dx plus
    // the last unit's advance + gap), so the row reads centred.
    const adv = KINETIC_DEFAULTS.charAdvance * size;
    const gap = KINETIC_DEFAULTS.wordGapFactor * size;
    const lastDx = n > 1 ? sg.steps[n - 1].dx : 0;
    const total = n > 1 ? round3(lastDx + units[n - 1].length * adv + gap) : 0;
    const centre = n > 1 ? round3((total - gap) / 2) : 0;
    return sg.steps.map((st) => mkFilter(
      `text='${kineticLiteralText(st.text)}'`,
      size,
      [`x=${n > 1 ? `${x}-${centre}${st.dx ? `+${st.dx}` : ''}` : xBase}`, `y=${yBase}`, `alpha='${st.alpha}'`]
    )).join(',');
  }
  // linestagger: each line keeps the centre anchor; the lines stack on the
  // house 1.22 line height (discrete stacking on the exporter side - the
  // canvas mirror measures real text, the engine's honesty note)
  const lh = round3(size * 1.22);
  return sg.steps.map((st, i) => {
    const dy = round3((i - (n - 1) / 2) * lh);
    const yOpt = dy === 0 ? `y=${yBase}` : (dy > 0 ? `y='${yBase}+${dy}'` : `y='${yBase}-${Math.abs(dy)}'`);
    return mkFilter(
      `text='${kineticLiteralText(st.text)}'`,
      size,
      [`x=${xBase}`, yOpt, `alpha='${st.alpha}'`]
    );
  }).join(',');
}

// ---------- S81-B (task-139): additive text-effects title path ----------
// The carrier gate: clip.title.effects rides the additive unknown-title-key
// passthrough (validate.js proven twice already - title.kinetic S77-B,
// title.layout S80-B - re-proved empirically for `effects` in the S81-B
// tests). ABSENT stays absent until the first write, so a legacy project
// never normalizes a slot and builds byte-identically. The plan below is
// the single decision point the graph reads:
//   * drawtextActive  -> effectToDrawtext().parts push onto the title
//     drawtext's option list (titleFilter - the engine header step 2);
//   * roundedActive   -> the rounded background detours through
//     effectToAssOverrides()'s \p1 drawing as its OWN ass= stage below the
//     text (the engine header step 3 - drawtext box=1 is rectangular);
//   * gradientActive  -> the gradients+alphamerge+overlay composite REPLACES
//     the plain title drawtext (the engine header step 4 - extra lavfi
//     inputs + the engine's fragments wired in buildExportArgs).
// Everything is additive: the engine NEVER emits a "remove" (its header),
// the hardcoded borderw=2/bordercolor=black@0.45 baseline stays untouched,
// and a carrier that normalizes to nothing active (or a kinetic title,
// which owns the drawtext path per S77-B) leaves today's graph untouched.
//
// GEOMETRY HONESTY (the rounded ass pass): the engine header asks for the
// text box "measured the way preview.js does" - preview.js measures with
// canvas measureText (DOM), which the DOM-free exporter/CLI cannot. The
// box is therefore sized with the HOUSE estimation heuristics instead:
// kinetictext.js's 0.55*size/char advance (KINETIC_DEFAULTS.charAdvance) +
// the 1.22 line-height stack (the linestagger precedent), plus the
// exporter's max(4, round(size*0.35)) box pad. The rounded rectangle is an
// approximation of the glyph extent - documented here, in the card's hint
// and in the sprint report; the drawtext path it approximates is exact.
function titleEffectsPlan(clip, W, H, FPS, fontDir, warnings, pixelScale = 1) {
  const title = Object.assign({}, DEFAULT_TITLE, (clip && clip.title) || {});
  const raw = title.effects;
  // absent carrier -> no plan (legacy byte-stability; nothing to warn about)
  if (raw == null) return null;
  const text = titleText(clip, W);
  // a title that is off (or empty) draws nothing - the carrier is inert, no
  // warnings and no graph change (the title.on gate the tly-card shares)
  if (!title.on || !text) return null;
  // THE CONTAINER GATE: a junk carrier (string/array/number) degrades to
  // "every slot off" WITH a warning (the task's junk directive). `false`
  // stays silent - the engine reads it as a bare all-off shape.
  if (raw !== false && (typeof raw !== 'object' || Array.isArray(raw))) {
    warnings.push(`Title ${clip.id}: title.effects ${JSON.stringify(String(raw).slice(0, 30))} is not an effects object - treating every slot as off`);
    return null;
  }
  const size = Math.max(1, Math.round(num(title.size, DEFAULT_TITLE.size)));
  const font = fontFor(text, { fontDir: fontDir || '', family: titleFontFamily(clip.title) });
  const x = Math.round(num(title.x, W / 2));
  const y = Math.round(num(title.y, H / 2));
  const dur = Math.max(0.2, num(clip.duration, 1));
  // the anchor geometry mirrors titleFilter's EXACT computation (the
  // gradient mask mirror + the ass box must never drift from the title)
  const anim = TITLE_ANIM_IDS.includes(title.animation) ? title.animation : 'fade';
  const entrance = Math.min(0.8, Math.max(0.22, dur * 0.28));
  const exprs = animationExprs(anim, entrance, dur, pixelScale);
  // TWO normalize passes, one warnings array - documented engine contract
  // detail: normalizeTextEffects surfaces its junk channel ONLY through an
  // ARRAY sink (its function sink is the engine-internal contract and is
  // dropped), while effectToDrawtext's own notes (invisible shadow/stroke,
  // the box-routing note) ride its sink. So: normalize ONCE explicitly with
  // the array (the junk/clamp channel always lands), then let
  // effectToDrawtext re-normalize the raw carrier internally - its internal
  // pass drops silently, so nothing double-surfaces. The wrapper shape
  // { effects: raw } keeps the legacy bg/bgColor/bgOpacity trio OUT of the
  // mapping (bare shapes compose it; the carrier never does - the legacy box
  // keeps its own path untouched).
  const warns = [];
  normalizeTextEffects({ effects: raw }, warns);
  const dt = effectToDrawtext({ effects: raw }, {
    fontSize: size, width: W, height: H, fps: FPS, warnings: warns
  });
  const drawtextActive = dt.parts.length > 0;
  const gradientActive = !!dt.gradient;
  let roundedActive = !!dt.roundedBg;
  // surface the engine's warnings (house channel), minus the internal
  // routing note 'use the ass rounded-path shape' - this sprint RENDERS
  // that shape, so it is noise, not user-facing trouble.
  for (const w of warns) {
    if (/use the ass rounded-path shape/.test(w)) continue;
    warnings.push(`Title ${clip.id}: ${w}`);
  }
  if (!drawtextActive && !gradientActive && !roundedActive) return null; // byte-identical + warnings only
  // THE KINETIC GATE (documented judgment call): a kinetic title owns the
  // drawtext path (S77-B). The effects carrier rides untouched but does NOT
  // render - the warnings channel carries the drop, never silence.
  if (kineticTitleId(title.kinetic)) {
    warnings.push(`Title ${clip.id}: kinetic title active - the title-effects slots do not render alongside a kinetic animation (the carrier rides untouched; composing the two is a later sprint)`);
    return null;
  }
  // THE GRADIENT COMPOSITION BOUNDARY (documented): the composite mirrors
  // the title's text/x/y/fontsize ONLY (the engine header step 4) - drawtext
  // option slots cannot ride the alphamerge mask, and the legacy title.bg
  // box disappears with the replaced drawtext. Both drops warn.
  if (gradientActive && dt.parts.length) {
    warnings.push(`Title ${clip.id}: gradient fill replaces the title drawtext - shadow/stroke/background option slots do not render alongside it (the composite mirrors the title geometry only)`);
  }
  if (gradientActive && title.bg) {
    warnings.push(`Title ${clip.id}: gradient fill replaces the plain title drawtext - the legacy title background box (title.bg) does not render alongside it`);
  }
  // the rounded-background ass drawing (engine header step 3): the text-box
  // estimate above + the engine's effectToAssOverrides (\1c fill + \alpha
  // transparency + \p1 + \an7\pos(0,0) absolute anchor - the verified
  // libass 0.17.0-63 shape, path OUTSIDE the braces).
  let assDrawing = null;
  if (roundedActive) {
    const lines = text.split('\n');
    let maxChars = 1;
    for (const l of lines) maxChars = Math.max(maxChars, [...l].length);
    const tw = Math.max(2, Math.round(maxChars * size * KINETIC_DEFAULTS.charAdvance));
    const th = Math.max(2, Math.round(lines.length * size * 1.22));
    const pad = Math.max(4, Math.round(size * 0.35));
    const assWarns = [];
    const ass = effectToAssOverrides({ effects: raw }, {
      x: x - tw / 2 - pad, y: y - th / 2 - pad,
      width: tw + pad * 2, height: th + pad * 2, warnings: assWarns
    });
    // surface only the radius-clamp adjustment (the gradientBoundary note
    // is expected - the composite owns the gradient, see above)
    for (const w of assWarns) {
      if (/clamped/.test(w)) warnings.push(`Title ${clip.id}: ${w}`);
    }
    if (ass.drawing) assDrawing = ass.drawing;
    else {
      roundedActive = false;
      warnings.push(`Title ${clip.id}: rounded-background drawing unavailable - rendering without the rounded background`);
    }
  }
  return {
    dt, text, font, size, x, y, exprs,
    drawtextActive, gradientActive, roundedActive,
    anyActive: true, assDrawing
  };
}

// The title's x/y/alpha anchor options - SHARED by the plain drawtext title
// (titleFilter) and the gradient composite's mask MIRROR (the engine header
// step 4: the mask drawtext mirrors the title's text/x/y/fontsize), so the
// two can never drift apart. The strings are byte-identical to the inline
// pre-S81-B shape titleFilter used to build.
function titleAnchorParts(x, y, exprs) {
  const yBase = `${y}-text_h/2`;
  const anchor = [`x=${x}-text_w/2`, `y=${exprs.y ? `'${exprs.y.replace('CENTER_Y', yBase)}'` : yBase}`];
  if (exprs.alpha) anchor.push(`alpha='${exprs.alpha}'`);
  return anchor;
}

// The rounded-background ASS document for ONE title (collectTexts emits it
// through the temp-file channel as 'tbg:<clipId>' - the ass:cues
// precedent). ONE Dialogue spans the clip's duration (the ass= stage runs
// INSIDE the clip chain, whose time base is clip-relative after
// setpts=PTS-STARTPTS), the drawing carries the engine's verified tag
// block + \p1 path (path OUTSIDE the braces - libass 0.17.0-63 drops the
// whole event otherwise). The PlayRes rides the PROJECT frame exactly like
// the subtitle ASS document does.
function buildTitleBgAssFile(clip, plan, W, H) {
  if (!plan || !plan.assDrawing) return null;
  const dur = Math.max(0.1, num(clip.duration, 1));
  return [
    '[Script Info]',
    '; Generated by NovaCut Studio - title effects rounded background',
    'ScriptType: v4.00+',
    `PlayResX: ${Math.max(2, Math.round(num(W, 1920)))}`,
    `PlayResY: ${Math.max(2, Math.round(num(H, 1080)))}`,
    '',
    '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    'Style: NovaTxBg,Arial,48,&H00000000,&H00000000,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,0,0,7,0,0,0,1',
    '',
    '[Events]',
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
    `Dialogue: 0,${assTime(0)},${assTime(dur)},NovaTxBg,,0,0,0,,${plan.assDrawing}`,
    ''
  ].join('\r\n');
}

function titleFilter(clip, W, H, textFiles, warnings, opts = {}) {
  const title = Object.assign({}, DEFAULT_TITLE, clip.title || {});
  if (!title.on || !title.text) return null;
  const text = titleText(clip, W);
  if (!text) return null;
  const fontDir = opts.fontDir || '';
  const font = fontFor(text, { fontDir, family: titleFontFamily(clip.title) });
  const tOpt = textOption('t:' + clip.id, text, textFiles, warnings);
  const size = Math.max(1, Math.round(num(title.size, DEFAULT_TITLE.size)));
  const color = colorOf(title.color, DEFAULT_TITLE.color, warnings, `Title ${clip.id}`);
  const x = Math.round(num(title.x, W / 2));
  const y = Math.round(num(title.y, H / 2));
  const dur = Math.max(0.2, num(clip.duration, 1));
  // S77-B (task-132): ADDITIVE kinetic-typography gate - a KNOWN non-legacy
  // kinetic id on the title.kinetic carrier key routes to kineticTitleFilter()
  // (the engine header's documented wiring). No field, a legacy id or an
  // unknown id keeps the pre-S77-B path byte-identically below (the unknown
  // ids fall back to 'fade' exactly like TITLE_ANIM_IDS does today).
  const kin = kineticTitleId(title.kinetic);
  if (kin) {
    const kinFilter = kineticTitleFilter(clip, title, kin, W, H, textFiles, warnings, opts);
    if (kinFilter) return kinFilter;
  }
  const anim = TITLE_ANIM_IDS.includes(title.animation) ? title.animation : 'fade';
  const entrance = Math.min(0.8, Math.max(0.22, dur * 0.28));
  const exprs = animationExprs(anim, entrance, dur, opts.pixelScale);
  const parts = [
    `drawtext=fontfile='${font}'`,
    tOpt,
    // expansion=none: a literal "%" (e.g. "100% cute") otherwise makes drawtext
    // drop the whole string; we never use %{...} expansion.
    'expansion=none',
    `fontsize=${size}`,
    `fontcolor=${color}`,
    `borderw=2`,
    'bordercolor=black@0.45'
  ];
  if (title.bg) {
    const bgColor = colorOf(title.bgColor, '#FF8FC7', warnings, `Title ${clip.id} background`);
    const a = clamp(num(title.bgOpacity, 0.9), 0, 1);
    parts.push('box=1', `boxcolor=${bgColor}@${round2(a)}`, `boxborderw=${Math.max(4, Math.round(size * 0.35))}`);
  }
  // S81-B (task-139): ADDITIVE text-effects slots (shadow / stroke /
  // rectangular background box) - the engine header's documented wiring
  // step 2. The effectToDrawtext fragments (shadow -> stroke -> box order)
  // push AFTER the baseline border + the legacy bg box, so a slot the user
  // turned on wins its option (drawtext parses options in order - later
  // duplicates override) while every slot left off keeps today's
  // byte-identical string. The engine NEVER emits a "remove" (its header);
  // the hardcoded borderw=2/bordercolor=black@0.45 baseline stays untouched.
  // The gradient fill + the rounded background are NOT drawtext options:
  // buildExportArgs routes them (the composite / the ass stage) and skips
  // this filter entirely when the gradient owns the title layer.
  const effPlan = opts && Object.prototype.hasOwnProperty.call(opts, 'effectsPlan')
    ? opts.effectsPlan
    : titleEffectsPlan(clip, W, H, opts && opts.fps ? opts.fps : 30, fontDir, warnings, opts && opts.pixelScale);
  if (effPlan && effPlan.dt.parts.length) parts.push(...effPlan.dt.parts);
  parts.push(...titleAnchorParts(x, y, exprs));
  return parts.join(':');
}

// ---------- subtitle burn-in ----------
function subtitleFilters(project, W, H, FPS, textFiles, warnings, opts = {}) {
  const st = Object.assign({}, DEFAULT_CAPTION, project.subtitleStyle || {});
  // Sprint 30A (task-61): the project-level profile id drives the plain-CJK
  // drawtext wrap limits (see collectTexts / captionText).
  const profId = typeof project.subtitleProfile === 'string' ? project.subtitleProfile : null;
  const chains = [];
  const cues = (project.subtitles || []).filter(c => c && typeof c.text === 'string' && c.text.length);
  if (!cues.length) return chains;
  const size = Math.max(8, Math.round(num(st.size, 48)));
  const color = colorOf(st.color, '#ffffff', warnings, 'Subtitle style');
  const bottom = Math.max(0, Math.round(num(st.bottom, 60)));
  const fontDir = opts.fontDir || '';
  const anim = TITLE_ANIM_IDS.includes(st.animation) ? st.animation : 'fade';
  // Marked AND word-timed cues are covered by one ass= filter over the
  // prepared ASS document (see buildAssSubtitleFile); without that file they
  // degrade to plain drawtext (markup stripped / karaoke skipped), so an
  // export never silently loses them.
  const assFile = textFiles && typeof textFiles[ASS_TEXT_ID] === 'string' && textFiles[ASS_TEXT_ID]
    ? textFiles[ASS_TEXT_ID] : null;
  let drewAss = false;
  cues.forEach((cue, i) => {
    const marked = hasEmphasis(cue.text);
    const timed = hasWordTimings(cue);
    if ((marked || timed) && assFile) { drewAss = true; return; }
    if (marked) {
      warnings.push(`Cue ${cue.id}: emphasis markup present but no ${ASS_TEXT_ID} text file available - drawing without emphasis`);
    } else if (timed) {
      warnings.push(`Cue ${cue.id}: word timings present but no ${ASS_TEXT_ID} text file available - drawing without karaoke`);
    }
    const cStart = Math.max(0, num(cue.start, 0));
    const cEnd = Math.max(cStart + 0.05, num(cue.end, cStart + 1));
    const dur = cEnd - cStart;
    const entrance = Math.min(0.5, Math.max(0.12, dur * 0.25));
    const text = captionText(cue, st, W, profId);
    const font = fontFor(text, { fontDir, family: captionFontFamily(st) });
    const tOpt = textOption('s:' + cue.id, text, textFiles, warnings);
    const parts = [
      `drawtext=fontfile='${font}'`,
      tOpt,
      'expansion=none',
      `fontsize=${size}`,
      `fontcolor=${color}`,
      `x=(w-text_w)/2`
    ];
    if (st.bg) {
      const bgColor = colorOf(st.bgColor, '#FF8FC7', warnings, 'Subtitle background');
      const a = clamp(num(st.bgOpacity, 0.9), 0, 1);
      parts.push('box=1', `boxcolor=${bgColor}@${round2(a)}`, `boxborderw=${Math.max(4, Math.round(size * 0.3))}`);
    }
    if (st.outline !== false) parts.push(`borderw=${Math.max(1, Math.round(size / 22))}`, 'bordercolor=black@0.6');
    const baseY = `h-${bottom}-text_h`;
    const px = Math.max(0.01, num(opts.pixelScale, 1));
    if (anim === 'slideup') {
      parts.push(`y='${baseY}+${round3(48 * px)}*max(0,1-min(1,(t-${round3(cStart)})/${round3(entrance)}))'`);
    } else if (anim === 'pop') {
      parts.push(`y='${baseY}+${round3(26 * px)}*pow(max(0,1-min(1,(t-${round3(cStart)})/${round3(entrance)})),2)'`);
    } else {
      parts.push(`y=${baseY}`);
    }
    if (anim !== 'none') {
      const alpha = `min(1,min(max(0,(t-${round3(cStart)})/${round3(entrance)}),max(0,(${round3(cEnd)}-t)/${round3(Math.min(entrance, dur / 2))})))`;
      parts.push(`alpha='${alpha}'`);
    }
    parts.push(`enable='between(t,${round3(cStart)},${round3(cEnd)})'`);
    // Chain output labels are consumed in order by buildExportArgs, so the
    // 'vout' name on the last drawn cue is cosmetic either way.
    const out = i === cues.length - 1 ? 'vout' : `vsub${i}`;
    chains.push({ filter: parts.join(':'), out });
  });
  if (drewAss) {
    // Event timing lives inside the ASS file; one filter covers every marked cue.
    chains.push({ filter: `ass='${escapeFilterPath(assFile)}'`, out: 'vsubass' });
  }
  return chains;
}

// ---------- brand watermark ----------
function cornerPos(corner, W, H, bw, bh, margin) {
  const c = String(corner || 'br');
  const left = margin, right = W - bw - margin;
  const top = margin, bottom = H - bh - margin;
  const cx = Math.round((W - bw) / 2), cy = Math.round((H - bh) / 2);
  switch (c) {
    case 'tl': return { x: left, y: top };
    case 'tc': return { x: cx, y: top };
    case 'tr': return { x: right, y: top };
    case 'ml': return { x: left, y: cy };
    case 'mr': return { x: right, y: cy };
    case 'bl': return { x: left, y: bottom };
    case 'bc': return { x: cx, y: bottom };
    default: return { x: right, y: bottom };
  }
}

// ---------- audio finishing kit (Sprint 5) ----------
// Both chains are fixed, fully validated filter text - no project value is
// ever interpolated into them (the mix flags only decide WHETHER they run).
//
// noiseRemove: afftdn runs PER AUDIO TRACK, right after each track's clips are
// concatenated/padded (audioTrackOut) and before role bucketing/ducking. That
// is the cleanest spot in the existing graph: every audio label exists exactly
// once there, it covers music, voice AND sfx roles uniformly (including video
// tracks' embedded audio, which the mix treats as music), and denoising before
// the sidechain compressor keeps ducking from chasing the noise floor.
//
// voicePreset: one fixed chain on the COMBINED voice signal (voiceMix, i.e.
// the single voice label or the amix of several), placed before ducking
// analysis and the final mix so the sidechain hears the polished voice.
export const NOISE_REMOVE_FILTER = 'afftdn=nf=-55:nr=12:tn=true';
export const VOICE_PRESET_FILTERS = {
  // warm broadcast voice: rumble cut, gentle compression, presence lift
  podcast: 'highpass=f=80,acompressor=threshold=-18dB:ratio=3:attack=12:release=180:makeup=4,equalizer=f=3200:t=q:w=1.2:g=3',
  // loud, bright, club-ready: firmer compression, exciter-style treble, gain
  punchy: 'acompressor=threshold=-14dB:ratio=5:attack=5:release=110:makeup=5,treble=g=4:f=7000:width_type=h:w=5000,volume=1.25',
  // soft and dark: harshness rolled off, whisper-friendly compression
  asmr: 'lowpass=f=12000,acompressor=threshold=-24dB:ratio=2:attack=20:release=300:makeup=2'
};

// Sprint 40B (task-79): the per-track chain reader for the graph builder.
// project.audioChains is { trackId: chain } (validate.js-normalized on load;
// the GUI writes it through the store APIs). Junk shapes (non-object map,
// absent key) read as '' - the splice emits nothing and the graph stays
// byte-identical for projects that never touched chains (legacy key-absent
// contract). A present-but-unusable chain normalizes to zero stages and
// chainToFilters returns '' - same silent no-op.
function trackChainFilters(project, track) {
  const ac = project.audioChains;
  if (!ac || typeof ac !== 'object' || Array.isArray(ac)) return '';
  if (!Object.hasOwn(ac, track.id)) return '';
  return chainToFilters(ac[track.id]);
}

// ---------- encoder selection (Sprint 15B, task-32; Sprint 15D, task-38) ----------
// settings.encoder / settings.encoderPreset ride in the job settings (CLI
// export flags and the GUI export dialog both populate them). The argv segment
// itself is built by encoderArgs() from encoders.js; a validated per-family
// preset then REPLACES the speed-knob token inside that segment. The ladders
// below are mirrored from renderer/js/encoders.js (NVENC_PRESETS, QSV_PRESETS,
// AMF_QUALITIES, SVT_PRESETS), which keeps the enum truth but does not export
// its tables; the same tables are mirrored in cli/cli.mjs (validation) and
// app.js (select options). The libx264/libx265 ladders are the standard x264
// preset lists - encoders.js pins 'medium' and varies CRF only (x265 uses the
// veryfast..placebo subset), the ladder is the explicit speed knob the
// CLI/GUI add on top. Sprint 15D: libsvtav1's ladder is the SVT-AV1 numeric
// presets written fastest-first ('13'..'0' - SVT-AV1 direction: higher
// preset = faster); hevc/av1_nvenc reuse the NVENC p-ladder and hevc/av1_qsv
// the QSV ladder (same enums, -h verified on 6.1.1). Sprint 26A (task-55):
// hevc_amf/av1_amf reuse the AMF speed/balanced/quality enum (their -quality
// option accepts the same names - -h verified on the bundled 6.1.1 build);
// libaom-av1's ladder is the libaom -cpu-used presets written fastest-first
// ('8'..'0' - libaom direction: higher -cpu-used = faster), same pattern as
// libsvtav1.
// >>> encoder preset ladders (kept in sync: renderer/js/encoders.js) >>>
const ENCODER_PRESET_LADDERS = {
  h264_nvenc: ['p1', 'p2', 'p3', 'p4', 'p5', 'p6', 'p7'],
  h264_qsv: ['veryfast', 'faster', 'fast', 'medium', 'slow', 'slower', 'veryslow'],
  h264_amf: ['speed', 'balanced', 'quality'],
  libx264: ['ultrafast', 'superfast', 'veryfast', 'faster', 'fast', 'medium', 'slow', 'slower', 'veryslow', 'placebo'],
  // Sprint 15D (task-38)
  libx265: ['veryfast', 'faster', 'fast', 'medium', 'slow', 'slower', 'veryslow', 'placebo'],
  libsvtav1: ['13', '12', '11', '10', '9', '8', '7', '6', '5', '4', '3', '2', '1', '0'],
  hevc_nvenc: ['p1', 'p2', 'p3', 'p4', 'p5', 'p6', 'p7'],
  av1_nvenc: ['p1', 'p2', 'p3', 'p4', 'p5', 'p6', 'p7'],
  hevc_qsv: ['veryfast', 'faster', 'fast', 'medium', 'slow', 'slower', 'veryslow'],
  av1_qsv: ['veryfast', 'faster', 'fast', 'medium', 'slow', 'slower', 'veryslow'],
  // Sprint 26A (task-55)
  hevc_amf: ['speed', 'balanced', 'quality'],
  av1_amf: ['speed', 'balanced', 'quality'],
  'libaom-av1': ['8', '7', '6', '5', '4', '3', '2', '1', '0']
};
// The argv flag each family's ladder rides on (AMF's quality knob is -quality,
// not -preset; libaom-av1's speed knob is -cpu-used). Families absent here
// (h264_vaapi, h264_videotoolbox) have no speed knob in the encoderArgs shape
// - a preset for them is ignored with a warning. Injection safety: only
// literals from the ladders above ever replace a token in the segment
// (encoderArgs output is literal-only, see its header).
const ENCODER_PRESET_FLAG = {
  h264_nvenc: '-preset', h264_qsv: '-preset', h264_amf: '-quality', libx264: '-preset',
  // Sprint 15D (task-38): every new family's speed knob is -preset.
  libx265: '-preset', libsvtav1: '-preset',
  hevc_nvenc: '-preset', av1_nvenc: '-preset',
  hevc_qsv: '-preset', av1_qsv: '-preset',
  // Sprint 26A (task-55): AMF HEVC/AV1 ride -quality like h264_amf;
  // libaom-av1 rides -cpu-used.
  hevc_amf: '-quality', av1_amf: '-quality', 'libaom-av1': '-cpu-used'
};

function applyEncoderPreset(seg, encName, preset, warnings) {
  const ladder = ENCODER_PRESET_LADDERS[encName];
  const flag = ENCODER_PRESET_FLAG[encName];
  if (!ladder || !flag) {
    warnings.push(`preset "${String(preset).slice(0, 30)}" ignored for ${encName} (no preset knob in the encoder shape)`);
    return;
  }
  if (!ladder.includes(preset)) {
    warnings.push(`preset "${String(preset).slice(0, 30)}" not declared for ${encName} (expected one of: ${ladder.join('|')})`);
    return;
  }
  const i = seg.indexOf(flag);
  if (i >= 0 && i + 1 < seg.length) seg[i + 1] = preset; // validated ladder literal only
}
// <<< encoder preset ladders <<<

// Resolve settings.encoder/encoderPreset into an argv segment (or null for the
// legacy default x264 segment). 'auto'/empty means "no selection reached the
// exporter" - the CLI probe and the GUI catalog resolve auto upstream, and the
// default x264 segment IS the software fallback, so nothing else to do. An
// unknown encoder name falls back with a warning: encoderArgs() throws before
// any value could reach argv, so a bad name can never corrupt the graph.
function encoderSegment(settings, q, warnings) {
  const raw = typeof settings.encoder === 'string' ? settings.encoder.trim() : '';
  if (!raw || raw === 'auto') return null;
  let seg;
  try {
    seg = encoderArgs(raw, q);
  } catch (err) {
    warnings.push(`encoder "${raw.slice(0, 40)}" unavailable (${String((err && err.message) || err).slice(0, 120)}) - using default x264`);
    return null;
  }
  const preset = typeof settings.encoderPreset === 'string' ? settings.encoderPreset.trim().toLowerCase() : '';
  if (preset) applyEncoderPreset(seg, raw, preset, warnings);
  return seg;
}

// ---------- main graph builder ----------
export function buildExportArgs(project, settings, outPath, opts = {}) {
  const warnings = Array.isArray(opts.warnings) ? opts.warnings : [];
  const textFiles = opts.textFiles || {};
  const fontDir = typeof opts.fontDir === 'string' ? opts.fontDir : '';
  // The caller scales the project's text clone into the export frame and
  // passes the same factor for animation pixel offsets (D0 app-side seam).
  const pixelScale = Math.max(0.01, num(opts.pixelScale, 1));
  const videoOnly = opts.videoOnly != null ? opts.videoOnly === true : settings.videoOnly === true;
  const fmt = settings.format || 'mp4';
  const audioOnly = fmt === 'mp3' || fmt === 'wav';
  const W = Math.max(2, Math.round(num(settings.width, num(project.width, 1920))));
  const H = Math.max(2, Math.round(num(settings.height, num(project.height, 1080))));
  const FPS = Math.max(1, Math.round(num(settings.fps, num(project.fps, 30))));
  const fitOverride = FIT_IDS.includes(settings.fitOverride) ? settings.fitOverride : null;
  const total = timelineDurationFrom(project);
  if (!(total > 0)) throw new Error('Timeline is empty - add some clips first.');

  const args = [];
  const chains = [];
  let inputIndex = 0;
  const clipVideoLabels = [];
  const clipAudioLabels = [];
  const mix = project.mix || {};

  // hidden tracks are skipped entirely (review R5)
  const tracks = (project.tracks || []).filter(t => t && t.visible !== false && Array.isArray(t.clips) && t.clips.length > 0);

  // ---- inputs & per-clip chains ----
  for (const track of tracks) {
    const clips = sortedClips(track);
    const vLabels = [], aLabels = [];
    const trackMuted = track.muted === true;
    const role = track.kind === 'audio' ? (track.role || 'music') : null;
    const roleGain = role === 'voice'
      ? clamp(num(mix.voiceVolume, 1), 0, 2)
      : role === 'music' ? clamp(num(mix.musicVolume, 1), 0, 2) : 1;

    for (const clip of clips) {
      const media = mediaFor(project, clip.mediaId);
      if (!media) {
        warnings.push(`Clip ${clip.id}: media ${clip.mediaId} not found - clip skipped`);
        continue;
      }
      const start = num(clip.start, NaN);
      const duration = num(clip.duration, NaN);
      if (!Number.isFinite(start) || !Number.isFinite(duration) || duration <= 0) {
        warnings.push(`Clip ${clip.id}: invalid start/duration - clip skipped`);
        continue;
      }
      const speed = num(clip.speed, 1);
      let atempo = null;
      try {
        if (media.kind !== 'image' && speed !== 1) atempo = atempoChain(speed);
      } catch (err) {
        warnings.push(`Clip ${clip.id}: ${err.message} - clip skipped`);
        continue;
      }
      const srcDur = duration * (media.kind === 'image' ? 1 : speed);
      const fadeIn = Math.max(0, num(clip.fadeIn, 0));
      const fadeOut = Math.max(0, num(clip.fadeOut, 0));

      // ---- chroma key (Sprint 4) ----
      // Keying only happens inside the video chain (visible video track, real
      // video media): stills and audio-only contexts are never keyed.
      const videoChain = !audioOnly && track.kind === 'video' && media.hasVideo !== false;
      const chroma = videoChain && media.kind !== 'image' ? chromaSettings(clip, warnings) : null;

      // Sprint 81B (task-139): the title-effects plan (ADDITIVE - null when
      // the clip carries no clip.title.effects carrier or it normalizes to
      // nothing active; a kinetic title warns + drops). Titles only ever
      // render in the video chain, so the plan is video-chain-only.
      const effPlan = videoChain ? titleEffectsPlan(clip, W, H, FPS, fontDir, warnings, pixelScale) : null;

      // ---- keyframe motion (Sprint 9) ----
      // clip.keyframes animates x/y/scale/rotation over CLIP-RELATIVE seconds;
      // the per-clip chain's setpts=PTS-STARTPTS makes ffmpeg's `t` variable
      // exactly that time base, so the expressions below use `t` directly.
      // keyframeExpr() returns null for a prop without valid keys: that prop
      // stays static and the whole animated stage is skipped (byte-identical
      // args for projects without keyframes). Opacity keyframes are out of
      // scope (keyframes.js drops them at normalization).
      // A prop WITH keys is owned by the animated stage: the static geometry
      // neutralises scale/tx/ty for it so nothing is applied twice.
      const kfScaleExpr = keyframeExpr(clip.keyframes, 'scale');
      const kfXExpr = keyframeExpr(clip.keyframes, 'x');
      const kfYExpr = keyframeExpr(clip.keyframes, 'y');
      const kfRotExpr = keyframeExpr(clip.keyframes, 'rotation');
      const animScale = kfScaleExpr !== null;
      const animX = kfXExpr !== null;
      const animY = kfYExpr !== null;
      const animRot = kfRotExpr !== null;

      const idx = inputIndex++;

      if (media.kind === 'image') {
        args.push('-loop', '1', '-t', srcDur.toFixed(3), '-i', media.path);
      } else {
        args.push('-ss', num(clip.inPoint, 0).toFixed(3), '-t', srcDur.toFixed(3), '-i', media.path);
      }

      // Sprint 9: the keyframe pan/scale stage composites the animated clip
      // over a TRANSPARENT frame-sized base via overlay. The color source
      // drops alpha in the bundled FFmpeg build, so the base chain zeroes it
      // with colorchannelmixer=aa=0 (see the video section). Claimed RIGHT
      // AFTER the clip's own input - same sequencing rule as the chroma bg -
      // and only when the video chain actually needs the stage.
      let kfBaseIdx = -1;
      if (videoChain && (animScale || animX || animY)) {
        kfBaseIdx = inputIndex++;
        args.push('-f', 'lavfi', '-t', duration.toFixed(3), '-i', `color=c=black:s=${W}x${H}:r=${FPS}`);
      }

      // Background source for a keyed clip, claimed RIGHT AFTER the clip's own
      // (and any keyframe base) inputs so every input index stays sequential -
      // multiple keyed clips can never corrupt each other's indices. An
      // unusable image bg is resolved BEFORE any index is claimed, so it
      // cannot shift later inputs either.
      let bgIdx = -1;
      let bgMedia = null;
      if (chroma && chroma.bg) {
        if (chroma.bg.type === 'color') {
          bgIdx = inputIndex++;
          args.push('-f', 'lavfi', '-t', duration.toFixed(3), '-i',
            `color=c=0x${chroma.bg.color.slice(1)}:s=${W}x${H}:r=${FPS}`);
        } else {
          bgMedia = chroma.bg.mediaId ? mediaFor(project, chroma.bg.mediaId) : null;
          if (!bgMedia || bgMedia.kind !== 'image' || !bgMedia.path) {
            warnings.push(`Clip ${clip.id}: chroma background image "${String(chroma.bg.mediaId == null ? '' : chroma.bg.mediaId).slice(0, 40)}" is unavailable - keying without a background`);
          } else {
            bgIdx = inputIndex++;
            args.push('-loop', '1', '-t', duration.toFixed(3), '-i', bgMedia.path);
          }
        }
      }

      // Sprint 81B (task-139): the gradient composite's extra lavfi sources
      // - claimed RIGHT AFTER the clip's existing inputs (the sequencing
      // rule above, the keyframe-base / chroma-bg precedent) so every input
      // index stays sequential: the engine's gradients source
      // (gradientTextGraph().input - static + deterministic by construction:
      // speed=0.00001, seed=1, probed frame-invariant) + the frame-sized
      // black base the white mask MIRROR drawtext paints on. Both ride
      // -t duration exactly like the keyframe base (bounded streams
      // terminate with the clip chain; the composite overlay ends on the
      // main input's EOF).
      let gradIdx = -1, maskIdx = -1;
      if (effPlan && effPlan.gradientActive) {
        gradIdx = inputIndex++;
        args.push('-f', 'lavfi', '-t', duration.toFixed(3), '-i', effPlan.dt.gradient.input);
        maskIdx = inputIndex++;
        args.push('-f', 'lavfi', '-t', duration.toFixed(3), '-i', `color=c=black:s=${W}x${H}:r=${FPS}`);
      }

      // ---- video chain ----
      if (videoChain) {
        const tf = clip.transform || {};
        const scale = Math.max(0.01, num(tf.scale, 1));
        const tx = num(tf.x, 0), ty = num(tf.y, 0);
        const rot = num(tf.rotation, 0);
        const opacity = clamp(num(clip.opacity, 1), 0, 1);
        const fit = fitOverride || (FIT_IDS.includes(clip.fit) ? clip.fit : 'contain');

        const pre = [];
        pre.push('setpts=PTS-STARTPTS' + (media.kind !== 'image' && speed !== 1 ? `/${speed}` : ''));
        pre.push(`fps=${FPS}`);
        pre.push('format=yuva444p');

        // Sprint 9: properties that carry keyframes are neutralised here so
        // the animated stage below owns them (scale -> 1, pan -> 0). Without
        // keyframes every value passes through untouched (byte-identical).
        const geo = fitGeometry({
          W, H, mw: media.width, mh: media.height,
          scale: animScale ? 1 : scale, tx: animX ? 0 : tx, ty: animY ? 0 : ty, fit
        });
        const geoLabel = `geo${idx}`;
        if (fit === 'blur') {
          chains.push(`[${idx}:v]${pre.join(',')},split=2[bgx${idx}][fgx${idx}]`);
          chains.push(`[bgx${idx}]${blurBackgroundFilters(W, H).join(',')}[bgv${idx}]`);
          chains.push(`[fgx${idx}]${geo.join(',')}[fgv${idx}]`);
          chains.push(`[bgv${idx}][fgv${idx}]overlay=x=0:y=0:format=auto:shortest=0[${geoLabel}]`);
        } else {
          chains.push(`[${idx}:v]${pre.join(',')},${geo.join(',')}[${geoLabel}]`);
        }

        // post: chroma key, rotation, title, opacity, fades, alpha + timebase
        // normalisation. The chromakey runs after scale/fit (the geo chain above)
        // and BEFORE the clip is composited with its background below, so the
        // key sees the fitted frame exactly like the preview approximates it.
        // The title is burned in BEFORE the opacity/fade filters so it fades with
        // the clip exactly like the canvas preview does (WYSIWYG); it is still
        // drawn after rotate, so it never rotates with the footage - and after
        // the key, so title pixels are never keyed away.
        //
        // Sprint 9 keyframes split this into head (format + key + animated
        // scale) and tail (rotation + title + opacity + fades + formats) with
        // an overlay stage between them. WITHOUT keyframes head+tail concat
        // into exactly the old single `post` chain (byte-identical args).
        // With keyframes the order is: chromakey -> animated scale -> pan
        // overlay -> [Sprint 10 color] -> rotate -> title -> opacity/fades.
        // Known approximations
        // (documented, preview stays the WYSIWYG reference for static work):
        //  - animated pan is unclamped screen-space offset (the static cover/
        //    contain clamp rules applied to static pans only);
        //  - rotation pivots on the frame centre, while the preview pivots on
        //    centre+pan - identical when pan is 0 or rotation is static;
        //  - 'blur' fit animates the whole composited frame (bg + foreground),
        //    while the preview keeps the blurred background static.
        const postHead = ['format=yuva444p'];
        if (chroma) postHead.push(`chromakey=${chroma.color0x}:similarity=${chroma.similarity}:blend=${chroma.blend}`);
        if (animScale) {
          // Animated scale: an extra eval=frame stage on the fitted W x H
          // frame. in_w/in_h are the frame size (bare w/h are circular in
          // scale expressions); max(2,...)/trunc keep the output valid for
          // any interpolated value. The same evaluate() math as the preview
          // runs inside the expression (keyframes.js keyframeExpr).
          postHead.push(`scale=w='max(2,trunc(in_w*(${kfScaleExpr})))':h='max(2,trunc(in_h*(${kfScaleExpr})))':eval=frame`);
        }
        const postTail = [];
        // Sprint 10 (Color Studio): per-clip color grading sits at the HEAD
        // of the tail - after the chroma/keyframe stages (the tail runs after
        // the animated overlay composites the clip) and before rotation/
        // title/opacity/fades. buildColorFilters() emits validated literals
        // only and NOTHING for a clip without color, so color-free projects
        // build byte-identical args (golden-pinned in tests/color.test.mjs).
        const colorStage = buildColorFilters(clip.color, { textFiles });
        for (const w of colorStage.warnings) warnings.push(`Clip ${clip.id}: ${w}`);
        postTail.push(...colorStage.filters);
        if (animRot) {
          // Animated rotation replaces the static angle: degrees -> radians
          // inside the expression, mirroring the static path's pre-computed
          // rot*PI/180. c=black@0 fills the rotated corners transparently
          // (the same fill the static rotate branch uses).
          postTail.push(`rotate='(${kfRotExpr})*PI/180':c=black@0`);
        } else if (rot) {
          postTail.push(`rotate=${(rot * Math.PI / 180).toFixed(4)}:c=black@0`);
        }
        // Sprint 81B (task-139): the title stage. The plan above decided the
        // shape: drawtext-only slots ride titleFilter's option append inside
        // the single legacy chain (the chain STRUCTURE stays byte-identical);
        // the rounded background (ass stage) or the gradient composite
        // (engine fragments) SPLIT the tail around the title stage instead.
        const preTitleLen = postTail.length; // the split boundary (after color + rotate)
        const effSplit = !!(effPlan && effPlan.anyActive && (effPlan.roundedActive || effPlan.gradientActive));
        const tFilter = effSplit && effPlan.gradientActive
          ? null // the gradient composite owns the title layer (engine header step 4)
          : titleFilter(clip, W, H, textFiles, warnings, { fontDir, effectsPlan: effPlan, fps: FPS, pixelScale });
        if (tFilter && !effSplit) postTail.push(tFilter);
        if (opacity < 1) postTail.push(`colorchannelmixer=aa=${opacity}`);
        if (fadeIn > 0) postTail.push(`fade=t=in:st=0:d=${fadeIn}:alpha=1`);
        if (fadeOut > 0) postTail.push(`fade=t=out:st=${Math.max(0, duration - fadeOut).toFixed(3)}:d=${fadeOut}:alpha=1`);
        postTail.push('format=yuva420p');
        postTail.push('settb=AVTB');
        let vLabel = `vc${idx}`;
        if (!effSplit) {
          // ---- pre-S81-B emission (byte-identical structure) ----
          if (animScale || animX || animY) {
            // Keyframe stage: composite the animated clip over the transparent
            // base. overlay evaluates x/y per frame (its default), so the pan
            // expressions ride ffmpeg's `t` - clip-relative seconds thanks to
            // the setpts above. (main_w-overlay_w)/2 keeps the scaled frame
            // centred; it is a no-op when the scale is static.
            const preLabel = `kfp${idx}`;
            const baseLabel = `kfb${idx}`;
            const posLabel = `kfq${idx}`;
            chains.push(`[${geoLabel}]${postHead.join(',')}[${preLabel}]`);
            chains.push(`[${kfBaseIdx}:v]format=yuva444p,colorchannelmixer=aa=0,settb=AVTB[${baseLabel}]`);
            const xE = animX ? kfXExpr : '0';
            const yE = animY ? kfYExpr : '0';
            chains.push(`[${baseLabel}][${preLabel}]overlay=x='(main_w-overlay_w)/2+(${xE})':y='(main_h-overlay_h)/2+(${yE})':format=auto:shortest=1[${posLabel}]`);
            chains.push(`[${posLabel}]${postTail.join(',')}[${vLabel}]`);
          } else {
            chains.push(`[${geoLabel}]${postHead.concat(postTail).join(',')}[${vLabel}]`);
          }
        } else {
          // ---- Sprint 81B (task-139): the SPLIT emission ----
          const preTitle = postTail.slice(0, preTitleLen); // color + rotate
          const postTitle = postTail.slice(preTitleLen);   // opacity/fades/formats
          // the tail-in label: the keyframe stage's overlay output, or the
          // fitted frame itself (the keyframe variant already ran postHead
          // on the animated base - its head stage is the bare pre-title
          // slice; an EMPTY head stage needs no extra chain at all)
          let cur;
          if (animScale || animX || animY) {
            const preLabel = `kfp${idx}`;
            const baseLabel = `kfb${idx}`;
            const posLabel = `kfq${idx}`;
            chains.push(`[${geoLabel}]${postHead.join(',')}[${preLabel}]`);
            chains.push(`[${kfBaseIdx}:v]format=yuva444p,colorchannelmixer=aa=0,settb=AVTB[${baseLabel}]`);
            const xE = animX ? kfXExpr : '0';
            const yE = animY ? kfYExpr : '0';
            chains.push(`[${baseLabel}][${preLabel}]overlay=x='(main_w-overlay_w)/2+(${xE})':y='(main_h-overlay_h)/2+(${yE})':format=auto:shortest=1[${posLabel}]`);
            cur = posLabel;
          } else {
            cur = geoLabel;
          }
          const headStage = (animScale || animX || animY)
            ? preTitle.join(',')
            : postHead.concat(preTitle).join(',');
          const ttIn = `ttin${idx}`;
          if (headStage) {
            chains.push(`[${cur}]${headStage}[${ttIn}]`);
            cur = ttIn;
          }
          // the rounded-background ass stage BELOW the text (the engine
          // header step 3: drawtext box=1 is rectangular - the rounded
          // shape is its own \p1 vector drawing, the ass:cues temp-file
          // channel carries the document)
          if (effPlan.roundedActive) {
            const tbgFile = textFiles && typeof textFiles['tbg:' + clip.id] === 'string' ? textFiles['tbg:' + clip.id] : null;
            if (tbgFile) {
              const tbgOut = `ttbg${idx}`;
              chains.push(`[${cur}]ass='${escapeFilterPath(tbgFile)}'[${tbgOut}]`);
              cur = tbgOut;
            } else {
              warnings.push(`Title ${clip.id}: rounded-background ASS document unavailable - rendering without the rounded background`);
            }
          }
          if (effPlan.gradientActive) {
            // the gradient composite (engine header step 4): the mask mirror
            // drawtext + the engine's fragments, every label idx-suffixed so
            // two gradient titles in one project cannot collide. The mirror
            // carries the title's text/x/y/fontsize (the SHARED anchor
            // parts) + white fill (the mask luma IS the fill alpha after
            // alphamerge) + the animation alpha (the title fade rides the
            // composite exactly like the plain drawtext would).
            const mirror = [
              `drawtext=fontfile='${effPlan.font}'`,
              textOption('t:' + clip.id, effPlan.text, textFiles, warnings),
              'expansion=none',
              `fontsize=${effPlan.size}`,
              'fontcolor=white',
              ...titleAnchorParts(effPlan.x, effPlan.y, effPlan.exprs)
            ].join(':');
            const gg = effPlan.dt.gradient;
            const sub = (f) => f
              .replaceAll('[TE_GRAD]', `[${gradIdx}:v]`)
              .replaceAll('[TE_MASK]', `[tmraw${idx}]`)
              .replaceAll('[TE_BASE]', `[${cur}]`)
              .replaceAll('[tgrad]', `[tgrad${idx}]`)
              .replaceAll('[tmask]', `[tmask${idx}]`)
              .replaceAll('[tgt]', `[tgt${idx}]`)
              .replaceAll('[tout]', `[tout${idx}]`);
            chains.push(`[${maskIdx}:v]${mirror}[tmraw${idx}]`);
            for (const f of gg.fragments) chains.push(sub(f));
            cur = `tout${idx}`;
          } else if (tFilter) {
            // the plain drawtext title (with its appended effect options)
            const ttxOut = `ttx${idx}`;
            chains.push(`[${cur}]${tFilter}[${ttxOut}]`);
            cur = ttxOut;
          }
          chains.push(`[${cur}]${postTitle.join(',')}[${vLabel}]`);
        }
        if (bgIdx >= 0) {
          // Composite the keyed clip over its background for the clip's timeline
          // duration. Both streams start at 0; shortest=1 caps the composite at
          // the shorter stream (a keyed clip can end early when its source runs
          // out - the track-level tpad then fills the gap like for any clip).
          // The background image uses the clip's effective fit through the same
          // fitGeometry helper as every other still; 'blur' is a foreground
          // treatment, so a blur-fill clip gets a plain cover background.
          const bgFit = fit === 'blur' ? 'cover' : fit;
          const bgLabel = `cbg${bgIdx}`;
          if (chroma.bg.type === 'color') {
            chains.push(`[${bgIdx}:v]format=yuva420p,settb=AVTB[${bgLabel}]`);
          } else {
            const bgGeo = fitGeometry({ W, H, mw: bgMedia.width, mh: bgMedia.height, scale: 1, tx: 0, ty: 0, fit: bgFit });
            chains.push(`[${bgIdx}:v]fps=${FPS},${bgGeo.join(',')},format=yuva420p,settb=AVTB[${bgLabel}]`);
          }
          const composite = `vck${idx}`;
          chains.push(`[${vLabel}][${bgLabel}]overlay=x=0:y=0:format=auto:shortest=1[${composite}]`);
          vLabel = composite;
        }
        vLabels.push({ label: vLabel, clip });
      }

      // ---- audio chain ----
      if (!videoOnly) {
        const muted = trackMuted || clip.muted === true;
        if (media.hasAudio && media.kind !== 'image') {
          const aParts = [];
          if (atempo) aParts.push(atempo);
          aParts.push('aformat=sample_fmts=fltp:channel_layouts=stereo');
          aParts.push('aresample=48000');
          let vol = muted ? 0 : num(clip.volume, 1) * roleGain;
          vol = clamp(vol, 0, 4);
          if (vol !== 1) aParts.push(`volume=${round3(vol)}`);
          if (fadeIn > 0) aParts.push(`afade=t=in:st=0:d=${fadeIn}`);
          if (fadeOut > 0) aParts.push(`afade=t=out:st=${Math.max(0, duration - fadeOut).toFixed(3)}:d=${fadeOut}`);
          aParts.push('asetpts=PTS-STARTPTS');
          if (atempo) {
            // Chained atempo resampling drifts (audio ends ~8.5% short at 0.1x).
            // Force the stream to the clip's timeline duration so A/V stay in
            // sync; the tail is padded with silence when needed (M-01).
            aParts.push(`atrim=0:${duration.toFixed(3)}`);
            aParts.push(`apad=whole_dur=${duration.toFixed(3)}`);
          }
          chains.push(`[${idx}:a]${aParts.join(',')}[ac${idx}]`);
          aLabels.push({ label: `ac${idx}`, clip });
        } else {
          // silent segment for media without audio
          const sIdx = inputIndex++;
          args.push('-f', 'lavfi', '-t', duration.toFixed(3), '-i', 'anullsrc=r=48000:cl=stereo');
          chains.push(`[${sIdx}:a]aformat=sample_fmts=fltp:channel_layouts=stereo,asetpts=PTS-STARTPTS[as${sIdx}]`);
          aLabels.push({ label: `as${sIdx}`, clip });
        }
      }
    }
    clipVideoLabels.push({ track, labels: vLabels });
    clipAudioLabels.push({ track, labels: aLabels });
  }

  // ---- base + silence sources ----
  let baseIdx = -1;
  if (!audioOnly) {
    baseIdx = inputIndex++;
    args.push('-f', 'lavfi', '-t', total.toFixed(3), '-i', `color=c=black:s=${W}x${H}:r=${FPS}`);
  }

  // ---- per-track video composition ----
  const trackVideoOut = [];
  if (!audioOnly) for (const { track, labels } of clipVideoLabels) {
    if (!labels.length) continue;
    let cur = null, curEnd = 0;
    let first = true;
    for (const { label, clip } of labels) {
      if (first) {
        cur = label;
        if (clip.start > 0.02) {
          const out = `tvpad${track.id}_${clip.id}`;
          chains.push(`[${cur}]tpad=start_duration=${clip.start.toFixed(3)}:start_mode=add[${out}]`);
          cur = out;
        }
        curEnd = clipEnd(clip);
        first = false;
        continue;
      }
      const gap = clip.start - curEnd;
      if (gap > 0.02) {
        const out = `tgap${track.id}_${clip.id}`;
        chains.push(`[${cur}]tpad=stop_duration=${gap.toFixed(3)}:stop_mode=add[${out}]`);
        cur = out;
        curEnd += gap;
      }
      const overlap = curEnd - clip.start;
      const prev = prevClipFor(labels, label);
      if (prev && overlap > 0) {
        const requested = prev.clip.transition ? prev.clip.transition.type : null;
        let type = 'fade';
        if (requested) {
          if (TRANSITION_LIST.includes(requested)) type = requested;
          else warnings.push(`Transition "${requested}" is not supported - using fade`);
        }
        const maxDur = Math.min(num(prev.clip.duration, 0), num(clip.duration, 0)) - 0.001;
        const dur = clamp(overlap, 0, maxDur);
        if (dur >= 0.05) {
          const out = `txf${track.id}_${clip.id}`;
          chains.push(`[${cur}][${label}]xfade=transition=${type}:duration=${dur.toFixed(3)}:offset=${clip.start.toFixed(3)}[${out}]`);
          cur = out;
          curEnd = clipEnd(clip);
        } else {
          const out = `tcat${track.id}_${clip.id}`;
          chains.push(`[${cur}][${label}]concat=n=2:v=1:a=0[${out}]`);
          cur = out;
          curEnd = clipEnd(clip);
        }
      } else {
        const out = `tcat${track.id}_${clip.id}`;
        chains.push(`[${cur}][${label}]concat=n=2:v=1:a=0[${out}]`);
        cur = out;
        curEnd = clipEnd(clip);
      }
    }
    if (curEnd < total - 0.02) {
      const out = `tend${track.id}`;
      chains.push(`[${cur}]tpad=stop_duration=${(total - curEnd).toFixed(3)}:stop_mode=add[${out}]`);
      cur = out;
    }
    trackVideoOut.push({ track, label: cur });
  }

  // ---- per-track audio composition ----
  const audioTrackOut = [];
  if (!videoOnly) for (const { track, labels } of clipAudioLabels) {
    if (!labels.length) continue;
    let cur = null, curEnd = 0;
    let first = true;
    for (const { label, clip } of labels) {
      if (first) {
        cur = label;
        if (clip.start > 0.02) {
          const ms = Math.round(clip.start * 1000);
          const out = `adelay${track.id}_${clip.id}`;
          chains.push(`[${cur}]adelay=${ms}:all=1[${out}]`);
          cur = out;
        }
        curEnd = clipEnd(clip);
        first = false;
        continue;
      }
      const prev = prevClipFor(labels, label);
      const gap = clip.start - curEnd;
      if (gap > 0.02) {
        const out = `agap${track.id}_${clip.id}`;
        chains.push(`[${cur}]apad=pad_dur=${gap.toFixed(3)}[${out}]`);
        cur = out;
        curEnd += gap;
      }
      const overlap = curEnd - clip.start;
      if (prev && overlap > 0) {
        const maxDur = Math.min(num(prev.clip.duration, 0), num(clip.duration, 0)) - 0.001;
        const dur = clamp(overlap, 0, maxDur);
        if (dur >= 0.05) {
          const out = `axf${track.id}_${clip.id}`;
          chains.push(`[${cur}][${label}]acrossfade=d=${dur.toFixed(3)}:c1=tri:c2=tri[${out}]`);
          cur = out;
          curEnd = clipEnd(clip);
        } else {
          const out = `acat${track.id}_${clip.id}`;
          chains.push(`[${cur}][${label}]concat=n=2:v=0:a=1[${out}]`);
          cur = out;
          curEnd = clipEnd(clip);
        }
      } else {
        const out = `acat${track.id}_${clip.id}`;
        chains.push(`[${cur}][${label}]concat=n=2:v=0:a=1[${out}]`);
        cur = out;
        curEnd = clipEnd(clip);
      }
    }
    if (curEnd < total - 0.02) {
      const out = `aend${track.id}`;
      chains.push(`[${cur}]apad=pad_dur=${(total - curEnd).toFixed(3)}[${out}]`);
      cur = out;
    }
    // Sprint 5: mix.noiseRemove denoises each track once, right here - see the
    // NOISE_REMOVE_FILTER comment above for why per-track is the clean spot.
    // Absent/false keys emit NOTHING extra (byte-identical regression).
    if (mix.noiseRemove === true) {
      const nrLabel = `nr${audioTrackOut.length}`;
      chains.push(`[${cur}]${NOISE_REMOVE_FILTER}[${nrLabel}]`);
      cur = nrLabel;
    }
    // Sprint 40B (task-79): per-track AUDIO CHAIN splice - the documented
    // integration point (store.js audioChains header: "S40-B owns where the
    // exporter splices chainToFilters in"). ORDER vs the rest of the graph:
    // after the clip assembly/padding and the S5 per-track denoise, BEFORE
    // role bucketing - so the chain sees the full-track signal exactly like
    // the denoiser does, the ducking sidechain hears the processed signal,
    // and the final-mix loudnorm still runs last on the summed mix. Covers
    // audio AND video tracks uniformly (a video track's embedded audio is
    // treated as music at the mix, per the store.js contract). A track
    // without a usable chain emits NOTHING (legacy byte-stability, the same
    // contract as noiseRemove); chainToFilters normalizes, so junk entries
    // are repaired here exactly like everywhere else.
    const trackChain = trackChainFilters(project, track);
    if (trackChain) {
      const chainLabel = `ach${audioTrackOut.length}`;
      chains.push(`[${cur}]${trackChain}[${chainLabel}]`);
      cur = chainLabel;
    }
    audioTrackOut.push({ track, label: cur });
  }

  // ---- final video composite: bottom tracks first ----
  const st = project.subtitleStyle || {};
  const subCues = (project.subtitles || []).filter(c => c && typeof c.text === 'string' && c.text.length);
  const hasSubs = !audioOnly && st.on !== false && subCues.length > 0;
  let vcur = `vbase${baseIdx}`;
  if (!audioOnly) {
    chains.push(`[${baseIdx}:v]settb=AVTB[${vcur}]`);
    const ordered = [...trackVideoOut].reverse(); // array index 0 = topmost; draw bottom first
    ordered.forEach((tvo, i) => {
      const last = i === ordered.length - 1;
      const out = last ? (hasSubs ? 'vmixPre' : 'voutPre') : `vmix${i}`;
      chains.push(`[${vcur}][${tvo.label}]overlay=x=0:y=0:format=auto:shortest=0[${out}]`);
      vcur = out;
    });
    if (hasSubs) {
      const subs = subtitleFilters(project, W, H, FPS, textFiles, warnings, { fontDir, pixelScale });
      for (const s of subs) {
        chains.push(`[${vcur}]${s.filter}[${s.out}]`);
        vcur = s.out;
      }
    }
    // ---- brand watermark (topmost) ----
    const brand = project.brand || {};
    if (brand.on && brand.mediaId) {
      const logo = mediaFor(project, brand.mediaId);
      if (!logo) {
        warnings.push('Brand watermark skipped: logo media is missing');
      } else if (!(num(logo.width, 0) > 0 && num(logo.height, 0) > 0)) {
        warnings.push('Brand watermark skipped: logo dimensions are unknown');
      } else {
        const bw = Math.max(8, Math.round(W * clamp(num(brand.scale, 0.16), 0.02, 1)));
        const bh = Math.max(8, Math.round(bw * (num(logo.height, 1) / num(logo.width, 1))));
        const margin = Math.round(clamp(num(brand.margin, 48), 0, Math.max(0, Math.min(W, H) / 2)));
        const pos = cornerPos(brand.corner, W, H, bw, bh, margin);
        const bIdx = inputIndex++;
        if (logo.kind === 'image') args.push('-loop', '1', '-t', total.toFixed(3), '-i', logo.path);
        else args.push('-t', total.toFixed(3), '-i', logo.path);
        const op = clamp(num(brand.opacity, 0.9), 0, 1);
        chains.push(`[${bIdx}:v]fps=${FPS},scale=${bw}:${bh},format=yuva420p,colorchannelmixer=aa=${round3(op)},settb=AVTB[brand]`);
        chains.push(`[${vcur}][brand]overlay=x=${pos.x}:y=${pos.y}:format=auto:shortest=0[vbrand]`);
        vcur = 'vbrand';
      }
    }
  }

  // ---- final audio mix (auto-ducking + optional loudness normalisation) ----
  let aout = null;
  if (!videoOnly) {
    const voiceLabels = [], musicLabels = [], otherLabels = [];
    for (const { track, label } of audioTrackOut) {
      const role = track.kind === 'audio' ? (track.role || 'music') : 'music';
      if (role === 'voice') voiceLabels.push(label);
      else if (role === 'sfx') otherLabels.push(label);
      else musicLabels.push(label);
    }
    const ducking = settings.ducking != null ? !!settings.ducking : !!mix.ducking;
    let voiceMix = null;
    if (voiceLabels.length === 1) voiceMix = voiceLabels[0];
    else if (voiceLabels.length > 1) {
      chains.push(`${voiceLabels.map(l => `[${l}]`).join('')}amix=inputs=${voiceLabels.length}:normalize=0:duration=longest[voicemix]`);
      voiceMix = 'voicemix';
    }

    // Sprint 5: mix.voicePreset runs a fixed finishing chain on the combined
    // voice signal, BEFORE ducking analysis and the final mix. Only known
    // preset ids engage; anything else is ignored with a warning (the
    // validated chains live in VOICE_PRESET_FILTERS).
    let voicePreset = null;
    if (typeof mix.voicePreset === 'string' && mix.voicePreset !== 'none') {
      if (VOICE_PRESETS.includes(mix.voicePreset)) voicePreset = mix.voicePreset;
      else warnings.push(`Voice preset "${mix.voicePreset.slice(0, 30)}" is unknown - ignored`);
    }
    if (voiceMix && voicePreset) {
      chains.push(`[${voiceMix}]${VOICE_PRESET_FILTERS[voicePreset]}[voiceproc]`);
      voiceMix = 'voiceproc';
    }

    const finalInputs = [];
    if (ducking && voiceMix && musicLabels.length) {
      // The voice signal feeds one sidechain compressor per music bed plus one
      // copy for the final mix. A filter output label can only be consumed once,
      // so it must be split N+1 ways; re-using the voice label directly (the old
      // single-music path) emitted an invalid filter graph.
      const scLabels = musicLabels.map((_, i) => `sc${i}`);
      chains.push(`[${voiceMix}]asplit=${musicLabels.length + 1}${scLabels.map(l => `[${l}]`).join('')}[voiceSplit]`);
      musicLabels.forEach((label, i) => {
        chains.push(`[${label}][${scLabels[i]}]sidechaincompress=threshold=0.05:ratio=6:attack=18:release=420:level_sc=1:makeup=1[duck${i}]`);
        finalInputs.push(`duck${i}`);
      });
      finalInputs.push('voiceSplit');
      finalInputs.push(...otherLabels);
    } else {
      finalInputs.push(...musicLabels);
      // With a voice preset active, voiceMix carries the processed label;
      // otherwise the original per-track voice labels feed the mix unchanged
      // (byte-identical regression for projects without the Sprint 5 keys).
      if (voicePreset && voiceMix) finalInputs.push(voiceMix);
      else finalInputs.push(...voiceLabels);
      finalInputs.push(...otherLabels);
    }

    let mixLabel;
    if (!finalInputs.length) {
      const sIdx = inputIndex++;
      args.push('-f', 'lavfi', '-t', total.toFixed(3), '-i', 'anullsrc=r=48000:cl=stereo');
      chains.push(`[${sIdx}:a]anull[mixraw]`);
      mixLabel = 'mixraw';
    } else if (finalInputs.length === 1) {
      chains.push(`[${finalInputs[0]}]anull[mixraw]`);
      mixLabel = 'mixraw';
    } else {
      chains.push(`${finalInputs.map(l => `[${l}]`).join('')}amix=inputs=${finalInputs.length}:normalize=0:duration=longest[mix0]`);
      // normalize=0 can clip a summed mix (review M-02)
      chains.push('[mix0]alimiter=limit=0.97[mixraw]');
      mixLabel = 'mixraw';
    }
    chains.push(`[${mixLabel}]atrim=0:${total.toFixed(3)},aresample=48000[mixnorm]`);
    const loud = settings.loudnorm != null ? !!settings.loudnorm : !!mix.loudnorm;
    if (loud) chains.push('[mixnorm]loudnorm=I=-14:TP=-1.5:LRA=11:linear=true[aout]');
    else chains.push('[mixnorm]anull[aout]');
    aout = 'aout';
  }

  // ---- output ----
  const q = settings.quality || 'medium';
  const crfMap = { high: 18, medium: 21, low: 26 };
  const webmCrf = { high: 28, medium: 32, low: 38 };
  const mp3Br = { high: '320k', medium: '192k', low: '128k' };
  let codecArgs;
  if (fmt === 'webm') {
    // H.264 encoder selection is MP4/MOV-only (VP9 owns webm here).
    if (typeof settings.encoder === 'string' && settings.encoder.trim() && settings.encoder.trim() !== 'auto') {
      warnings.push(`--encoder "${settings.encoder.trim().slice(0, 40)}" applies to MP4/MOV only - ignored for webm`);
    }
    codecArgs = ['-c:v', 'libvpx-vp9', '-crf', String(webmCrf[q] || 32), '-b:v', '0', '-c:a', 'libopus', '-b:a', '192k'];
  } else if (fmt === 'mp3') {
    codecArgs = ['-c:a', 'libmp3lame', '-b:a', mp3Br[q] || '320k'];
  } else if (fmt === 'wav') {
    codecArgs = ['-c:a', 'pcm_s16le'];
  } else {
    // mp4/mov: encoder selection (Sprint 15B). encoderSegment() returns the
    // encoders.js argv fragment (+ validated preset override) or null for the
    // legacy default. Container-level flags (-pix_fmt, audio codec, -movflags)
    // stay with the exporter per the encoders.js quality contract.
    const seg = encoderSegment(settings, q, warnings);
    const encoderPart = seg || ['-c:v', 'libx264', '-preset', 'medium', '-crf', String(crfMap[q] || 21)];
    codecArgs = [...encoderPart,
      '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart'];
  }
  const filterScript = chains.join(';');
  args.push('-filter_complex', filterScript);
  if (audioOnly) args.push('-map', `[${aout}]`, '-vn');
  else if (videoOnly) args.push('-map', `[${vcur}]`);
  else args.push('-map', `[${vcur}]`, '-map', `[${aout}]`);
  if (!videoOnly) {
    args.push(...codecArgs);
    if (!audioOnly) args.push('-r', String(FPS));
  }
  args.push(outPath);

  return { args, total, filterScript, warnings };
}

function prevClipFor(labels, label) {
  const key = typeof label === 'string' ? label : label && label.label;
  const idx = labels.findIndex(l => l.label === key);
  return idx > 0 ? labels[idx - 1] : null;
}

function timelineDurationFrom(project) {
  let end = 0;
  for (const t of project.tracks || []) {
    for (const c of (t && t.clips) || []) {
      const e = clipEnd(c);
      if (Number.isFinite(e)) end = Math.max(end, e);
    }
  }
  return end;
}

// ---------- run (GUI only): background export queue ----------
// Serialization point: main.js `export:start` runs ONE ffmpeg job at a time -
// a new export:start supersedes (kills) whatever is running - and
// `export:progress` is a global broadcast without job ids. The queue therefore
// serializes renders renderer-side: exactly one job is 'rendering' at any
// moment, every other job waits as 'queued', and the rendering job's progress
// listener is the only consumer of the broadcast (listeners are unsubscribed
// when a job finishes, so stale ones can never mis-attribute progress).
// This module stays DOM-free; app.js owns the queue dock UI.

let fontDirCache = null;
export function setFontDir(dir) { fontDirCache = typeof dir === 'string' ? dir : null; }
export function getFontDir() { return fontDirCache; }

// job: { id, label, path, settings, status: queued|rendering|done|canceled|failed, pct, error, stderr? }
const queueJobs = [];
const queueListeners = new Set();
const settleWaiters = new Map(); // jobId -> resolve fn (runExport compat wrapper)
let queueSeq = 0;
let pumping = false;

function emitQueue(type, job) {
  for (const cb of Array.from(queueListeners)) {
    try { cb(type, job); } catch (e) { /* a broken listener must not stall the queue */ }
  }
}

function findQueueJob(id) { return queueJobs.find(j => j.id === id) || null; }

export function isExporting() {
  return queueJobs.some(j => j.status === 'queued' || j.status === 'rendering');
}

export function getExportQueue() { return queueJobs.slice(); }

export function onExportQueueChange(cb) {
  if (typeof cb !== 'function') return () => {};
  queueListeners.add(cb);
  return () => queueListeners.delete(cb);
}

// specs: [{ label, path, settings, project? }] - one queue job per output
// file, so a multi-target batch export becomes one job per target size.
// Sprint 24B (task-53): an OPTIONAL per-job `project` snapshot - the
// Repurposing Pipeline's "Export all shorts" batch renders each short's own
// materialised timeline without touching the live project. A job without one
// renders state.project at render time exactly as before (null project = the
// pre-24B behaviour, byte-identical args). The exporter never mutates the
// snapshot; app.js owns building it.
export function enqueueExports(specs) {
  const added = [];
  for (const s of Array.isArray(specs) ? specs : []) {
    if (!s || typeof s.path !== 'string' || !s.path || !s.settings) continue;
    const job = {
      id: 'eqj-' + (++queueSeq),
      label: typeof s.label === 'string' && s.label ? s.label : s.path,
      path: s.path,
      settings: s.settings,
      project: (s.project && typeof s.project === 'object') ? s.project : null,
      status: 'queued',
      pct: 0,
      error: null
    };
    queueJobs.push(job);
    added.push(job);
  }
  if (added.length) {
    emitQueue('add');
    pumpQueue();
  }
  return added.map(j => j.id);
}

export function cancelExportJob(id) {
  const job = findQueueJob(id);
  if (!job) return;
  if (job.status === 'queued') {
    job.status = 'canceled';
    emitQueue('settle', job);
  } else if (job.status === 'rendering') {
    // The cancel may land while the job is still preparing texts (ffmpeg not
    // spawned yet - export:cancel would no-op), so flag it AND kill the proc
    // if one is running. runJob checks the flag before spawning.
    job.cancelRequested = true;
    if (window.api && typeof window.api.cancelExport === 'function') window.api.cancelExport();
  }
}

export function cancelAllExports() {
  let killedActive = false;
  for (const job of queueJobs) {
    if (job.status === 'queued') { job.status = 'canceled'; emitQueue('settle', job); }
    else if (job.status === 'rendering') { job.cancelRequested = true; killedActive = true; }
  }
  if (killedActive && window.api && typeof window.api.cancelExport === 'function') window.api.cancelExport();
}

// Drop finished jobs (done/canceled/failed); the dock's close button uses this.
export function clearFinishedExports() {
  const before = queueJobs.length;
  for (let i = queueJobs.length - 1; i >= 0; i--) {
    const s = queueJobs[i].status;
    if (s === 'done' || s === 'canceled' || s === 'failed') queueJobs.splice(i, 1);
  }
  if (queueJobs.length !== before) emitQueue('clear');
}

async function pumpQueue() {
  if (pumping) return;
  pumping = true;
  try {
    for (;;) {
      const job = queueJobs.find(j => j.status === 'queued');
      if (!job) break;
      job.status = 'rendering';
      job.pct = 0;
      emitQueue('add'); // structural event: a job started rendering
      let result;
      try {
        result = await runJob(job);
      } catch (err) {
        result = { ok: false, error: String((err && err.message) || err) };
      }
      if (result.canceled) {
        job.status = 'canceled';
      } else if (result.ok) {
        job.status = 'done';
        job.pct = 100;
        // Sprint 15B: a hardware-encoder runtime fallback re-rendered this job
        // on x264; carry the warning so the UI can tell the user.
        if (result.fallbackWarning) job.fallbackWarning = result.fallbackWarning;
      } else {
        job.status = 'failed';
        job.error = result.error || 'ffmpeg failed';
        if (result.stderr) job.stderr = result.stderr;
      }
      emitQueue('settle', job);
      const settle = settleWaiters.get(job.id);
      if (settle) { settleWaiters.delete(job.id); settle(result); }
    }
  } finally {
    pumping = false;
  }
}

// One render pass: build the graph, stream progress into job.pct, run ffmpeg.
// DOM-free - the pump reports state through emitQueue.
async function runJob(job) {
  // Sprint 24B: a job may carry a per-project snapshot (repurposing batch
  // exports); otherwise the live project renders exactly as before.
  const project = (job.project && typeof job.project === 'object') ? job.project : state.project;
  // D0: titles/captions are authored in project pixels. Scale a CLONE's text
  // values into this job's frame; the exporter's direct contract and the live
  // project stay untouched (native-size jobs skip the clone entirely).
  const metrics = exportTextMetrics(project, job.settings);
  const exportProject = scaleTextForExport(project, metrics);
  const texts = collectTexts(exportProject, { width: metrics.W, height: metrics.H, textScale: metrics.textScale });
  // texts go through files so apostrophes/newlines survive drawtext
  const prep = window.api && typeof window.api.prepareTexts === 'function'
    ? await window.api.prepareTexts(texts)
    : { dir: null, files: {} };
  const warnings = [];
  let offProgress = null;
  try {
    if (job.cancelRequested) return { ok: false, canceled: true }; // canceled while preparing
    const { args, total, filterScript } = buildExportArgs(exportProject, job.settings, job.path, {
      textFiles: prep.files || {},
      warnings,
      fontDir: fontDirCache || '',
      pixelScale: metrics.textScale
    });
    for (const w of warnings) console.warn('[export]', w);
    if (job.cancelRequested) return { ok: false, canceled: true };
    if (window.api && typeof window.api.onExportProgress === 'function') {
      offProgress = window.api.onExportProgress(({ seconds, total: tot }) => {
        if (job.status !== 'rendering') return;
        if (!Number.isFinite(seconds) || !Number.isFinite(tot) || tot <= 0) return;
        job.pct = clamp((seconds / tot) * 100, 0, 100);
        emitQueue('progress', job);
      });
    }
    const result = await window.api.startExport(args, total, filterScript);
    if (result.canceled) return { ok: false, canceled: true };
    if (result.code === 0) return { ok: true };
    // Sprint 15B runtime fallback (mirrors the CLI job loop): a hardware
    // encoder that fails to initialise at runtime (device-less QSV, driver
    // issues, absent GPU) must never break the export. Rebuild the graph once
    // with libx264 and retry; surface a warning so the user knows the render
    // landed on software. If the software retry also fails, that error is the
    // real external failure and surfaces below. Sprint 15D: the membership
    // check uses HW_PREFERENCE_ALL so the HEVC/AV1 hardware variants
    // (hevc_nvenc, av1_nvenc, hevc_qsv, av1_qsv) get the same retry.
    const encName = typeof job.settings.encoder === 'string' ? job.settings.encoder : '';
    if (encName && HW_PREFERENCE_ALL.includes(encName)) {
      const fbWarning = `encoder ${encName} failed at runtime (exit ${result.code}) - re-rendered with x264 (CPU)`;
      console.warn('[export]', fbWarning);
      if (job.cancelRequested) return { ok: false, canceled: true };
      const fallbackSettings = { ...job.settings, encoder: 'libx264' };
      delete fallbackSettings.encoderPreset;
      const retry = buildExportArgs(exportProject, fallbackSettings, job.path, {
        textFiles: prep.files || {},
        warnings,
        fontDir: fontDirCache || '',
        pixelScale: metrics.textScale
      });
      const retryResult = await window.api.startExport(retry.args, retry.total, retry.filterScript);
      if (retryResult.canceled) return { ok: false, canceled: true };
      if (retryResult.code === 0) return { ok: true, fallbackWarning: fbWarning };
      if (retryResult.stderr) console.error('FFMPEG STDERR:', retryResult.stderr);
      return {
        ok: false,
        error: `encoder ${encName} failed at runtime and the x264 retry also failed (exit ${retryResult.code})`,
        stderr: retryResult.stderr
      };
    }
    if (result.stderr) console.error('FFMPEG STDERR:', result.stderr);
    return { ok: false, error: result.error || `ffmpeg exit ${result.code}`, stderr: result.stderr };
  } finally {
    // unsubscribe: a finished job must never receive (or emit) progress again
    if (offProgress) { try { offProgress(); } catch (e) { /* ignore */ } }
    try {
      if (prep.dir && window.api && typeof window.api.cleanupTexts === 'function') {
        window.api.cleanupTexts(prep.dir);
      }
    } catch (err) {
      console.warn('[export] cleanupTexts failed', err);
    }
  }
}

// Compatibility wrapper (dev tools tools/e2e*.mjs, feat-test.mjs and the
// window.__novacut debug hook): enqueue ONE job and await its result, keeping
// the pre-queue { ok, canceled, error, stderr } contract.
export async function runExport(settings, outPath) {
  const [id] = enqueueExports([{ label: String(outPath || 'export'), path: outPath, settings }]);
  if (!id) return { ok: false, error: 'runExport: no job enqueued' };
  const job = findQueueJob(id);
  if (job && job.status !== 'queued' && job.status !== 'rendering') {
    if (job.status === 'done') return { ok: true };
    if (job.status === 'canceled') return { ok: false, canceled: true };
    return { ok: false, error: job.error, stderr: job.stderr };
  }
  return await new Promise((resolve) => { settleWaiters.set(id, resolve); });
}
