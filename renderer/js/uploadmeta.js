// uploadmeta.js - pure upload-metadata helpers (Sprint 34, task-70).
// Turns the timeline the creator already built into the metadata they would
// otherwise type by hand for every upload:
//   - chaptersFromProject(project): the project markers become the chapter
//     list ([{time, title}] with mm:ss / hh:mm:ss timecodes, sorted),
//   - descriptionSkeleton(project, opts): a ready-to-paste description
//     skeleton (title, chapters block, handle/link placeholders, tags line
//     and a sponsor-disclaimer slot).
//
// PURE ESM by contract: no DOM, no node:, no imports at all. Same opts ->
// deep-equal output; junk in the project (missing fields, non-finite marker
// times, non-string labels) is skipped or replaced, never thrown.
//
// Sponsor detection convention (documented): the GUI's "Insert sponsor block"
// action (app.js) drops a timeline marker whose label starts with
// SPONSOR_MARKER_PREFIX ('🤝'). descriptionSkeleton() treats any marker whose
// trimmed label starts with that prefix as "a sponsor block exists in this
// project" and adds the disclaimer slot; when the label carries a handle
// ('🤝 Sponsor · @nova') the handle is woven into the slot text. The marker
// also rides chaptersFromProject as a normal chapter (the sponsor segment is
// a real chapter of the video).
export const SPONSOR_MARKER_PREFIX = '🤝';

// Format a timeline second count as an upload timecode: mm:ss below an hour
// ("0:05", "12:34"), h:mm:ss at an hour or more ("1:02:03"). Seconds round to
// the nearest whole second (chapters are whole-second landmarks); negative /
// junk input clamps to 0:00.
export function formatTimecode(seconds) {
  const n = Number(seconds);
  const s = Number.isFinite(n) && n > 0 ? Math.round(n) : 0;
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  const mm = String(m).padStart(2, '0');
  const ss = String(sec).padStart(2, '0');
  return h > 0 ? `${h}:${mm}:${ss}` : `${m}:${ss}`;
}

function cleanLabel(v) {
  return typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : '';
}

// Is this marker the sponsor-block marker? (Label starts with the prefix
// after whitespace collapse - the GUI writes '🤝 Sponsor…'.)
export function isSponsorMarker(marker) {
  if (!marker || typeof marker !== 'object') return false;
  return cleanLabel(marker.label).startsWith(SPONSOR_MARKER_PREFIX);
}

// Extract the sponsor handle woven into a sponsor marker label
// ('🤝 Sponsor · @nova' -> 'nova'); '' when the label carries none.
export function sponsorHandleFromLabel(label) {
  const m = /@([^\s@·]+)/.exec(cleanLabel(label));
  return m ? m[1] : '';
}

/**
 * chaptersFromProject(project) -> [{ time, title }]
 * Sorted by time; `time` is the formatted timecode (formatTimecode), `title`
 * is the marker label or "Chapter N" (1-based, post-sort) when the label is
 * blank. Junk markers (missing, non-object, non-finite or negative time) are
 * skipped silently - the function never throws and never mutates the input.
 */
export function chaptersFromProject(project) {
  const markers = project && Array.isArray(project.markers) ? project.markers : [];
  const valid = [];
  for (const m of markers) {
    if (!m || typeof m !== 'object') continue;
    const t = Number(m.time);
    if (!Number.isFinite(t) || t < 0) continue;
    valid.push({ seconds: t, title: cleanLabel(m.label) });
  }
  valid.sort((a, b) => a.seconds - b.seconds);
  return valid.map((c, i) => ({
    time: formatTimecode(c.seconds),
    title: c.title || `Chapter ${i + 1}`
  }));
}

// Normalise opts.tags (array | comma-separated string | missing) into a list
// of trimmed non-empty strings. Deterministic, order preserved.
function normalizeTags(tags) {
  if (tags == null) return [];
  const list = Array.isArray(tags) ? tags : String(tags).split(',');
  const out = [];
  for (const t of list) {
    const s = cleanLabel(t);
    if (s) out.push(s);
  }
  return out;
}

/**
 * descriptionSkeleton(project, opts) -> string
 * opts: {
 *   chapters?: boolean (default true - include the chapters block),
 *   format?: 'md' | 'txt' (default 'md'; 'txt' drops the markdown markers),
 *   tags?: string[] | csv string (optional "Tags:" line),
 *   handle?: string (creator handle for the links block; placeholder when
 *              missing),
 *   title?: string (override for the project name),
 *   sponsor?: string | boolean (force the disclaimer slot; a string is the
 *              sponsor name/handle to weave in - auto-detection from the
 *              🤝 marker convention runs on top of this)
 * }
 * Pure + deterministic: same project + opts -> identical string. The sponsor
 * slot appears when a 🤝 marker exists in the project OR opts.sponsor is set.
 */
export function descriptionSkeleton(project, opts = {}) {
  const p = project && typeof project === 'object' ? project : {};
  const o = opts && typeof opts === 'object' ? opts : {};
  const format = String(o.format == null ? 'md' : o.format).trim().toLowerCase() === 'txt' ? 'txt' : 'md';
  const md = format === 'md';
  const title = cleanLabel(o.title) || cleanLabel(p.name) || 'Untitled video';
  const lines = [];
  const h1 = md ? '# ' : '';
  const h2 = md ? '## ' : '';

  lines.push(`${h1}${title}`);
  lines.push('');
  lines.push(md ? '(One or two sentences describing the video - edit this line.)' : '(One or two sentences describing the video - edit this line.)');

  // chapters block
  if (o.chapters !== false) {
    lines.push('');
    lines.push(`${h2}${md ? 'Chapters' : 'CHAPTERS'}`);
    const chapters = chaptersFromProject(p);
    if (chapters.length) {
      for (const c of chapters) lines.push(`${c.time} ${c.title}`);
    } else {
      lines.push(md ? '_No chapters yet - add timeline markers and export again._' : '(No chapters yet - add timeline markers and export again.)');
    }
  }

  // sponsor disclaimer slot (🤝 marker convention or explicit opts.sponsor)
  const markers = Array.isArray(p.markers) ? p.markers : [];
  const sponsorMarker = markers.find(isSponsorMarker);
  const forced = o.sponsor != null && o.sponsor !== false && String(o.sponsor).trim() && String(o.sponsor).trim().toLowerCase() !== 'none';
  if (sponsorMarker || forced) {
    const fromLabel = sponsorMarker ? sponsorHandleFromLabel(sponsorMarker.label) : '';
    const handle = forced && !fromLabel ? cleanLabel(o.sponsor === true ? '' : o.sponsor) : '';
    const who = fromLabel ? `@${fromLabel}` : (handle ? `@${handle}` : '');
    lines.push('');
    lines.push(`${h2}${md ? 'Sponsor' : 'SPONSOR'}`);
    lines.push(who
      ? `🤝 This video includes a sponsored segment - thanks to ${who} for supporting the channel!`
      : '🤝 This video includes a sponsored segment - thanks to my sponsor for supporting the channel! (name them here)');
  }

  // links & handle placeholders
  lines.push('');
  lines.push(`${h2}${md ? 'Links & socials' : 'LINKS & SOCIALS'}`);
  const handle = cleanLabel(o.handle);
  lines.push(handle ? `- @${handle}` : '- @your-handle (edit this placeholder)');
  lines.push(md ? '- your-link-here (edit this placeholder)' : '- your-link-here (edit this placeholder)');

  // optional tags line
  const tags = normalizeTags(o.tags);
  if (tags.length) {
    lines.push('');
    lines.push(`Tags: ${tags.join(', ')}`);
  }
  return lines.join('\n') + '\n';
}