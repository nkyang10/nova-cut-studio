// renderer/js/mediaorg.js - Media & Project Organization engine (Sprint 18A).
// Pure ESM and dependency-free (no DOM, no node: imports, not even the other
// renderer modules - the feedback.js contract): safe in the browser renderer,
// in the headless CLI (cli.mjs loads the core via NOVACUT_CORE) and in
// node --test. Everything here repairs junk with warnings instead of throwing
// (except the snapshot-name helpers, which require a valid Date), so a
// hand-edited or half-corrupted .ncproj can never crash the media browser.
//
// FEATURE MAP
//   normalizeMediaTags()      repair one media.tags list (caps, lowercase,
//                             dedupe, control-char strip) -> { tags, warnings }
//   normalizeMediaKeywords()  same for media.keywords search tokens
//   clampMediaRating()        one media.rating value -> 0..MEDIA_RATING_MAX or null
//   smartAlbumQuery()         filter + sort a media list for a smart album -> { media, warnings }
//   diskReportRows()          pure disk-usage math over a media list + sizes -> report
//   snapshotName()            'project.ncproj.bak-<YYYYMMDD-HHmmss>' from a Date
//   snapshotNameFor()         same stamp derived from an actual project file path
//   formatSnapshotStamp()     the <YYYYMMDD-HHmmss> piece (main.js CJS mirror pin)
//   restorePlan()             snapshot file descriptors -> newest-first ordered list
//   retentionPlan()           which snapshots to keep vs delete (RETENTION_CAP)
// Sprint 18B additions (GUI helpers - pure, appended below):
//   formatBytes()             human byte string for the 📦 Disk report
//   diskSizesFromFiles()      media:diskusage files -> sizesByName map
//   parseSnapshotStamp()      decode the embedded stamp back to a local Date
//   suggestBroll()            rated video/image picks for B-roll drops
//   shortShotIntervals()      shots <= maxSec (sceneCandidates' complement)
// Sprint 27 addition (health math - pure, appended below):
//   projectHealthReport()     🩺 one-scan health report (footprint, proxies,
//                             transcript scale, timeline load, save size) +
//                             HEALTH_THRESHOLDS (the documented decision point)
//
// DATA MODEL (optional keys on project.media entries; normalized by validate.js
// on load, written by the store.js S18A APIs)
//   media.tags     = [string]  at most MEDIA_TAG_MAX (12) tags, each at most
//                              MEDIA_TAG_CHAR_MAX (24) code points.
//   media.rating   = integer 0..MEDIA_RATING_MAX (5), or null = unrated.
//   media.keywords = [string]  at most MEDIA_KEYWORD_MAX (24) search tokens,
//                              each at most MEDIA_KEYWORD_CHAR_MAX (24) code points.
//
// CASE POLICY (documented, applies to BOTH tags and keywords)
//   Tokens are STORED LOWERCASE and COMPARED CASE-INSENSITIVELY. The write
//   path (store.js setMediaTags/addMediaKeyword) and the load path
//   (validate.js via normalizeMediaTags/normalizeMediaKeywords below) both
//   normalize through these helpers, so "Beach" and "beach" are one token.
//   Query paths (findMedia, smartAlbumQuery) lowercase their query terms the
//   same way before matching. Keywords are search tokens, not display labels,
//   so lowercasing them is safe; tags follow the same rule for consistency.
//
// LEGACY BYTE STABILITY (multicamGroups/comments/keyframes precedent)
//   None of the three keys is ever seeded: addMediaInfo (store.js) creates
//   media entries in the legacy shape, validate.js keeps absent keys absent,
//   and the write APIs seed on demand. A project that never touches media
//   organization round-trips byte-identically.
//
// SNAPSHOT NAMING (project versioning; main.js owns the IPC handlers)
//   A snapshot is a sibling copy of the project file named
//   <project file name>.bak-<YYYYMMDD-HHmmss> (local time; a same-second
//   collision may append -2, -3, ... which the listing pattern accepts).
//   snapshotName() returns the LITERAL 'project.ncproj.bak-<stamp>' shape the
//   spec pins; snapshotNameFor() derives the name from the real project path
//   (identical to snapshotName() for a project literally called
//   project.ncproj). main.js carries a CJS mirror of formatSnapshotStamp()
//   (it cannot import renderer ESM); tests/mediaorg.test.mjs pins the mirror
//   behaviourally against this module - the proxyCacheName mirror policy.

// ---------- limits + caps (untrusted-input policy; mirrors validate.js LIMITS style) ----------
export const MEDIA_TAG_MAX = 12;          // tags per media entry
export const MEDIA_TAG_CHAR_MAX = 24;     // code points per tag
export const MEDIA_KEYWORD_MAX = 24;      // keyword tokens per media entry
export const MEDIA_KEYWORD_CHAR_MAX = 24; // code points per keyword
export const MEDIA_RATING_MAX = 5;        // star ceiling (0..5, null = unrated)
export const RETENTION_CAP = 10;          // project snapshots kept; older are deleted
export const SNAPSHOT_BASE_NAME = 'project.ncproj'; // literal base for snapshotName()
// The <stamp> shape: YYYYMMDD-HHmmss, with an optional -N same-second suffix.
// Exported so tests and any future consumer pin ONE pattern.
export const SNAPSHOT_STAMP_PATTERN = '\\d{8}-\\d{6}(?:-\\d+)?';

const MAX_WARNINGS = 100; // same ceiling as validate.js

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

// Control characters never survive into a tag/keyword token (feedback.js policy).
const stripControl = (s) => s.replace(/[\u0000-\u001f\u007f]/g, '');

// Emoji-safe cap: count and cut CODE POINTS, so a char cap never splits a
// surrogate pair or a ZWJ sequence (feedback.js clipCodePoints policy, local
// copy - mediaorg.js is dependency-free by contract).
function clipCodePoints(s, max) {
  const cps = Array.from(s);
  if (cps.length <= max) return s;
  return cps.slice(0, max).join('');
}

// One normalized token: coerce -> strip control chars -> trim -> lowercase ->
// code-point cap. Returns '' for anything that normalizes to empty.
function normalizeToken(entry, charMax) {
  let s = typeof entry === 'string' ? entry : (entry == null ? '' : String(entry));
  s = stripControl(s).trim().toLowerCase();
  if (!s) return '';
  return clipCodePoints(s, charMax);
}

// ---------- tags / keywords normalization (shared by store.js writes + validate.js loads) ----------
// raw: unknown. Returns { <list>, warnings } where <list> is the repaired
// array (lowercased, deduped, capped, empty-free). Duplicate tokens dedupe
// SILENTLY (that is the point of the lowercase policy); entries that normalize
// to empty or fall past the count cap are counted and reported. A non-array
// raw is reported and yields an empty list.
function normalizeTokenList(raw, charMax, countMax, what) {
  const warnings = [];
  if (!Array.isArray(raw)) {
    return { list: [], warnings: [`${what} is not an array; ignored`] };
  }
  const seen = new Set();
  const list = [];
  let dropped = 0;
  let truncated = 0;
  for (const entry of raw) {
    const rawStr = typeof entry === 'string' ? entry : (entry == null ? '' : String(entry));
    const token = normalizeToken(entry, charMax);
    if (!token) { dropped++; continue; }
    // truncated when the char cap cut the fully-normalized token (control
    // chars stripped, trimmed, lowercased) short
    const full = stripControl(rawStr).trim().toLowerCase();
    if (Array.from(token).length < Array.from(full).length) truncated++;
    if (seen.has(token)) continue; // dedupe silently
    if (list.length >= countMax) { dropped++; continue; }
    seen.add(token);
    list.push(token);
  }
  if (dropped) warnings.push(`dropped ${dropped} ${what} entr${dropped === 1 ? 'y' : 'ies'} (empty after normalization or past the ${countMax}-cap)`);
  if (truncated) warnings.push(`truncated ${truncated} ${what} to the ${charMax}-character cap`);
  return { list, warnings };
}

export function normalizeMediaTags(raw) {
  const { list, warnings } = normalizeTokenList(raw, MEDIA_TAG_CHAR_MAX, MEDIA_TAG_MAX, 'tag');
  return { tags: list, warnings };
}

export function normalizeMediaKeywords(raw) {
  const { list, warnings } = normalizeTokenList(raw, MEDIA_KEYWORD_CHAR_MAX, MEDIA_KEYWORD_MAX, 'keyword');
  return { keywords: list, warnings };
}

// ---------- rating ----------
// One rating value -> integer 0..MEDIA_RATING_MAX, or null when unrated/junk.
// null/undefined -> null (unrated); '' / whitespace-only string -> null;
// booleans/objects/NaN/Infinity -> null; finite numbers and numeric strings
// round (half-up) and clamp into 0..5.
export function clampMediaRating(value) {
  if (value === null || value === undefined) return null;
  if (typeof value === 'boolean') return null;
  if (typeof value === 'string' && !value.trim()) return null;
  const n = Number(value);
  if (!Number.isFinite(n)) return null;
  return Math.min(MEDIA_RATING_MAX, Math.max(0, Math.round(n)));
}

// ---------- smart album query ----------
// smartAlbumQuery(mediaList, criteria) -> { media, warnings }
// criteria (all optional, AND-composed across criteria; junk criteria are
// ignored with a warning):
//   kinds:        [string]  media.kind must be in the list (case-insensitive)
//   tags:         [string]  ANY-match: the media carries at least one of the
//                           requested tags (case-insensitive; media tags are
//                           lowercased at query time too, junk-tolerant)
//   ratingMin:    number    the media has a finite rating >= ratingMin.
//                           UNRATED (absent/null/junk) NEVER matches when
//                           ratingMin is set - even ratingMin 0. Out-of-range
//                           values are behaviorally neutral (7 matches nothing,
//                           -3 matches every rated item).
//   keyword:      string    whole-token match against media.keywords
//                           (case-insensitive; NOT a substring match)
//   nameIncludes: string    case-insensitive substring of media.name
// An empty/blank list or string ignores its criterion. Junk media entries
// (non-objects) are skipped with one summary warning.
// SORT (documented): rating DESCENDING (unrated sinks to the bottom, treated
// as -1), then name ASCENDING case-insensitive, then media id ascending as a
// deterministic tie-break. Input arrays/objects are never mutated; the
// returned `media` is a NEW array (same object references).
export function smartAlbumQuery(mediaList, criteria = {}) {
  const warnings = [];
  const warn = (msg) => {
    if (warnings.length < MAX_WARNINGS) warnings.push(msg);
    else if (warnings.length === MAX_WARNINGS) warnings.push('Further warnings suppressed.');
  };
  if (!Array.isArray(mediaList)) {
    warn('mediaList is not an array; nothing to filter');
    return { media: [], warnings };
  }
  const c = isObj(criteria) ? criteria : {};
  if (!isObj(criteria)) warn('criteria is not an object; ignored');

  let kinds = null;
  if (c.kinds !== undefined && c.kinds !== null) {
    if (!Array.isArray(c.kinds)) warn('kinds is not an array; ignored');
    else {
      kinds = c.kinds.map(k => normalizeToken(k, 32)).filter(Boolean);
      if (!kinds.length) kinds = null; // empty list = unconfigured criterion
    }
  }
  let tagSet = null;
  if (c.tags !== undefined && c.tags !== null) {
    if (!Array.isArray(c.tags)) warn('tags is not an array; ignored');
    else {
      const tags = c.tags.map(t => normalizeToken(t, MEDIA_TAG_CHAR_MAX)).filter(Boolean);
      if (tags.length) tagSet = new Set(tags);
    }
  }
  let ratingMin = null;
  if (c.ratingMin !== undefined && c.ratingMin !== null) {
    const n = typeof c.ratingMin === 'string' && !c.ratingMin.trim() ? NaN : Number(c.ratingMin);
    if (typeof c.ratingMin === 'boolean' || !Number.isFinite(n)) warn('ratingMin is not a finite number; ignored');
    else ratingMin = n;
  }
  let keyword = null;
  if (c.keyword !== undefined && c.keyword !== null) {
    if (typeof c.keyword !== 'string') warn('keyword is not a string; ignored');
    else {
      keyword = normalizeToken(c.keyword, MEDIA_KEYWORD_CHAR_MAX);
      if (!keyword) keyword = null;
    }
  }
  let nameIncludes = null;
  if (c.nameIncludes !== undefined && c.nameIncludes !== null) {
    if (typeof c.nameIncludes !== 'string') warn('nameIncludes is not a string; ignored');
    else {
      nameIncludes = stripControl(c.nameIncludes).trim().toLowerCase();
      if (!nameIncludes) nameIncludes = null;
    }
  }

  const kept = [];
  let skipped = 0;
  for (const m of mediaList) {
    if (!isObj(m)) { skipped++; continue; }
    if (kinds) {
      const kind = normalizeToken(m.kind, 32);
      if (!kind || !kinds.includes(kind)) continue;
    }
    if (tagSet) {
      const tags = Array.isArray(m.tags) ? m.tags : [];
      let hit = false;
      for (const t of tags) {
        const nt = normalizeToken(t, MEDIA_TAG_CHAR_MAX);
        if (nt && tagSet.has(nt)) { hit = true; break; }
      }
      if (!hit) continue;
    }
    if (ratingMin !== null) {
      const r = typeof m.rating === 'string' && !m.rating.trim() ? NaN : Number(m.rating);
      if (typeof m.rating === 'boolean' || !Number.isFinite(r) || r < ratingMin) continue;
    }
    if (keyword) {
      const keywords = Array.isArray(m.keywords) ? m.keywords : [];
      let hit = false;
      for (const k of keywords) {
        if (normalizeToken(k, MEDIA_KEYWORD_CHAR_MAX) === keyword) { hit = true; break; }
      }
      if (!hit) continue;
    }
    if (nameIncludes) {
      const name = stripControl(String(m.name == null ? '' : m.name)).toLowerCase();
      if (!name.includes(nameIncludes)) continue;
    }
    kept.push(m);
  }
  if (skipped) warn(`skipped ${skipped} non-object media entr${skipped === 1 ? 'y' : 'ies'}`);

  // rating desc (unrated = -1 sinks), then name asc (case-insensitive), then id asc
  kept.sort((a, b) => {
    const ra = Number(a.rating), rb = Number(b.rating);
    const fa = typeof a.rating === 'boolean' || !Number.isFinite(ra) ? -1 : ra;
    const fb = typeof b.rating === 'boolean' || !Number.isFinite(rb) ? -1 : rb;
    if (fa !== fb) return fb - fa;
    const na = String(a.name == null ? '' : a.name).toLowerCase();
    const nb = String(b.name == null ? '' : b.name).toLowerCase();
    if (na !== nb) return na < nb ? -1 : 1;
    const ia = String(a.id == null ? '' : a.id);
    const ib = String(b.id == null ? '' : b.id);
    return ia < ib ? -1 : ia > ib ? 1 : 0;
  });
  return { media: kept, warnings };
}

// ---------- disk report math ----------
// diskReportRows(mediaList, sizesByName, clips) ->
//   { rows: [{ mediaId, name, sizeBytes|null, usedByClips, clipCount }],
//     totalBytes, orphanBytes, missingBytes }
// Pure math over three inputs:
//   mediaList    - project.media entries (non-objects are skipped).
//   sizesByName  - { <media name>: <bytes> } from the disk side (main.js
//                  media:diskusage). A media whose name is absent from the map
//                  (or whose value is not a finite number >= 0) is MISSING:
//                  sizeBytes null + counted in missingBytes. Lookup is an
//                  EXACT name match (the contract pins a name-keyed map; two
//                  media sharing one name share one size entry).
//   clips        - flat list of clip-like objects with a .mediaId (or bare
//                  mediaId strings), e.g. store.allClips(). Defaults to [] so
//                  the 2-arg call stays valid: with no clip list EVERY media
//                  reads as orphan (documented). usedByClips is the boolean
//                  "at least one clip references this media"; clipCount is the
//                  integer count. ORPHAN = zero clip references across all
//                  tracks.
// Totals (documented): totalBytes = sum of KNOWN sizes (missing contributes
// nothing); orphanBytes = sum of known sizes of orphan rows; missingBytes is
// a COUNT of rows with sizeBytes null (a missing file has no size to sum -
// the field name is pinned by the spec, the unit is entries).
// Row order = mediaList order (deterministic given the input).
export function diskReportRows(mediaList, sizesByName, clips = []) {
  const sizes = isObj(sizesByName) ? sizesByName : {};
  const refs = new Map();
  const clipList = Array.isArray(clips) ? clips : [];
  for (const c of clipList) {
    const id = isObj(c) ? c.mediaId : c;
    if (typeof id !== 'string' || !id) continue;
    refs.set(id, (refs.get(id) || 0) + 1);
  }
  const rows = [];
  let totalBytes = 0;
  let orphanBytes = 0;
  let missingBytes = 0;
  const list = Array.isArray(mediaList) ? mediaList : [];
  for (const m of list) {
    if (!isObj(m)) continue;
    const mediaId = typeof m.id === 'string' ? m.id : '';
    const name = typeof m.name === 'string' && m.name ? m.name : mediaId;
    const clipCount = refs.get(mediaId) || 0;
    const usedByClips = clipCount > 0;
    const raw = sizes[name];
    const sizeBytes = typeof raw === 'number' && Number.isFinite(raw) && raw >= 0 ? raw : null;
    rows.push({ mediaId, name, sizeBytes, usedByClips, clipCount });
    if (sizeBytes === null) missingBytes += 1;
    else {
      totalBytes += sizeBytes;
      if (!usedByClips) orphanBytes += sizeBytes;
    }
  }
  return { rows, totalBytes, orphanBytes, missingBytes };
}

// ---------- snapshot naming (pure; main.js mirrors formatSnapshotStamp) ----------
function requireDate(date) {
  if (!(date instanceof Date) || Number.isNaN(date.getTime())) {
    throw new Error('snapshot naming requires a valid Date');
  }
  return date;
}

// <YYYYMMDD-HHmmss> in LOCAL time. Deterministic given a Date; junk throws.
export function formatSnapshotStamp(date) {
  const d = requireDate(date);
  const p2 = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p2(d.getMonth() + 1)}${p2(d.getDate())}-${p2(d.getHours())}${p2(d.getMinutes())}${p2(d.getSeconds())}`;
}

// The spec-pinned literal shape: 'project.ncproj.bak-<YYYYMMDD-HHmmss>'.
export function snapshotName(date) {
  return `${SNAPSHOT_BASE_NAME}.bak-${formatSnapshotStamp(date)}`;
}

// Same stamp, derived from the real project file path (last path segment on
// either separator): 'C:\proj\myshow.ncproj' -> 'myshow.ncproj.bak-<stamp>'.
// For a project literally named project.ncproj this equals snapshotName().
export function snapshotNameFor(projectPath, date) {
  const p = String(projectPath == null ? '' : projectPath).replace(/\\/g, '/');
  const base = p.slice(p.lastIndexOf('/') + 1);
  if (!base) throw new Error('snapshotNameFor requires a project file path');
  return `${base}.bak-${formatSnapshotStamp(date)}`;
}

// ---------- snapshot plan + retention ----------
// restorePlan(snapshotFiles) -> newest-first array of
// { name, sizeBytes|null, mtimeMs|null }.
// Input: file descriptors (e.g. from main.js project:snapshots) or bare
// {name} objects. Junk entries (non-objects, empty names) are dropped;
// sizeBytes/mtimeMs fall back to null when absent/junk/negative.
// ORDER (documented): mtimeMs DESCENDING (null sinks below every real mtime),
// then name DESCENDING lexicographic - the fixed-width embedded stamp makes
// lexicographic order chronological, so equal mtimes (or all-null mtimes)
// still rank the newest snapshot first. Array.prototype.sort is stable, so
// fully-equal entries keep input order.
export function restorePlan(snapshotFiles) {
  const list = Array.isArray(snapshotFiles) ? snapshotFiles : [];
  const entries = [];
  for (const s of list) {
    if (!isObj(s)) continue;
    const name = typeof s.name === 'string' ? s.name.trim() : '';
    if (!name) continue;
    const size = Number(s.sizeBytes);
    const mtime = Number(s.mtimeMs);
    entries.push({
      name,
      sizeBytes: Number.isFinite(size) && size >= 0 ? size : null,
      mtimeMs: Number.isFinite(mtime) && mtime >= 0 ? mtime : null
    });
  }
  entries.sort((a, b) => {
    const ma = a.mtimeMs === null ? -1 : a.mtimeMs;
    const mb = b.mtimeMs === null ? -1 : b.mtimeMs;
    if (ma !== mb) return mb - ma;
    if (a.name !== b.name) return a.name < b.name ? 1 : -1;
    return 0;
  });
  return entries;
}

// retentionPlan(snapshotFiles) -> { keep, delete }
// Applies RETENTION_CAP (10 - documented: the newest 10 snapshots survive,
// older ones are deleted after every project:snapshot; main.js enforces the
// same cap). Uses restorePlan order (newest first): keep = the first
// RETENTION_CAP entries, delete = the rest. Pure: the caller does the I/O.
export function retentionPlan(snapshotFiles) {
  const plan = restorePlan(snapshotFiles);
  return { keep: plan.slice(0, RETENTION_CAP), delete: plan.slice(RETENTION_CAP) };
}

// ============================================================================
// Sprint 18B (task-42) GUI helpers - APPENDED, pure. The S18-B GUI (app.js)
// renders the disk report, the versions list and the B-roll suggestions from
// these; every helper keeps the module's contract: pure ESM, dependency-free,
// junk-tolerant (repairs with sane defaults instead of throwing - the only
// exception style is the snapshot-name family above, which is write-side).
// ============================================================================

// ---------- byte formatting (disk report) ----------
// formatBytes(value) -> human string for the 📦 Disk report.
// 1024-based units labelled KB/MB/GB/TB (the file-manager convention; the
// diskUsage IPC returns raw byte counts). Value rules: a finite number >= 0
// formats (B below 1 KiB; otherwise 1-3 significant digits, trailing ".0"
// trimmed); null/undefined/junk/negative -> '—' (the report's missing marker
// is handled by the caller, but a junk size must never print "NaN GB").
export function formatBytes(value) {
  // strict coercion: arrays/objects must NOT sneak through (Number([]) is 0)
  let n;
  if (typeof value === 'number') n = value;
  else if (typeof value === 'string' && value.trim() !== '') n = Number(value);
  else return '—';
  if (!Number.isFinite(n) || n < 0) return '—';
  if (n < 1024) return `${n} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let v = n / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
  let s;
  if (v >= 100) s = String(Math.round(v));
  else {
    s = v >= 10 ? v.toFixed(1) : v.toFixed(2);
    if (s.includes('.')) s = s.replace(/0+$/, '').replace(/\.$/, '');
  }
  return `${s} ${units[i]}`;
}

// ---------- diskusage files -> sizesByName map ----------
// diskSizesFromFiles(files) -> { <media name>: bytes } ready for
// diskReportRows(mediaList, sizes, clips). Input is the main.js
// media:diskusage { files: [{ name, path, sizeBytes|null }] } list.
// Rules: non-object entries and empty names are skipped; a null sizeBytes -
// the missing-file marker - maps the name to null, which diskReportRows
// counts as missing (same effect as an absent name). Per name the FIRST
// FINITE size wins; a finite size found later upgrades an earlier missing
// marker (main.js dedupes stats by source PATH, so two media sharing one name
// can appear twice - if one stat succeeded and the other did not, the real
// size is the better answer). Junk input -> {}.
export function diskSizesFromFiles(files) {
  const out = {};
  const list = Array.isArray(files) ? files : [];
  for (const f of list) {
    if (!isObj(f)) continue;
    const name = typeof f.name === 'string' ? f.name : '';
    if (!name) continue;
    // null/undefined/'' are the missing marker - Number(null) is 0, so the
    // coercion must not run on them
    const raw = f.sizeBytes;
    let size = null;
    if (raw !== null && raw !== undefined && raw !== '') {
      const n = Number(raw);
      if (Number.isFinite(n) && n >= 0) size = n;
    }
    if (name in out) {
      if (size !== null && out[name] === null) out[name] = size; // upgrade missing -> real
      continue;
    }
    out[name] = size;
  }
  return out;
}

// ---------- snapshot stamp parsing (versions list display) ----------
// parseSnapshotStamp(name) -> Date in LOCAL time, or null.
// Accepts the snapshot-name shape '<anything>.bak-<YYYYMMDD-HHmmss>[-N]'
// (the SNAPSHOT_STAMP_PATTERN piece anchored at the end - the same shape
// main.js pins with snapshotPatternFor). The embedded stamp is the version
// record itself (the lead's S18-B decision: NO manifest sidecar - the UI
// renders from snapshots() + these stamps), so the GUI decodes the friendly
// date from the file name. Impossible dates (month 13, day 45, rolled-over
// hours) return null instead of a Date the JS constructor would silently
// shift. Unlike snapshotName()/snapshotNameFor() (write-side, throw on junk),
// this read-side helper never throws.
export function parseSnapshotStamp(name) {
  const s = typeof name === 'string' ? name : '';
  const m = s.match(new RegExp(`\\.bak-(${SNAPSHOT_STAMP_PATTERN})$`));
  if (!m) return null;
  const core = m[1].slice(0, 15); // YYYYMMDD-HHmmss (drop any -N suffix)
  const y = Number(core.slice(0, 4));
  const mo = Number(core.slice(4, 6));
  const d = Number(core.slice(6, 8));
  const h = Number(core.slice(9, 11));
  const mi = Number(core.slice(11, 13));
  const se = Number(core.slice(13, 15));
  const dt = new Date(y, mo - 1, d, h, mi, se);
  // component round-trip: rejects 20261332 etc. (Date would roll over)
  if (dt.getFullYear() !== y || dt.getMonth() !== mo - 1 || dt.getDate() !== d ||
      dt.getHours() !== h || dt.getMinutes() !== mi || dt.getSeconds() !== se) {
    return null;
  }
  return dt;
}

// ---------- B-roll suggestions for short shots (S18-B deliverable 5) ----------
// suggestBroll(mediaList, opts) -> a short, deterministic list of media
// suitable for one-click B-roll drops over short shots/gaps.
// Built on smartAlbumQuery (so the sort - rating desc, name asc, id asc - and
// the junk tolerance are inherited) with:
//   opts.kinds          kinds to consider (default ['video', 'image'] - the
//                       B-roll lane is visual; audio is never suggested).
//   opts.ratingMin      quality floor (default 3; an explicit 0 means "any
//                       RATED media" - unrated never matches while the
//                       criterion is set, the smartAlbumQuery rule).
//   opts.excludeMediaIds  media ids to leave out (the gap's own source media -
//                       covering a shot with its own footage is never the
//                       point of B-roll). Junk ids are ignored.
//   opts.limit          max results (default 5; junk/<= 0 -> 5).
// The GAP-side heuristic (which timeline moments deserve coverage) lives in
// app.js next to the scene cache; shortShotIntervals() below is the pure
// scene-cache half of it.
export function suggestBroll(mediaList, opts = {}) {
  const o = isObj(opts) ? opts : {};
  const kinds = Array.isArray(o.kinds) && o.kinds.length ? o.kinds : ['video', 'image'];
  let ratingMin = 3;
  const r = clampMediaRating(o.ratingMin);
  if (r !== null) ratingMin = r;
  const limitRaw = Number(o.limit);
  const limit = Number.isFinite(limitRaw) && limitRaw > 0 ? Math.floor(limitRaw) : 5;
  const exclude = new Set();
  if (Array.isArray(o.excludeMediaIds)) {
    for (const id of o.excludeMediaIds) {
      if (typeof id === 'string' && id) exclude.add(id);
    }
  }
  const { media } = smartAlbumQuery(mediaList, { kinds, ratingMin });
  const out = [];
  for (const m of media) {
    const id = typeof m.id === 'string' ? m.id : '';
    if (id && exclude.has(id)) continue;
    out.push(m);
    if (out.length >= limit) break;
  }
  return out;
}

// shortShotIntervals(scenes, opts) -> [{ from, to, duration }] shots that are
// at most maxSec long, in SOURCE seconds - the COMPLEMENT of scenes.js
// sceneCandidates (which keeps shots >= minGapSec). Same interval model and
// junk policy as sceneCandidates: the scene times split the media into
// [0, first), [i, i+1) and (when opts.mediaDuration is known) [last, end);
// zero-length pieces never appear; junk scene entries are dropped; media with
// no scenes yield one whole-file interval when mediaDuration is known (a
// short clip is a short-scene candidate too).
//   opts.maxSec         keep shots with duration <= maxSec (default 4,
//                       INCLUSIVE - a 4.0s shot counts as short).
//   opts.mediaDuration  optional end of the media; without it the
//                       post-last-scene range cannot be sized and is omitted
//                       (same policy as sceneCandidates).
// Pure: inputs are never mutated.
export function shortShotIntervals(scenes, opts = {}) {
  const maxRaw = Number(opts && opts.maxSec);
  const maxSec = Number.isFinite(maxRaw) && maxRaw > 0 ? maxRaw : 4;
  const endRaw = Number(opts && opts.mediaDuration);
  const mediaEnd = Number.isFinite(endRaw) && endRaw > 0 ? endRaw : null;
  const times = (Array.isArray(scenes) ? scenes : [])
    .map(s => (s && Number.isFinite(Number(s.time)) ? Number(s.time) : NaN))
    .filter(t => Number.isFinite(t) && t >= 0)
    .map(t => (mediaEnd !== null ? Math.min(t, mediaEnd) : t))
    .sort((a, b) => a - b);
  const out = [];
  const push = (from, to) => {
    const hi = mediaEnd !== null ? Math.min(to, mediaEnd) : to;
    if (!(hi > from)) return;
    const duration = r6Local(hi - from);
    if (duration <= maxSec) out.push({ from: r6Local(from), to: r6Local(hi), duration });
  };
  if (!times.length) {
    if (mediaEnd !== null && mediaEnd <= maxSec) push(0, mediaEnd); // short whole file
    return out;
  }
  push(0, times[0]);
  for (let i = 1; i < times.length; i++) push(times[i - 1], times[i]);
  if (mediaEnd !== null) push(times[times.length - 1], mediaEnd);
  return out;
}

// local r6 twin (mediaorg.js is dependency-free; scenes.js owns the original)
function r6Local(x) { return Math.round(x * 1e6) / 1e6; }

// ============================================================================
// Sprint 27 (task-59) project health report - APPENDED, pure. Research signal
// N20 (performance on 1h+ recordings is the top power-user complaint) drives
// this sprint: the 🩺 GUI (app.js) renders this report as one scan of the
// numbers that decide how a large project feels. The module contract holds:
// pure ESM, dependency-free, junk-tolerant (reports with sane defaults instead
// of throwing), deterministic (same input -> deep-equal output; no Date, no
// randomness) and it NEVER mutates its inputs.
//
// SHAPE: projectHealthReport(project, opts) ->
//   { sections: [{ id, status: 'ok'|'warn'|'fail', value, detail? }], warnings }
//   - one section per measured area, in a FIXED order (media, proxy,
//     transcript, timeline, save) so the render is deterministic.
//   - value is a small structured object per section (or null when the area
//     was not measured - the GUI renders its localized "not measured" note);
//     the GUI owns all formatting (formatBytes + t()), this module owns only
//     the decisions.
//   - detail is an optional ENGLISH engine note (the validate.js/mediaorg
//     warnings register - the house renders engine diagnostics verbatim), or
//     undefined. Informational observations (e.g. a big-but-virtualized
//     transcript) ride in detail and NEVER in warnings; warnings are the
//     actionable diagnostics.
//   - the status enum is the pinned 'ok'|'warn'|'fail' triple; a task-brief
//     "info" level (wordCount >= 10k) is calibrated to 'ok' + an informative
//     detail, so the enum stays closed (documented decision, S27).
//
// INPUTS (all optional except project; junk-tolerant, each degrades to a
// documented "not measured" section instead of throwing):
//   project           { media: [...], tracks: [{ clips: [...] }, ...] }
//   opts.mediaSizes   the diskSizesFromFiles() map (a SCANNED library). A
//                     non-object non-null value warns and reads as not
//                     measured; null/undefined (the caller's "no scan" state,
//                     e.g. an unsaved project) reads as not measured SILENTLY.
//   opts.proxyCoverage { proxied, total } - the session proxy registry is
//                     store.js state, so the CALLER measures it (getProxyPath
//                     per video media) and passes the counts in. proxied is
//                     clamped into [0, total].
//   opts.clipCount    timeline clip count; absent/junk falls back to counting
//                     project.tracks clips (junk clipCount warns first).
//   opts.wordCount    transcript word count (the caller measures it; this
//                     module never tokenizes - that is transcript.js's job).
//   opts.projectBytes .ncproj JSON byte size (the caller serializes; the
//                     save payload is one JSON.stringify + one write, so the
//                     byte size is the only save-time predictor here).
// ============================================================================

// ---------- health thresholds (ALL documented; single source of truth) ----------
// The only place the report's decisions live, so tests can pin them and the
// GUI stays layout-only. The timeline counts MIRROR timeline.js LOD
// DENSE_TIER1_COUNT / DENSE_TIER2_COUNT (S15-C): timeline.js is READ-ONLY for
// this module and mediaorg.js is dependency-free (it cannot import timeline.js,
// whose module body binds browser globals), so the mirror is pinned
// behaviorally in tests/mediaorg.test.mjs (the marked-LOD-block slice pattern).
export const HEALTH_THRESHOLDS = Object.freeze({
  // --- media footprint (diskReportRows math over mediaSizes + tracks) ---
  // A missing file is always worth a warning: the library promises a row the
  // disk cannot back. Orphans are normal in a living library, so the warn bar
  // is 5% of KNOWN library bytes; half the library is structural (wrong
  // folder / half-relinked project) -> fail.
  ORPHAN_WARN_SHARE: 0.05,     // orphanBytes > 5% of totalBytes -> warn
  ORPHAN_FAIL_SHARE: 0.5,      // orphanBytes >= 50% of totalBytes -> fail
  MISSING_FAIL_SHARE: 0.5,     // missing entries >= 50% of media rows -> fail
  // --- proxy coverage (session registry; proxies are generated LAZILY on
  // first preview use, so low coverage right after import is normal, not a
  // fault. The section warns only when a sizeable library is mostly still
  // decoding originals. NEVER fails - coverage cannot be "broken".)
  PROXY_WARN_COVERAGE: 0.5,    // coverage < 50% AND ...
  PROXY_MIN_TOTAL: 20,         // ...at least 20 video media (small libraries warm up fast)
  // --- transcript scale (informational only: S22's virtualized chip flow
  // keeps the DOM at ~2.5% of a 10k-word document, so scale alone is never a
  // warning - the detail note tells the user WHY big transcripts stay smooth.)
  TRANSCRIPT_INFO_WORDS: 10000, // >= 10k words -> informational detail note
  // --- timeline load (mirror of the timeline.js LOD density thresholds) ---
  TIMELINE_TIER1_COUNT: 400,   // >= 400 clips -> tier 1 expected (info note, ok)
  TIMELINE_TIER2_COUNT: 1500,  // >= 1500 clips -> tier 2 expected (warn: by design)
  // --- save size (.ncproj JSON bytes) ---
  SAVE_WARN_BYTES: 5 * 1024 * 1024,  // >= 5 MB  -> warn (saves/snapshots scale)
  SAVE_FAIL_BYTES: 25 * 1024 * 1024  // >= 25 MB -> fail (structural size)
});

// Strict finite-number coercion for the report (arrays/objects/booleans never
// sneak through - the formatBytes strictness rule, local copy). Junk -> null.
function healthNum(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string' && value.trim() !== '') {
    const n = Number(value);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

// Non-negative integer coercion (floor). Junk/negative -> null.
function healthInt(value) {
  const n = healthNum(value);
  return n === null || n < 0 ? null : Math.floor(n);
}

// Flat clip list from project.tracks (junk-tolerant: non-object tracks and
// non-array clip lists are skipped) - the same .mediaId contract
// diskReportRows expects (clip objects or bare mediaId strings).
function projectClips(project) {
  const out = [];
  const tracks = isObj(project) && Array.isArray(project.tracks) ? project.tracks : [];
  for (const tr of tracks) {
    if (!isObj(tr) || !Array.isArray(tr.clips)) continue;
    for (const c of tr.clips) out.push(c);
  }
  return out;
}

// The one-scan health report. PURE + deterministic + junk-tolerant; see the
// block header for the input contract and the threshold table above.
export function projectHealthReport(project, opts = {}) {
  const warnings = [];
  const warn = (msg) => {
    if (warnings.length < MAX_WARNINGS) warnings.push(msg);
    else if (warnings.length === MAX_WARNINGS) warnings.push('Further warnings suppressed.');
  };
  const o = isObj(opts) ? opts : {};
  if (!isObj(opts)) warn('opts is not an object; every section reports not measured');
  const p = isObj(project) ? project : {};
  if (!isObj(project)) warn('project is not an object; media/timeline sections report nothing');

  const sections = [];

  // ---------- 1. media footprint (diskReportRows math) ----------
  // sizes === null is the caller's "no scan data" state (unsaved project,
  // failed scan) -> silent not-measured. A scanned {} (zero known sizes) is
  // honest data: every row then reads as missing.
  let sizes = null;
  if (o.mediaSizes !== undefined && o.mediaSizes !== null) {
    if (isObj(o.mediaSizes)) sizes = o.mediaSizes;
    else warn('mediaSizes is not an object; media footprint reports not measured');
  }
  if (sizes === null) {
    sections.push({ id: 'media', status: 'ok', value: null, detail: 'not measured - no disk scan data' });
  } else {
    const rep = diskReportRows(Array.isArray(p.media) ? p.media : [], sizes, projectClips(p));
    const rowCount = rep.rows.length;
    const missingShare = rowCount ? rep.missingBytes / rowCount : 0;
    const orphanShare = rep.totalBytes > 0 ? rep.orphanBytes / rep.totalBytes : 0;
    let status = 'ok';
    if (missingShare >= HEALTH_THRESHOLDS.MISSING_FAIL_SHARE ||
        orphanShare >= HEALTH_THRESHOLDS.ORPHAN_FAIL_SHARE) status = 'fail';
    else if (rep.missingBytes > 0 || orphanShare > HEALTH_THRESHOLDS.ORPHAN_WARN_SHARE) status = 'warn';
    const local = [];
    if (rep.missingBytes > 0) {
      local.push(`${rep.missingBytes} media file${rep.missingBytes === 1 ? '' : 's'} missing on disk - open the disk report to relink`);
    }
    if (orphanShare > HEALTH_THRESHOLDS.ORPHAN_WARN_SHARE) {
      local.push(`orphaned media is ${(orphanShare * 100).toFixed(1)}% of the known library size - review them in the disk report`);
    }
    if (status === 'fail') {
      local.push('more than half the library is missing or orphaned - this looks structural (re-import or review the project)');
    }
    for (const w of local) warn(w);
    sections.push({
      id: 'media', status,
      value: {
        totalBytes: rep.totalBytes, orphanBytes: rep.orphanBytes,
        missingCount: rep.missingBytes, mediaCount: rowCount
      },
      detail: local.length ? local.join(' · ') : undefined
    });
  }

  // ---------- 2. proxy coverage ({proxied, total}, caller-measured) ----------
  let cov = null;
  if (o.proxyCoverage !== undefined && o.proxyCoverage !== null) {
    if (isObj(o.proxyCoverage)) {
      const total = healthInt(o.proxyCoverage.total);
      if (total === null) {
        warn('proxyCoverage.total is not a non-negative integer; proxy coverage reports not measured');
      } else {
        let proxied = healthInt(o.proxyCoverage.proxied);
        if (proxied === null) proxied = 0; // junk proxied reads as zero coverage
        cov = { proxied: Math.min(proxied, total), total }; // clamp: never above the library
      }
    } else {
      warn('proxyCoverage is not an object; proxy coverage reports not measured');
    }
  }
  if (cov === null) {
    sections.push({ id: 'proxy', status: 'ok', value: null, detail: 'not measured - no proxy data' });
  } else if (cov.total === 0) {
    sections.push({ id: 'proxy', status: 'ok', value: cov, detail: 'no video media to proxy' });
  } else {
    const coverage = cov.proxied / cov.total;
    const status = (coverage < HEALTH_THRESHOLDS.PROXY_WARN_COVERAGE &&
                    cov.total >= HEALTH_THRESHOLDS.PROXY_MIN_TOTAL) ? 'warn' : 'ok';
    const local = [];
    if (status === 'warn') {
      local.push(`only ${cov.proxied}/${cov.total} video media have session proxies - previews decode originals until each file is previewed once (lazy by design)`);
      warn(local[0]);
    }
    sections.push({ id: 'proxy', status, value: cov, detail: local.length ? local.join(' · ') : undefined });
  }

  // ---------- 3. transcript scale (wordCount + virtualization note) ----------
  let wordCount = null;
  if (o.wordCount !== undefined && o.wordCount !== null) {
    const n = healthInt(o.wordCount);
    if (n === null) warn('wordCount is not a non-negative integer; transcript scale reports not measured');
    else wordCount = n;
  }
  if (wordCount === null) {
    sections.push({ id: 'transcript', status: 'ok', value: null, detail: 'not measured - no word count' });
  } else {
    // S27 calibration: >= TRANSCRIPT_INFO_WORDS is the brief's "info" level -
    // an INFORMATIVE detail note, status stays 'ok' (the pinned enum stays
    // closed; the chip flow is virtualized, so scale alone is never a fault).
    const big = wordCount >= HEALTH_THRESHOLDS.TRANSCRIPT_INFO_WORDS;
    sections.push({
      id: 'transcript', status: 'ok', value: { wordCount },
      detail: big
        ? `${wordCount} words - the transcript chip flow is virtualized (windowed rendering), so scrolling stays smooth no matter the transcript size`
        : undefined
    });
  }

  // ---------- 4. timeline load (clipCount vs the LOD 400/1500 thresholds) ----------
  let clipCount = healthInt(o.clipCount);
  if (o.clipCount !== undefined && o.clipCount !== null && clipCount === null) {
    warn('clipCount is not a non-negative integer; deriving the count from the project tracks instead');
  }
  if (clipCount === null) clipCount = projectClips(p).length;
  const tier = clipCount >= HEALTH_THRESHOLDS.TIMELINE_TIER2_COUNT ? 2
    : clipCount >= HEALTH_THRESHOLDS.TIMELINE_TIER1_COUNT ? 1 : 0;
  const tierDetail = tier === 2
    ? `${clipCount} clips - LOD tier 2 expected at this density: clips paint as flat rects (titles, thumbs and trim handles drop) to hold the paint budget - by design`
    : tier === 1
      ? `${clipCount} clips - LOD tier 1 expected at this density: title text and thumbnail tiles drop automatically`
      : undefined;
  if (tier === 2) {
    warn(`${clipCount} clips on the timeline - LOD tier 2 rendering is active (flat rects; decoration drops by design)`);
  }
  sections.push({ id: 'timeline', status: tier === 2 ? 'warn' : 'ok', value: { clipCount, tier }, detail: tierDetail });

  // ---------- 5. save size (.ncproj JSON bytes) ----------
  let projectBytes = null;
  if (o.projectBytes !== undefined && o.projectBytes !== null) {
    const n = healthNum(o.projectBytes);
    if (n === null || n < 0) warn('projectBytes is not a finite number >= 0; save size reports not measured');
    else projectBytes = n;
  }
  if (projectBytes === null) {
    sections.push({ id: 'save', status: 'ok', value: null, detail: 'not measured - no project size' });
  } else {
    let status = 'ok';
    if (projectBytes >= HEALTH_THRESHOLDS.SAVE_FAIL_BYTES) status = 'fail';
    else if (projectBytes >= HEALTH_THRESHOLDS.SAVE_WARN_BYTES) status = 'warn';
    const local = [];
    if (status === 'warn') {
      local.push(`project file is ${(projectBytes / (1024 * 1024)).toFixed(1)} MB - saves, autosaves and snapshots scale with it`);
      warn(local[0]);
    } else if (status === 'fail') {
      local.push(`project file is ${(projectBytes / (1024 * 1024)).toFixed(1)} MB - structural size; consider splitting into smaller projects`);
      warn(local[0]);
    }
    sections.push({ id: 'save', status, value: { projectBytes }, detail: local.length ? local.join(' · ') : undefined });
  }

  return { sections, warnings };
}

// ============================================================================
// Sprint 50 (task-88) media-bin grouping - APPENDED, pure. Research signal
// N32 (bins/folder organization is everyday media-management pain; Premiere
// color-coded bins): the media bin's "Group" picker folds the bin into
// COLOR-CODED COLLAPSIBLE GROUPS - by kind or by tag - each header carrying a
// color chip, a count badge and a collapse toggle (rendered by app.js).
// This block is the pure half: the grouping decision + the deterministic
// color assignment. The module contract holds: pure ESM, dependency-free,
// junk-tolerant (repairs with warnings instead of throwing), deterministic
// (same input -> deep-equal output; no Date, no randomness) and it NEVER
// mutates its inputs (the returned groups are NEW arrays of the SAME media
// object references).
// ============================================================================

// The pinned mode enum (the GUI's select values): 'none' is the flat list
// (the Off option); 'kind' groups by media kind; 'tag' groups by every tag
// a media carries. MEDIA_GROUP_MODES.includes() is the single validation gate.
export const MEDIA_GROUP_MODES = Object.freeze(['none', 'kind', 'tag']);

// The kind grouping order (documented): the three known kinds lead in this
// FIXED order (only the ones present), then any other non-empty kind in
// ascending order, then the empty/unknown-kind bucket LAST.
const MEDIA_GROUP_KIND_ORDER = ['video', 'image', 'audio'];

// The 12-color group palette (Premiere-style bins; curated for contrast on
// the light panel). The three known kinds take the curated slots below so
// the bin reads identically every session; tag groups and unknown kinds take
// a palette slot via mediaGroupColor()'s stable hash - deterministic, no
// randomness anywhere.
export const MEDIA_GROUP_PALETTE = Object.freeze([
  '#5B8DEF', '#34B67A', '#E8A23C', '#E2606B', '#8E6CCD', '#3FB6C4',
  '#D977B1', '#7A9A3E', '#C97B4A', '#5C7CFA', '#40A02B', '#9C6B4F'
]);
export const MEDIA_GROUP_KIND_COLORS = Object.freeze({
  video: '#5B8DEF', image: '#34B67A', audio: '#E8A23C'
});

// Stable color for a group key: djb2 over the key's UTF-16 units, mod the
// palette. Same key -> same color, every run, every machine. Empty/junk keys
// hash deterministically too (the '' key always lands on the same slot).
export function mediaGroupColor(key) {
  const s = typeof key === 'string' ? key : '';
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h * 33) ^ s.charCodeAt(i)) >>> 0;
  return MEDIA_GROUP_PALETTE[h % MEDIA_GROUP_PALETTE.length];
}

// groupMedia(mediaList, mode) -> { groups, warnings }
//   groups: [{ key, color, media }] in the documented group order; each
//           group's media is a NEW array (same object references).
//   mode 'none' (or junk mode): ONE flat group { key: null, color: null,
//           media } holding every entry (the GUI renders no header for it).
//   mode 'kind': key = normalizeToken(media.kind, 32). Empty/junk kinds land
//           in the '' bucket (the GUI labels it "Other").
//   mode 'tag':  a media appears in EVERY tag group it carries (tags are
//           normalized like the rest of the module - lowercase, deduped per
//           media); media with no usable tag land in the '' bucket (the GUI
//           labels it "Untagged"). Groups run alphabetically by key, the ''
//           bucket LAST.
// Junk policy (the smartAlbumQuery register): a non-array mediaList warns and
// yields NO groups; non-object media entries are skipped with one summary
// warning; an unknown mode warns and degrades to 'none' (junk-tolerant - a
// hand-edited ui-prefs file can never break the panel).
export function groupMedia(mediaList, mode) {
  const warnings = [];
  const warn = (msg) => {
    if (warnings.length < MAX_WARNINGS) warnings.push(msg);
    else if (warnings.length === MAX_WARNINGS) warnings.push('Further warnings suppressed.');
  };
  let m = mode;
  if (!MEDIA_GROUP_MODES.includes(m)) {
    if (m !== undefined && m !== null) {
      warn(`mode "${String(m)}" is not a known group mode; rendering the flat list`);
    }
    m = 'none';
  }
  if (!Array.isArray(mediaList)) {
    warn('mediaList is not an array; nothing to group');
    return { groups: [], warnings };
  }
  if (m === 'none') {
    // the flat list: one header-less group, same references, new array
    return { groups: [{ key: null, color: null, media: [...mediaList] }], warnings };
  }

  const byKey = new Map(); // key -> media[] (insertion order irrelevant; the ordering below decides)
  const push = (key, m2) => {
    let arr = byKey.get(key);
    if (!arr) { arr = []; byKey.set(key, arr); }
    arr.push(m2);
  };
  let skipped = 0;
  for (const m2 of mediaList) {
    if (!isObj(m2)) { skipped++; continue; }
    if (m === 'kind') {
      push(normalizeToken(m2.kind, 32), m2);
    } else {
      // 'tag': every normalized tag of the media is one of its groups; no
      // usable tag -> the '' (untagged) bucket
      const tags = Array.isArray(m2.tags) ? m2.tags : [];
      const seen = new Set();
      let any = false;
      for (const t of tags) {
        const nt = normalizeToken(t, MEDIA_TAG_CHAR_MAX);
        if (!nt || seen.has(nt)) continue;
        seen.add(nt);
        any = true;
        push(nt, m2);
      }
      if (!any) push('', m2);
    }
  }
  if (skipped) warn(`skipped ${skipped} non-object media entr${skipped === 1 ? 'y' : 'ies'}`);

  // group order: kind mode = known kinds in the fixed order first, then the
  // other non-empty keys ascending; tag mode = all non-empty keys ascending.
  // The '' bucket is LAST in both modes.
  const keys = [...byKey.keys()].filter(k => k !== '');
  if (m === 'kind') {
    const known = MEDIA_GROUP_KIND_ORDER.filter(k => byKey.has(k));
    const rest = keys.filter(k => !MEDIA_GROUP_KIND_ORDER.includes(k)).sort();
    keys.length = 0;
    keys.push(...known, ...rest);
  } else {
    keys.sort();
  }
  if (byKey.has('')) keys.push('');

  const groups = [];
  for (const key of keys) {
    const color = (m === 'kind' && MEDIA_GROUP_KIND_COLORS[key]) || mediaGroupColor(key);
    groups.push({ key, color, media: byKey.get(key) });
  }
  return { groups, warnings };
}