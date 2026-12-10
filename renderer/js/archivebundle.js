// archivebundle.js - Archive-Bundle engine for NovaCut Studio (Sprint 111, task-171).
// Research signal N64: the project + its media IS the deliverable unit - backup,
// machine moves and hand-offs need ONE local file, no cloud. A bundle is a zip
// produced by the host bsdtar (main.js owns the IPC; this module is the pure
// plan/manifest/validation brain):
//
//   { format: 'novacut-archive', version: 1,
//     createdAt: <caller-supplied ISO string - the engine NEVER reads clocks>,
//     project: { name, file, bytes },
//     media: [ { id, name, role, bytes, file, sha? }, ... ],
//     assets: { cards?: [...], thumbs?: [...], proxies?: [...] },
//     appVersion: <string> }
//
// FEATURE MAP
//   planArchiveBundle()        which files ride: the project file + every media
//                              REFERENCED by tracks/cues (+ the brand watermark
//                              and chroma-image backgrounds - every media
//                              reference the v1 schema has) + optional generated
//                              assets; orphans EXCLUDED by default with the
//                              count reported (opts.includeOrphans to include);
//                              sizes from the disk-report rows when present
//   buildArchiveManifest()     plan + createdAt + appVersion -> the frozen
//                              deterministic-field-order manifest object
//   validateArchiveManifest()  manifest vs actually staged/extracted entries ->
//                              the restore-validation report (missing/extra/
//                              size-mismatch; a NEWER appVersion is a warn, not
//                              a fail; missing media carry the S18-B relink
//                              vocabulary as a hint)
//   parseArchiveManifest()     hardened-schema read of a manifest.json string
//
// Pure ESM and dependency-free (no DOM, no node: imports, not even the other
// renderer modules - the feedback.js contract): safe in the browser renderer,
// in the headless CLI and in node --test. Everything repairs junk with
// warnings instead of throwing, with the same hardened schema patterns as
// feedback.js/recipes.js/validate.js: forbidden __proto__/constructor/prototype
// keys are refused anywhere in the tree, nesting is depth-capped, every field
// is type- and range-checked, and text caps count CODE POINTS (emoji-safe),
// never UTF-16 units. Every public output is deep-frozen; inputs are never
// mutated. The engine never reads a clock and never touches the filesystem -
// main.js (archive:create/list/extract) does the staging and the bsdtar IO.
//
// STAGED NAMES (documented, load-bearing)
//   The bundle tree uses PURE-ASCII entry names ('manifest.json',
//   'project.ncproj', 'media/m-0001-clip.mp4', 'assets/cards/c-0001-card.png'):
//   the host bsdtar (3.8.9, probed on this host) corrupts non-ASCII argv and
//   CRASHES while traversing non-ASCII directory entries, so main.js stages
//   under these ASCII keys and the manifest carries the ORIGINAL display name
//   ('name') next to the staged key ('file'). planArchiveBundle assigns every
//   'file' (house safeTextFileName sanitizer + -2/-3 collision suffixes,
//   case-insensitive because Windows paths are); main.js re-checks every
//   destination with the M-22 isInsideDir staging-confinement rule.
//
// SIZE PRECEDENCE (documented): a media's bytes come from diskRows when
// present - by mediaId exact match first (the diskReportRows row shape), then
// by exact media NAME match (the mediaorg.js sizesByName contract - two media
// sharing one name share one size entry) - then from the mediaList row's own
// 'bytes' field, then unknown. Unknown sizes are recorded as 0 (a warning
// says so) and excluded from totals.bytes (the mediaorg diskReport precedent:
// a missing size has no size to sum). The validator only flags a size
// mismatch when BOTH sides are finite and the manifest side is > 0, so a 0
// ("unknown") never produces a false mismatch.
//
// ROLE VOCABULARY (documented): 'role' rides the media KIND vocabulary
// ('video' | 'image' | 'audio' - store.js addMediaInfo's 'kind'); plan
// accepts row.role ?? row.kind. The relink flow's kind check (relinkMedia's
// {want} param) consumes it.
//
// RELINK HINT SHAPE (documented): every MISSING media entry in the validation
// report carries relinkKey: 'relink.button' + relinkParams: { name } - the
// exact key shape of the S18-B disk-report relink button (app.js relinkMedia:
// t('relink.button') / t('relink.title', { name })). The S114 restore modal
// renders that row action and offers the S26-C batch hand-off with the
// existing 'relink.batch.button' key. All three keys exist in all five
// catalogs (i18n.js).

export const ARCHIVE_FORMAT = 'novacut-archive';
export const ARCHIVE_VERSION = 1;

// Hard caps (untrusted input). projectName/id mirror FEEDBACK_LIMITS; media
// mirrors validate.js LIMITS.media; warnings mirror the house MAX_WARNINGS.
export const ARCHIVE_LIMITS = {
  projectName: 120,
  mediaName: 200,
  assetName: 200,
  id: 64,
  file: 260,          // staged relative entry name
  stagedBase: 96,     // one staged path segment (house safeTextFileName cap)
  role: 32,
  sha: 128,
  appVersion: 40,
  createdAt: 64,
  media: 5000,        // validate.js LIMITS.media
  assetsPerKind: 5000,
  warnings: 100       // house MAX_WARNINGS (validate.js/mediaorg.js)
};

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const MAX_DEPTH = 32;
const MAX_WARNINGS = ARCHIVE_LIMITS.warnings;
const MANIFEST_TEXT_MAX = 8e6; // raw-input guard (UTF-16 units) for parseArchiveManifest
export const ASSET_KINDS = ['cards', 'thumbs', 'proxies']; // fixed order (manifest + plan)

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const toNum = (v) => {
  if (typeof v === 'number') return v;
  if (typeof v === 'string' && v.trim() !== '') return Number(v);
  return NaN;
};

// Short, safe rendering of an arbitrary value for messages (feedback.js style).
const show = (v) => {
  try {
    const s = JSON.stringify(v);
    return s === undefined ? String(v) : s.slice(0, 60);
  } catch {
    return String(v);
  }
};

// Control characters never survive into a manifest string (feedback.js policy).
const stripControl = (s) => s.replace(/[\u0000-\u001f\u007f]/g, '');

// Emoji-safe cap: count and cut CODE POINTS, so a char cap never splits a
// surrogate pair or a ZWJ sequence (feedback.js clipCodePoints policy, local
// copy - this module is dependency-free by contract).
function clipCodePoints(s, max) {
  const cps = Array.from(s);
  if (cps.length <= max) return { text: s, truncated: false };
  return { text: cps.slice(0, max).join(''), truncated: true };
}

// Same forbidden-key walk as feedback.js/recipes.js/validate.js: throws, and
// every public entry point catches into its errors/warnings arrays (never
// throws at the caller).
function assertSafe(value, path = 'archive', depth = 0, seen = new Set()) {
  if (depth > MAX_DEPTH) throw new Error(`archive nesting too deep at ${path}`);
  if (value === null || typeof value !== 'object') return;
  if (seen.has(value)) return;
  seen.add(value);
  for (const key of Object.keys(value)) {
    if (FORBIDDEN_KEYS.has(key)) throw new Error(`forbidden key "${key}" at ${path}`);
    assertSafe(value[key], `${path}.${key}`, depth + 1, seen);
  }
}

// Deep-freeze every public output (the manifest shape contract + house polish):
// a frozen plan/report can never be mutated by a caller into an inconsistent
// state, and a test can pin the freeze at every level.
function deepFreeze(v) {
  if (v === null || typeof v !== 'object') return v;
  Object.freeze(v);
  for (const key of Object.keys(v)) deepFreeze(v[key]);
  return v;
}

// Repair one free-text field: coerce, strip control chars, trim, code-point cap.
function repairString(value, max, what, warnings) {
  if (value == null) return '';
  let s;
  if (typeof value === 'string') s = value;
  else { s = String(value); warnings.push(`${what} is not a string; coerced`); }
  s = stripControl(s).trim();
  const clipped = clipCodePoints(s, max);
  if (clipped.truncated) warnings.push(`${what} truncated to ${max} characters`);
  return clipped.text;
}

// One finite byte count: a finite number >= 0 passes through; junk falls back
// to 0 with a warning (the "unknown size" record - see SIZE PRECEDENCE above).
function repairBytes(value, what, warnings) {
  const n = toNum(value);
  if (Number.isFinite(n) && n >= 0) return n;
  warnings.push(`${what} is not a finite byte count (${show(value)}); using 0`);
  return 0;
}

// House warning cap (validate.js/mediaorg.js MAX_WARNINGS precedent): stop
// pushing at the ceiling - a junk flood can never grow the report unbounded.
function pushWarning(warnings, msg) {
  if (warnings.length < MAX_WARNINGS) warnings.push(msg);
}

// ---------- staged names (pure; main.js stages under exactly these) ----------

// The house safeTextFileName sanitizer (main.js line ~646, mirrored here):
// [A-Za-z0-9._-] only (anything else -> '_'), leading dots/underscores stripped,
// capped. Pure-ASCII output is what keeps the host bsdtar off its crash path.
function safeBaseName(s, max = ARCHIVE_LIMITS.stagedBase) {
  let t = String(s == null ? '' : s).replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^[._]+/, '');
  if (t.length > max) t = t.slice(0, max);
  return t;
}

// Deterministic collision-free staged file name inside one directory: the
// exporter's prepareTexts -2/-3 precedent, inserted BEFORE the last dot so the
// extension survives; keys are LOWERCASED because Windows paths are
// case-insensitive ('Clip.mp4' and 'clip.mp4' are one file there).
function dedupeStagedName(used, base) {
  let name = base || 'file';
  let n = 2;
  while (used.has(name.toLowerCase())) {
    const dot = name.lastIndexOf('.');
    name = dot > 0 ? `${name.slice(0, dot)}-${n}${name.slice(dot)}` : `${name}-${n}`;
    n++;
  }
  used.add(name.toLowerCase());
  return name;
}

// ---------- reference collection (which media the project actually uses) ----------

// Every media reference the v1 schema has (validate.js shapes):
//   - track clips:            track.clips[].mediaId (the primary timeline ref)
//   - chroma-image backgrounds: track.clips[].chroma.bg.mediaId (a clip's
//                             green-screen plate is media the timeline renders)
//   - brand watermark:        project.brand.mediaId (validate.js checks it
//                             against the library on load)
// Subtitle CUES carry no media references in the v1 shape (text + style only),
// so a cue list adds nothing here - documented so the coverage is auditable.
// Junk is skipped with a warning; ids are strings only (a numeric id can never
// match a store uid).
function collectReferencedIds(project, warnings) {
  const ids = new Set();
  if (!isObj(project)) return ids;
  const tracks = Array.isArray(project.tracks) ? project.tracks : [];
  for (const track of tracks) {
    if (!isObj(track)) continue;
    const clips = Array.isArray(track.clips) ? track.clips : [];
    for (const clip of clips) {
      if (!isObj(clip)) continue;
      if (typeof clip.mediaId === 'string' && clip.mediaId) ids.add(clip.mediaId);
      const chroma = isObj(clip.chroma) ? clip.chroma : null;
      const bg = chroma && isObj(chroma.bg) ? chroma.bg : null;
      if (bg && typeof bg.mediaId === 'string' && bg.mediaId) ids.add(bg.mediaId);
    }
  }
  const brand = isObj(project.brand) ? project.brand : null;
  if (brand && typeof brand.mediaId === 'string' && brand.mediaId) ids.add(brand.mediaId);
  return ids;
}

// ---------- disk-row size lookup ----------

// diskRows accepts the three shapes the surfaces produce (all documented):
//   - the mediaorg.diskReportRows report   { rows: [{ mediaId, name, sizeBytes|null, ... }] }
//   - the raw media:diskusage payload      { files: [{ name, path, sizeBytes|null }] }
//   - a bare array of either row shape
// Returns { byId: Map<mediaId, bytes>, byName: Map<name, bytes> }. A null
// sizeBytes is the missing-file marker (diskSizesFromFiles precedent: it never
// lands in the maps, so a later finite size for the same key wins). Junk
// entries are skipped; the first FINITE size per key wins.
function diskSizeMaps(diskRows, warnings) {
  const byId = new Map();
  const byName = new Map();
  let list;
  if (Array.isArray(diskRows)) list = diskRows;
  else if (isObj(diskRows)) {
    if (Array.isArray(diskRows.rows)) list = diskRows.rows;
    else if (Array.isArray(diskRows.files)) list = diskRows.files;
    else { pushWarning(warnings, 'diskRows has neither rows nor files; sizes fall back to mediaList bytes'); return { byId, byName }; }
  } else {
    if (diskRows !== undefined && diskRows !== null) pushWarning(warnings, `diskRows is not an array/object (${show(diskRows)}); sizes fall back to mediaList bytes`);
    return { byId, byName };
  }
  for (const row of list) {
    if (!isObj(row)) continue;
    const raw = row.sizeBytes;
    if (raw === null || raw === undefined || raw === '') continue; // missing marker
    const n = toNum(raw);
    if (!(Number.isFinite(n) && n >= 0)) continue;
    if (typeof row.mediaId === 'string' && row.mediaId && !byId.has(row.mediaId)) byId.set(row.mediaId, n);
    if (typeof row.name === 'string' && row.name && !byName.has(row.name)) byName.set(row.name, n);
  }
  return { byId, byName };
}

// ---------- planArchiveBundle ----------

// planArchiveBundle({ project, mediaList, diskRows, opts }) ->
//   { plan: { projectEntry, mediaEntries, assetEntries, totals: { fileCount, bytes } },
//     excludedOrphans, warnings }
// THE PACK PLAN: which files ride the bundle, with their absolute SOURCE paths
// (main.js copies from them) and their assigned ASCII staged names (manifest
// 'file' keys). Pure data in, plan out - no fs, no clock.
//   project    - the project document (name/tracks/brand/...); junk degrades
//                to an empty project (every media then reads as an orphan).
//   mediaList  - project.media rows: { id, name, role|kind, path, bytes? }
//                (store.js addMediaInfo shape + the optional 'bytes' hint).
//   diskRows   - see diskSizeMaps (disk-report rows win over row bytes).
//   opts.assets       - { cards?, thumbs?, proxies? } arrays of generated-asset
//                       descriptors { name, path, bytes? } (userData files the
//                       GUI enumerated); included ONLY when requested.
//   opts.includeOrphans - include unreferenced media (default false: orphans
//                       are EXCLUDED and counted in excludedOrphans).
// Row order = mediaList order (the diskReportRows determinism precedent);
// asset kinds ride the fixed ASSET_KINDS order, entries in input order.
// totals.fileCount counts CONTENT files (project + media + assets); main.js
// adds manifest.json on top when it reports the staged count.
export function planArchiveBundle(input) {
  const warnings = [];
  const { project, mediaList, diskRows } = isObj(input) ? input : {};
  const opts = isObj(input) && isObj(input.opts) ? input.opts : {};
  const project2 = isObj(project) ? project : null;
  if (!project2 && project !== undefined) {
    pushWarning(warnings, `project is not an object (${show(project)}); planning with an empty project`);
  }

  // ---- project entry ----
  const projectName = repairString(project2 ? project2.name : '', ARCHIVE_LIMITS.projectName, 'project.name', warnings);
  let projectFile = '';
  const projectPathRaw = opts && opts.projectPath !== undefined ? opts.projectPath : undefined;
  if (typeof projectPathRaw === 'string' && projectPathRaw.trim()) {
    const p = projectPathRaw.replace(/\\/g, '/');
    projectFile = safeBaseName(p.slice(p.lastIndexOf('/') + 1));
  }
  if (!projectFile) {
    pushWarning(warnings, 'opts.projectPath missing; the project file will not stage (main.js reports the missing source)');
    projectFile = 'project.ncproj'; // the house literal base name (mediaorg SNAPSHOT_BASE_NAME)
  }
  const projectBytes = opts && opts.projectBytes !== undefined
    ? repairBytes(opts.projectBytes, 'opts.projectBytes', warnings)
    : 0; // the caller may not know it; main.js stats the real file at staging time

  // ---- referenced vs orphan media ----
  const referenced = collectReferencedIds(project2, warnings);
  const includeOrphans = !!(opts && opts.includeOrphans);
  const list = Array.isArray(mediaList) ? mediaList : [];
  if (!Array.isArray(mediaList)) pushWarning(warnings, 'mediaList is not an array; returning no media entries');
  const { byId, byName } = diskSizeMaps(diskRows, warnings);

  const seenIds = new Set();          // duplicate-id guard (store uids are unique)
  const usedStagedNames = new Set();  // staged-name collision keys (lowercased bases)
  const mediaEntries = [];
  let orphanCount = 0;
  let unknownSizes = 0;
  for (let i = 0; i < list.length; i++) {
    const m = list[i];
    if (!isObj(m)) { pushWarning(warnings, `media ${i}: not an object; dropped`); continue; }
    const id = typeof m.id === 'string' ? m.id.trim() : '';
    if (!id) { pushWarning(warnings, `media ${i}: missing id; dropped`); continue; }
    if (seenIds.has(id)) { pushWarning(warnings, `media ${i}: duplicate id "${id.slice(0, ARCHIVE_LIMITS.id)}"; dropped`); continue; }
    seenIds.add(id);
    const isReferenced = referenced.has(id);
    if (!isReferenced) orphanCount++;
    if (!isReferenced && !includeOrphans) continue;
    if (mediaEntries.length >= ARCHIVE_LIMITS.media) {
      pushWarning(warnings, `media list capped at ${ARCHIVE_LIMITS.media}; the rest dropped`);
      break;
    }
    const name = repairString(m.name, ARCHIVE_LIMITS.mediaName, `media ${i} name`, warnings);
    const role = repairString(m.role !== undefined ? m.role : m.kind, ARCHIVE_LIMITS.role, `media ${i} role`, warnings);
    // SIZE PRECEDENCE: diskRows byId -> diskRows byName -> row bytes -> unknown(0).
    let bytes = null;
    if (byId.has(id)) bytes = byId.get(id);
    else if (name && byName.has(name)) bytes = byName.get(name);
    else if (m.bytes !== undefined) bytes = repairBytes(m.bytes, `media "${name || id}" bytes`, warnings);
    if (bytes === null) { bytes = 0; unknownSizes++; }
    const base = safeBaseName(name || id) || 'media';
    const entry = {
      id: id.length > ARCHIVE_LIMITS.id ? id.slice(0, ARCHIVE_LIMITS.id) : id,
      name,
      role,
      bytes,
      file: `media/${dedupeStagedName(usedStagedNames, base)}`,
      path: typeof m.path === 'string' ? m.path : ''
    };
    // optional content hash passthrough (the engine never computes hashes -
    // pure + dependency-free; a caller may attach one and the manifest carries it)
    if (typeof m.sha === 'string' && m.sha.trim()) entry.sha = m.sha;
    mediaEntries.push(entry);
  }
  const excludedOrphans = includeOrphans ? 0 : orphanCount;
  if (excludedOrphans > 0) {
    pushWarning(warnings, `${excludedOrphans} orphan media excluded from the bundle (not referenced by tracks/cues); pass opts.includeOrphans to include them`);
  }
  if (includeOrphans && orphanCount > 0) {
    pushWarning(warnings, `${orphanCount} orphan media included per opts.includeOrphans`);
  }
  if (unknownSizes > 0) {
    pushWarning(warnings, `${unknownSizes} media size(s) unknown on every source; recorded as 0 and excluded from totals.bytes`);
  }

  // ---- generated assets (cards / thumbs / proxies), opt-in ----
  const assetEntries = [];
  const assets = opts && isObj(opts.assets) ? opts.assets : null;
  if (assets) {
    for (const kind of ASSET_KINDS) {
      const rows = assets[kind];
      if (rows === undefined) continue;
      if (!Array.isArray(rows)) { pushWarning(warnings, `opts.assets.${kind} is not an array; ignored`); continue; }
      const used = new Set();
      let kindCount = 0;
      for (let i = 0; i < rows.length; i++) {
        const a = rows[i];
        if (!isObj(a)) { pushWarning(warnings, `asset ${kind} ${i}: not an object; dropped`); continue; }
        if (kindCount >= ARCHIVE_LIMITS.assetsPerKind) {
          pushWarning(warnings, `assets capped at ${ARCHIVE_LIMITS.assetsPerKind} per kind; the rest dropped`);
          break;
        }
        const name = repairString(a.name, ARCHIVE_LIMITS.assetName, `asset ${kind} ${i} name`, warnings);
        const path = typeof a.path === 'string' ? a.path : '';
        if (!path) { pushWarning(warnings, `asset ${kind} ${i}: missing path; dropped (main.js confines assets to userData)`); continue; }
        const bytes = a.bytes !== undefined ? repairBytes(a.bytes, `asset ${kind} ${i} bytes`, warnings) : 0;
        const base = safeBaseName(name || `${kind}-${i}`) || kind;
        assetEntries.push({
          kind,
          name,
          bytes,
          file: `assets/${kind}/${dedupeStagedName(used, base)}`,
          path
        });
        kindCount++;
      }
    }
  }

  // ---- totals ----
  let bytes = projectBytes;
  let fileCount = 1; // the project file always rides (main.js errors when missing)
  for (const e of mediaEntries) bytes += e.bytes;
  for (const e of assetEntries) { bytes += e.bytes; fileCount++; }
  fileCount += mediaEntries.length;

  const plan = {
    projectEntry: { name: projectName, file: projectFile, bytes: projectBytes },
    mediaEntries,
    assetEntries,
    totals: { fileCount, bytes }
  };
  return deepFreeze({ plan, excludedOrphans, warnings });
}

// ---------- buildArchiveManifest ----------

// buildArchiveManifest({ plan, createdAt, appVersion }) -> frozen manifest | null.
// The manifest shape with DETERMINISTIC FIELD ORDER (spec keys first, then the
// additive staged 'file' key, then the optional sha - pinned by the tests).
// createdAt is a CALLER-SUPPLIED string (the engine never reads clocks): it is
// type-checked and capped, never parsed or replaced. Returns null (never
// throws) when the inputs cannot form a valid manifest.
export function buildArchiveManifest(input) {
  if (!isObj(input)) return null;
  const { plan, createdAt, appVersion } = input;
  if (!isObj(plan) || !isObj(plan.projectEntry) || !Array.isArray(plan.mediaEntries) || !Array.isArray(plan.assetEntries)) return null;
  if (typeof createdAt !== 'string' || !stripControl(createdAt).trim()) return null;
  if (typeof appVersion !== 'string' || !stripControl(appVersion).trim()) return null;

  const warnings = [];
  const pe = plan.projectEntry;
  const project = {
    name: repairString(pe.name, ARCHIVE_LIMITS.projectName, 'project.name', warnings),
    file: repairString(pe.file, ARCHIVE_LIMITS.file, 'project.file', warnings),
    bytes: repairBytes(pe.bytes, 'project.bytes', warnings)
  };
  if (!project.file) return null; // a manifest cannot name no project file

  const media = [];
  for (const m of plan.mediaEntries) {
    if (!isObj(m)) continue;
    const entry = {
      id: repairString(m.id, ARCHIVE_LIMITS.id, 'media id', warnings),
      name: repairString(m.name, ARCHIVE_LIMITS.mediaName, 'media name', warnings),
      role: repairString(m.role, ARCHIVE_LIMITS.role, 'media role', warnings),
      bytes: repairBytes(m.bytes, `media "${m.name || m.id}" bytes`, warnings),
      file: repairString(m.file, ARCHIVE_LIMITS.file, 'media file', warnings)
    };
    if (!entry.file) continue; // unstageable entry: dropped (the plan warned already)
    if (typeof m.sha === 'string' && m.sha.trim()) {
      const sha = stripControl(m.sha).trim();
      entry.sha = sha.length > ARCHIVE_LIMITS.sha ? sha.slice(0, ARCHIVE_LIMITS.sha) : sha;
    }
    media.push(entry);
  }

  const assets = {};
  for (const kind of ASSET_KINDS) {
    const rows = plan.assetEntries.filter((a) => isObj(a) && a.kind === kind);
    if (!rows.length) continue; // optional kinds stay ABSENT (byte-stable manifests)
    assets[kind] = rows.map((a) => ({
      file: repairString(a.file, ARCHIVE_LIMITS.file, `asset ${kind} file`, warnings),
      name: repairString(a.name, ARCHIVE_LIMITS.assetName, `asset ${kind} name`, warnings),
      bytes: repairBytes(a.bytes, `asset ${kind} bytes`, warnings)
    })).filter((a) => a.file);
    if (!assets[kind].length) delete assets[kind];
  }

  const ca = stripControl(createdAt).trim();
  const av = stripControl(appVersion).trim();
  const manifest = {
    format: ARCHIVE_FORMAT,
    version: ARCHIVE_VERSION,
    createdAt: ca.length > ARCHIVE_LIMITS.createdAt ? ca.slice(0, ARCHIVE_LIMITS.createdAt) : ca,
    project,
    media,
    assets,
    appVersion: av.length > ARCHIVE_LIMITS.appVersion ? av.slice(0, ARCHIVE_LIMITS.appVersion) : av
  };
  return deepFreeze(manifest);
}

// ---------- validateArchiveManifest ----------

// Normalize presentEntries (what the extractor actually found on disk) into
// { present: Map<relPosixPath, bytes|null> }. Entries are strings (relative
// paths; backslashes normalize to '/') or { file|path|name, bytes? } objects.
// Junk is skipped with a warning. 'manifest.json' is ALWAYS excluded from the
// EXTRA check (it is the bundle's own descriptor - documented), but it stays
// in the present map so a missing manifest is a missing entry, not an extra.
function normalizePresentEntries(presentEntries, warnings) {
  const present = new Map();
  const list = Array.isArray(presentEntries) ? presentEntries : [];
  if (!Array.isArray(presentEntries)) {
    pushWarning(warnings, 'presentEntries is not an array; nothing to validate against');
    return present;
  }
  for (let i = 0; i < list.length; i++) {
    const e = list[i];
    let file = '';
    let bytes = null;
    if (typeof e === 'string') file = e;
    else if (isObj(e)) {
      const raw = e.file !== undefined ? e.file : (e.path !== undefined ? e.path : e.name);
      file = typeof raw === 'string' ? raw : '';
      if (e.bytes !== undefined && e.bytes !== null) {
        const n = toNum(e.bytes);
        if (Number.isFinite(n) && n >= 0) bytes = n;
      }
    } else {
      pushWarning(warnings, `presentEntries ${i}: not a string/object; skipped`);
      continue;
    }
    file = stripControl(file).replace(/\\/g, '/').trim();
    if (!file) { pushWarning(warnings, `presentEntries ${i}: empty entry name; skipped`); continue; }
    if (!present.has(file)) present.set(file, bytes);
  }
  return present;
}

// Semver-ish comparison of two app version strings: dot-separated numeric
// parts compared part-by-part (missing part = 0, non-numeric = 0). Returns
// -1/0/1, or null when either side is unusable (no verdict, caller warns).
function compareAppVersions(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return null;
  const pa = a.trim().split('.');
  const pb = b.trim().split('.');
  if (!pa.length || !pb.length) return null;
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    // a missing part counts as 0 ('2.11' vs '2.11.0' are equal); a NON-numeric
    // part means no verdict at all (junk must never produce a fake ordering).
    const sa = i < pa.length ? pa[i] : '0';
    const sb = i < pb.length ? pb[i] : '0';
    if (!/^\d+$/.test(sa) || !/^\d+$/.test(sb)) return null;
    const va = parseInt(sa, 10);
    const vb = parseInt(sb, 10);
    if (va !== vb) return va < vb ? -1 : 1;
  }
  return 0;
}

// validateArchiveManifest(manifest, { presentEntries, appVersion }) ->
//   { ok, missing: [...], extra: [...], sizeMismatch: [...], versionWarn, warnings }
// (deep-frozen). THE RESTORE-VALIDATION REPORT: the manifest vs the entries
// actually staged/extracted.
//   ok            - true when the format is valid, the version is supported,
//                   NOTHING is missing and no size mismatched. Extra entries
//                   and version stance are warnings, never failures (N65:
//                   evolution is additive - a bundle with stray files still
//                   restores).
//   missing       - expected entries absent from the tree. Media entries
//                   carry the relink hint (relinkKey 'relink.button' +
//                   relinkParams { name } - the S18-B vocabulary, see the
//                   header); project/asset entries carry kind + file.
//   extra         - present entries the manifest does not list
//                   ('manifest.json' excluded - documented).
//   sizeMismatch  - { kind, file, name, manifestBytes, presentBytes } for
//                   entries whose sizes disagree (both sides finite AND the
//                   manifest side > 0 - a 0 is the "unknown size" record and
//                   never flags, see SIZE PRECEDENCE).
//   versionWarn   - true when the manifest was written by a NEWER appVersion
//                   (a warn, NOT a fail) or carries version > ARCHIVE_VERSION
//                   (additive-evolution stance: read what we can, warn).
export function validateArchiveManifest(manifest, opts) {
  const warnings = [];
  const o = isObj(opts) ? opts : {};
  const empty = { missing: [], extra: [], sizeMismatch: [] };

  if (!isObj(manifest)) {
    pushWarning(warnings, `manifest is not an object (${show(manifest)}); nothing to validate`);
    return deepFreeze({ ok: false, ...empty, versionWarn: false, warnings });
  }
  if (manifest.format !== ARCHIVE_FORMAT) {
    pushWarning(warnings, `unknown format "${show(manifest.format)}"; expected "${ARCHIVE_FORMAT}"`);
    return deepFreeze({ ok: false, ...empty, versionWarn: false, warnings });
  }
  const version = toNum(manifest.version);
  if (!Number.isInteger(version) || version < 1) {
    pushWarning(warnings, `invalid manifest version ${show(manifest.version)}; expected >= 1`);
    return deepFreeze({ ok: false, ...empty, versionWarn: false, warnings });
  }
  let versionWarn = false;
  if (version > ARCHIVE_VERSION) {
    versionWarn = true; // additive stance (N65): read what we can, warn loudly
    pushWarning(warnings, `manifest version ${version} is newer than supported ${ARCHIVE_VERSION}; unknown fields are ignored`);
  }
  // NEWER appVersion = warn, not fail (the spec's stance, pinned by tests).
  const cmp = compareAppVersions(manifest.appVersion, o.appVersion);
  if (cmp === null) {
    if (o.appVersion !== undefined || manifest.appVersion !== undefined) {
      pushWarning(warnings, 'appVersion comparison unavailable (junk on one side); no version verdict');
    }
  } else if (cmp > 0) {
    versionWarn = true;
    pushWarning(warnings, `bundle was created with appVersion ${show(manifest.appVersion)}, newer than this app (${show(o.appVersion)}); restoring anyway`);
  }

  const present = normalizePresentEntries(o.presentEntries, warnings);

  // expected entries: project + media + assets (in manifest order)
  const expected = [];
  const pe = isObj(manifest.project) ? manifest.project : null;
  if (pe && typeof pe.file === 'string' && pe.file) {
    expected.push({ kind: 'project', file: pe.file, name: typeof pe.name === 'string' ? pe.name : '', bytes: toNum(pe.bytes) });
  } else {
    pushWarning(warnings, 'manifest.project.file missing; the project entry cannot be validated');
  }
  const mediaList = Array.isArray(manifest.media) ? manifest.media : [];
  for (const m of mediaList) {
    if (!isObj(m) || typeof m.file !== 'string' || !m.file) {
      pushWarning(warnings, 'manifest media entry without a usable file name; skipped');
      continue;
    }
    expected.push({ kind: 'media', file: m.file, id: typeof m.id === 'string' ? m.id : '', name: typeof m.name === 'string' ? m.name : '', role: typeof m.role === 'string' ? m.role : '', bytes: toNum(m.bytes) });
  }
  const assets = isObj(manifest.assets) ? manifest.assets : {};
  for (const kind of ASSET_KINDS) {
    const rows = Array.isArray(assets[kind]) ? assets[kind] : [];
    for (const a of rows) {
      if (!isObj(a) || typeof a.file !== 'string' || !a.file) {
        pushWarning(warnings, `manifest asset ${kind} entry without a usable file name; skipped`);
        continue;
      }
      expected.push({ kind, file: a.file, name: typeof a.name === 'string' ? a.name : '', bytes: toNum(a.bytes) });
    }
  }

  const expectedFiles = new Set();
  const missing = [];
  const sizeMismatch = [];
  for (const e of expected) {
    expectedFiles.add(e.file);
    if (!present.has(e.file)) {
      const row = { kind: e.kind, file: e.file };
      if (e.kind === 'media') {
        // THE RELINK HINT (S18-B vocabulary - app.js relinkMedia: the button
        // label is t('relink.button'), the tooltip t('relink.title', { name })).
        row.id = e.id;
        row.name = e.name;
        row.role = e.role;
        row.bytes = Number.isFinite(e.bytes) && e.bytes >= 0 ? e.bytes : 0;
        row.relinkKey = 'relink.button';
        row.relinkParams = { name: e.name };
      } else {
        if (e.name !== undefined) row.name = e.name;
        if (Number.isFinite(e.bytes) && e.bytes >= 0) row.bytes = e.bytes;
      }
      missing.push(row);
      continue;
    }
    const presentBytes = present.get(e.file);
    if (Number.isFinite(e.bytes) && e.bytes > 0 && Number.isFinite(presentBytes) && presentBytes !== e.bytes) {
      sizeMismatch.push({ kind: e.kind, file: e.file, name: e.name !== undefined ? e.name : '', manifestBytes: e.bytes, presentBytes });
    }
  }

  const extra = [];
  for (const file of present.keys()) {
    if (file === 'manifest.json') continue; // the bundle's own descriptor (documented)
    if (!expectedFiles.has(file)) extra.push({ file });
  }

  const ok = missing.length === 0 && sizeMismatch.length === 0;
  if (missing.length) pushWarning(warnings, `${missing.length} expected entr(y/ies) missing from the extracted tree`);
  if (extra.length) pushWarning(warnings, `${extra.length} unexpected entr(y/ies) found (not in the manifest)`);
  if (sizeMismatch.length) pushWarning(warnings, `${sizeMismatch.length} entr(y/ies) with a size mismatch`);
  return deepFreeze({ ok, missing, extra, sizeMismatch, versionWarn, warnings });
}

// ---------- parseArchiveManifest ----------

// parseArchiveManifest(text) -> { manifest | null, errors, warnings }
// (deep-frozen). The hardened-schema reader for a manifest.json string
// (feedback.js/recipes.js patterns): forbidden keys refused anywhere, depth
// capped, every field type/range-checked, text caps in CODE POINTS.
//   - STRUCTURAL failures (bad JSON, forbidden keys, too deep, wrong
//     format, unusable version, missing createdAt/project.file/appVersion,
//     media not an array) are ERRORS -> manifest null.
//   - FIELD-level junk (names, bytes, sha, unknown asset kinds/entries) is
//     REPAIRED with warnings -> a usable manifest comes back anyway.
//   - UNKNOWN top-level keys and version > 1 are WARNINGS, never failures
//     (N65: the exchange format evolves additively; old readers keep working).
export function parseArchiveManifest(text) {
  const errors = [];
  const warnings = [];
  if (typeof text !== 'string') {
    errors.push(`manifest text is not a string (${show(text)})`);
    return deepFreeze({ manifest: null, errors, warnings });
  }
  if (text.length > MANIFEST_TEXT_MAX) {
    errors.push(`manifest text is too large (${text.length} > ${MANIFEST_TEXT_MAX} UTF-16 units)`);
    return deepFreeze({ manifest: null, errors, warnings });
  }
  let raw;
  try {
    raw = JSON.parse(text);
  } catch (e) {
    errors.push(`manifest is not valid JSON: ${String((e && e.message) || e).slice(-160)}`);
    return deepFreeze({ manifest: null, errors, warnings });
  }
  try {
    assertSafe(raw, 'manifest');
  } catch (e) {
    errors.push(String((e && e.message) || e));
    return deepFreeze({ manifest: null, errors, warnings });
  }
  if (!isObj(raw)) {
    errors.push('manifest is not an object');
    return deepFreeze({ manifest: null, errors, warnings });
  }

  // unknown top-level keys: ignored with a warning (N65 additive stance)
  const KNOWN = ['format', 'version', 'createdAt', 'project', 'media', 'assets', 'appVersion'];
  for (const key of Object.keys(raw)) {
    if (!KNOWN.includes(key)) pushWarning(warnings, `unknown key "${key.slice(0, 40)}" ignored`);
  }

  if (raw.format !== ARCHIVE_FORMAT) {
    errors.push(`unknown format ${show(raw.format)}; expected "${ARCHIVE_FORMAT}"`);
  }
  const version = toNum(raw.version);
  if (!Number.isInteger(version) || version < 1) {
    errors.push(`invalid version ${show(raw.version)}; expected an integer >= 1`);
  } else if (version > ARCHIVE_VERSION) {
    pushWarning(warnings, `manifest version ${version} is newer than supported ${ARCHIVE_VERSION}; unknown fields are ignored`);
  }
  if (typeof raw.createdAt !== 'string' || !stripControl(raw.createdAt).trim()) {
    errors.push('createdAt is missing or not a non-empty string (caller-supplied ISO timestamp)');
  }
  if (typeof raw.appVersion !== 'string' || !stripControl(raw.appVersion).trim()) {
    errors.push('appVersion is missing or not a non-empty string');
  }

  // project
  let project = null;
  if (!isObj(raw.project)) {
    errors.push('project is missing or not an object');
  } else {
    const name = repairString(raw.project.name, ARCHIVE_LIMITS.projectName, 'project.name', warnings);
    const file = repairString(raw.project.file, ARCHIVE_LIMITS.file, 'project.file', warnings);
    if (!file) errors.push('project.file is missing or empty');
    const bytes = repairBytes(raw.project.bytes, 'project.bytes', warnings);
    project = { name, file, bytes };
  }

  // media
  let media = null;
  if (!Array.isArray(raw.media)) {
    errors.push('media is missing or not an array');
  } else {
    media = [];
    if (raw.media.length > ARCHIVE_LIMITS.media) {
      pushWarning(warnings, `media list exceeds ${ARCHIVE_LIMITS.media}; capped`);
    }
    for (let i = 0; i < raw.media.length && media.length < ARCHIVE_LIMITS.media; i++) {
      const m = raw.media[i];
      if (!isObj(m)) { pushWarning(warnings, `media ${i}: not an object; dropped`); continue; }
      const id = repairString(m.id, ARCHIVE_LIMITS.id, `media ${i} id`, warnings);
      const file = repairString(m.file, ARCHIVE_LIMITS.file, `media ${i} file`, warnings);
      if (!id || !file) { pushWarning(warnings, `media ${i}: missing id/file; dropped`); continue; }
      const entry = {
        id,
        name: repairString(m.name, ARCHIVE_LIMITS.mediaName, `media ${i} name`, warnings),
        role: repairString(m.role, ARCHIVE_LIMITS.role, `media ${i} role`, warnings),
        bytes: repairBytes(m.bytes, `media ${i} bytes`, warnings),
        file
      };
      if (typeof m.sha === 'string' && m.sha.trim()) {
        const sha = stripControl(m.sha).trim();
        entry.sha = sha.length > ARCHIVE_LIMITS.sha ? sha.slice(0, ARCHIVE_LIMITS.sha) : sha;
      } else if (m.sha !== undefined) {
        pushWarning(warnings, `media ${i}: sha is not a non-empty string; ignored`);
      }
      media.push(entry);
    }
  }

  // assets (unknown kinds: warned + ignored - additive stance)
  let assets = null;
  if (raw.assets !== undefined && raw.assets !== null && !isObj(raw.assets)) {
    pushWarning(warnings, 'assets is not an object; ignored');
  } else if (isObj(raw.assets)) {
    assets = {};
    for (const kind of Object.keys(raw.assets)) {
      if (!ASSET_KINDS.includes(kind)) { pushWarning(warnings, `unknown asset kind "${kind.slice(0, 40)}" ignored`); continue; }
      const rows = raw.assets[kind];
      if (!Array.isArray(rows)) { pushWarning(warnings, `assets.${kind} is not an array; ignored`); continue; }
      const list = [];
      for (let i = 0; i < rows.length && list.length < ARCHIVE_LIMITS.assetsPerKind; i++) {
        const a = rows[i];
        if (!isObj(a)) { pushWarning(warnings, `asset ${kind} ${i}: not an object; dropped`); continue; }
        const file = repairString(a.file, ARCHIVE_LIMITS.file, `asset ${kind} ${i} file`, warnings);
        if (!file) { pushWarning(warnings, `asset ${kind} ${i}: missing file; dropped`); continue; }
        list.push({
          file,
          name: repairString(a.name, ARCHIVE_LIMITS.assetName, `asset ${kind} ${i} name`, warnings),
          bytes: repairBytes(a.bytes, `asset ${kind} ${i} bytes`, warnings)
        });
      }
      if (list.length) assets[kind] = list;
    }
  }

  if (errors.length) {
    return deepFreeze({ manifest: null, errors, warnings });
  }
  const manifest = {
    format: ARCHIVE_FORMAT,
    version: Number.isInteger(version) ? Math.min(version, Number.MAX_SAFE_INTEGER) : ARCHIVE_VERSION,
    createdAt: (() => {
      const ca = stripControl(raw.createdAt).trim();
      return ca.length > ARCHIVE_LIMITS.createdAt ? ca.slice(0, ARCHIVE_LIMITS.createdAt) : ca;
    })(),
    project,
    media: media || [],
    assets: assets || {},
    appVersion: (() => {
      const av = stripControl(raw.appVersion).trim();
      return av.length > ARCHIVE_LIMITS.appVersion ? av.slice(0, ARCHIVE_LIMITS.appVersion) : av;
    })()
  };
  return deepFreeze({ manifest, errors, warnings });
}