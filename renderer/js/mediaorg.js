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