// exporter.js - builds the ffmpeg filter graph and runs the export.
// DOM-free except runExport(): the CLI imports the graph builder directly.
import { state, clipEnd } from './store.js';
import {
  escapeFilterPath, fontFor, TRANSITION_LIST, FIT_IDS,
  TITLE_ANIM_IDS, clamp, normalizeColor
} from './util.js';
import { wrapSubText } from './subtitles.js';

const DEFAULT_TITLE = {
  on: false, text: '', x: 960, y: 540, size: 64, color: '#ffffff',
  animation: 'fade', bg: false, bgColor: '#FF8FC7', bgOpacity: 0.9, uppercase: false, font: 'rounded'
};
const COLOR_RE = /^(#[0-9a-fA-F]{3,8}|[a-zA-Z]{3,20})(@[0-9]*\.?[0-9]+)?$/;
const DEFAULT_CAPTION = {
  size: 48, color: '#ffffff', bottom: 60, outline: true, bg: false,
  bgColor: '#FF8FC7', bgOpacity: 0.9, animation: 'fade', uppercase: false, font: 'rounded'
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

export function captionText(cue, style = {}, width = 1920) {
  const raw = String((cue && cue.text) == null ? '' : cue.text);
  const text = style.uppercase ? raw.toUpperCase() : raw;
  return wrapSubText(text, charsPerLine(width, style.size));
}

export function titleText(clip, width = 1920) {
  const t = (clip && clip.title) || {};
  const raw = String(t.text == null ? '' : t.text);
  const text = t.uppercase ? raw.toUpperCase() : raw;
  return wrapSubText(text, charsPerLine(width, t.size));
}

// every user-visible text that needs a textfile (apostrophe-safe rendering)
export function collectTexts(project) {
  const out = [];
  if (!project) return out;
  const W = num(project.width, 1920);
  const st = project.subtitleStyle || {};
  for (const track of project.tracks || []) {
    if (!track || track.visible === false) continue;
    if (track.kind !== 'video') continue; // titles only belong on video tracks
    for (const clip of track.clips || []) {
      const t = clip && clip.title;
      if (t && t.on && typeof t.text === 'string' && t.text.length) {
        out.push({ id: 't:' + clip.id, text: titleText(clip, W) });
      }
    }
  }
  if (st.on !== false) {
    for (const cue of project.subtitles || []) {
      if (cue && typeof cue.text === 'string' && cue.text.length) {
        out.push({ id: 's:' + cue.id, text: captionText(cue, st, W) });
      }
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

// ---------- title overlays (animated, boxed, mirrored by the preview) ----------
function animationExprs(anim, entrance, dur) {
  // returns { alpha, y } expression strings (or null). The y strings carry a
  // CENTER_Y placeholder that titleFilter replaces with the text's vertical
  // anchor (y - text_h/2), so animated titles share the fade titles' anchor
  // instead of sitting text_h/2 lower.
  // NOTE: ffmpeg's expression evaluator only takes 2-argument min()/max() and
  // has no Math.* helpers - keep these expressions plain.
  const e = Math.max(0.16, Math.min(1.2, Number(entrance) || 0.4));
  const d = Math.max(0.2, Number(dur) || 1);
  const fadeOut = Math.min(e, d / 2);
  const alphaIn = `max(0,t/${round3(e)})`;
  const alphaOut = `max(0,(${round3(d)}-t)/${round3(fadeOut)})`;
  const alphaAll = `min(1,min(${alphaIn},${alphaOut}))`;
  if (anim === 'pop') {
    return {
      alpha: alphaAll,
      y: `CENTER_Y+46*pow(max(0,1-min(1,t/${round3(e)})),2)`
    };
  }
  if (anim === 'slideup') {
    return {
      alpha: alphaAll,
      y: `CENTER_Y+70*max(0,1-min(1,t/${round3(e)}))`
    };
  }
  if (anim === 'none') return { alpha: null, y: null };
  return { alpha: alphaAll, y: null }; // fade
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
  const anim = TITLE_ANIM_IDS.includes(title.animation) ? title.animation : 'fade';
  const entrance = Math.min(0.8, Math.max(0.22, dur * 0.28));
  const exprs = animationExprs(anim, entrance, dur);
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
  const yBase = `${y}-text_h/2`;
  parts.push(`x=${x}-text_w/2`);
  parts.push(`y=${exprs.y ? `'${exprs.y.replace('CENTER_Y', yBase)}'` : yBase}`);
  if (exprs.alpha) parts.push(`alpha='${exprs.alpha}'`);
  return parts.join(':');
}

// ---------- subtitle burn-in ----------
function subtitleFilters(project, W, H, FPS, textFiles, warnings, opts = {}) {
  const st = Object.assign({}, DEFAULT_CAPTION, project.subtitleStyle || {});
  const chains = [];
  const cues = (project.subtitles || []).filter(c => c && typeof c.text === 'string' && c.text.length);
  if (!cues.length) return chains;
  const size = Math.max(8, Math.round(num(st.size, 48)));
  const color = colorOf(st.color, '#ffffff', warnings, 'Subtitle style');
  const bottom = Math.max(0, Math.round(num(st.bottom, 60)));
  const fontDir = opts.fontDir || '';
  const anim = TITLE_ANIM_IDS.includes(st.animation) ? st.animation : 'fade';
  cues.forEach((cue, i) => {
    const cStart = Math.max(0, num(cue.start, 0));
    const cEnd = Math.max(cStart + 0.05, num(cue.end, cStart + 1));
    const dur = cEnd - cStart;
    const entrance = Math.min(0.5, Math.max(0.12, dur * 0.25));
    const text = captionText(cue, st, W);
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
    if (anim === 'slideup') {
      parts.push(`y='${baseY}+48*max(0,1-min(1,(t-${round3(cStart)})/${round3(entrance)}))'`);
    } else if (anim === 'pop') {
      parts.push(`y='${baseY}+26*pow(max(0,1-min(1,(t-${round3(cStart)})/${round3(entrance)})),2)'`);
    } else {
      parts.push(`y=${baseY}`);
    }
    if (anim !== 'none') {
      const alpha = `min(1,min(max(0,(t-${round3(cStart)})/${round3(entrance)}),max(0,(${round3(cEnd)}-t)/${round3(Math.min(entrance, dur / 2))})))`;
      parts.push(`alpha='${alpha}'`);
    }
    parts.push(`enable='between(t,${round3(cStart)},${round3(cEnd)})'`);
    const out = i === cues.length - 1 ? 'vout' : `vsub${i}`;
    chains.push({ filter: parts.join(':'), out });
  });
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

// ---------- main graph builder ----------
export function buildExportArgs(project, settings, outPath, opts = {}) {
  const warnings = Array.isArray(opts.warnings) ? opts.warnings : [];
  const textFiles = opts.textFiles || {};
  const fontDir = typeof opts.fontDir === 'string' ? opts.fontDir : '';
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
      const idx = inputIndex++;

      if (media.kind === 'image') {
        args.push('-loop', '1', '-t', srcDur.toFixed(3), '-i', media.path);
      } else {
        args.push('-ss', num(clip.inPoint, 0).toFixed(3), '-t', srcDur.toFixed(3), '-i', media.path);
      }

      // ---- video chain ----
      if (!audioOnly && track.kind === 'video' && media.hasVideo !== false) {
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

        const geo = fitGeometry({ W, H, mw: media.width, mh: media.height, scale, tx, ty, fit });
        const geoLabel = `geo${idx}`;
        if (fit === 'blur') {
          chains.push(`[${idx}:v]${pre.join(',')},split=2[bgx${idx}][fgx${idx}]`);
          chains.push(`[bgx${idx}]${blurBackgroundFilters(W, H).join(',')}[bgv${idx}]`);
          chains.push(`[fgx${idx}]${geo.join(',')}[fgv${idx}]`);
          chains.push(`[bgv${idx}][fgv${idx}]overlay=x=0:y=0:format=auto:shortest=0[${geoLabel}]`);
        } else {
          chains.push(`[${idx}:v]${pre.join(',')},${geo.join(',')}[${geoLabel}]`);
        }

        // post: rotation, title, opacity, fades, alpha + timebase normalisation.
        // The title is burned in BEFORE the opacity/fade filters so it fades with
        // the clip exactly like the canvas preview does (WYSIWYG); it is still
        // drawn after rotate, so it never rotates with the footage.
        const post = ['format=yuva444p'];
        if (rot) post.push(`rotate=${(rot * Math.PI / 180).toFixed(4)}:c=black@0`);
        const tFilter = titleFilter(clip, W, H, textFiles, warnings, { fontDir });
        if (tFilter) post.push(tFilter);
        if (opacity < 1) post.push(`colorchannelmixer=aa=${opacity}`);
        if (fadeIn > 0) post.push(`fade=t=in:st=0:d=${fadeIn}:alpha=1`);
        if (fadeOut > 0) post.push(`fade=t=out:st=${Math.max(0, duration - fadeOut).toFixed(3)}:d=${fadeOut}:alpha=1`);
        post.push('format=yuva420p');
        post.push('settb=AVTB');
        chains.push(`[${geoLabel}]${post.join(',')}[vc${idx}]`);
        vLabels.push({ label: `vc${idx}`, clip });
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
      const subs = subtitleFilters(project, W, H, FPS, textFiles, warnings, { fontDir });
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
      finalInputs.push(...musicLabels, ...voiceLabels, ...otherLabels);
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
    codecArgs = ['-c:v', 'libvpx-vp9', '-crf', String(webmCrf[q] || 32), '-b:v', '0', '-c:a', 'libopus', '-b:a', '192k'];
  } else if (fmt === 'mp3') {
    codecArgs = ['-c:a', 'libmp3lame', '-b:a', mp3Br[q] || '320k'];
  } else if (fmt === 'wav') {
    codecArgs = ['-c:a', 'pcm_s16le'];
  } else {
    codecArgs = ['-c:v', 'libx264', '-preset', 'medium', '-crf', String(crfMap[q] || 21),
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

// ---------- run (GUI only) ----------
let exporting = false;
let fontDirCache = null;

export function isExporting() { return exporting; }
export function setFontDir(dir) { fontDirCache = typeof dir === 'string' ? dir : null; }
export function getFontDir() { return fontDirCache; }

export async function runExport(settings, outPath) {
  const texts = collectTexts(state.project);
  // texts go through files so apostrophes/newlines survive drawtext
  const prep = window.api && typeof window.api.prepareTexts === 'function'
    ? await window.api.prepareTexts(texts)
    : { dir: null, files: {} };
  const warnings = [];
  const progEl = document.getElementById('export-progress');
  const bar = document.getElementById('exp-bar');
  const text = document.getElementById('exp-text');
  exporting = true;
  try {
    const { args, total, filterScript } = buildExportArgs(state.project, settings, outPath, {
      textFiles: prep.files || {},
      warnings,
      fontDir: fontDirCache || ''
    });
    for (const w of warnings) console.warn('[export]', w);
    if (progEl) progEl.classList.remove('hidden');
    if (bar) bar.style.width = '0%';
    if (text) text.textContent = 'Starting encoder\u2026';

    window.api.onExportProgress(({ seconds, total: tot }) => {
      if (!Number.isFinite(seconds) || !Number.isFinite(tot) || tot <= 0) return;
      const pct = clamp((seconds / tot) * 100, 0, 100);
      if (bar) bar.style.width = pct.toFixed(1) + '%';
      const fmtT = (s) => {
        const m = Math.floor(s / 60), sec = Math.floor(s % 60);
        return `${m}:${String(sec).padStart(2, '0')}`;
      };
      if (text) text.textContent = `Encoding\u2026 ${pct.toFixed(0)}%  (${fmtT(seconds)} / ${fmtT(tot)})`;
      const st = document.getElementById('status-export');
      if (st) {
        st.classList.remove('hidden');
        st.textContent = `Exporting: ${pct.toFixed(0)}%`;
      }
    });

    const result = await window.api.startExport(args, total, filterScript);

    if (result.canceled) {
      setStatus('Export canceled');
      return { ok: false, canceled: true };
    }
    if (result.code === 0) {
      setStatus(`Export complete: ${outPath}`);
      return { ok: true };
    }
    setStatus('Export failed - see console for ffmpeg errors');
    if (result.stderr) console.error('FFMPEG STDERR:', result.stderr);
    return { ok: false, error: result.error || `ffmpeg exit ${result.code}`, stderr: result.stderr };
  } finally {
    try {
      if (prep.dir && window.api && typeof window.api.cleanupTexts === 'function') {
        window.api.cleanupTexts(prep.dir);
      }
    } catch (err) {
      console.warn('[export] cleanupTexts failed', err);
    }
    exporting = false;
    if (progEl) progEl.classList.add('hidden');
    const stEl = document.getElementById('status-export');
    if (stEl) stEl.classList.add('hidden');
  }
}

function setStatus(msg) {
  const el = document.getElementById('status-msg');
  if (el) el.textContent = msg;
}
