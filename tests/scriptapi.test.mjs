// tests/scriptapi.test.mjs - Sprint 95-A (task-156): the declarative SCRIPT
// engine (renderer/js/scriptapi.js) - phase 12 extensibility (ROADMAP-S93-100
// §Sprint 95; N55 scripting depth, N56 template+data batch).
//
// NODE.TEST TRAP AVOIDED: every test below is test(name, fn) - never the
// multi-arg form that passes vacuously. UNREGISTERED suite: the lead registers
// it after the wave; run via `node --test tests/scriptapi.test.mjs`.
//
// Coverage: mirror source-regex pins vs macro.js (op names + keyError param
// lists), normalization fixed points + junk tolerance, the per-op typing
// matrix (accept/reject with macro-compatible reasons), dataLoop caps
// (batch.js parity), unroll determinism + degradation, library round-trips +
// all-or-nothing refusals + duplicate-name policy, scriptFromRecording parity,
// merge policy, summary honesty, frozen outputs + input purity.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import nodePath from 'node:path';
import { ROOT, core } from './helpers.mjs';

const scriptapi = await core('scriptapi');
const {
  SCRIPT_VERSION, SCRIPT_NAME_MAX, SCRIPT_LIMITS, OP_NAMES, SCRIPT_OP_SPECS,
  SCRIPT_LIBRARY_FORMAT, SCRIPT_LIBRARY_VERSION, ROW_FIELD_MARKER,
  normalizeScript, validateScript, serializeScriptLibrary,
  deserializeScriptLibrary, unrollLoop, scriptFromRecording, mergeScripts,
  scriptSummary
} = scriptapi;

const macroSrc = fs.readFileSync(nodePath.join(ROOT, 'renderer', 'js', 'macro.js'), 'utf8');
const selfSrc = fs.readFileSync(nodePath.join(ROOT, 'renderer', 'js', 'scriptapi.js'), 'utf8');

// ------------------------------ fixtures -------------------------------------
const canonSteps = () => [
  { op: 'addTrack', params: { kind: 'video' } },
  { op: 'addClipToTrack', params: { trackId: 't1', mediaId: 'm1', start: 0 } }
];
const loopScript = (over = {}) => ({
  name: 'Row batch',
  version: 1,
  steps: [{ op: 'addTrack', params: { kind: 'video' } }],
  dataLoop: {
    source: [
      { vol: 1, title: 'A' },
      { vol: 0.5, title: 'B' },
      { vol: 0.25, title: 'C' }
    ],
    perRow: [
      { op: 'addClipToTrack', params: { trackId: 't1', mediaId: 'm1', start: 0 } },
      { op: 'setClipProp', params: { clipId: 'c1', key: 'volume', value: { [ROW_FIELD_MARKER]: 'vol' } } }
    ]
  },
  ...over
});
const isDeepFrozen = (v) => {
  if (v === null || typeof v !== 'object') return true;
  if (!Object.isFrozen(v)) return false;
  return Object.values(v).every(isDeepFrozen);
};

// ---------------------------------------------------------------------------
// 1. mirror pins (source-regex vs macro.js - the lanemodel/scalemodel stance)
// ---------------------------------------------------------------------------

test('mirror pin: OP_NAMES equals macro.js REG keys (source-regex)', () => {
  const s = macroSrc.indexOf('const REG = {');
  const e = macroSrc.indexOf('export const OP_NAMES');
  assert.ok(s >= 0 && e > s, 'macro.js REG block located');
  const regKeys = [...macroSrc.slice(s, e).matchAll(/^ {2}(\w+): \{$/gm)].map((m) => m[1]);
  assert.strictEqual(regKeys.length, 15);
  assert.deepStrictEqual([...OP_NAMES], regKeys, 'mirrored OP_NAMES must equal the registry keys');
  assert.ok(Object.isFrozen(OP_NAMES), 'OP_NAMES frozen');
});

test('mirror pin: every op required/optional params match macro.js keyError call sites', () => {
  for (const op of OP_NAMES) {
    const re = new RegExp(`keyError\\(p, '${op}', \\[([^\\]]*)\\](?:, \\[([^\\]]*)\\])?\\)`);
    const mm = re.exec(macroSrc);
    assert.ok(mm, `macro.js keyError call site for ${op}`);
    const parse = (txt) => (txt ? txt.split(',').map((x) => x.trim().replace(/^'|'$/g, '')).filter(Boolean) : []);
    const spec = SCRIPT_OP_SPECS[op];
    assert.deepStrictEqual([...spec.required], parse(mm[1]), `${op}: required params match macro`);
    assert.deepStrictEqual([...spec.optional], parse(mm[2]), `${op}: optional params match macro`);
  }
});

test('scriptapi.js is pure ESM: sole import is ./util.js, no node: imports, no DOM refs', () => {
  const imports = [...selfSrc.matchAll(/from\s+'([^']+)'/g)].map((m) => m[1]);
  assert.deepStrictEqual(imports, ['./util.js'], 'the ONLY import is the leaf enum module (batch.js precedent)');
  assert.ok(!/from\s+['"]node:/.test(selfSrc), 'no node: imports');
  assert.ok(!/\bdocument\b|\bwindow\b/.test(selfSrc), 'no DOM references');
});

test('safe subset: scriptapi.js carries no eval/Function-construction/dynamic-import/require', () => {
  assert.ok(!/\beval\s*\(/.test(selfSrc), 'no eval');
  assert.ok(!/new\s+Function/.test(selfSrc), 'no Function construction');
  assert.ok(!/\bimport\s*\(/.test(selfSrc), 'no dynamic import');
  assert.ok(!/\brequire\s*\(/.test(selfSrc), 'no require');
});

// ---------------------------------------------------------------------------
// 2. normalizeScript: fixed points + junk tolerance
// ---------------------------------------------------------------------------

test('normalizeScript: a canonical script normalizes to itself with zero warnings (fixed point)', () => {
  const first = normalizeScript(loopScript());
  assert.strictEqual(first.ok, true);
  assert.deepStrictEqual(first.warnings, []);
  const second = normalizeScript(first.script);
  assert.strictEqual(second.ok, true);
  assert.deepStrictEqual(second.warnings, [], 'a canonical script must not warn');
  assert.deepStrictEqual(second.script, first.script, 'normalization is a fixed point');
  assert.ok(isDeepFrozen(first.script), 'canonical script deep-frozen');
});

test('normalizeScript: name trimmed, over-length truncated with a warning; version stamped or refused', () => {
  const padded = normalizeScript({ name: '  Trimmed  ', steps: canonSteps() });
  assert.strictEqual(padded.ok, true);
  assert.strictEqual(padded.script.name, 'Trimmed');
  assert.deepStrictEqual(padded.warnings, [], 'version absent is stamped silently');
  assert.strictEqual(padded.script.version, SCRIPT_VERSION);
  const long = normalizeScript({ name: 'x'.repeat(130), steps: canonSteps() });
  assert.strictEqual(long.ok, true);
  assert.strictEqual(long.script.name.length, SCRIPT_NAME_MAX);
  assert.ok(long.warnings.some((w) => w.includes('name truncated from 130')), 'truncation warned');
  const bad = normalizeScript({ name: 'v2', version: 2, steps: canonSteps() });
  assert.strictEqual(bad.ok, false);
  assert.strictEqual(bad.script, null);
  assert.ok(bad.warnings.some((w) => w.includes('unsupported script version 2')), 'wrong version refused with reason');
});

test('normalizeScript: unknown top-level keys stripped with a warning (forward-compat stance)', () => {
  const n = normalizeScript({ name: 'Keys', steps: canonSteps(), meta: { x: 1 }, notes: 'hi' });
  assert.strictEqual(n.ok, true);
  assert.strictEqual(n.script.meta, undefined);
  assert.ok(n.warnings.some((w) => w.includes('unknown top-level key "meta" stripped')));
  assert.ok(n.warnings.some((w) => w.includes('unknown top-level key "notes" stripped')));
});

test('normalizeScript: structural junk refuses the whole script (ok:false, reasons in warnings)', () => {
  const cases = [
    ['nope', 'expected a script object'],
    [{ name: '  ', steps: [] }, 'name must be a non-empty string'],
    [{ name: 'x', steps: 'nope' }, 'steps must be an array'],
    [{ name: 'x', steps: canonSteps(), dataLoop: 5 }, 'dataLoop must be an object'],
    [{ name: 'x', dataLoop: { source: [], perRow: 'nope' } }, 'dataLoop.perRow must be an array'],
    [{ name: 'x', dataLoop: { source: 5, perRow: [{ op: 'deleteClip', params: { clipId: 'c' } }] } }, 'dataLoop.source must be an array']
  ];
  for (const [input, fragment] of cases) {
    const n = normalizeScript(input);
    assert.strictEqual(n.ok, false, `refused: ${fragment}`);
    assert.strictEqual(n.script, null);
    assert.ok(n.warnings.some((w) => w.includes(fragment)), `reason for ${fragment}: ${n.warnings.join(' | ')}`);
  }
});

test('normalizeScript: an empty script refuses (no steps AND no usable perRow)', () => {
  const n = normalizeScript({ name: 'Empty', steps: [] });
  assert.strictEqual(n.ok, false);
  assert.ok(n.warnings.some((w) => w.includes('nothing to run')));
  const loopEmpty = normalizeScript({ name: 'L', dataLoop: { source: [{ a: 1 }], perRow: [] } });
  assert.strictEqual(loopEmpty.ok, false, 'empty perRow + no steps refuses');
});

test('normalizeScript: junk steps drop with precise reasons, good steps survive', () => {
  const n = normalizeScript({
    name: 'Junk',
    steps: [
      { op: 'flyToMoon', params: {} },                                  // unknown op
      { op: 'addTrack', params: { kind: 'video' }, notes: 'x' },        // extra key
      { op: 'deleteClip', params: { clipId: 'c1' }, created: ['z'] },   // created refuses
      null,                                                              // not an object
      { op: 'addTrack' },                                                // params absent
      { op: 'addTrack', params: {} },                                    // required kind missing
      { op: 'addTrack', params: { kind: 'video' } }                      // good
    ]
  });
  assert.strictEqual(n.ok, true);
  assert.strictEqual(n.script.steps.length, 1);
  assert.strictEqual(n.script.steps[0].op, 'addTrack');
  assert.strictEqual(n.warnings.length, 6);
  assert.ok(n.warnings[0].includes('steps[0]: unknown op "flyToMoon" (known: addTrack'));
  assert.ok(n.warnings[1].includes('steps[1]: unknown step key "notes" (allowed: op, params)'));
  assert.ok(n.warnings[2].includes('steps[2]: step carries "created"'));
  assert.ok(n.warnings[3].includes('steps[3]: step must be an object'));
  assert.ok(n.warnings[4].includes('steps[4] (addTrack): params must be a plain object'));
  assert.ok(n.warnings[5].includes('steps[5] (addTrack): missing required param "kind"'));
  for (const w of n.warnings) assert.ok(w.endsWith('- dropped'), `warning shape: ${w}`);
});

test('normalizeScript: the step list caps at SCRIPT_LIMITS.steps with a truncation warning', () => {
  const steps = Array.from({ length: SCRIPT_LIMITS.steps + 1 }, () => ({ op: 'deleteClip', params: { clipId: 'c1' } }));
  const n = normalizeScript({ name: 'Cap', steps });
  assert.strictEqual(n.ok, true);
  assert.strictEqual(n.script.steps.length, SCRIPT_LIMITS.steps);
  assert.ok(n.warnings.some((w) => w.includes(`steps: ${SCRIPT_LIMITS.steps + 1} steps exceed the ${SCRIPT_LIMITS.steps}-step cap`)));
});

test('normalizeScript: code-shaped values are refused (functions top-level and nested)', () => {
  const survivor = { op: 'deleteClip', params: { clipId: 'survivor' } };
  const top = normalizeScript({
    name: 'Fn',
    steps: [survivor, { op: 'setClipProp', params: { clipId: 'c1', key: 'volume', value: () => 1 } }]
  });
  assert.strictEqual(top.ok, true);
  assert.strictEqual(top.script.steps.length, 1, 'function-valued param drops the step');
  assert.ok(top.warnings[0].includes('value for "volume" must be a finite number'));
  const nested = normalizeScript({
    name: 'Fn2',
    steps: [survivor, { op: 'setClipProp', params: { clipId: 'c1', key: 'keyframes', value: [() => 1] } }]
  });
  assert.strictEqual(nested.script.steps.length, 1);
  assert.ok(nested.warnings[0].includes('not JSON-plain data'));
  assert.ok(nested.warnings[0].includes('no code'));
});

// ---------------------------------------------------------------------------
// 3. per-op typing (the SCRIPT_OP_SPECS matrix, macro-compatible reasons)
// ---------------------------------------------------------------------------

test('typing: every op accepts its canonical params (15-op matrix, zero warnings)', () => {
  const canonical = [
    ['addTrack', { kind: 'video' }],
    ['removeTrack', { trackId: 't1' }],
    ['addClipToTrack', { trackId: 't1', mediaId: 'm1', start: 0 }],
    ['setClipProp', { clipId: 'c1', key: 'volume', value: 0.8 }],
    ['setClipDuration', { clipId: 'c1', duration: 3 }],
    ['setClipInPoint', { clipId: 'c1', inPoint: 1 }],
    ['setTransition', { clipId: 'c1', patch: { type: 'fade', duration: 0.5 } }],
    ['moveClip', { clipId: 'c1', newStart: 2, trackId: 't1' }],
    ['splitClip', { clipId: 'c1', t: 1.5 }],
    ['deleteClip', { clipId: 'c1' }],
    ['duplicateClip', { clipId: 'c1' }],
    ['clearTrack', { trackId: 't1' }],
    ['setTrackProp', { trackId: 't1', key: 'name', value: 'V1' }],
    ['setClipFit', { clipId: 'c1', fit: 'cover' }],
    ['replaceSegmentWithAudio', { clipId: 'c1', segStart: 0, segEnd: 5, mediaId: 'm2', opts: { overdubTrackName: 'VO' } }]
  ];
  assert.strictEqual(canonical.length, OP_NAMES.length, 'every registry op is covered');
  const n = normalizeScript({ name: 'Matrix', steps: canonical.map(([op, params]) => ({ op, params })) });
  assert.strictEqual(n.ok, true);
  assert.deepStrictEqual(n.warnings, [], 'canonical params of all 15 ops pass clean');
  assert.strictEqual(n.script.steps.length, 15);
});

test('typing: basic ops reject wrong-typed params with macro-compatible reasons', () => {
  const cases = [
    ['addTrack', { kind: 'photo' }, 'kind must be "video" or "audio" (got "photo")'],
    ['addTrack', { kind: 'video', lane: 2 }, 'unknown param "lane" (allowed: kind)'],
    ['removeTrack', { trackId: 5 }, 'trackId must be a non-empty string'],
    ['addClipToTrack', { trackId: '', mediaId: 'm1', start: 0 }, 'trackId must be a non-empty string'],
    ['addClipToTrack', { trackId: 't1', mediaId: 'm1', start: -1 }, 'start must be a finite number >= 0'],
    ['setClipDuration', { clipId: 'c1', duration: 0 }, 'duration must be a finite number > 0'],
    ['setClipInPoint', { clipId: 'c1', inPoint: -1 }, 'inPoint must be a finite number >= 0'],
    ['splitClip', { clipId: 'c1', t: -1 }, 't must be a finite number >= 0'],
    ['deleteClip', { clipId: 5 }, 'clipId must be a non-empty string'],
    ['duplicateClip', { clipId: null }, 'clipId must be a non-empty string'],
    ['clearTrack', { trackId: [] }, 'trackId must be a non-empty string'],
    ['setClipFit', { clipId: 'c1', fit: 'crop' }, 'fit "crop" is not a known fit mode'],
    ['moveClip', { clipId: 'c1', newStart: -1 }, 'newStart must be a finite number >= 0'],
    ['moveClip', { clipId: 'c1', newStart: 1, trackId: 5 }, 'trackId must be a non-empty string when present'],
    ['moveClip', { clipId: 'c1', newStart: 1, trackId: 't1' }, null], // optional trackId accepted
    ['moveClip', { clipId: 'c1', newStart: 1 }, null]                 // optional trackId absent accepted
  ];
  // a surviving step keeps the script valid when the tested step refuses
  for (const [op, params, expectErr] of cases) {
    const n = normalizeScript({
      name: 'T',
      steps: [{ op: 'deleteClip', params: { clipId: 'survivor' } }, { op, params }]
    });
    if (expectErr === null) {
      assert.strictEqual(n.ok, true, `${op} ${JSON.stringify(params)} accepted`);
      assert.deepStrictEqual(n.warnings, []);
      assert.strictEqual(n.script.steps.length, 2);
    } else {
      assert.strictEqual(n.ok, true, 'the script still normalizes (the step drops)');
      assert.strictEqual(n.script.steps.length, 1, `${op} ${JSON.stringify(params)} refused`);
      assert.ok(n.warnings[0].includes(expectErr), `${op}: "${n.warnings[0]}" must contain "${expectErr}"`);
    }
  }
});

test('typing: setClipProp byKey matrix (numeric ranges, two-stage reasons, transforms, bool/array/object)', () => {
  const cases = [
    [{ clipId: 'c1', key: 'speed', value: 2 }, null],
    [{ clipId: 'c1', key: 'speed', value: 'fast' }, 'value for "speed" must be a finite number'],
    [{ clipId: 'c1', key: 'speed', value: 0 }, 'value for "speed" must satisfy > 0'],
    [{ clipId: 'c1', key: 'start', value: -1 }, 'value for "start" must satisfy >= 0'],
    [{ clipId: 'c1', key: 'volume', value: 'loud' }, 'value for "volume" must be a finite number'],
    [{ clipId: 'c1', key: 'transform.x', value: 12 }, null],
    [{ clipId: 'c1', key: 'transform.rotation', value: 'spin' }, 'value for "transform.rotation" must be a finite number'],
    [{ clipId: 'c1', key: 'muted', value: true }, null],
    [{ clipId: 'c1', key: 'muted', value: 1 }, 'value for "muted" must be a boolean'],
    [{ clipId: 'c1', key: 'keyframes', value: [{ t: 0, v: 1 }] }, null],
    [{ clipId: 'c1', key: 'keyframes', value: 'kf' }, 'value for "keyframes" must be an array'],
    [{ clipId: 'c1', key: 'title', value: { on: true, text: 'hi' } }, null],
    [{ clipId: 'c1', key: 'title', value: 'hi' }, 'value for "title" must be a plain object'],
    [{ clipId: 'c1', key: 'zoom', value: 1 }, 'key "zoom" is not recordable (allowed: speed, start, duration, inPoint, volume, opacity, fadeIn, fadeOut, transform.x, transform.y, transform.scale, transform.rotation, muted, keyframes, title, chroma, color)'],
    [{ clipId: 'c1', key: 'volume' }, 'missing required param "value"'],
    [{ clipId: 'c1', key: 5, value: 1 }, 'key must be a string']
  ];
  for (const [params, expectErr] of cases) {
    const n = normalizeScript({
      name: 'T',
      steps: [{ op: 'deleteClip', params: { clipId: 'survivor' } }, { op: 'setClipProp', params }]
    });
    if (expectErr === null) {
      assert.strictEqual(n.script.steps.length, 2, `accepted: ${JSON.stringify(params)}`);
    } else {
      assert.strictEqual(n.script.steps.length, 1, `refused: ${JSON.stringify(params)}`);
      assert.ok(n.warnings[0].includes(expectErr), `"${n.warnings[0]}" must contain "${expectErr}"`);
    }
  }
});

test('typing: setTransition patch whitelist + transition enum + duration range', () => {
  const cases = [
    [{ clipId: 'c1', patch: { type: 'dissolve' } }, null],
    [{ clipId: 'c1', patch: { type: 'dissolve', duration: 0.4 } }, null],
    [{ clipId: 'c1', patch: 'fade' }, 'patch must be a plain object'],
    [{ clipId: 'c1', patch: { speed: 1 } }, 'unknown patch key "speed" (allowed: type, duration)'],
    [{ clipId: 'c1', patch: { type: 'nope' } }, 'patch.type "nope" is not a known transition'],
    [{ clipId: 'c1', patch: { duration: 0 } }, 'patch.duration must be a finite number > 0']
  ];
  for (const [params, expectErr] of cases) {
    const n = normalizeScript({
      name: 'T',
      steps: [{ op: 'deleteClip', params: { clipId: 'survivor' } }, { op: 'setTransition', params }]
    });
    if (expectErr === null) assert.strictEqual(n.script.steps.length, 2, JSON.stringify(params));
    else {
      assert.strictEqual(n.script.steps.length, 1, JSON.stringify(params));
      assert.ok(n.warnings[0].includes(expectErr), `"${n.warnings[0]}"`);
    }
  }
});

test('typing: setTrackProp byKey matrix (bools, name 1..120, height > 0, unknown key)', () => {
  const cases = [
    [{ trackId: 't1', key: 'muted', value: false }, null],
    [{ trackId: 't1', key: 'locked', value: 'yes' }, 'value for "locked" must be a boolean'],
    [{ trackId: 't1', key: 'visible', value: true }, null],
    [{ trackId: 't1', key: 'name', value: 'Track 1' }, null],
    [{ trackId: 't1', key: 'name', value: '' }, 'value for "name" must be a string of 1..120 chars'],
    [{ trackId: 't1', key: 'name', value: 'x'.repeat(121) }, 'value for "name" must be a string of 1..120 chars'],
    [{ trackId: 't1', key: 'height', value: 64 }, null],
    [{ trackId: 't1', key: 'height', value: 0 }, 'value for "height" must be a finite number > 0'],
    [{ trackId: 't1', key: 'color', value: 1 }, 'key "color" is not recordable (allowed: muted, locked, visible, name, height)']
  ];
  for (const [params, expectErr] of cases) {
    const n = normalizeScript({
      name: 'T',
      steps: [{ op: 'deleteClip', params: { clipId: 'survivor' } }, { op: 'setTrackProp', params }]
    });
    if (expectErr === null) assert.strictEqual(n.script.steps.length, 2, JSON.stringify(params));
    else {
      assert.strictEqual(n.script.steps.length, 1, JSON.stringify(params));
      assert.ok(n.warnings[0].includes(expectErr), `"${n.warnings[0]}"`);
    }
  }
});

test('typing: replaceSegmentWithAudio cross-param segEnd > segStart + opts whitelist', () => {
  const cases = [
    [{ clipId: 'c1', segStart: 0, segEnd: 5, mediaId: 'm2' }, null],
    [{ clipId: 'c1', segStart: 10, segEnd: 5, mediaId: 'm2' }, 'segEnd must be a finite number > segStart'],
    [{ clipId: 'c1', segStart: 10, segEnd: 10, mediaId: 'm2' }, 'segEnd must be a finite number > segStart'],
    [{ clipId: 'c1', segStart: -1, segEnd: 5, mediaId: 'm2' }, 'segStart must be a finite number >= 0'],
    [{ clipId: 'c1', segStart: 0, segEnd: 5, mediaId: 'm2', opts: { overdubTrackName: 'VO' } }, null],
    [{ clipId: 'c1', segStart: 0, segEnd: 5, mediaId: 'm2', opts: { gain: 2 } }, 'unknown opts key "gain" (allowed: overdubTrackName)'],
    [{ clipId: 'c1', segStart: 0, segEnd: 5, mediaId: 'm2', opts: { overdubTrackName: 5 } }, 'opts.overdubTrackName must be a string']
  ];
  for (const [params, expectErr] of cases) {
    const n = normalizeScript({
      name: 'T',
      steps: [{ op: 'deleteClip', params: { clipId: 'survivor' } }, { op: 'replaceSegmentWithAudio', params }]
    });
    if (expectErr === null) assert.strictEqual(n.script.steps.length, 2, JSON.stringify(params));
    else {
      assert.strictEqual(n.script.steps.length, 1, JSON.stringify(params));
      assert.ok(n.warnings[0].includes(expectErr), `"${n.warnings[0]}"`);
    }
  }
});

// ---------------------------------------------------------------------------
// 4. dataLoop normalization
// ---------------------------------------------------------------------------

test('dataLoop: source rows canonicalize; junk rows drop with line-numbered warnings', () => {
  const n = normalizeScript(loopScript({
    dataLoop: {
      source: [{ vol: 1 }, 'not-a-row', { vol: NaN }, null, { vol: 2 }],
      perRow: [{ op: 'deleteClip', params: { clipId: 'c1' } }]
    }
  }));
  assert.strictEqual(n.ok, true);
  assert.strictEqual(n.script.dataLoop.source.length, 2, 'good rows kept');
  assert.deepStrictEqual(n.script.dataLoop.source.map((r) => r.vol), [1, 2]);
  assert.strictEqual(n.warnings.length, 3);
  assert.ok(n.warnings[0].includes('dataLoop.source[1]: row must be an object'));
  assert.ok(n.warnings[1].includes('dataLoop.source[2]'), 'NaN row refused with path');
  assert.ok(n.warnings[2].includes('dataLoop.source[3]: row must be an object'));
});

test('dataLoop: the row cap matches batch.js BATCH_LIMITS.rows with a truncation warning', () => {
  const rows = Array.from({ length: SCRIPT_LIMITS.rows + 1 }, (_, i) => ({ i }));
  const n = normalizeScript({
    name: 'Rows', dataLoop: { source: rows, perRow: [{ op: 'deleteClip', params: { clipId: 'c' } }] }
  });
  assert.strictEqual(n.ok, true);
  assert.strictEqual(n.script.dataLoop.source.length, SCRIPT_LIMITS.rows);
  assert.ok(n.warnings.some((w) => w.includes('batch.js BATCH_LIMITS.rows parity')), 'P7-consistent cap warning');
});

test('dataLoop: perRow junk drops; empty perRow is valid only alongside steps', () => {
  const n = normalizeScript({
    name: 'PR',
    steps: [{ op: 'deleteClip', params: { clipId: 'c1' } }],
    dataLoop: {
      source: [{ a: 1 }],
      perRow: [{ op: 'nope', params: {} }, { op: 'deleteClip', params: { clipId: 'c1' } }]
    }
  });
  assert.strictEqual(n.ok, true);
  assert.strictEqual(n.script.dataLoop.perRow.length, 1);
  assert.ok(n.warnings[0].includes('dataLoop.perRow[0]: unknown op "nope"'));
  const emptyPerRow = normalizeScript({
    name: 'PE',
    steps: [{ op: 'deleteClip', params: { clipId: 'c1' } }],
    dataLoop: { source: [{ a: 1 }], perRow: [] }
  });
  assert.strictEqual(emptyPerRow.ok, true, 'empty perRow + preamble steps is a valid shape');
});

test('dataLoop: row-field markers - perRow accepted, top-level refused, malformed shapes fall to type errors', () => {
  const marker = (field) => ({ [ROW_FIELD_MARKER]: field });
  const ok = normalizeScript({
    name: 'M', dataLoop: { source: [{ c: 'x' }], perRow: [{ op: 'deleteClip', params: { clipId: marker('c') } }] }
  });
  assert.strictEqual(ok.ok, true);
  assert.deepStrictEqual(ok.warnings, []);
  // each refuse case carries a surviving step so the script stays valid and
  // the dropped-step warning is inspectable
  const topLevel = normalizeScript({
    name: 'M2',
    steps: [
      { op: 'deleteClip', params: { clipId: 'c0' } },
      { op: 'deleteClip', params: { clipId: marker('c') } }
    ]
  });
  assert.strictEqual(topLevel.script.steps.length, 1, 'top-level markers refuse the step');
  assert.ok(topLevel.warnings[0].includes('row-field references are only valid inside dataLoop.perRow steps'));
  const badShape = normalizeScript({
    name: 'M3',
    steps: [
      { op: 'deleteClip', params: { clipId: 'c0' } },
      { op: 'deleteClip', params: { clipId: { [ROW_FIELD_MARKER]: 5 } } }
    ]
  });
  assert.ok(badShape.warnings[0].includes('clipId must be a non-empty string'), 'non-string marker field is a type error');
  const twoKeys = normalizeScript({
    name: 'M4',
    steps: [
      { op: 'deleteClip', params: { clipId: 'c0' } },
      { op: 'deleteClip', params: { clipId: { [ROW_FIELD_MARKER]: 'c', x: 1 } } }
    ]
  });
  assert.ok(twoKeys.warnings[0].includes('clipId must be a non-empty string'), 'two-key shape is not a marker');
});

// ---------------------------------------------------------------------------
// 5. unrollLoop: determinism, expansion, caps, degradation
// ---------------------------------------------------------------------------

test('unrollLoop: deterministic - identical inputs yield deep-equal steps and warnings', () => {
  const s = loopScript();
  const a = unrollLoop(s);
  const b = unrollLoop(s);
  assert.deepStrictEqual(a.steps, b.steps);
  assert.deepStrictEqual(a.warnings, b.warnings);
  assert.strictEqual(a.rowCount, b.rowCount);
  const c = unrollLoop(s, s.dataLoop.source);
  assert.deepStrictEqual(c.steps, a.steps, 'source rows and an explicit copy expand identically');
});

test('unrollLoop: preamble once, then rows x perRow in row order, markers bound to row values', () => {
  const r = unrollLoop(loopScript());
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.rowCount, 3);
  assert.strictEqual(r.steps.length, 1 + 3 * 2, 'preamble + rows x perRow');
  assert.strictEqual(r.steps[0].op, 'addTrack', 'preamble first');
  assert.deepStrictEqual(r.steps.slice(1, 3).map((s) => s.op), ['addClipToTrack', 'setClipProp']);
  assert.strictEqual(r.steps[2].params.value, 1, 'row 0 volume bound');
  assert.strictEqual(r.steps[6].params.value, 0.25, 'row 2 volume bound');
  assert.ok(isDeepFrozen(r.steps), 'unrolled steps deep-frozen');
  assert.deepStrictEqual(r.warnings, []);
});

test('unrollLoop: junk rows degrade - missing fields, non-object rows, wrong-typed values', () => {
  const r = unrollLoop(loopScript(), [
    { vol: 1 },                    // good
    { vol: 1, extra: 2 },          // good (extra fields are inert)
    'not-a-row',                   // dropped
    {},                            // missing 'vol' -> that step skips, the row's other steps survive
    { vol: 'loud' }                // wrong-typed resolved value -> step skips
  ]);
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.rowCount, 5, 'row cap kept all five');
  // row 0: 2 steps; row 1: 2 steps; row 2: skipped; row 3: step 0 survives, step 1 skips; row 4: step 0 survives, step 1 skips
  assert.strictEqual(r.steps.length, 1 + 2 + 2 + 1 + 1);
  assert.ok(r.warnings.some((w) => w.includes('row 2: row must be an object') && w.endsWith('- skipped')));
  assert.ok(r.warnings.some((w) => w.includes('row 3 step 1 (setClipProp): row field "vol" is not present in row')));
  assert.ok(r.warnings.some((w) => w.includes('row 4 step 1 (setClipProp): value for "volume" must be a finite number')));
});

test('unrollLoop: caps - MAX_LOOP_ROWS truncation + MAX_LOOP_STEPS whole-row-group budget', () => {
  // rows cap: 5001 rows x 1 step -> keep 5000 (batch parity)
  const rows5001 = Array.from({ length: SCRIPT_LIMITS.rows + 1 }, (_, i) => ({ i }));
  const capRows = unrollLoop({
    name: 'CR', dataLoop: { source: [], perRow: [{ op: 'deleteClip', params: { clipId: 'c' } }] }
  }, rows5001);
  assert.strictEqual(capRows.rowCount, SCRIPT_LIMITS.rows);
  assert.strictEqual(capRows.steps.length, SCRIPT_LIMITS.rows);
  assert.ok(capRows.warnings.some((w) => w.includes('batch.js BATCH_LIMITS.rows parity')));
  // unrolled budget: 1 preamble + 4000 rows x 3 steps -> floor((10000-1)/3) = 3333 complete groups
  const rows4000 = Array.from({ length: 4000 }, () => ({ v: 1 }));
  const budget = unrollLoop({
    name: 'BG',
    steps: [{ op: 'deleteClip', params: { clipId: 'p' } }],
    dataLoop: {
      source: [],
      perRow: [
        { op: 'deleteClip', params: { clipId: 'c' } },
        { op: 'deleteClip', params: { clipId: 'c' } },
        { op: 'deleteClip', params: { clipId: 'c' } }
      ]
    }
  }, rows4000);
  const kept = Math.floor((SCRIPT_LIMITS.unrolled - 1) / 3);
  assert.strictEqual(kept, 3333);
  assert.strictEqual(budget.rowCount, kept);
  assert.strictEqual(budget.steps.length, 1 + kept * 3, 'budget keeps complete row groups only');
  assert.ok(budget.warnings.some((w) => w.includes(`exceeds the ${SCRIPT_LIMITS.unrolled}-step cap`)));
});

test('unrollLoop: no dataLoop passes through (rows ignored with a warning); junk rows fall back to source', () => {
  const flat = normalizeScript({ name: 'F', steps: canonSteps() }).script;
  const pass = unrollLoop(flat);
  assert.strictEqual(pass.ok, true);
  assert.deepStrictEqual([...pass.steps], [...flat.steps]);
  assert.deepStrictEqual(pass.warnings, []);
  const ignored = unrollLoop(flat, [{ a: 1 }, { b: 2 }]);
  assert.ok(ignored.warnings.some((w) => w.includes('script has no dataLoop - 2 row(s) ignored')));
  const junkRows = unrollLoop(loopScript(), 'not-an-array');
  assert.ok(junkRows.warnings.some((w) => w.includes('rows ignored: expected an array')));
  assert.strictEqual(junkRows.rowCount, 3, 'fell back to dataLoop.source');
  const noRows = unrollLoop({ name: 'NR', dataLoop: { perRow: [{ op: 'deleteClip', params: { clipId: 'c' } }] } });
  assert.ok(noRows.warnings.some((w) => w.includes('no rows to unroll')));
  assert.strictEqual(noRows.rowCount, 0);
});

test('unrollLoop: purity - frozen inputs are never mutated; external rows win over dataLoop.source', () => {
  const s = loopScript();
  const frozenScript = deepFreezeCopy(s);
  const external = deepFreezeCopy([{ vol: 7 }]);
  const r = unrollLoop(frozenScript, external);
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.steps[2].params.value, 7, 'explicit rows win over the inline source');
  assert.strictEqual(external[0].vol, 7, 'rows untouched');
  assert.strictEqual(frozenScript.dataLoop.source.length, 3, 'script untouched');
  const inner = unrollLoop(s, [{ vol: 7 }]);
  assert.strictEqual(inner.steps[2].params.clipId, 'c1', 'bound params carry the literals through');
  function deepFreezeCopy(v) {
    const c = JSON.parse(JSON.stringify(v));
    const freeze = (x) => {
      if (x !== null && typeof x === 'object') { Object.freeze(x); Object.values(x).forEach(freeze); }
      return x;
    };
    return freeze(c);
  }
});

// ---------------------------------------------------------------------------
// 6. library serialization (all-or-nothing, the textpresets precedent)
// ---------------------------------------------------------------------------

const libScripts = () => [
  { name: 'Alpha', version: 1, steps: [{ op: 'addTrack', params: { kind: 'video' } }] },
  loopScript(),
  { name: 'Gamma', version: 1, steps: [{ op: 'setClipFit', params: { clipId: 'c1', fit: 'blur' } }], dataLoop: { source: [{ f: 'stretch' }], perRow: [{ op: 'setClipFit', params: { clipId: 'c1', fit: { [ROW_FIELD_MARKER]: 'f' } } }] } }
];

test('library: round-trip deep-equals the canonical scripts; re-serializing is byte-identical', () => {
  const text = serializeScriptLibrary(libScripts());
  const doc = JSON.parse(text);
  assert.strictEqual(doc.format, SCRIPT_LIBRARY_FORMAT);
  assert.strictEqual(doc.version, SCRIPT_LIBRARY_VERSION);
  assert.strictEqual(doc.scripts.length, 3);
  const back = deserializeScriptLibrary(text);
  assert.ok(Array.isArray(back) && back.length === 3);
  assert.ok(isDeepFrozen(back), 'deserialized library deep-frozen');
  for (let i = 0; i < 3; i++) {
    const re = normalizeScript(libScripts()[i]);
    assert.deepStrictEqual(back[i], re.script, `entry ${i} round-trips`);
  }
  assert.strictEqual(serializeScriptLibrary(back), text, 'canonical output is byte-stable');
  assert.strictEqual(serializeScriptLibrary({ scripts: libScripts() }), text, '{ scripts } form accepted');
});

test('library: BOM-tolerant read', () => {
  const text = serializeScriptLibrary(libScripts());
  const back = deserializeScriptLibrary('\ufeff' + text);
  assert.strictEqual(back.length, 3);
  assert.strictEqual(back[0].name, 'Alpha');
});

test('library: one bad entry refuses the WHOLE library (all-or-nothing)', () => {
  const dirty = [...libScripts(), { name: 'Bad', steps: 'not-an-array' }];
  assert.throws(() => serializeScriptLibrary(dirty), /library entry 3 is not a valid script - the whole library is refused/);
  assert.throws(() => deserializeScriptLibrary('{not json'), /library is not valid JSON/);
});

test('library: an entry that normalizes with ANY warning is refused (never launders dirty data)', () => {
  const dirtyName = [...libScripts(), { name: 'x'.repeat(130), steps: [{ op: 'deleteClip', params: { clipId: 'c' } }] }];
  assert.throws(() => serializeScriptLibrary(dirtyName), /library entry 3 is not library-clean/);
  // hand-edit the file so one entry carries a repair-worthy name
  const doc = JSON.parse(serializeScriptLibrary(libScripts()));
  doc.scripts[1].name = 'y'.repeat(125);
  assert.throws(() => deserializeScriptLibrary(JSON.stringify(doc)), /not library-clean/);
});

test('library: duplicate names refuse (name is the library key, case-sensitive)', () => {
  const dup = [...libScripts(), { name: 'alpha', version: 1, steps: [{ op: 'deleteClip', params: { clipId: 'c' } }] }];
  assert.strictEqual(serializeScriptLibrary(dup).length > 0, true, 'case-different names are distinct');
  const exact = [...libScripts(), { name: 'Alpha', version: 1, steps: [{ op: 'deleteClip', params: { clipId: 'c' } }] }];
  assert.throws(() => serializeScriptLibrary(exact), /duplicate script name "Alpha"/);
  const dupDoc = {
    format: SCRIPT_LIBRARY_FORMAT,
    version: SCRIPT_LIBRARY_VERSION,
    scripts: [
      { name: 'Same', version: 1, steps: [{ op: 'deleteClip', params: { clipId: 'c' } }] },
      { name: 'Same', version: 1, steps: [{ op: 'clearTrack', params: { trackId: 't' } }] }
    ]
  };
  assert.throws(() => deserializeScriptLibrary(JSON.stringify(dupDoc)), /duplicate script name "Same"/);
});

test('library: wrong format / wrong version / non-array scripts / junk library input all refuse', () => {
  const doc = JSON.parse(serializeScriptLibrary(libScripts()));
  assert.throws(() => deserializeScriptLibrary(JSON.stringify({ ...doc, format: 'other' })), /library format must be/);
  assert.throws(() => deserializeScriptLibrary(JSON.stringify({ ...doc, version: 99 })), /unsupported library version 99/);
  assert.throws(() => deserializeScriptLibrary(JSON.stringify({ ...doc, scripts: 'nope' })), /library scripts must be an array/);
  assert.throws(() => deserializeScriptLibrary('"just a string"'), /expected a library object/);
  assert.throws(() => serializeScriptLibrary('nope'), /expects an array of script entries/);
  assert.throws(() => serializeScriptLibrary({ presets: libScripts() }), /expects an array of script entries/);
});

test('library: the 500-script cap refuses (curated collections, not data dumps)', () => {
  const many = Array.from({ length: SCRIPT_LIMITS.libraryScripts + 1 }, (_, i) => ({
    name: `S${i}`, version: 1, steps: [{ op: 'deleteClip', params: { clipId: 'c' } }]
  }));
  assert.throws(() => serializeScriptLibrary(many), new RegExp(`exceeds the ${SCRIPT_LIMITS.libraryScripts}-script cap`));
});

// ---------------------------------------------------------------------------
// 7. scriptFromRecording (the S96-B recording->script bridge)
// ---------------------------------------------------------------------------

test('scriptFromRecording: steps mirror recorded { op, params }; created is stripped by the bridge', () => {
  const recorded = [
    { op: 'addTrack', params: { kind: 'audio' }, created: ['trk9'] },
    { op: 'setClipProp', params: { clipId: 'c1', key: 'volume', value: 0.8 } },
    { op: 'deleteClip', params: { clipId: 'c2' }, created: [] }
  ];
  const frozenRecorded = JSON.parse(JSON.stringify(recorded));
  Object.freeze(recorded); recorded.forEach(Object.freeze);
  const r = scriptFromRecording(recorded);
  assert.strictEqual(r.ok, true);
  assert.deepStrictEqual(r.warnings, [], 'a real recording is clean');
  assert.deepStrictEqual([...r.steps], [
    { op: 'addTrack', params: { kind: 'audio' } },
    { op: 'setClipProp', params: { clipId: 'c1', key: 'volume', value: 0.8 } },
    { op: 'deleteClip', params: { clipId: 'c2' } }
  ], 'created stripped, params exact');
  for (const s of r.steps) assert.strictEqual(Object.hasOwn(s, 'created'), false);
  assert.deepStrictEqual(recorded, frozenRecorded, 'the recording is never mutated');
  assert.ok(isDeepFrozen(r.steps));
});

test('scriptFromRecording: junk ops drop with warnings; non-array refuses; the step cap truncates', () => {
  const junk = scriptFromRecording([
    null,                                             // not an object
    { op: 'flyToMoon', params: {} },                  // unknown op
    { op: 'deleteClip' },                             // params absent
    { op: 'deleteClip', params: {} },                 // required clipId missing
    { op: 'deleteClip', params: { clipId: 5 } },      // wrong-typed clipId
    { op: 'deleteClip', params: { clipId: 'c' }, note: 'x' }, // extra key
    { op: 'clearTrack', params: { trackId: 't1' } }   // good
  ]);
  assert.strictEqual(junk.ok, true);
  assert.strictEqual(junk.steps.length, 1);
  assert.strictEqual(junk.warnings.length, 6);
  assert.ok(junk.warnings[0].includes('ops[0]: not an object'));
  assert.ok(junk.warnings[1].includes('ops[1]: unknown op "flyToMoon" (known: addTrack'));
  assert.ok(junk.warnings[2].includes('ops[2] (deleteClip): params must be a plain object'));
  assert.ok(junk.warnings[3].includes('ops[3] (deleteClip): missing required param "clipId"'));
  assert.ok(junk.warnings[4].includes('ops[4] (deleteClip): clipId must be a non-empty string'));
  assert.ok(junk.warnings[5].includes('ops[5]: unknown key "note"'));
  const notArray = scriptFromRecording('nope');
  assert.strictEqual(notArray.ok, false);
  assert.ok(notArray.warnings[0].includes('expected an op-list array'));
  const many = Array.from({ length: SCRIPT_LIMITS.steps + 1 }, () => ({ op: 'deleteClip', params: { clipId: 'c' } }));
  const capped = scriptFromRecording(many);
  assert.strictEqual(capped.steps.length, SCRIPT_LIMITS.steps);
  assert.ok(capped.warnings.some((w) => w.includes(`1 op(s) dropped at the ${SCRIPT_LIMITS.steps}-step cap`)));
});

// ---------------------------------------------------------------------------
// 8. mergeScripts
// ---------------------------------------------------------------------------

test('mergeScripts: concatenates steps; name policy (equal / joined / cap fallback)', () => {
  const a = { name: 'Alpha', version: 1, steps: [{ op: 'addTrack', params: { kind: 'video' } }] };
  const b = { name: 'Beta', version: 1, steps: [{ op: 'deleteClip', params: { clipId: 'c' } }] };
  const m = mergeScripts(a, b);
  assert.strictEqual(m.ok, true);
  assert.strictEqual(m.script.name, 'Alpha + Beta');
  assert.deepStrictEqual(m.script.steps.map((s) => s.op), ['addTrack', 'deleteClip']);
  const same = mergeScripts(a, { ...a });
  assert.strictEqual(same.script.name, 'Alpha');
  const longA = { name: 'A'.repeat(100), version: 1, steps: [{ op: 'deleteClip', params: { clipId: 'c' } }] };
  const longB = { name: 'B'.repeat(100), version: 1, steps: [{ op: 'deleteClip', params: { clipId: 'c' } }] };
  const capped = mergeScripts(longA, longB);
  assert.strictEqual(capped.script.name, 'A'.repeat(100), 'over-cap joined name falls back to the first name');
  assert.ok(capped.warnings.some((w) => w.includes('kept the first script\'s name')));
  assert.ok(isDeepFrozen(m.script));
});

test('mergeScripts: a one-sided dataLoop is carried; two loops refuse (documented ambiguity)', () => {
  const looped = loopScript(); // preamble [addTrack] + loop
  const flat = { name: 'Flat', version: 1, steps: [{ op: 'deleteClip', params: { clipId: 'c' } }] };
  const m1 = mergeScripts(looped, flat);
  assert.strictEqual(m1.ok, true);
  assert.ok(m1.script.dataLoop, 'the loop side carries it');
  assert.deepStrictEqual(m1.script.steps.map((s) => s.op), ['addTrack', 'deleteClip'], 'flat steps concatenate as the preamble');
  const m2 = mergeScripts(flat, looped);
  assert.ok(m2.script.dataLoop);
  assert.deepStrictEqual(m2.script.steps.map((s) => s.op), ['deleteClip', 'addTrack']);
  const both = mergeScripts(looped, loopScript({ name: 'Other' }));
  assert.strictEqual(both.ok, false);
  assert.ok(both.warnings.some((w) => w.includes('both scripts carry a dataLoop')));
  assert.ok(both.warnings.some((w) => w.includes('unroll each loop first')));
});

test('mergeScripts: invalid inputs refuse with per-side reasons (never half-merges)', () => {
  const good = { name: 'G', version: 1, steps: [{ op: 'deleteClip', params: { clipId: 'c' } }] };
  const bad = mergeScripts('nope', good);
  assert.strictEqual(bad.ok, false);
  assert.ok(bad.warnings.some((w) => w.startsWith('a: ') && w.includes('expected a script object')));
  assert.ok(bad.warnings.some((w) => w.includes('merge: the first script is not valid')));
  const other = mergeScripts(good, { name: '', steps: [] });
  assert.strictEqual(other.ok, false);
  assert.ok(other.warnings.some((w) => w.includes('merge: the second script is not valid')));
});

// ---------------------------------------------------------------------------
// 9. scriptSummary + validateScript
// ---------------------------------------------------------------------------

test('scriptSummary: honest counts + deterministic human-readable text', () => {
  const s = loopScript();
  const first = scriptSummary(s);
  const second = scriptSummary(s);
  assert.strictEqual(first.ok, true);
  assert.deepStrictEqual(first.summary, second.summary, 'deterministic');
  assert.strictEqual(first.summary.stepCount, 1, 'top-level step count');
  assert.strictEqual(first.summary.perRowStepCount, 2);
  assert.strictEqual(first.summary.rowCount, 3);
  assert.strictEqual(first.summary.hasDataLoop, true);
  assert.deepStrictEqual(first.summary.opCounts, { addClipToTrack: 1, addTrack: 1, setClipProp: 1 }, 'all steps counted, alphabetical key order');
  assert.strictEqual(first.summary.text.split('\n')[0], 'Row batch (v1) - 1 step(s), dataLoop 3 row(s) x 2 step(s)/row');
  assert.ok(first.summary.text.includes('  addClipToTrack x1'));
  assert.ok(isDeepFrozen(first.summary));
  const flat = scriptSummary({ name: 'F', version: 1, steps: [{ op: 'deleteClip', params: { clipId: 'c' } }] });
  assert.strictEqual(flat.summary.rowCount, 0);
  assert.strictEqual(flat.summary.hasDataLoop, false);
  assert.strictEqual(flat.summary.text.split('\n')[0], 'F (v1) - 1 step(s)');
});

test('scriptSummary: junk input degrades to ok:false with reasons (never throws)', () => {
  const bad = scriptSummary('nope');
  assert.strictEqual(bad.ok, false);
  assert.strictEqual(bad.summary, null);
  assert.ok(bad.warnings.length >= 1);
  const empty = scriptSummary({ name: 'E', steps: [] });
  assert.strictEqual(empty.ok, false);
});

test('validateScript: the lightweight gate mirrors normalizeScript and never throws', () => {
  assert.deepStrictEqual(validateScript(loopScript()), { ok: true, warnings: [] });
  const junk = validateScript(42);
  assert.strictEqual(junk.ok, false);
  assert.ok(junk.warnings[0].includes('expected a script object'));
  const partial = validateScript({ name: 'P' });
  assert.strictEqual(partial.ok, false);
  assert.ok(partial.warnings.some((w) => w.includes('nothing to run')));
});

// ---------------------------------------------------------------------------
// 10. global purity stance
// ---------------------------------------------------------------------------

test('frozen outputs + input purity across the whole model surface', () => {
  const input = JSON.parse(JSON.stringify(loopScript()));
  const before = JSON.parse(JSON.stringify(input));
  const frozen = deepFreezeInput(input);
  const n = normalizeScript(frozen);
  assert.ok(isDeepFrozen(n.script));
  const u = unrollLoop(frozen, frozen.dataLoop.source);
  assert.ok(isDeepFrozen(u.steps));
  const text = serializeScriptLibrary([n.script]);
  const lib = deserializeScriptLibrary(text);
  assert.ok(isDeepFrozen(lib));
  const m = mergeScripts(
    { name: 'MA', version: 1, steps: [{ op: 'deleteClip', params: { clipId: 'c' } }] },
    { name: 'MB', version: 1, steps: [{ op: 'clearTrack', params: { trackId: 't' } }] }
  );
  assert.ok(m.ok);
  assert.ok(isDeepFrozen(m.script));
  const sum = scriptSummary(n.script);
  assert.ok(isDeepFrozen(sum.summary));
  const rec = scriptFromRecording([{ op: 'deleteClip', params: { clipId: 'c' } }]);
  assert.ok(isDeepFrozen(rec.steps));
  assert.deepStrictEqual(frozen, before, 'inputs never mutated');
  function deepFreezeInput(v) {
    if (v !== null && typeof v === 'object') { Object.freeze(v); Object.values(v).forEach(deepFreezeInput); }
    return v;
  }
});