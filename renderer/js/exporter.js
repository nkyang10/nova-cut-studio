// exporter.js - builds the ffmpeg filter graph and runs the export
import { state, clipEnd } from './store.js';
import { escapeDrawtext, escapeFilterPath, fontFor, TRANSITION_LIST, clamp } from './util.js';
import { wrapSubText } from './subtitles.js';

const DEFAULT_TITLE = { on: false, text: '', x: 960, y: 540, size: 64, color: '#ffffff' };
const COLOR_RE = /^(#[0-9a-fA-F]{3,8}|[a-zA-Z]{3,20})(@[0-9]*\.?[0-9]+)?$/;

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

// every user-visible text that needs a textfile (apostrophe-safe rendering)
export function collectTexts(project) {
  const out = [];
  if (!project) return out;
  for (const track of project.tracks || []) {
    if (!track || track.visible === false) continue;
    if (track.kind !== 'video') continue; // titles only belong on video tracks
    for (const clip of track.clips || []) {
      const t = clip && clip.title;
      if (t && t.on && typeof t.text === 'string' && t.text.length) {
        out.push({ id: 't:' + clip.id, text: t.text });
      }
    }
  }
  const st = project.subtitleStyle || {};
  if (st.on !== false) {
    for (const cue of project.subtitles || []) {
      if (cue && typeof cue.text === 'string' && cue.text.length) {
        out.push({ id: 's:' + cue.id, text: cue.text });
      }
    }
  }
  return out;
}

function textOption(id, text, textFiles, warnings) {
  const p = textFiles[id];
  if (p) return `textfile='${escapeFilterPath(p)}'`;
  warnings.push(`Text ${id}: no text file available - falling back to drawtext text= (apostrophes are replaced)`);
  return `text='${escapeDrawtext(text)}'`;
}

export function buildExportArgs(project, settings, outPath, opts = {}) {
  const warnings = Array.isArray(opts.warnings) ? opts.warnings : [];
  const textFiles = opts.textFiles || {};
  const videoOnly = opts.videoOnly != null ? opts.videoOnly === true : settings.videoOnly === true;
  const fmt = settings.format || 'mp4';
  const audioOnly = fmt === 'mp3' || fmt === 'wav';
  const W = Math.max(2, Math.round(num(settings.width, num(project.width, 1920))));
  const H = Math.max(2, Math.round(num(settings.height, num(project.height, 1080))));
  const FPS = Math.max(1, Math.round(num(settings.fps, num(project.fps, 30))));
  const total = timelineDurationFrom(project);
  if (!(total > 0)) throw new Error('Timeline is empty - add some clips first.');

  const args = [];
  const chains = [];
  let inputIndex = 0;
  const clipVideoLabels = [];
  const clipAudioLabels = [];

  // hidden tracks are skipped entirely (review R5)
  const tracks = (project.tracks || []).filter(t => t && t.visible !== false && Array.isArray(t.clips) && t.clips.length > 0);

  // ---- inputs & per-clip chains ----
  for (const track of tracks) {
    const clips = sortedClips(track);
    const vLabels = [], aLabels = [];
    const trackMuted = track.muted === true;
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

      // video chain
      if (!audioOnly && track.kind === 'video' && media.hasVideo !== false) {
        const tf = clip.transform || {};
        const scale = num(tf.scale, 1);
        const tx = num(tf.x, 0), ty = num(tf.y, 0);
        const rot = num(tf.rotation, 0);
        const opacity = clamp(num(clip.opacity, 1), 0, 1);
        const parts = [];
        if (media.kind !== 'image' && speed !== 1) parts.push(`setpts=(PTS-STARTPTS)/${speed}`);
        parts.push(`fps=${FPS}`);
        parts.push('format=yuva444p'); // alpha needed for the transparent pad
        const mw = num(media.width, 0), mh = num(media.height, 0);
        if (mw > 0 && mh > 0) {
          // fit inside the frame, apply user scale, then position via a
          // transparent pad (can only grow) and crop back to W:H (review R6).
          const fit = Math.min(W / mw, H / mh);
          const dw = Math.max(2, Math.round(round2(mw * fit * scale)));
          const dh = Math.max(2, Math.round(round2(mh * fit * scale)));
          const pw = Math.max(W, dw), ph = Math.max(H, dh);
          const px = clamp(Math.round((pw - dw) / 2 + tx), 0, pw - dw);
          const py = clamp(Math.round((ph - dh) / 2 + ty), 0, ph - dh);
          parts.push(`scale=${dw}:${dh}`);
          parts.push('setsar=1');
          parts.push(`pad=${pw}:${ph}:${px}:${py}:color=0x00000000`);
          parts.push(`crop=${W}:${H}:${Math.round((pw - W) / 2)}:${Math.round((ph - H) / 2)}`);
        } else {
          if (tx || ty) warnings.push(`Clip ${clip.id}: media size unknown - position ignored`);
          parts.push(`scale=${W}:${H}:force_original_aspect_ratio=decrease`);
          parts.push(`pad=${W}:${H}:(ow-iw)/2:(oh-ih)/2:color=0x00000000`);
          parts.push('setsar=1');
        }
        if (rot) parts.push(`rotate=${(rot * Math.PI / 180).toFixed(4)}:c=black@0`);
        if (opacity < 1) parts.push(`colorchannelmixer=aa=${opacity}`);
        // alpha=1: without it the fade paints opaque black over lower tracks
        if (fadeIn > 0) parts.push(`fade=t=in:st=0:d=${fadeIn}:alpha=1`);
        if (fadeOut > 0) parts.push(`fade=t=out:st=${Math.max(0, duration - fadeOut).toFixed(3)}:d=${fadeOut}:alpha=1`);
        // title
        const title = clip.title;
        if (title && title.on && typeof title.text === 'string' && title.text.length) {
          const font = fontFor(title.text);
          const tOpt = textOption('t:' + clip.id, title.text, textFiles, warnings);
          const tSize = Math.max(1, Math.round(num(title.size, DEFAULT_TITLE.size)));
          const tColor = colorOf(title.color, DEFAULT_TITLE.color, warnings, `Title ${clip.id}`);
          const tX = Math.round(num(title.x, W / 2));
          const tY = Math.round(num(title.y, H / 2));
          parts.push(`drawtext=fontfile='${font}':${tOpt}:fontsize=${tSize}:fontcolor=${tColor}` +
            `:x=${tX}-text_w/2:y=${tY}-text_h/2:borderw=2:bordercolor=black@0.5`);
        }
        parts.push('format=yuva420p');
        parts.push('settb=AVTB');
        chains.push(`[${idx}:v]${parts.join(',')}[vc${idx}]`);
        vLabels.push({ label: `vc${idx}`, clip });
      }

      // audio chain
      if (!videoOnly) {
        const muted = trackMuted || clip.muted === true;
        if (media.hasAudio && media.kind !== 'image') {
          const aParts = [];
          if (atempo) aParts.push(atempo);
          aParts.push('aformat=sample_fmts=fltp:channel_layouts=stereo');
          aParts.push('aresample=48000');
          const vol = muted ? 0 : num(clip.volume, 1);
          if (vol !== 1) aParts.push(`volume=${vol}`);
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
  const audioMixInputs = [];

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
    audioMixInputs.push(cur);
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
      const out = last ? (hasSubs ? 'vmixPre' : 'vout') : `vmix${i}`;
      chains.push(`[${vcur}][${tvo.label}]overlay=x=0:y=0:format=auto:shortest=0[${out}]`);
      vcur = out;
    });

    // ---- subtitle burn-in ----
    if (hasSubs) {
      subCues.forEach((cue, i) => {
        const font = fontFor(cue.text);
        const tOpt = textOption('s:' + cue.id, cue.text, textFiles, warnings);
        const wrapped = wrapSubText(cue.text, 42);
        const out = i === subCues.length - 1 ? 'vout' : `vsub${i}`;
        const size = Math.max(1, Math.round(num(st.size, 48)));
        const color = colorOf(st.color, '#ffffff', warnings, 'Subtitle style');
        const bottom = Math.max(0, Math.round(num(st.bottom, 60)));
        const cStart = Math.max(0, num(cue.start, 0));
        const cEnd = Math.max(cStart + 0.001, num(cue.end, cStart + 1));
        chains.push(
          `[${vcur}]drawtext=fontfile='${font}':${tOpt}:fontsize=${size}:fontcolor=${color}` +
          `:x=(w-text_w)/2:y=h-${bottom}-text_h:borderw=${st.outline === false ? 0 : 2}:bordercolor=black@0.6` +
          `:enable='between(t,${cStart.toFixed(3)},${cEnd.toFixed(3)})'[${out}]`
        );
        vcur = out;
      });
    }
  }

  // ---- final audio mix ----
  let aout = null;
  if (!videoOnly) {
    if (audioMixInputs.length === 0) {
      const sIdx = inputIndex++;
      args.push('-f', 'lavfi', '-t', total.toFixed(3), '-i', 'anullsrc=r=48000:cl=stereo');
      chains.push(`[${sIdx}:a]anull[aout]`);
      aout = 'aout';
    } else if (audioMixInputs.length === 1) {
      chains.push(`[${audioMixInputs[0]}]atrim=0:${total.toFixed(3)},aresample=48000[aout]`);
      aout = 'aout';
    } else {
      chains.push(`${audioMixInputs.map(l => `[${l}]`).join('')}amix=inputs=${audioMixInputs.length}:normalize=0:duration=longest[amix0]`);
      // normalize=0 can clip a summed mix (review M-02)
      chains.push('[amix0]alimiter=limit=0.97[alim0]');
      chains.push(`[alim0]atrim=0:${total.toFixed(3)},aresample=48000[aout]`);
      aout = 'aout';
    }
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

// ---------- run ----------
let exporting = false;

export function isExporting() { return exporting; }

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
      warnings
    });
    for (const w of warnings) console.warn('[export]', w);
    if (progEl) progEl.classList.remove('hidden');
    if (bar) bar.style.width = '0%';
    if (text) text.textContent = 'Starting encoder…';

    window.api.onExportProgress(({ seconds, total: tot }) => {
      if (!Number.isFinite(seconds) || !Number.isFinite(tot) || tot <= 0) return;
      const pct = clamp((seconds / tot) * 100, 0, 100);
      if (bar) bar.style.width = pct.toFixed(1) + '%';
      const fmtT = (s) => {
        const m = Math.floor(s / 60), sec = Math.floor(s % 60);
        return `${m}:${String(sec).padStart(2, '0')}`;
      };
      if (text) text.textContent = `Encoding… ${pct.toFixed(0)}%  (${fmtT(seconds)} / ${fmtT(tot)})`;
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
