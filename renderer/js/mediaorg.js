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