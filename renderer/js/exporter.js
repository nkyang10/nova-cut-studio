// exporter.js - builds the ffmpeg filter graph and runs the export
import { state, timelineDuration, clipEnd, getMedia, findClipTrack, clipsSorted } from './store.js';
import { escapeDrawtext } from './util.js';
import { wrapSubText } from './subtitles.js';

const FONT = 'C\\:/Windows/Fonts/arial.ttf';

// escape for drawtext but keep real newlines (they render as line breaks)
function escapeSub(t) {
  return String(t)
    .replace(/\\/g, '\\\\')
    .replace(/'/g, "\\'")
    .replace(/:/g, '\\:')
    .replace(/%/g, '\\%')
    .replace(/,/g, '\\,')
    .replace(/;/g, '\\;');
}

function atempoChain(speed) {
  // ffmpeg atempo accepts 0.5..2.0 per instance; chain for extremes
  const parts = [];
  let s = speed;
  while (s > 2) { parts.push(2); s /= 2; }
  while (s < 0.5) { parts.push(0.5); s /= 0.5; }
  parts.push(Math.round(s * 1000) / 1000);
  return parts.map(p => `atempo=${p}`).join(',');
}

export function buildExportArgs(project, settings, outPath) {
  const W = settings.width, H = settings.height, FPS = settings.fps;
  const fmt = settings.format || 'mp4';
  const audioOnly = fmt === 'mp3' || fmt === 'wav';
  const videoOnly = settings.videoOnly === true;
  const total = timelineDurationFrom(project);
  if (total <= 0) throw new Error('Timeline is empty - add some clips first.');

  const args = [];
  const chains = [];
  let inputIndex = 0;
  const clipVideoLabels = []; // per track: labels
  const clipAudioLabels = [];

  // gather tracks that have clips
  const tracks = project.tracks.filter(t => t.clips.length > 0);

  // ---- inputs & per-clip chains ----
  for (const track of tracks) {
    const clips = clipsSorted(track);
    const vLabels = [], aLabels = [];
    for (const clip of clips) {
      const media = getMedia(clip.mediaId);
      if (!media) continue;
      const srcDur = clip.duration * (media.kind === 'image' ? 1 : clip.speed);
      const idx = inputIndex++;

      if (media.kind === 'image') {
        args.push('-loop', '1', '-t', srcDur.toFixed(3), '-i', media.path);
      } else {
        args.push('-ss', clip.inPoint.toFixed(3), '-t', srcDur.toFixed(3), '-i', media.path);
      }

      // video chain (only for clips that have video; skipped for audio-only exports)
      if (!audioOnly && track.kind === 'video' && media.hasVideo) {
        const parts = [];
        if (media.kind !== 'image' && clip.speed !== 1) {
          parts.push(`setpts=(PTS-STARTPTS)/${clip.speed}`);
        }
        parts.push(`scale=${W}:${H}:force_original_aspect_ratio=decrease`);
        parts.push(`pad=${W}:${H}:(ow-iw)/2:(oh-ih)/2:color=black`);
        parts.push('setsar=1');
        parts.push(`fps=${FPS}`);
        // user transform
        if (clip.transform.scale !== 1) {
          parts.push(`scale=iw*${clip.transform.scale}:ih*${clip.transform.scale}`);
          parts.push(`pad=${W}:${H}:(ow-iw)/2:(oh-ih)/2:color=black`);
          parts.push('setsar=1');
        }
        if (clip.transform.rotation) {
          parts.push(`rotate=${(clip.transform.rotation * Math.PI / 180).toFixed(4)}:c=black`);
        }
        // opacity
        parts.push('format=yuva444p');
        if (clip.opacity < 1) parts.push(`colorchannelmixer=aa=${clip.opacity}`);
        // fades
        if (clip.fadeIn > 0) parts.push(`fade=t=in:st=0:d=${clip.fadeIn}`);
        if (clip.fadeOut > 0) parts.push(`fade=t=out:st=${Math.max(0, clip.duration - clip.fadeOut).toFixed(3)}:d=${clip.fadeOut}`);
        // title
        if (clip.title && clip.title.on && clip.title.text) {
          const txt = escapeDrawtext(clip.title.text);
          parts.push(`drawtext=fontfile='${FONT}':text='${txt}':fontsize=${clip.title.size}:fontcolor=${clip.title.color}:x=${clip.title.x}-text_w/2:y=${clip.title.y}-text_h/2:borderw=2:bordercolor=black@0.5`);
        }
        parts.push('format=yuva420p');
        parts.push('settb=AVTB');
        chains.push(`[${idx}:v]${parts.join(',')}[vc${idx}]`);
        vLabels.push({ label: `vc${idx}`, clip });
      }

      // audio chain
      if (!videoOnly) {
      const aParts = [];
      if (media.hasAudio && media.kind !== 'image') {
        if (clip.speed !== 1) aParts.push(atempoChain(clip.speed));
        aParts.push('aformat=sample_fmts=fltp:channel_layouts=stereo');
        aParts.push('aresample=48000');
      } else {
        // silent segment
        const sIdx = inputIndex++;
        args.push('-f', 'lavfi', '-t', clip.duration.toFixed(3), '-i', 'anullsrc=r=48000:cl=stereo');
        chains.push(`[${sIdx}:a]aformat=sample_fmts=fltp:channel_layouts=stereo,asetpts=PTS-STARTPTS[as${sIdx}]`);
        aLabels.push({ label: `as${sIdx}`, clip });
        continue;
      }
      if (clip.volume !== 1) aParts.push(`volume=${clip.volume}`);
      if (clip.fadeIn > 0) aParts.push(`afade=t=in:st=0:d=${clip.fadeIn}`);
      if (clip.fadeOut > 0) aParts.push(`afade=t=out:st=${Math.max(0, clip.duration - clip.fadeOut).toFixed(3)}:d=${clip.fadeOut}`);
      aParts.push('asetpts=PTS-STARTPTS');
      chains.push(`[${idx}:a]${aParts.join(',')}[ac${idx}]`);
      aLabels.push({ label: `ac${idx}`, clip });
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
  let audioMixInputs = [];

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
      if (overlap >= 0.08) {
        // transition from previous clip
        const prev = prevClipFor(labels, label);
        const type = prev && prev.clip.transition ? prev.clip.transition.type : 'fade';
        const out = `txf${track.id}_${clip.id}`;
        chains.push(`[${cur}][${label}]xfade=transition=${type}:duration=${overlap.toFixed(3)}:offset=${clip.start.toFixed(3)}[${out}]`);
        cur = out;
        curEnd = clipEnd(clip);
      } else {
        const out = `tcat${track.id}_${clip.id}`;
        chains.push(`[${cur}][${label}]concat=n=2:v=1:a=0[${out}]`);
        cur = out;
        curEnd = clipEnd(clip);
      }
    }
    // pad to total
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
      if (overlap >= 0.08) {
        const out = `axf${track.id}_${clip.id}`;
        chains.push(`[${cur}][${label}]acrossfade=d=${overlap.toFixed(3)}:c1=tri:c2=tri[${out}]`);
        cur = out;
        curEnd = clipEnd(clip);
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
  const subCues = (project.subtitles || []).filter(c => c.text);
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
        const txt = escapeSub(wrapSubText(cue.text, 42));
        const out = i === subCues.length - 1 ? 'vout' : `vsub${i}`;
        chains.push(
          `[${vcur}]drawtext=fontfile='${FONT}':text='${txt}':fontsize=${st.size || 48}:fontcolor=${st.color || '#ffffff'}` +
          `:x=(w-text_w)/2:y=h-${st.bottom || 60}-text_h:borderw=${st.outline === false ? 0 : 2}:bordercolor=black@0.6` +
          `:enable='between(t,${cue.start.toFixed(3)},${cue.end.toFixed(3)})'[${out}]`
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
      chains.push(`[amix0]atrim=0:${total.toFixed(3)},aresample=48000[aout]`);
      aout = 'aout';
    }
  }

  // ---- output ----
  const crfMap = { high: 18, medium: 21, low: 26 };
  let codecArgs;
  if (fmt === 'webm') {
    codecArgs = ['-c:v', 'libvpx-vp9', '-crf', '32', '-b:v', '0', '-c:a', 'libopus', '-b:a', '192k'];
  } else if (fmt === 'mp3') {
    codecArgs = ['-c:a', 'libmp3lame', '-b:a', '320k'];
  } else if (fmt === 'wav') {
    codecArgs = ['-c:a', 'pcm_s16le'];
  } else {
    codecArgs = ['-c:v', 'libx264', '-preset', 'medium', '-crf', String(crfMap[settings.quality] || 21),
      '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart'];
  }
  args.push('-filter_complex', chains.join(';'));
  if (audioOnly) args.push('-map', `[${aout}]`, '-vn');
  else if (videoOnly) args.push('-map', `[${vcur}]`);
  else args.push('-map', `[${vcur}]`, '-map', `[${aout}]`);
  if (!videoOnly) {
    args.push(...codecArgs);
    if (!audioOnly) args.push('-r', String(FPS));
  }
  args.push(outPath);

  return { args, total };
}

function prevClipFor(labels, label) {
  const idx = labels.findIndex(l => l.label === label.label);
  return idx > 0 ? labels[idx - 1] : null;
}

function timelineDurationFrom(project) {
  let end = 0;
  for (const t of project.tracks) for (const c of t.clips) end = Math.max(end, clipEnd(c));
  return end;
}

// ---------- run ----------
let exporting = false;

export function isExporting() { return exporting; }

export async function runExport(settings, outPath) {
  const { args, total } = buildExportArgs(state.project, settings, outPath);
  exporting = true;
  const progEl = document.getElementById('export-progress');
  const bar = document.getElementById('exp-bar');
  const text = document.getElementById('exp-text');
  progEl.classList.remove('hidden');
  bar.style.width = '0%';
  text.textContent = 'Starting encoder…';

  window.api.onExportProgress(({ seconds, total: tot }) => {
    const pct = Math.min(100, (seconds / tot) * 100);
    bar.style.width = pct.toFixed(1) + '%';
    const fmt = (s) => {
      const m = Math.floor(s / 60), sec = Math.floor(s % 60);
      return `${m}:${String(sec).padStart(2, '0')}`;
    };
    text.textContent = `Encoding… ${pct.toFixed(0)}%  (${fmt(seconds)} / ${fmt(tot)})`;
    const st = document.getElementById('status-export');
    st.classList.remove('hidden');
    st.textContent = `Exporting: ${pct.toFixed(0)}%`;
  });

  const result = await window.api.startExport(args, total);
  exporting = false;
  progEl.classList.add('hidden');
  document.getElementById('status-export').classList.add('hidden');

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
}

function setStatus(msg) {
  const el = document.getElementById('status-msg');
  if (el) el.textContent = msg;
}