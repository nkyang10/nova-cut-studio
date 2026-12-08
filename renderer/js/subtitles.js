// subtitles.js - parse SRT / VTT / ASS subtitle files into cues
function tsToSec(ts) {
  // accepts HH:MM:SS,mmm | HH:MM:SS.mmm | MM:SS.mmm | SS.mmm
  ts = String(ts).trim().replace(',', '.');
  const parts = ts.split(':').map(p => p.trim());
  let h = 0, m = 0, s = 0;
  if (parts.length === 3) { h = +parts[0]; m = +parts[1]; s = +parts[2]; }
  else if (parts.length === 2) { m = +parts[0]; s = +parts[1]; }
  else { s = +parts[0]; }
  return h * 3600 + m * 60 + s;
}

function cleanText(t) {
  return t
    .replace(/\{[^}]*\}/g, '')            // strip ass override tags
    .replace(/<[^>]*>/g, '')              // strip html-ish tags
    .replace(/\\N/gi, '\n')
    .replace(/\\n/g, '\n')
    .replace(/\\h/g, ' ')
    .replace(/\r/g, '')
    .trim();
}

export function parseSubtitles(text, ext) {
  const cues = [];
  ext = (ext || '').toLowerCase();

  if (ext === '.ass' || ext === '.ssa') {
    for (const line of text.split('\n')) {
      if (!line.startsWith('Dialogue:')) continue;
      // Format: Dialogue: Marked,Start,End,Style,Name,MarginL,MarginR,MarginV,Effect,Text
      const m = line.match(/^Dialogue:\s*([^,]*),([^,]*),([^,]*),([^,]*),([^,]*),([^,]*),([^,]*),([^,]*),([^,]*),(.*)$/);
      if (!m) continue;
      const start = tsToSec(m[2]);
      const end = tsToSec(m[3]);
      const txt = cleanText(m[10]);
      if (txt) cues.push({ start, end: Math.max(end, start + 0.5), text: txt });
    }
    return cues;
  }

  // SRT / VTT: blocks separated by blank lines
  const blocks = text.replace(/\r\n/g, '\n').split(/\n\s*\n/);
  const timeRe = /(\d{1,2}:)?\d{1,2}:\d{2}[,.]\d{1,3}\s*-->\s*(\d{1,2}:)?\d{1,2}:\d{2}[,.]\d{1,3}/;
  for (const block of blocks) {
    const lines = block.split('\n').map(l => l.trim()).filter(l => l.length);
    if (!lines.length) continue;
    let ti = lines.findIndex(l => timeRe.test(l));
    if (ti === -1) continue;
    const [start, end] = lines[ti].split('-->').map(s => tsToSec(s.trim()));
    const txt = cleanText(lines.slice(ti + 1).join('\n'));
    if (txt) cues.push({ start, end: Math.max(end, start + 0.5), text: txt });
  }
  return cues;
}

export function isSubtitleFile(p) {
  return /\.(srt|vtt|ass|ssa)$/i.test(p);
}

// wrap text to ~maxChars per line on word boundaries, preserving explicit newlines
export function wrapSubText(text, maxChars = 42) {
  return String(text).split('\n').flatMap(line => {
    const words = line.split(/\s+/).filter(Boolean);
    const out = [];
    let cur = '';
    for (const w of words) {
      if (!cur) cur = w;
      else if ((cur + ' ' + w).length <= maxChars) cur += ' ' + w;
      else { out.push(cur); cur = w; }
    }
    if (cur) out.push(cur);
    return out.length ? out : [''];
  }).join('\n');
}