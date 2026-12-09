// batch.js - Batch-from-data engine (Sprint 55A, task-92). Template/recipe +
// CSV -> deterministic variation list. Research N35: GenBatch/FluxNote treat
// the "spreadsheet as a database" and BatchEdits "apply one style to all" -
// one CSV row = one variation, and the EXISTING template/recipe appliers do
// the actual per-row work (this module only FEEDS them; it never replaces
// them).
//
// MODULE CONTRACT (same as templates.js / recipes.js / publishpack.js): pure
// ESM, no DOM, no node: imports. Imports are read-only pure engines:
// ./templates.js (templateById/templateIds - the template applier contract),
// ./recipes.js (validateRecipe - the recipe shape gate), ./util.js (FIT_IDS -
// the props-op enum mirror). Inputs are never mutated; every function is
// deterministic (no clocks, no randomness) - identical inputs produce
// deep-equal output. Warnings are always string arrays; junk input is
// tolerated with warnings, never thrown.
//
// API:
//   parseCsv(text) -> { headers, rows, warnings }
//     rows are { line, cells } with line = 1-based physical line of the row
//     start and cells = raw strings aligned to headers (never trimmed here).
//     Quoted-field aware (", "" escapes, newlines inside quotes), BOM and
//     CRLF/CR tolerant. Junk-tolerant: empty rows and ragged rows (cell count
//     != header count) are SKIPPED with a line-numbered warning; the parser
//     never throws on any string input.
//   buildBatchSpec(source, csv, mapping) -> { variations, warnings }
//     source: a template id string, a template catalog entry (object with
//     build()), or a recipe object (format 'novacut-recipe' / steps array).
//     csv: raw CSV text OR an already-parsed parseCsv() result.
//     mapping: { paramField: csvColumn } - paramField is a template build()
//     opt key (BATCH_TEMPLATE_FIELDS) or a recipe props-op patch key
//     (BATCH_RECIPE_PATCH_FIELDS); csvColumn must be an exact header name.
//     variations: [{ rowIndex, line, fields, params }] in CSV row order.
//     MISSING-COLUMN POLICY (documented choice): a mapping that references a
//     column absent from the CSV headers is a SPEC-LEVEL error - the same
//     column would be missing for every row, so per-row skipping would just
//     mean "every row skipped". buildBatchSpec therefore REFUSES: empty
//     variations + a line-numbered warning naming the missing columns. The
//     GUI should surface the warning and let the user fix the mapping.
//     UNKNOWN-PARAM-KEY policy: a mapping key that is not a known field for
//     the source kind is DROPPED with a warning (rows still build) - feeding
//     an unknown key into the strict recipe applier would fail the whole run.
//     EXTRA CSV columns (not referenced by the mapping) are silently ignored.
//   previewVariations(spec, n) -> the first n variations (deep-ish copies;
//     mutating a preview never touches the spec). Defensive: malformed spec
//     or n -> [].
//   variationQueueSpec(variation, opts) -> { label, path, settings } | null
//     additive glue helper for S55-B: mirrors the S8 queue job shape consumed
//     by exporter.js enqueueExports ({ label, path, settings }, label capped
//     at 120 chars like shortspipeline.js shortJobToQueueSpec).
//
// COMPOSITION WITH THE EXISTING APPLIERS (deliverable 4 - the batch feeds,
// the appliers execute):
//   - Template kind: variation.params IS the opts shape templates.js build()
//     accepts ({ text, subtitle, handle, duration, start, width, height,
//     palette|brand, styleId, confetti }). Per row the GUI glue calls the
//     SAME applier as a one-off: template.build(variation.params) -> plan,
//     then the existing insertion machinery applies the plan (see the
//     templates.js header). Empty CSV cells omit their param key so the
//     applier's own defaults + clamp warnings kick in unchanged.
//   - Recipe kind: variation.params is a clip-props PATCH keyed like the
//     recipes.js `props` op args (fit/speed/volume/.../title/chroma-*). The
//     GUI glue feeds each patch through the EXISTING recipe applier:
//     executeRecipe(projectApi, recipe) with a projectApi whose run('props',
//     { scope: 'all', ...patch }) applies it - the BatchEdits "apply one
//     style to all, per-row values" pattern. Values are coerced to the
//     recipes.js arg types (number/integer/boolean/enum/pattern) here,
//     because validateRecipe/checkArg rejects strings the template applier
//     would have happily coerced - the strict applier gets strict input.
//   - Output target: one variation can become one S8 export-queue job via
//     variationQueueSpec({ label, path, settings }) - the queue renders each
//     variation exactly like any other job.
import { templateById, templateIds } from './templates.js';
import { validateRecipe } from './recipes.js';
import { FIT_IDS } from './util.js';

// ---------------------------------------------------------------------------
// limits + field registries
// ---------------------------------------------------------------------------

export const BATCH_LIMITS = {
  rows: 5000,        // max data rows kept from one CSV (truncation warning)
  warnings: 100,     // max warnings before the suppressed-summary cap kicks in
  labelChars: 120,   // S8 queue label cap (shortspipeline.js convention)
  nameSuffixChars: 60
};

// Template build() opt keys (MIRROR of the templates.js build() contract -
// templates.js is read-only and exports no field list; templates.test.mjs-
// style byte-stability keeps the mirror honest, and the composition test in
// batch.test.mjs feeds real params through build()).
export const BATCH_TEMPLATE_FIELDS = [
  'text', 'subtitle', 'handle', 'duration', 'start', 'width', 'height',
  'palette', 'brand', 'styleId', 'confetti'
];

// Recipe `props` op patch fields (MIRROR of recipes.js OP_SPECS.props -
// recipes.js is read-only; types/enums/ranges mirror its checkArg contract so
// coerced params pass validateRecipe untouched).
const HEX_COLOR = /^#?[0-9a-fA-F]{3}$|^#?[0-9a-fA-F]{6}$/;
export const BATCH_RECIPE_PATCH_FIELDS = {
  fit: { type: 'string', enum: FIT_IDS },
  speed: { type: 'number', min: 0, exclusiveMin: true },
  volume: { type: 'number' },
  opacity: { type: 'number' },
  'fade-in': { type: 'number', min: 0 },
  'fade-out': { type: 'number', min: 0 },
  scale: { type: 'number' },
  rotation: { type: 'number' },
  x: { type: 'number' },
  y: { type: 'number' },
  muted: { type: 'boolean' },
  title: { type: 'string' },
  'title-on': { type: 'boolean' },
  'title-size': { type: 'integer' },
  'chroma-on': { type: 'boolean' },
  'chroma-color': { type: 'string', pattern: HEX_COLOR },
  'chroma-similarity': { type: 'number', min: 0, max: 1 },
  'chroma-blend': { type: 'number', min: 0, max: 1 },
  'chroma-bg-media': { type: 'string' },
  'chroma-bg-color': { type: 'string', pattern: HEX_COLOR }
};

const BOOL_TRUE = new Set(['true', '1', 'yes', 'on']);
const BOOL_FALSE = new Set(['false', '0', 'no', 'off']);

// ---------------------------------------------------------------------------
// warning cap (deterministic): keep the first N-1, summarize the rest
// ---------------------------------------------------------------------------

function capWarnings(warnings) {
  const max = BATCH_LIMITS.warnings;
  if (warnings.length <= max) return warnings;
  const suppressed = warnings.length - (max - 1);
  warnings.length = max - 1;
  warnings.push(`... and ${suppressed} more warning(s) suppressed (cap ${max})`);
  return warnings;
}

// ---------------------------------------------------------------------------
// 1) parseCsv
// ---------------------------------------------------------------------------

/**
 * parseCsv(text) -> { headers, rows, warnings }.
 * Deterministic quoted-field-aware parser; junk-tolerant (never throws):
 *  - BOM stripped; \r\n and lone \r normalized to \n; newlines INSIDE quoted
 *    fields are kept as part of the cell value.
 *  - "" inside a quoted field is an escaped quote; a quote NOT at field start
 *    is treated as a literal character (junk-tolerant, no warning).
 *  - The first non-empty row is the header row; header cells are trimmed,
 *    empty header cells are auto-named "column_<i>" with a warning, and
 *    duplicate headers warn (mapping + fields resolve to the FIRST occurrence).
 *  - Empty rows and ragged rows (cell count != header count) are skipped with
 *    line-numbered warnings. Rows past BATCH_LIMITS.rows truncate with a
 *    warning. Unterminated quotes at EOF are closed leniently with a warning.
 */
export function parseCsv(text) {
  const warnings = [];
  if (typeof text !== 'string') {
    warnings.push(`csv input is not a string (${text === null ? 'null' : typeof text}) - nothing to parse`);
    return { headers: [], rows: [], warnings: capWarnings(warnings) };
  }
  let src = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  src = src.replace(/\r\n?/g, '\n');

  const headers = [];
  const rows = [];
  let headerSeen = false;
  let line = 1;            // 1-based physical line of the current position
  let rowStartLine = 1;    // 1-based physical line where the current row began
  let field = '';
  let row = [];
  let inQuotes = false;
  let truncated = false;

  const finalizeRow = () => {
    // An "empty row" is one whose single cell is the empty unquoted string.
    // NOTE: `cells` must be captured BEFORE `row` is reset below - the
    // header/data branches work on the finished row.
    const isEmpty = row.length === 0 && field === '' && !inQuotes;
    const cells = row;
    if (!isEmpty) cells.push(field);
    field = '';
    const startLine = rowStartLine;
    row = [];
    if (isEmpty) {
      if (!headerSeen) warnings.push(`line ${startLine}: empty row before header - skipped`);
      else warnings.push(`line ${startLine}: empty row - skipped`);
      return;
    }
    if (!headerSeen) {
      cells.forEach((cell, i) => {
        let h = cell.trim();
        if (!h) {
          h = `column_${i + 1}`;
          warnings.push(`header cell ${i + 1} is empty - auto-named "${h}"`);
        }
        headers.push(h);
      });
      const seen = new Set();
      for (const h of headers) {
        if (seen.has(h)) warnings.push(`duplicate header "${h}" - mapping and fields resolve to the first occurrence`);
        seen.add(h);
      }
      headerSeen = true;
      return;
    }
    if (rows.length >= BATCH_LIMITS.rows) {
      truncated = true;
      return;
    }
    if (cells.length !== headers.length) {
      warnings.push(`line ${startLine}: ${cells.length} cell(s) but ${headers.length} column(s) - row skipped`);
      return;
    }
    rows.push({ line: startLine, cells });
  };

  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (inQuotes) {
      if (ch === '"') {
        if (src[i + 1] === '"') { field += '"'; i++; }
        else inQuotes = false;
      } else {
        if (ch === '\n') line++;
        field += ch;
      }
      continue;
    }
    if (ch === '\n') {
      finalizeRow();
      line++;
      rowStartLine = line;
      if (truncated) break;
      continue;
    }
    if (ch === ',') { row.push(field); field = ''; continue; }
    if (ch === '"') {
      if (field === '') { inQuotes = true; continue; }
      field += '"'; // junk-tolerant: quote mid-field is literal
      continue;
    }
    field += ch;
  }
  // EOF: close an unterminated quote leniently, then finalize the last row
  // (unless there is nothing left - a trailing newline already finalized it).
  if (inQuotes) warnings.push('unterminated quoted field at end of input - closed leniently');
  if (row.length > 0 || field !== '' || inQuotes) finalizeRow();
  if (truncated) {
    warnings.push(`more than ${BATCH_LIMITS.rows} data rows - truncated at ${BATCH_LIMITS.rows}`);
  }
  return { headers, rows, warnings: capWarnings(warnings) };
}

// ---------------------------------------------------------------------------
// 2) source detection
// ---------------------------------------------------------------------------

/**
 * batchSourceKind(source) -> { kind: 'template', template } | { kind: 'recipe',
 * recipe } | null. A string must be a known template id; an object is a
 * template when it carries build(), a recipe when it looks like .ncrecipe
 * (format 'novacut-recipe' or a steps array).
 */
export function batchSourceKind(source) {
  if (typeof source === 'string') {
    const t = templateById(source);
    return t ? { kind: 'template', template: t } : null;
  }
  if (source !== null && typeof source === 'object') {
    if (typeof source.build === 'function') return { kind: 'template', template: source };
    if (source.format === 'novacut-recipe' || Array.isArray(source.steps)) {
      return { kind: 'recipe', recipe: source };
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// 3) buildBatchSpec
// ---------------------------------------------------------------------------

// Normalize a pre-parsed csv object (parseCsv result) defensively; returns
// null when the shape is unusable.
function normalizeParsedCsv(csv) {
  if (csv === null || typeof csv !== 'object' || Array.isArray(csv)) return null;
  if (!Array.isArray(csv.headers) || !Array.isArray(csv.rows)) return null;
  const headers = csv.headers.map(h => (typeof h === 'string' ? h : String(h)));
  const rows = [];
  for (let i = 0; i < csv.rows.length; i++) {
    const r = csv.rows[i];
    if (r === null || typeof r !== 'object' || !Array.isArray(r.cells)) continue;
    const line = Number.isFinite(r.line) ? r.line : i + 1;
    rows.push({ line, cells: r.cells.map(c => (typeof c === 'string' ? c : String(c))) });
  }
  const warnings = Array.isArray(csv.warnings) ? csv.warnings.map(String) : [];
  return { headers, rows, warnings };
}

// Coerce one raw cell to a recipe patch param per its spec. Returns
// { ok: true, value } | { ok: false } (warning already pushed).
function coercePatchValue(spec, raw, paramKey, line, warnings) {
  const trimmed = raw.trim();
  if (spec.type === 'number' || spec.type === 'integer') {
    if (trimmed === '') return { ok: false }; // empty -> omit (applier default)
    const n = Number(trimmed);
    if (!Number.isFinite(n)) {
      warnings.push(`line ${line}: param "${paramKey}" value "${raw.slice(0, 40)}" is not a number - omitted`);
      return { ok: false };
    }
    if (spec.type === 'integer' && !Number.isInteger(n)) {
      warnings.push(`line ${line}: param "${paramKey}" value ${n} is not a whole number - omitted`);
      return { ok: false };
    }
    if (spec.min !== undefined && (spec.exclusiveMin ? n <= spec.min : n < spec.min)) {
      warnings.push(`line ${line}: param "${paramKey}" value ${n} is out of range (expected ${spec.exclusiveMin ? '>' : '>='} ${spec.min}) - omitted`);
      return { ok: false };
    }
    if (spec.max !== undefined && n > spec.max) {
      warnings.push(`line ${line}: param "${paramKey}" value ${n} is out of range (expected <= ${spec.max}) - omitted`);
      return { ok: false };
    }
    return { ok: true, value: n };
  }
  if (spec.type === 'boolean') {
    const low = trimmed.toLowerCase();
    if (low === '') return { ok: false }; // empty -> omit (applier default)
    if (BOOL_TRUE.has(low)) return { ok: true, value: true };
    // explicit false-ish values are real patch values, not omissions
    if (BOOL_FALSE.has(low)) return { ok: true, value: false };
    warnings.push(`line ${line}: param "${paramKey}" value "${raw.slice(0, 40)}" is not a boolean - omitted`);
    return { ok: false };
  }
  // string
  if (spec.enum) {
    if (trimmed === '') return { ok: false };
    if (!spec.enum.includes(trimmed)) {
      warnings.push(`line ${line}: param "${paramKey}" value "${trimmed.slice(0, 40)}" is not one of: ${spec.enum.join('|')} - omitted`);
      return { ok: false };
    }
    return { ok: true, value: trimmed };
  }
  if (spec.pattern) {
    if (trimmed === '') return { ok: false };
    if (!spec.pattern.test(trimmed)) {
      warnings.push(`line ${line}: param "${paramKey}" value "${trimmed.slice(0, 40)}" has an invalid format - omitted`);
      return { ok: false };
    }
    return { ok: true, value: trimmed };
  }
  // plain string: keep as-is (empty included - e.g. title can be cleared)
  return { ok: true, value: raw };
}

/**
 * buildBatchSpec(source, csv, mapping) -> { variations, warnings }.
 * See the file header for the full contract + the missing-column refusal
 * policy. Never throws; refusal = { variations: [], warnings: [...] }.
 */
export function buildBatchSpec(source, csv, mapping) {
  const warnings = [];
  const refuse = (msg) => {
    warnings.push(msg);
    return { variations: [], warnings: capWarnings(warnings) };
  };

  // --- resolve the source (template | recipe) ---
  let kind;
  let template = null;
  let recipe = null;
  if (typeof source === 'string') {
    const t = templateById(source);
    if (!t) return refuse(`unknown template id "${source.slice(0, 40)}" (known: ${templateIds().join('|')})`);
    kind = 'template';
    template = t;
  } else {
    const detected = batchSourceKind(source);
    if (!detected) {
      return refuse('batch source must be a template id string, a template object (with build()), or a recipe object (format "novacut-recipe" / steps array)');
    }
    kind = detected.kind;
    if (kind === 'template') template = detected.template;
    else {
      recipe = detected.recipe;
      const v = validateRecipe(recipe);
      if (!v.valid) {
        return refuse(`recipe is not valid: ${v.errors.slice(0, 3).join('; ')}${v.errors.length > 3 ? ` (+${v.errors.length - 3} more)` : ''}`);
      }
    }
  }

  // --- resolve the csv ---
  let parsed;
  if (typeof csv === 'string') parsed = parseCsv(csv);
  else {
    parsed = normalizeParsedCsv(csv);
    if (!parsed) return refuse('csv must be raw CSV text or a parseCsv() result object');
  }
  for (const w of parsed.warnings) warnings.push(w);
  const { headers, rows } = parsed;
  if (!headers.length) {
    warnings.push('csv has no header row - no variations can be built');
    return { variations: [], warnings: capWarnings(warnings) };
  }

  // --- validate the mapping ---
  if (mapping === null || typeof mapping !== 'object' || Array.isArray(mapping)) {
    return refuse('mapping must be an object of {paramField: csvColumn}');
  }
  const knownFields = kind === 'template' ? BATCH_TEMPLATE_FIELDS : Object.keys(BATCH_RECIPE_PATCH_FIELDS);
  const entries = [];
  const missingColumns = [];
  for (const paramKey of Object.keys(mapping)) {
    const column = mapping[paramKey];
    if (typeof column !== 'string') {
      warnings.push(`mapping "${paramKey}": column name must be a string (got ${column === null ? 'null' : typeof column}) - entry skipped`);
      continue;
    }
    if (!knownFields.includes(paramKey)) {
      warnings.push(`mapping "${paramKey}" is not a known ${kind} field - entry dropped (known: ${knownFields.join('|')})`);
      continue;
    }
    if (!headers.includes(column)) {
      missingColumns.push(column);
      continue;
    }
    entries.push({ paramKey, column, index: headers.indexOf(column) });
  }
  if (missingColumns.length) {
    return refuse(`mapping references column(s) missing from the CSV: ${[...new Set(missingColumns)].join(', ')} - refusing the whole batch (fix the mapping or add the columns)`);
  }
  if (!entries.length) {
    warnings.push('mapping produced no valid entries - variations will carry empty params');
  }

  // --- build the variations ---
  const variations = [];
  for (const row of rows) {
    // fields: every header -> its cell (FIRST occurrence wins for duplicate
    // headers, matching the mapping lookup).
    const fields = {};
    for (let i = 0; i < headers.length; i++) {
      if (!(headers[i] in fields)) fields[headers[i]] = row.cells[i] !== undefined ? row.cells[i] : '';
    }
    // params: mapped + coerced per the source kind.
    const params = {};
    for (const { paramKey, index } of entries) {
      const raw = row.cells[index] !== undefined ? row.cells[index] : '';
      if (kind === 'template') {
        // Template appliers are junk-tolerant (build() coerces + warns):
        // keep the raw string, omit empty cells so the applier defaults win.
        if (String(raw).trim() === '') continue;
        params[paramKey] = raw;
        continue;
      }
      const res = coercePatchValue(BATCH_RECIPE_PATCH_FIELDS[paramKey], raw, paramKey, row.line, warnings);
      if (res.ok) params[paramKey] = res.value;
    }
    variations.push({ rowIndex: variations.length, line: row.line, fields, params });
    if (variations.length >= BATCH_LIMITS.rows) {
      warnings.push(`more than ${BATCH_LIMITS.rows} variations - truncated at ${BATCH_LIMITS.rows}`);
      break;
    }
  }
  return { variations, warnings: capWarnings(warnings) };
}

// ---------------------------------------------------------------------------
// 4) previewVariations
// ---------------------------------------------------------------------------

/**
 * previewVariations(spec, n) -> the first n variations for the GUI preview.
 * Returns deep-ish copies (fields/params are fresh objects), so preview code
 * can never mutate the spec. Defensive: a malformed spec or a non-positive /
 * non-numeric n yields [].
 */
export function previewVariations(spec, n) {
  const vs = (spec !== null && typeof spec === 'object' && Array.isArray(spec.variations)) ? spec.variations : [];
  const count = Number(n);
  if (!Number.isFinite(count) || count < 1) return [];
  const take = Math.min(Math.floor(count), vs.length);
  const out = [];
  for (let i = 0; i < take; i++) {
    const v = vs[i];
    if (v === null || typeof v !== 'object') continue;
    out.push({
      rowIndex: v.rowIndex,
      line: v.line,
      fields: (v.fields !== null && typeof v.fields === 'object') ? { ...v.fields } : {},
      params: (v.params !== null && typeof v.params === 'object') ? { ...v.params } : {}
    });
  }
  return out;
}

// ---------------------------------------------------------------------------
// 5) variationQueueSpec (additive S8 glue helper for S55-B)
// ---------------------------------------------------------------------------

function sanitizeName(v) {
  let s = String(v).replace(/[^A-Za-z0-9 _.-]+/g, '_');
  s = s.replace(/[\s_]+/g, '_').replace(/^_+|_+$/g, '').slice(0, BATCH_LIMITS.nameSuffixChars);
  return s.replace(/_+$/g, '') || 'item';
}

/**
 * variationQueueSpec(variation, opts) -> { label, path, settings } | null.
 * Mirrors the S8 queue job shape consumed by exporter.js enqueueExports.
 * opts: { baseName = 'batch', nameField = null, format = 'mp4', dir = '',
 * settings = {} }. The suffix comes from fields[nameField] when given and
 * non-empty, else "row<N>" (N = rowIndex + 1); the label is capped at
 * BATCH_LIMITS.labelChars like shortJobToQueueSpec. settings is shallow-
 * copied (the GUI supplies width/height/fps/quality at queue time - the
 * engine never invents encode settings). Returns null for a malformed
 * variation (the caller skips that job).
 */
export function variationQueueSpec(variation, opts = {}) {
  if (variation === null || typeof variation !== 'object' || !Number.isInteger(variation.rowIndex) || variation.rowIndex < 0) return null;
  if (variation.fields === null || typeof variation.fields !== 'object') return null;
  const o = (opts !== null && typeof opts === 'object') ? opts : {};
  const baseName = (typeof o.baseName === 'string' && o.baseName.trim()) ? o.baseName.trim() : 'batch';
  const format = (typeof o.format === 'string' && o.format.trim()) ? o.format.trim().toLowerCase() : 'mp4';
  let suffix = `row${variation.rowIndex + 1}`;
  if (typeof o.nameField === 'string' && o.nameField.trim()) {
    const v = variation.fields[o.nameField.trim()];
    if (typeof v === 'string' && v.trim()) suffix = sanitizeName(v);
  }
  const label = `${baseName} - ${suffix}`.slice(0, BATCH_LIMITS.labelChars);
  const file = `${sanitizeName(baseName)}-${suffix}.${format}`;
  const dir = (typeof o.dir === 'string' && o.dir.trim()) ? o.dir.trim().replace(/[\\/]+$/, '') : '';
  const path = dir ? `${dir}/${file}` : file;
  const settings = (o.settings !== null && typeof o.settings === 'object') ? { ...o.settings } : {};
  return { label, path, settings };
}