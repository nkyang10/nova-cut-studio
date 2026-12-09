// tests/batch.test.mjs - Sprint 55A batch-from-data engine: CSV parsing
// (quotes/junk/empty), column mapping (valid/missing/extra), variation
// generation + field mapping, preview accuracy, determinism, frozen-input
// purity, junk-row skip, applier composition (template build + recipe
// validateRecipe), and the S8 queue-spec glue helper.
// Hermetic: no DOM, no ffmpeg, no file side effects. UNREGISTERED until the
// lead wires it after the wave (run: node --test tests/batch.test.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import nodePath from 'node:path';
import { ROOT, core } from './helpers.mjs';

const batch = await core('batch');
const templates = await core('templates');
const recipes = await core('recipes');

// Deep-freeze helper for the frozen-input purity tests.
function deepFreeze(o) {
  if (o !== null && typeof o === 'object') {
    Object.freeze(o);
    for (const k of Object.keys(o)) deepFreeze(o[k]);
  }
  return o;
}

// ---------------------------------------------------------------------------
// parseCsv: basics + quoted fields
// ---------------------------------------------------------------------------

test('parseCsv: headers, rows, quotes, escaped quotes and embedded newlines', () => {
  const csv = 'name,role,note\nAlice,admin,"hi, you"\nBob,"the ""boss""","line1\nline2"\n';
  const { headers, rows, warnings } = batch.parseCsv(csv);
  assert.deepEqual(headers, ['name', 'role', 'note']);
  assert.equal(rows.length, 2);
  assert.deepEqual(rows[0].cells, ['Alice', 'admin', 'hi, you']);
  assert.deepEqual(rows[1].cells, ['Bob', 'the "boss"', 'line1\nline2']);
  assert.deepEqual(warnings, []);
  assert.equal(rows[0].line, 2, 'row carries its 1-based physical start line');
  assert.equal(rows[1].line, 3, 'quoted newlines do not shift the row start line');
});

test('parseCsv: BOM + CRLF + CR normalization', () => {
  const a = batch.parseCsv('\uFEFFa,b\r\n1,2\r\n3,4\r\n');
  assert.deepEqual(a.headers, ['a', 'b']);
  assert.deepEqual(a.rows.map(r => r.cells), [['1', '2'], ['3', '4']]);
  const b = batch.parseCsv('a,b\r1,2\r');
  assert.deepEqual(b.headers, ['a', 'b']);
  assert.deepEqual(b.rows.map(r => r.cells), [['1', '2']]);
  assert.deepEqual(b.warnings, []);
});

test('parseCsv: header cells are trimmed, empty headers auto-named, duplicates warned', () => {
  const { headers, rows, warnings } = batch.parseCsv(' a , , a \n1,2,3\n');
  assert.deepEqual(headers, ['a', 'column_2', 'a']);
  assert.deepEqual(rows[0].cells, ['1', '2', '3']);
  assert.ok(warnings.some(w => w.includes('column_2')), 'auto-name warning');
  assert.ok(warnings.some(w => w.includes('duplicate header "a"')), 'duplicate warning');
});

test('parseCsv: cells are NOT trimmed (the appliers decide)', () => {
  const { rows } = batch.parseCsv('a,b\n  spaced  ,value\n');
  assert.deepEqual(rows[0].cells, ['  spaced  ', 'value']);
});

// ---------------------------------------------------------------------------
// parseCsv: junk tolerance (never fatal)
// ---------------------------------------------------------------------------

test('parseCsv: empty / non-string input', () => {
  const empty = batch.parseCsv('');
  assert.deepEqual(empty.headers, []);
  assert.deepEqual(empty.rows, []);
  assert.deepEqual(empty.warnings, []);
  for (const junk of [null, undefined, 42, {}, []]) {
    const r = batch.parseCsv(junk);
    assert.deepEqual(r.headers, []);
    assert.deepEqual(r.rows, []);
    assert.ok(r.warnings.length >= 1, 'non-string warns');
    assert.ok(r.warnings[0].includes('not a string'));
  }
});

test('parseCsv: empty rows and ragged rows are skipped with line-numbered warnings', () => {
  const csv = [
    'a,b',        // line 1: header
    '1,2',        // line 2: good
    '',           // line 3: empty
    '3',          // line 4: ragged (1 cell, 2 headers)
    '4,5,6',      // line 5: ragged (3 cells)
    '  ,  '       // line 6: whitespace-only cells are NOT empty strings - kept
  ].join('\n') + '\n';
  const { rows, warnings } = batch.parseCsv(csv);
  assert.equal(rows.length, 2, 'empty/ragged rows skipped; the whitespace row survives');
  assert.deepEqual(rows[0].cells, ['1', '2']);
  assert.deepEqual(rows[1].cells, ['  ', '  ']);
  assert.ok(warnings.some(w => w.includes('line 3') && w.includes('empty row')));
  assert.ok(warnings.some(w => w.includes('line 4') && w.includes('row skipped')));
  assert.ok(warnings.some(w => w.includes('line 5') && w.includes('row skipped')));
});

test('parseCsv: empty rows before the header are skipped with a warning', () => {
  const { headers, rows, warnings } = batch.parseCsv('\n\na,b\n1,2\n');
  assert.deepEqual(headers, ['a', 'b']);
  assert.equal(rows.length, 1);
  assert.ok(warnings.some(w => w.includes('before header')));
});

test('parseCsv: header-only file yields zero rows without warnings', () => {
  const { headers, rows, warnings } = batch.parseCsv('a,b\n');
  assert.deepEqual(headers, ['a', 'b']);
  assert.deepEqual(rows, []);
  assert.deepEqual(warnings, []);
});

test('parseCsv: unterminated quote at EOF closes leniently with a warning', () => {
  const { rows, warnings } = batch.parseCsv('a,b\n1,"unclosed\n');
  assert.ok(warnings.some(w => w.includes('unterminated quoted field')));
  assert.equal(rows.length, 1);
  assert.deepEqual(rows[0].cells, ['1', 'unclosed\n']);
});

test('parseCsv: a quote mid-field is a literal character (junk-tolerant)', () => {
  const { rows, warnings } = batch.parseCsv('a\nva"l\n');
  assert.deepEqual(rows[0].cells, ['va"l']);
  assert.deepEqual(warnings, []);
});

test('parseCsv: row cap truncates with a warning', () => {
  const lines = ['a,b'];
  for (let i = 0; i < batch.BATCH_LIMITS.rows + 2; i++) lines.push(`${i},${i}`);
  const { rows, warnings } = batch.parseCsv(lines.join('\n') + '\n');
  assert.equal(rows.length, batch.BATCH_LIMITS.rows);
  assert.ok(warnings.some(w => w.includes('truncated')));
});

test('parseCsv: warning cap summarizes the overflow deterministically', () => {
  const lines = ['a,b'];
  for (let i = 0; i < 130; i++) lines.push('ragged');
  const { warnings } = batch.parseCsv(lines.join('\n') + '\n');
  assert.equal(warnings.length, batch.BATCH_LIMITS.warnings);
  assert.ok(warnings[warnings.length - 1].includes('suppressed'));
});

// ---------------------------------------------------------------------------
// batchSourceKind
// ---------------------------------------------------------------------------

test('batchSourceKind: template id, template object, recipe object, junk', () => {
  assert.equal(batch.batchSourceKind('intro').kind, 'template');
  assert.equal(batch.batchSourceKind('nope'), null);
  const custom = { id: 'x', build: () => ({ clips: [], total: 0, warnings: [] }) };
  assert.equal(batch.batchSourceKind(custom).kind, 'template');
  const recipe = { format: 'novacut-recipe', version: 1, name: 'r', steps: [] };
  assert.equal(batch.batchSourceKind(recipe).kind, 'recipe');
  assert.equal(batch.batchSourceKind({ steps: [] }).kind, 'recipe');
  for (const junk of [null, 42, 'nope', {}, { foo: 1 }]) {
    assert.equal(batch.batchSourceKind(junk), null, `junk source ${JSON.stringify(junk)}`);
  }
});

// ---------------------------------------------------------------------------
// buildBatchSpec: template kind
// ---------------------------------------------------------------------------

const INTRO_CSV = 'title,subtitle,duration\nHello,world,3\nSecond,,2.5\n';

test('buildBatchSpec (template id): variation count, fields, params, lines', () => {
  const spec = batch.buildBatchSpec('intro', INTRO_CSV, { text: 'title', subtitle: 'subtitle', duration: 'duration' });
  assert.deepEqual(spec.warnings, []);
  assert.equal(spec.variations.length, 2);
  const v0 = spec.variations[0];
  assert.equal(v0.rowIndex, 0);
  assert.equal(v0.line, 2);
  assert.deepEqual(v0.fields, { title: 'Hello', subtitle: 'world', duration: '3' });
  assert.deepEqual(v0.params, { text: 'Hello', subtitle: 'world', duration: '3' });
  const v1 = spec.variations[1];
  assert.equal(v1.rowIndex, 1);
  assert.equal(v1.line, 3);
  // empty cell -> param omitted so the applier default kicks in
  assert.deepEqual(v1.params, { text: 'Second', duration: '2.5' });
  assert.deepEqual(v1.fields, { title: 'Second', subtitle: '', duration: '2.5' });
});

test('buildBatchSpec (template): catalog object and custom build object both work', () => {
  const map = { text: 'title' };
  const viaCatalog = batch.buildBatchSpec(templates.templateById('intro'), INTRO_CSV, map);
  const viaCustom = batch.buildBatchSpec({ id: 'custom', build: () => ({ clips: [], total: 0, warnings: [] }) }, INTRO_CSV, map);
  assert.equal(viaCatalog.variations.length, 2);
  assert.deepEqual(viaCatalog.variations[0].params, { text: 'Hello' });
  assert.equal(viaCustom.variations.length, 2);
});

test('buildBatchSpec: unknown template id / unsupported source refuse', () => {
  const a = batch.buildBatchSpec('nope', INTRO_CSV, { text: 'title' });
  assert.deepEqual(a.variations, []);
  assert.ok(a.warnings[0].includes('unknown template id'));
  for (const junk of [null, 42, {}, { foo: 1 }]) {
    const r = batch.buildBatchSpec(junk, INTRO_CSV, { text: 'title' });
    assert.deepEqual(r.variations, []);
    assert.ok(r.warnings[0].includes('must be a template id'), `junk source ${JSON.stringify(junk)}`);
  }
});

// ---------------------------------------------------------------------------
// buildBatchSpec: mapping policies
// ---------------------------------------------------------------------------

test('buildBatchSpec: a missing mapped column REFUSES the whole spec (documented policy)', () => {
  const spec = batch.buildBatchSpec('intro', INTRO_CSV, { text: 'title', subtitle: 'missing_col' });
  assert.deepEqual(spec.variations, [], 'refusal = empty variations');
  assert.ok(spec.warnings.some(w => w.includes('missing from the CSV') && w.includes('missing_col')));
});

test('buildBatchSpec: unknown param key is dropped with a warning; rows still build', () => {
  const spec = batch.buildBatchSpec('intro', INTRO_CSV, { text: 'title', bogus: 'subtitle' });
  assert.equal(spec.variations.length, 2);
  assert.deepEqual(spec.variations[0].params, { text: 'Hello' });
  assert.ok(spec.warnings.some(w => w.includes('"bogus"') && w.includes('not a known template field')));
});

test('buildBatchSpec: extra CSV columns are silently ignored', () => {
  const csv = 'title,subtitle,notes\nHello,world,ignore me\n';
  const spec = batch.buildBatchSpec('intro', csv, { text: 'title', subtitle: 'subtitle' });
  assert.deepEqual(spec.warnings, []);
  assert.equal(spec.variations.length, 1);
  assert.deepEqual(spec.variations[0].fields, { title: 'Hello', subtitle: 'world', notes: 'ignore me' });
  assert.deepEqual(spec.variations[0].params, { text: 'Hello', subtitle: 'world' });
});

test('buildBatchSpec: one column can feed several params; non-string column names are skipped', () => {
  const csv = 'name\nAda\n';
  const spec = batch.buildBatchSpec('intro', csv, { text: 'name', subtitle: 'name', broken: 42 });
  assert.deepEqual(spec.variations[0].params, { text: 'Ada', subtitle: 'Ada' });
  assert.ok(spec.warnings.some(w => w.includes('"broken"') && w.includes('must be a string')));
});

test('buildBatchSpec: mapping shape refusals', () => {
  for (const bad of [null, 42, 'text', ['text']]) {
    const r = batch.buildBatchSpec('intro', INTRO_CSV, bad);
    assert.deepEqual(r.variations, []);
    assert.ok(r.warnings[0].includes('mapping must be an object'), `mapping ${JSON.stringify(bad)}`);
  }
});

test('buildBatchSpec: csv without a header row yields no variations', () => {
  const r = batch.buildBatchSpec('intro', '', { text: 'title' });
  assert.deepEqual(r.variations, []);
  assert.ok(r.warnings.some(w => w.includes('no header row')));
});

test('buildBatchSpec: pre-parsed csv input matches the raw-text path', () => {
  const parsed = batch.parseCsv(INTRO_CSV);
  const map = { text: 'title', subtitle: 'subtitle' };
  const viaText = batch.buildBatchSpec('intro', INTRO_CSV, map);
  const viaObj = batch.buildBatchSpec('intro', parsed, map);
  assert.deepEqual(viaObj.variations, viaText.variations);
  // defensive normalization: a junk "parsed" object refuses
  const junk = batch.buildBatchSpec('intro', { headers: 'nope' }, map);
  assert.deepEqual(junk.variations, []);
  assert.ok(junk.warnings[0].includes('parseCsv() result'));
});

// ---------------------------------------------------------------------------
// buildBatchSpec: recipe kind (props-patch coercion)
// ---------------------------------------------------------------------------

const STYLE_RECIPE = {
  format: 'novacut-recipe',
  version: 1,
  name: 'Batch style pack',
  steps: [{ op: 'props', args: { scope: 'all', fit: 'blur' } }]
};

test('buildBatchSpec (recipe): params are coerced props-patch values', () => {
  const csv = 'speed,muted,fit,title\n1.5,yes,cover,Hi\n2,no,cover,\n';
  const spec = batch.buildBatchSpec(STYLE_RECIPE, csv, { speed: 'speed', muted: 'muted', fit: 'fit', title: 'title' });
  assert.deepEqual(spec.warnings, []);
  assert.equal(spec.variations.length, 2);
  assert.deepEqual(spec.variations[0].params, { speed: 1.5, muted: true, fit: 'cover', title: 'Hi' });
  // plain strings keep even the empty value (title can be cleared deliberately)
  assert.deepEqual(spec.variations[1].params, { speed: 2, muted: false, fit: 'cover', title: '' });
});

test('buildBatchSpec (recipe): invalid recipe refuses', () => {
  const bad = { format: 'novacut-recipe', version: 1, name: 'x', steps: [{ op: 'nope', args: {} }] };
  const r = batch.buildBatchSpec(bad, 'a\n1\n', { fit: 'a' });
  assert.deepEqual(r.variations, []);
  assert.ok(r.warnings[0].includes('recipe is not valid'));
});

test('buildBatchSpec (recipe): bad values are dropped per row with line-numbered warnings', () => {
  const csv = 'speed,muted,fit,title-size,chroma-color\nabc,maybe,nope,2.5,red\n1,true,blur,48,#ff00aa\n';
  const spec = batch.buildBatchSpec(STYLE_RECIPE, csv, {
    speed: 'speed', muted: 'muted', fit: 'fit', 'title-size': 'title-size', 'chroma-color': 'chroma-color'
  });
  assert.equal(spec.variations.length, 2);
  assert.deepEqual(spec.variations[0].params, {}, 'every value on row 1 failed');
  assert.deepEqual(spec.variations[1].params, { speed: 1, muted: true, fit: 'blur', 'title-size': 48, 'chroma-color': '#ff00aa' });
  const w = spec.warnings.join('\n');
  assert.ok(w.includes('line 2') && w.includes('not a number'));
  assert.ok(w.includes('line 2') && w.includes('not a boolean'));
  assert.ok(w.includes('line 2') && w.includes('not one of:'));
  assert.ok(w.includes('line 2') && w.includes('not a whole number'));
  assert.ok(w.includes('line 2') && w.includes('invalid format'));
});

test('buildBatchSpec (recipe): numeric ranges + exclusive min are enforced', () => {
  const csv = 'speed,volume\n-1,5\n2,0.5\n';
  const spec = batch.buildBatchSpec(STYLE_RECIPE, csv, { speed: 'speed', volume: 'volume' });
  assert.deepEqual(spec.variations[0].params, { volume: 5 }, 'speed -1 dropped (exclusiveMin 0)');
  assert.deepEqual(spec.variations[1].params, { speed: 2, volume: 0.5 });
  assert.ok(spec.warnings.some(w => w.includes('out of range')));
});

test('buildBatchSpec (recipe): coerced params pass recipes.js validation unchanged', () => {
  // The recipe applier contract: validateRecipe must accept a props step
  // built from a variation's params (scope 'all' = BatchEdits fan-out).
  const csv = 'speed,muted\n1.5,yes\n';
  const spec = batch.buildBatchSpec(STYLE_RECIPE, csv, { speed: 'speed', muted: 'muted' });
  const step = { op: 'props', args: { scope: 'all', ...spec.variations[0].params } };
  const v = recipes.validateRecipe({ ...STYLE_RECIPE, steps: [step] });
  assert.equal(v.valid, true, v.errors.join('; '));
});

// ---------------------------------------------------------------------------
// junk-row skip end-to-end (rowIndex continuity + line traceability)
// ---------------------------------------------------------------------------

test('buildBatchSpec: junk rows are skipped; rowIndex stays contiguous, line traces the file', () => {
  const csv = 'a,b\n1,2\n\n3\n4,5\n';
  // line 1 header, line 2 good, line 3 empty, line 4 ragged, line 5 good
  const spec = batch.buildBatchSpec('intro', csv, { text: 'a', subtitle: 'b' });
  assert.equal(spec.variations.length, 2);
  assert.deepEqual(spec.variations.map(v => v.rowIndex), [0, 1]);
  assert.deepEqual(spec.variations.map(v => v.line), [2, 5]);
  assert.deepEqual(spec.variations.map(v => v.params), [{ text: '1', subtitle: '2' }, { text: '4', subtitle: '5' }]);
  assert.ok(spec.warnings.some(w => w.includes('empty row')));
  assert.ok(spec.warnings.some(w => w.includes('row skipped')));
});

// ---------------------------------------------------------------------------
// previewVariations
// ---------------------------------------------------------------------------

test('previewVariations: first N, bounds, and defensive defaults', () => {
  const spec = batch.buildBatchSpec('intro', INTRO_CSV, { text: 'title' });
  assert.equal(batch.previewVariations(spec, 1).length, 1);
  assert.equal(batch.previewVariations(spec, 2).length, 2);
  assert.equal(batch.previewVariations(spec, 99).length, 2, 'n beyond the list clamps');
  assert.deepEqual(batch.previewVariations(spec, 0), []);
  assert.deepEqual(batch.previewVariations(spec, -3), []);
  assert.deepEqual(batch.previewVariations(spec, 'abc'), []);
  assert.deepEqual(batch.previewVariations(spec, undefined), []);
  assert.deepEqual(batch.previewVariations(null, 2), []);
  assert.deepEqual(batch.previewVariations({ variations: 'nope' }, 2), []);
});

test('previewVariations: preview copies never alias the spec', () => {
  const spec = batch.buildBatchSpec('intro', INTRO_CSV, { text: 'title', subtitle: 'subtitle' });
  const preview = batch.previewVariations(spec, 2);
  assert.notEqual(preview[0], spec.variations[0], 'objects are copies, not the same reference');
  preview[0].fields.title = 'MUTATED';
  preview[0].params.text = 'MUTATED';
  assert.equal(spec.variations[0].fields.title, 'Hello');
  assert.equal(spec.variations[0].params.text, 'Hello');
  // preview accuracy: the first N match the spec order and content
  assert.deepEqual(preview.map(p => p.rowIndex), spec.variations.map(v => v.rowIndex));
  assert.deepEqual(preview[1].fields, spec.variations[1].fields);
});

// ---------------------------------------------------------------------------
// determinism + frozen-input purity
// ---------------------------------------------------------------------------

test('buildBatchSpec + previewVariations are deterministic (same input -> deep-equal output)', () => {
  const csv = 'title,subtitle\nA,x\nB,y\nA,x\n';
  const map = { text: 'title', subtitle: 'subtitle' };
  const a = batch.buildBatchSpec('intro', csv, map);
  const b = batch.buildBatchSpec('intro', csv, map);
  assert.deepEqual(a, b);
  assert.deepEqual(batch.previewVariations(a, 2), batch.previewVariations(b, 2));
  // duplicate rows still produce distinct variations (rowIndex/line differ)
  assert.deepEqual(a.variations.map(v => v.rowIndex), [0, 1, 2]);
  assert.notEqual(a.variations[0].line, a.variations[2].line);
});

test('frozen inputs are never mutated and never throw', () => {
  const map = deepFreeze({ text: 'title', subtitle: 'subtitle' });
  const parsed = deepFreeze(batch.parseCsv(INTRO_CSV));
  const mapSnapshot = structuredClone(map);
  const parsedSnapshot = structuredClone(parsed);
  const custom = deepFreeze({ id: 'custom', build: (o) => ({ clips: [{ text: o.text }], total: 0, warnings: [] }) });
  const spec = batch.buildBatchSpec(custom, parsed, map);
  assert.equal(spec.variations.length, 2);
  assert.deepEqual(map, mapSnapshot, 'mapping untouched');
  assert.deepEqual(parsed, parsedSnapshot, 'parsed csv untouched');
  // the frozen custom template's build() received params without complaint
  const plan = custom.build(spec.variations[0].params);
  assert.deepEqual(plan.clips, [{ text: 'Hello' }]);
});

// ---------------------------------------------------------------------------
// composition with the EXISTING appliers (deliverable 4)
// ---------------------------------------------------------------------------

test('template composition: variation.params feed templates.js build() unchanged', () => {
  const csv = 'name,role,duration\nAda,analyst,4\n';
  const spec = batch.buildBatchSpec('lowerthird', csv, { text: 'name', subtitle: 'role', duration: 'duration' });
  const v = spec.variations[0];
  const t = templates.templateById('lowerthird');
  const plan = t.build(v.params); // the SAME applier as a one-off build
  assert.equal(plan.clips.length, 2, 'two-phase lower third');
  assert.equal(plan.clips[0].titlePatch.text, 'Ada');
  assert.equal(plan.clips[1].titlePatch.text, 'Ada · analyst');
  assert.deepEqual(plan.warnings, [], 'clean CSV -> no applier warnings');

  const introSpec = batch.buildBatchSpec('intro', INTRO_CSV, { text: 'title', subtitle: 'subtitle', duration: 'duration' });
  const introPlan = templates.templateById('intro').build(introSpec.variations[0].params);
  assert.equal(introPlan.clips[0].cardOpts.title, 'Hello');
  assert.equal(introPlan.clips[0].cardOpts.subtitle, 'world');
  assert.equal(introPlan.clips[0].duration, 3);
});

// ---------------------------------------------------------------------------
// variationQueueSpec (S8 glue helper)
// ---------------------------------------------------------------------------

test('variationQueueSpec: label/path/settings shape, nameField, sanitization', () => {
  const v = { rowIndex: 0, line: 2, fields: { title: 'My Video! v2' }, params: {} };
  const spec = batch.variationQueueSpec(v, { baseName: 'Launch', nameField: 'title', format: 'MP4' });
  assert.equal(typeof spec.label, 'string');
  assert.ok(spec.label.startsWith('Launch - '), 'label prefix');
  assert.ok(spec.label.length <= batch.BATCH_LIMITS.labelChars);
  assert.equal(spec.path, 'Launch-My_Video_v2.mp4', 'safe filename, lowercase format');
  assert.deepEqual(spec.settings, {});

  const fallback = batch.variationQueueSpec({ rowIndex: 4, fields: {} }, {});
  assert.equal(fallback.label, 'batch - row5');
  assert.equal(fallback.path, 'batch-row5.mp4');

  const dir = batch.variationQueueSpec(v, { dir: 'C:\\exports\\', settings: { width: 1080, height: 1920 } });
  assert.equal(dir.path, 'C:\\exports/batch-row1.mp4', 'trailing separator trimmed, / join');
  assert.deepEqual(dir.settings, { width: 1080, height: 1920 });
  assert.notEqual(dir.settings, v, 'settings is a copy');
});

test('variationQueueSpec: long labels cap at 120 chars; malformed variations return null', () => {
  const long = batch.variationQueueSpec({ rowIndex: 0, fields: {} }, { baseName: 'x'.repeat(200) });
  assert.equal(long.label.length, batch.BATCH_LIMITS.labelChars);
  for (const bad of [null, 42, {}, { rowIndex: -1, fields: {} }, { rowIndex: 0.5, fields: {} }, { rowIndex: 0, fields: null }]) {
    assert.equal(batch.variationQueueSpec(bad, {}), null, `malformed ${JSON.stringify(bad)}`);
  }
});

// ---------------------------------------------------------------------------
// module purity
// ---------------------------------------------------------------------------

test('batch.js is pure ESM: no node: imports, no DOM references', () => {
  const src = fs.readFileSync(nodePath.join(ROOT, 'renderer', 'js', 'batch.js'), 'utf8');
  assert.ok(!/from\s+['"]node:/.test(src), 'no node: imports');
  assert.ok(!/\brequire\s*\(/.test(src), 'no require');
  assert.ok(!/\b(document|window|localStorage)\b/.test(src), 'no DOM references');
  // the only imports are the read-only pure engines
  const imports = [...src.matchAll(/import\s+[^;]+from\s+['"]([^'"]+)['"]/g)].map(m => m[1]);
  assert.deepEqual(imports.sort(), ['./recipes.js', './templates.js', './util.js']);
});