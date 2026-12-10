// tests/feedback.test.mjs - Sprint 17A Review & Feedback Lite engine: pin
// normalization (caps, emoji-safe text, junk repair, r3 rounding), review-file
// parsing (hardened: format/version, proto poisoning, junk ops, clamps),
// annotation geometry builders (clamp/determinism/purity), contact-sheet grid
// math, the import bridge (duration clamp) and module purity.
// Hermetic: no DOM, no ffmpeg, no file side effects.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import nodePath from 'node:path';
import { ROOT, core } from './helpers.mjs';

const fb = await core('feedback');

// ---------- normalizeFeedbackPin ----------

test('normalizeFeedbackPin validates a clean pin with r3 rounding', () => {
  const { pin, warnings } = fb.normalizeFeedbackPin({ time: 1.23456, author: 'Alice', label: 'hook', text: 'punchier intro' });
  assert.equal(pin.time, 1.235); // r3 like the rest of the engine
  assert.equal(pin.author, 'Alice');
  assert.equal(pin.label, 'hook');
  assert.equal(pin.text, 'punchier intro');
  assert.deepEqual(warnings, []);
});

test('normalizeFeedbackPin caps author/label/text with warnings', () => {
  const { pin, warnings } = fb.normalizeFeedbackPin({
    time: 2, author: 'A'.repeat(60), label: 'L'.repeat(40), text: 'T'.repeat(600)
  });
  assert.equal(pin.author.length, 40);
  assert.equal(pin.label.length, 24);
  assert.equal([...pin.text].length, 500);
  assert.ok(warnings.some(w => /author truncated/i.test(w)));
  assert.ok(warnings.some(w => /label truncated/i.test(w)));
  assert.ok(warnings.some(w => /text truncated/i.test(w)));
});

test('normalizeFeedbackPin text caps are emoji-safe (code points, not UTF-16 units)', () => {
  const { pin, warnings } = fb.normalizeFeedbackPin({ time: 0, author: 'x', text: '🎬'.repeat(600) });
  assert.equal([...pin.text].length, 500);
  assert.equal(pin.text, '🎬'.repeat(500)); // no split surrogate halves
  assert.ok(warnings.some(w => /truncated/i.test(w)));
  // a multi-codepoint ZWJ emoji survives untouched under the cap...
  const { pin: p2, warnings: w2 } = fb.normalizeFeedbackPin({ time: 0, text: '👨‍👩‍👧‍👦'.repeat(10) });
  assert.equal([...p2.text].length, 70); // 7 code points per family emoji
  assert.deepEqual(w2, []);
  // ...and over-cap ZWJ text still cuts at code-point boundaries (no lone surrogates)
  const { pin: p3 } = fb.normalizeFeedbackPin({ time: 0, text: '👨‍👩‍👧‍👦'.repeat(100) });
  assert.equal([...p3.text].length, 500);
  assert.equal(p3.text, [...'👨‍👩‍👧‍👦'.repeat(100)].slice(0, 500).join(''));
});

test('normalizeFeedbackPin repairs junk times instead of throwing', () => {
  for (const junk of ['abc', null, undefined, Infinity, NaN, -5, {}]) {
    const { pin, warnings } = fb.normalizeFeedbackPin({ time: junk, author: 'a', text: 't' });
    assert.equal(pin.time, 0, `time ${String(junk)} must fall back to 0`);
    assert.ok(warnings.length > 0, `time ${String(junk)} must warn`);
  }
  const clamped = fb.normalizeFeedbackPin({ time: 1e12 });
  assert.equal(clamped.pin.time, 1e7); // MAX_TIME guard
  assert.ok(clamped.warnings.some(w => /clamp/i.test(w)));
  // numeric strings are tolerated (house toNum convention)
  assert.equal(fb.normalizeFeedbackPin({ time: '2.5' }).pin.time, 2.5);
});

test('normalizeFeedbackPin drops junk entries and unknown keys with warnings', () => {
  for (const junk of ['junk', null, 42, true]) {
    const r = fb.normalizeFeedbackPin(junk);
    assert.equal(r.pin, null);
    assert.ok(r.warnings.length > 0);
  }
  const { pin, warnings } = fb.normalizeFeedbackPin({ time: 1, author: 'a', text: 't', bogus: 5 });
  assert.ok(!('bogus' in pin));
  assert.ok(warnings.some(w => /bogus/.test(w)));
  // valid id passthrough, junk id ignored
  assert.equal(fb.normalizeFeedbackPin({ time: 1, id: 'c1' }).pin.id, 'c1');
  assert.ok(!('id' in fb.normalizeFeedbackPin({ time: 1, id: 7 }).pin));
});

// ---------- normalizeFeedbackPins ----------

test('normalizeFeedbackPins sorts by time and dedupes rounded time + author', () => {
  const { pins, warnings } = fb.normalizeFeedbackPins([
    { time: 3, author: 'c', text: 'third' },
    { time: 1, author: 'a', text: 'first' },
    { time: 2, author: 'b', text: 'second' },
    { time: 1.0001, author: 'a', text: 'dupe of first' }, // r3 -> 1, same author
    { time: 1, author: 'z', text: 'same time, other author' }
  ]);
  assert.deepEqual(pins.map(p => p.time), [1, 1, 2, 3]);
  assert.deepEqual(pins.map(p => p.author), ['a', 'z', 'b', 'c']); // deterministic tie-break
  assert.ok(warnings.some(w => /duplicate/i.test(w)));
});

test('normalizeFeedbackPins caps the list and repairs junk opts/entries', () => {
  const many = Array.from({ length: 20 }, (_, i) => ({ time: i, author: `u${i}`, text: 't' }));
  const { pins, warnings } = fb.normalizeFeedbackPins(many, { maxPins: 5 });
  assert.equal(pins.length, 5);
  assert.ok(warnings.some(w => /too many pins/i.test(w)));
  // junk maxPins falls back to the default cap (all 20 entries survive)
  const junkOpts = fb.normalizeFeedbackPins(many, { maxPins: 'junk' });
  assert.equal(junkOpts.pins.length, 20);
  assert.ok(junkOpts.warnings.some(w => /maxPins/i.test(w)));
  // non-array list / junk entries
  const bad = fb.normalizeFeedbackPins('nope');
  assert.deepEqual(bad.pins, []);
  assert.ok(bad.warnings.length > 0);
  const mixed = fb.normalizeFeedbackPins([null, 'x', 7, { time: 1, author: 'a', text: 'ok' }]);
  assert.equal(mixed.pins.length, 1);
  assert.ok(mixed.warnings.filter(w => /not an object/.test(w)).length === 3);
});

// ---------- parseReviewDocument ----------

const VALID_REVIEW = {
  format: 'novacut-review',
  version: 1,
  project: 'My Cut',
  comments: [{ time: 1.5, author: 'Alice', label: 'hook', text: 'punchier' }],
  annotations: [{
    id: 'a1', time: 1.5,
    ops: [{ kind: 'arrow', x1: 0.1, y1: 0.2, x2: 0.5, y2: 0.6 }]
  }]
};

test('parseReviewDocument accepts a valid review file (string + object, BOM tolerated)', () => {
  const { doc, errors, warnings } = fb.parseReviewDocument(JSON.stringify(VALID_REVIEW));
  assert.deepEqual(errors, []);
  assert.deepEqual(warnings, []);
  assert.ok(doc);
  assert.equal(doc.format, 'novacut-review');
  assert.equal(doc.version, 1);
  assert.equal(doc.project, 'My Cut');
  assert.equal(doc.comments.length, 1);
  assert.equal(doc.annotations.length, 1);
  assert.equal(doc.annotations[0].ops[0].kind, 'arrow');
  // BOM-tolerant string parse + already-parsed object input
  const bom = fb.parseReviewDocument('\ufeff' + JSON.stringify(VALID_REVIEW));
  assert.deepEqual(bom.errors, []);
  const obj = fb.parseReviewDocument(VALID_REVIEW);
  assert.deepEqual(obj.errors, []);
  assert.ok(obj.doc.comments.length === 1);
});

test('parseReviewDocument refuses bad JSON, bad format, wrong version, non-objects', () => {
  const bad = [
    'not json at all',
    JSON.stringify({ format: 'other', version: 1, comments: [] }),
    JSON.stringify({ format: 'novacut-review', version: 2, comments: [] }),
    JSON.stringify({ format: 'novacut-review', version: '1', comments: [] }),
    '[1,2,3]', 'null', '42', '"str"'
  ];
  for (const text of bad) {
    const r = fb.parseReviewDocument(text);
    assert.ok(r.errors.length > 0, `${text} must error`);
    assert.equal(r.doc, null);
    assert.ok(Array.isArray(r.warnings));
  }
});

test('parseReviewDocument refuses proto poisoning anywhere in the tree', () => {
  const top = fb.parseReviewDocument('{"format":"novacut-review","version":1,"comments":[],"__proto__":{"polluted":true}}');
  assert.ok(top.errors.some(e => /__proto__|forbidden/i.test(e)), JSON.stringify(top.errors));
  assert.equal(top.doc, null);
  const nested = fb.parseReviewDocument('{"format":"novacut-review","version":1,"comments":[{"time":1,"author":"a","text":"t","constructor":{"x":1}}]}');
  assert.ok(nested.errors.length > 0);
  // absurd nesting (> MAX_DEPTH) is refused, not stack-overflowed
  const deep = fb.parseReviewDocument('{"format":"novacut-review","version":1,"x":' + '['.repeat(60) + ']'.repeat(60) + '}');
  assert.ok(deep.errors.some(e => /too deep/i.test(e)), JSON.stringify(deep.errors));
  assert.equal(deep.doc, null);
  // the prototype chain was never touched
  assert.equal({}.polluted, undefined);
  assert.equal(({}).x, undefined);
});

test('parseReviewDocument hardens junk annotations and ops', () => {
  const input = {
    format: 'novacut-review', version: 1,
    comments: [{ time: 1, author: 'A', text: 'ok' }],
    annotations: [
      { time: 2, ops: [{ kind: 'laser', x1: 0, y1: 0, x2: 1, y2: 1 }] }, // unknown kind -> op dropped
      { time: 3, ops: [{ kind: 'arrow', x1: 0.1, y1: 0.1 }] },           // missing endpoints -> op dropped
      { time: 4, ops: [{ kind: 'text', x: 1.4, y: -0.2, text: 'hi' }] }, // clamped into frame
      'junk-annotation',                                                  // dropped
      { time: 'nope', ops: [] },                                           // dropped (invalid time)
      { time: 5, ops: { not: 'an array' } }                                // kept, ops empty
    ]
  };
  const { doc, errors, warnings } = fb.parseReviewDocument(JSON.stringify(input));
  assert.deepEqual(errors, []);
  assert.equal(doc.annotations.length, 4); // time 2, 3, 4, 5 survive; junk + timeless dropped
  assert.deepEqual(doc.annotations[0].ops, []);
  assert.deepEqual(doc.annotations[1].ops, []);
  assert.deepEqual(doc.annotations[2].ops, [{ kind: 'text', x: 1, y: 0, text: 'hi', size: 0.05 }]);
  assert.ok(warnings.some(w => /unknown op kind/.test(w)));
  assert.ok(warnings.some(w => /arrow endpoint/.test(w)));
  assert.ok(warnings.some(w => /clamp/i.test(w)));
  // unknown top-level and annotation keys are dropped with warnings
  const extra = fb.parseReviewDocument(JSON.stringify({
    format: 'novacut-review', version: 1, comments: [], bogus: 1,
    annotations: [{ time: 1, ops: [], extra: true }]
  }));
  assert.ok(extra.warnings.some(w => /bogus/.test(w)));
  assert.ok(extra.warnings.some(w => /extra/.test(w)));
  assert.ok(!('bogus' in extra.doc));
});

test('parseReviewDocument never throws on junk input', () => {
  for (const junk of [null, 42, [], {}, '[]', '{"format":"novacut-review"}', '{"format":"novacut-review","version":1,"comments":"junk","annotations":5}']) {
    const r = fb.parseReviewDocument(junk);
    assert.ok(r && Array.isArray(r.errors) && Array.isArray(r.warnings));
    assert.ok(r.doc === null || typeof r.doc === 'object');
  }
  // missing comments/annotations arrays repair to empty with warnings
  const r = fb.parseReviewDocument('{"format":"novacut-review","version":1}');
  assert.deepEqual(r.errors, []);
  assert.deepEqual(r.doc.comments, []);
  assert.deepEqual(r.doc.annotations, []);
  assert.ok(r.warnings.some(w => /no comments array/.test(w)));
});

// ---------- geometry builders ----------

test('arrowFromTo clamps out-of-range coords and is deterministic + pure', () => {
  const src = { x1: -0.5, y1: 0.2, x2: 1.5, y2: 0.8 };
  const snap = JSON.stringify(src);
  const a = fb.arrowFromTo(src);
  const b = fb.arrowFromTo(src);
  assert.deepEqual(a, b, 'same input must give the same op');
  assert.equal(JSON.stringify(src), snap, 'the input must not be mutated');
  assert.equal(a.op.kind, 'arrow');
  assert.equal(a.op.x1, 0);
  assert.equal(a.op.x2, 1);
  assert.ok(a.warnings.some(w => /clamp/i.test(w)));
  // junk coords repair to 0 with warnings
  const junk = fb.arrowFromTo({ x1: 'abc', y1: null });
  assert.equal(junk.op.x1, 0);
  assert.equal(junk.op.y1, 0);
  assert.ok(junk.warnings.length >= 2);
});

test('textBlock clamps position, defaults size and truncates to 200 code points', () => {
  const { op, warnings } = fb.textBlock({ x: 2, y: -1, text: 'T'.repeat(300), size: 99 });
  assert.equal(op.kind, 'text');
  assert.equal(op.x, 1);
  assert.equal(op.y, 0);
  assert.equal([...op.text].length, 200);
  assert.equal(op.size, 1); // clamped upper bound
  assert.ok(warnings.length >= 3);
  const d = fb.textBlock({ x: 0.5, y: 0.5, text: 'ok' });
  assert.ok(d.op.size > 0 && d.op.size <= 1, 'default size is a fraction');
  assert.deepEqual(d.warnings, []);
  // junk size falls back to the default
  const junk = fb.textBlock({ x: 0, y: 0, text: 'x', size: -4 });
  assert.ok(junk.warnings.some(w => /size/.test(w)));
});

test('rectZone and blurZone clamp zones into the frame', () => {
  const { op, warnings } = fb.rectZone({ x: 0.9, y: 0.8, w: 0.5, h: 0.5 });
  assert.ok(op.x + op.w <= 1 + 1e-9, 'w must shrink to the right edge');
  assert.ok(op.y + op.h <= 1 + 1e-9, 'h must shrink to the bottom edge');
  assert.ok(warnings.some(w => /clamp/i.test(w)));
  // junk dims repair to the minimum zone
  const junk = fb.rectZone({ x: 'a', y: null, w: -3, h: 0 });
  assert.ok(junk.warnings.length >= 4);
  assert.ok(junk.op.w > 0 && junk.op.h > 0);
  const blur = fb.blurZone({ x: 0.1, y: 0.1, w: 0.2, h: 0.2, radius: 5 });
  assert.equal(blur.op.kind, 'blur');
  assert.equal(blur.op.radius, 1); // clamped
  assert.ok(blur.warnings.some(w => /radius/.test(w)));
  const blurDef = fb.blurZone({ x: 0, y: 0, w: 0.1, h: 0.1 });
  assert.ok(blurDef.op.radius > 0, 'default radius');
});

// ---------- contactSheetLayout ----------

test('contactSheetLayout computes a deterministic grid with auto columns', () => {
  const input = { count: 10, frameW: 640, frameH: 360, gap: 8, margin: 16 };
  const layout = fb.contactSheetLayout(input);
  const again = fb.contactSheetLayout(input);
  assert.deepEqual(layout, again, 'same input must give the same layout');
  assert.equal(layout.cells.length, 10);
  // auto cols = ceil(sqrt(10)) = 4
  assert.equal(Math.max(...layout.cells.map(c => c.col)) + 1, 4);
  for (const c of layout.cells) {
    assert.ok(c.w > 0 && c.h > 0);
    assert.ok(c.x >= 16 - 1e-9 && c.x + c.w <= layout.width - 16 + 1e-9);
    assert.ok(c.y >= 0 && c.y + c.h <= layout.height + 1e-9);
  }
  // auto-col caps: 49 thumbnails -> 6 columns max
  const wide = fb.contactSheetLayout({ count: 49, frameW: 640, frameH: 360 });
  assert.equal(Math.max(...wide.cells.map(c => c.col)) + 1, 6);
});

test('contactSheetLayout honours explicit cols and row math', () => {
  const g = fb.contactSheetLayout({ count: 7, cols: 2, frameW: 300, frameH: 200 });
  assert.equal(g.cells.length, 7);
  assert.equal(g.cells.filter(c => c.row === 0).length, 2);
  assert.equal(g.cells.filter(c => c.row === 3).length, 1);
  // cols junk -> auto, cols > 6 -> clamped
  const junkCols = fb.contactSheetLayout({ count: 4, cols: 'x' });
  assert.ok(junkCols.warnings.some(w => /cols/.test(w)));
  const tooWide = fb.contactSheetLayout({ count: 8, cols: 99, frameW: 640, frameH: 360 });
  assert.equal(Math.max(...tooWide.cells.map(c => c.col)) + 1, 6);
});

test('contactSheetLayout: count 0 is empty, junk repairs', () => {
  const empty = fb.contactSheetLayout({ count: 0 });
  assert.deepEqual(empty.cells, []);
  assert.ok(empty.width > 0 && empty.height >= 0);
  const junk = fb.contactSheetLayout({ count: 'abc', frameW: -5, frameH: 0, gap: null, margin: 'x', cols: 99 });
  assert.ok(junk.warnings.length >= 4);
  assert.equal(junk.cells.length, 0); // junk count -> 0
  // huge counts cap
  const huge = fb.contactSheetLayout({ count: 1e9, frameW: 640, frameH: 360 });
  assert.equal(huge.cells.length, 1000);
  assert.ok(huge.warnings.some(w => /cap/i.test(w)));
});

// ---------- import bridge ----------

test('mapReviewCommentsToPins clamps to the project duration and preserves order', () => {
  const doc = {
    comments: [
      { time: 1, author: 'A', label: '', text: 'one' },
      { time: 99, author: 'B', label: '', text: 'beyond' },
      { time: -3, author: 'C', label: '', text: 'negative' }
    ]
  };
  const pins = fb.mapReviewCommentsToPins(doc, { projectDuration: 10 });
  assert.deepEqual(pins.map(p => p.time), [1, 10, 0]);
  assert.deepEqual(Object.keys(pins[0]), ['time', 'author', 'label', 'text']);
  // no / invalid duration -> no upper bound (pins still normalized, >= 0)
  const loose = fb.mapReviewCommentsToPins(doc, {});
  assert.equal(loose[1].time, 99);
  const junkDur = fb.mapReviewCommentsToPins(doc, { projectDuration: 'abc' });
  assert.equal(junkDur.length, 3);
  // junk entries are filtered, never crash
  const filtered = fb.mapReviewCommentsToPins({ comments: [null, 'x', { time: 2, author: 'z', text: 'ok' }] }, { projectDuration: 5 });
  assert.equal(filtered.length, 1);
  assert.equal(filtered[0].time, 2);
});

test('reviewMarkerLabel builds the 💬 marker label within 120 chars', () => {
  assert.equal(fb.reviewMarkerLabel({ author: 'Alice', label: 'hook', text: 'punchier' }), '💬 Alice · hook: punchier');
  assert.equal(fb.reviewMarkerLabel({ author: 'Bob', label: '', text: 'trim this' }), '💬 Bob: trim this');
  assert.equal(fb.reviewMarkerLabel({ author: '', label: '', text: 'x'.repeat(300) }).length, 120);
  assert.ok(fb.reviewMarkerLabel({ author: 'A', label: '', text: '' }).startsWith('💬'));
});

// ---------- module purity ----------

test('feedback.js is pure: dependency-free, no DOM/require leakage', () => {
  const src = fs.readFileSync(nodePath.join(ROOT, 'renderer', 'js', 'feedback.js'), 'utf8');
  const imports = [...src.matchAll(/from\s+['"]([^'"]+)['"]/g)].map(m => m[1]);
  assert.deepEqual(imports, [], 'feedback.js must not import anything');
  assert.ok(!/\bdocument\b|\bwindow\b|\brequire\(/.test(src), 'no DOM/require usage');
  assert.ok(!/\bnode:/.test(src), 'no node: imports');
});

// ============================================================================
// Sprint 17B (task-37): the GUI comment-store half. The pure helpers appended
// to feedback.js in S17-B are tested here (same hermetic contract), plus the
// store.js comment APIs (store.js is importable in Node - the store.test.mjs
// pattern) and the validate.js load path (absent-stays-absent byte stability,
// caps matching feedback.js, id stability, annotation repair).
// ============================================================================

const S = await core('store');
const V = await core('validate');

// ---------- commentDedupeKey ----------

test('commentDedupeKey keys on r3 time + author + text', () => {
  const k1 = fb.commentDedupeKey({ time: 1.2344, author: 'A', text: 't' });
  const k2 = fb.commentDedupeKey({ time: 1.23449, author: 'A', text: 't' });
  assert.equal(k1, k2, 'r3-equal times must share a key');
  assert.notEqual(k1, fb.commentDedupeKey({ time: 1.235, author: 'A', text: 't' }), 'different r3 time -> different key');
  assert.notEqual(k1, fb.commentDedupeKey({ time: 1.2344, author: 'B', text: 't' }));
  assert.notEqual(k1, fb.commentDedupeKey({ time: 1.2344, author: 'A', text: 'other' }));
  // junk never throws: junk time falls to 0, junk strings to ''
  assert.equal(fb.commentDedupeKey(null), fb.commentDedupeKey({ time: 0, author: '', text: '' }));
  assert.equal(fb.commentDedupeKey({ time: -5, author: 'A', text: 't' }), fb.commentDedupeKey({ time: 0, author: 'A', text: 't' }));
});

// ---------- normalizeCommentOps ----------

test('normalizeCommentOps validates ops through the geometry builders', () => {
  const { ops, warnings } = fb.normalizeCommentOps([
    { kind: 'arrow', x1: 0.1, y1: 0.1, x2: 0.9, y2: 0.8 },
    { kind: 'text', x: 0.2, y: 0.3, text: 'fix this', size: 0.08 },
    { kind: 'rect', x: 0.5, y: 0.5, w: 0.2, h: 0.1 },
    { kind: 'blur', x: 0.1, y: 0.6, w: 0.3, h: 0.2, radius: 0.04 },
    { kind: 'wobble' },                       // unknown kind -> dropped
    { kind: 'arrow', x1: 0.1, y1: 0.1 },      // half arrow -> dropped
    { kind: 'text', x: 0, y: 0, text: '   ' }, // no usable text -> dropped
    'junk'                                    // not an object -> dropped
  ]);
  assert.equal(ops.length, 4);
  assert.equal(ops[0].kind, 'arrow');
  assert.equal(ops[1].size, 0.08);
  assert.equal(ops[3].radius, 0.04);
  assert.ok(warnings.some(w => /wobble/.test(w)));
  assert.ok(warnings.filter(w => /dropped/.test(w)).length >= 4);
  // cap like parseAnnotation: opsPerAnnotation
  const many = fb.normalizeCommentOps(Array.from({ length: 300 }, () => ({ kind: 'rect', x: 0, y: 0, w: 0.1, h: 0.1 })));
  assert.equal(many.ops.length, fb.FEEDBACK_LIMITS.opsPerAnnotation);
  assert.ok(many.warnings.some(w => /beyond/.test(w)));
  // junk list repairs, never throws
  const bad = fb.normalizeCommentOps('nope');
  assert.deepEqual(bad.ops, []);
  assert.ok(bad.warnings.length >= 1);
});

// ---------- attachAnnotationsToComments ----------

test('attachAnnotationsToComments matches pinId, exact time, then nearest', () => {
  const comments = [
    { id: 'c1', time: 1.0, author: 'A', text: 'one' },
    { id: 'c2', time: 5.0, author: 'B', text: 'two' },
    { id: 'c3', time: 9.0, author: 'C', text: 'three' }
  ];
  const annotations = [
    { pinId: 'c3', time: 0, ops: [{ kind: 'rect', x: 0, y: 0, w: 0.1, h: 0.1 }] }, // pinId beats a junk time
    { time: 5.0, ops: [{ kind: 'text', x: 0.1, y: 0.1, text: 'here' }] },          // exact r3 time
    { time: 5.4, ops: [{ kind: 'rect', x: 0.2, y: 0.2, w: 0.1, h: 0.1 }] },        // nearest within 2s -> c2
    { time: 30, ops: [{ kind: 'rect', x: 0, y: 0, w: 0.1, h: 0.1 }] }              // orphan
  ];
  const { assignments, orphans, warnings } = fb.attachAnnotationsToComments(comments, annotations);
  assert.equal(assignments.length, 3);
  assert.equal(assignments[0].length, 0);
  assert.equal(assignments[1].length, 2, 'exact + nearest both land on c2');
  assert.equal(assignments[2].length, 1, 'pinId wins over the time');
  assert.equal(orphans, 1);
  assert.ok(warnings.some(w => /orphaned/.test(w)));
  // junk tolerance falls back to the 2s default with a warning
  const t2 = fb.attachAnnotationsToComments(comments, [{ time: 6.5, ops: [{ kind: 'rect', x: 0, y: 0, w: 0.1, h: 0.1 }] }],
    { annotationToleranceSec: -3 });
  assert.ok(t2.warnings.some(w => /annotationToleranceSec/.test(w)));
  assert.equal(t2.assignments[1].length, 1, '6.5 is 1.5s from c2 -> inside the 2s default');
  // junk inputs never throw
  const junk = fb.attachAnnotationsToComments('nope', 'nope');
  assert.deepEqual(junk.assignments, []);
  assert.equal(junk.orphans, 0);
});

// ---------- buildReviewDocument ----------

test('buildReviewDocument builds a parseable novacut-review doc', () => {
  const comments = [
    { id: 'cm1', time: 2.5, author: 'Alice', label: 'hook', text: 'punchier intro' },
    { id: 'cm2', time: 7.0, author: 'Bob', label: '', text: 'trim this',
      annotations: [
        { kind: 'rect', x: 0.2, y: 0.3, w: 0.4, h: 0.2 },
        { kind: 'arrow', x1: 0.1, y1: 0.9, x2: 0.3, y2: 0.5 }
      ] }
  ];
  const { doc, warnings } = fb.buildReviewDocument(comments, { project: 'My Show' });
  assert.deepEqual(warnings, []);
  assert.equal(doc.format, 'novacut-review');
  assert.equal(doc.version, 1);
  assert.equal(doc.project, 'My Show');
  assert.equal(doc.comments.length, 2);
  assert.equal(doc.annotations.length, 1);
  assert.equal(doc.annotations[0].pinId, 'cm2');
  assert.equal(doc.annotations[0].time, 7);
  assert.equal(doc.annotations[0].ops.length, 2);
  // the GUI export must parse cleanly back into the same shape (round-trip)
  const back = fb.parseReviewDocument(JSON.stringify(doc));
  assert.deepEqual(back.errors, []);
  assert.equal(back.doc.comments.length, 2);
  assert.equal(back.doc.annotations.length, 1);
  assert.equal(back.doc.annotations[0].ops.length, 2);
  assert.equal(back.doc.annotations[0].pinId, 'cm2');
  // junk entries repair with warnings instead of throwing
  const junk = fb.buildReviewDocument([null, { time: -5, author: 'A'.repeat(60), text: 'x' }]);
  assert.equal(junk.doc.comments.length, 2);
  assert.equal(junk.doc.comments[0].time, 0);
  assert.equal(junk.doc.comments[1].author.length, 40);
  assert.ok(junk.warnings.length >= 1);
  // over-cap lists trim with a warning
  const over = fb.buildReviewDocument(Array.from({ length: fb.FEEDBACK_LIMITS.pins + 1 }, (_, i) => ({ time: i, text: 't' + i })));
  assert.equal(over.doc.comments.length, fb.FEEDBACK_LIMITS.pins);
  assert.ok(over.warnings.some(w => /too many comments/.test(w)));
});

// ---------- store.js comment APIs (Node-importable, store.test.mjs pattern) ----------

const LEGACY_PROJECT = JSON.stringify({
  format: 'novacut-project', version: 2,
  project: {
    name: 'legacy', width: 1920, height: 1080, fps: 30,
    tracks: [{ id: 't1', kind: 'video', name: 'V', height: 64, muted: false, locked: false, visible: true, clips: [] }],
    media: [], subtitles: [], subtitleStyle: {}, markers: []
  }
});

test('addComment normalizes fields, keeps canonical key order and takes one history step', () => {
  S.newProject();
  assert.ok(Array.isArray(S.state.project.comments), 'newProject seeds the array');
  const c = S.addComment({ time: 3.4567, author: 'A'.repeat(60), label: 'L'.repeat(40), text: 'T'.repeat(600) });
  assert.ok(c && c.id);
  assert.equal(c.time, 3.457);                    // r3 like the engine
  assert.equal(c.author.length, 40);
  assert.equal(c.label.length, 24);
  assert.equal([...c.text].length, 500);          // emoji-safe cap
  assert.deepEqual(Object.keys(c), ['id', 'time', 'author', 'label', 'text']);
  assert.equal(S.undo(), true);                   // ONE step removes it
  assert.equal(S.state.project.comments.length, 0);
  assert.equal(S.redo(), true);
  assert.equal(S.state.project.comments.length, 1);
});

test('addComment persists annotations, sorts by time and repairs junk', () => {
  S.newProject();
  const first = S.addComment({ time: 5, author: 'B', text: 'second' });
  const c = S.addComment({ time: 1, author: 'A', text: 'first',
    annotations: [{ kind: 'rect', x: 0.1, y: 0.1, w: 0.2, h: 0.2 }, { kind: 'wobble' }] });
  assert.equal(S.state.project.comments[0].id, c.id);   // time-sorted
  assert.equal(S.state.project.comments[1].id, first.id);
  assert.equal(c.annotations.length, 1);                // junk op dropped
  assert.deepEqual(Object.keys(c), ['id', 'time', 'author', 'label', 'text', 'annotations']);
  // junk input repairs, never throws
  const j = S.addComment({ time: 'abc', author: 42, label: null, text: 'hello' });
  assert.ok(j && j.time === 0 && j.author === '42' && j.label === '' && j.text === 'hello');
  const n = S.addComment(null);
  assert.ok(n && n.time === 0 && n.text === '');
  // cap: the 500th+1 comment is refused
  S.newProject();
  for (let i = 0; i < fb.FEEDBACK_LIMITS.pins; i++) assert.ok(S.addComment({ time: i, text: 't' + i }));
  assert.equal(S.addComment({ time: 999, text: 'one too many' }), null);
  assert.equal(S.state.project.comments.length, fb.FEEDBACK_LIMITS.pins);
});

test('removeComment removes by id, reports misses and undoes in one step', () => {
  S.newProject();
  const c = S.addComment({ time: 2, text: 'bye' });
  assert.equal(S.removeComment('nope'), false);
  assert.equal(S.removeComment(c.id), true);
  assert.equal(S.state.project.comments.length, 0);
  assert.equal(S.undo(), true);
  assert.equal(S.state.project.comments.length, 1);
});

test('getCommentsAt returns comments near a time, nearest first, and never seeds', () => {
  S.newProject();
  S.addComment({ time: 10, text: 'a' });
  S.addComment({ time: 10.3, text: 'b' });
  S.addComment({ time: 20, text: 'c' });
  assert.deepEqual(S.getCommentsAt(10.1).map(c => c.text), ['a', 'b']); // 0.1s then 0.2s
  assert.equal(S.getCommentsAt(10.1, 0.15).length, 1);
  assert.equal(S.getCommentsAt(10.1, 5).length, 2);
  assert.deepEqual(S.getCommentsAt('junk'), []);
  assert.equal(S.getCommentsAt(10.1, -1).length, 2); // junk tolerance -> 0.5s default
  // read paths never seed the legacy-absent array
  S.deserialize(LEGACY_PROJECT);
  assert.ok(!('comments' in S.state.project));
  assert.deepEqual(S.getCommentsAt(5), []);
  assert.equal(S.removeComment('x'), false);
  assert.ok(!('comments' in S.state.project), 'a missed delete must not seed either');
});

test('importReviewComments imports, persists annotations, dedupes re-imports in one step', () => {
  S.newProject();
  const parsed = fb.parseReviewDocument(JSON.stringify({
    format: 'novacut-review', version: 1,
    comments: [
      { time: 2, author: 'Alice', label: 'hook', text: 'punchier', id: 'r1' },
      { time: 8, author: 'Bob', text: 'trim this' }
    ],
    annotations: [
      { pinId: 'r1', time: 2, ops: [{ kind: 'rect', x: 0.1, y: 0.1, w: 0.3, h: 0.2 }] },
      { time: 8.5, ops: [{ kind: 'text', x: 0.2, y: 0.2, text: 'here' }] }, // nearest -> Bob
      { time: 99, ops: [] } // orphan
    ]
  }));
  assert.deepEqual(parsed.errors, []);
  const res = S.importReviewComments(parsed.doc);
  assert.equal(res.imported, 2);
  assert.equal(res.skipped, 0);
  assert.equal(S.state.project.comments.length, 2);
  const alice = S.state.project.comments.find(c => c.author === 'Alice');
  const bob = S.state.project.comments.find(c => c.author === 'Bob');
  assert.equal(alice.id, 'r1', 'the doc id survives when it does not collide');
  assert.equal(alice.annotations.length, 1, 'pinId match');
  assert.equal(bob.annotations.length, 1, 'nearest-time match');
  assert.ok(res.warnings.some(w => /orphaned/.test(w)));
  // ONE undo step removes the whole batch
  assert.equal(S.undo(), true);
  assert.equal(S.state.project.comments.length, 0);
  assert.equal(S.redo(), true);
  // re-importing the same file is a no-op (r3 time + author + text dedupe)
  const again = S.importReviewComments(parsed.doc);
  assert.equal(again.imported, 0);
  assert.equal(again.skipped, 2);
  assert.equal(S.state.project.comments.length, 2);
  // dedupe WITHIN one batch (hand-built doc - the parser drops time+author
  // twins itself, the store must still cope)
  const batch = S.importReviewComments({ comments: [
    { time: 3, author: 'X', text: 'same' },
    { time: 3.0001, author: 'X', text: 'same' }  // same r3 time -> duplicate
  ] });
  assert.equal(batch.imported, 1);
  assert.equal(batch.skipped, 1);
  // projectDuration clamps incoming times (mapReviewCommentsToPins convention)
  const clamped = S.importReviewComments({ comments: [{ time: 99, author: 'Y', text: 'far' }] }, { projectDuration: 10 });
  assert.equal(clamped.imported, 1);
  assert.equal(S.state.project.comments.find(c => c.author === 'Y').time, 10);
  // junk docs never throw
  assert.equal(S.importReviewComments(null).imported, 0);
  assert.equal(S.importReviewComments({}).imported, 0);
  // an empty batch on a legacy project never seeds the array
  S.deserialize(LEGACY_PROJECT);
  const empty = S.importReviewComments({ comments: [] });
  assert.equal(empty.imported, 0);
  assert.ok(!('comments' in S.state.project));
});

// ---------- validate.js load path ----------

test('validate.js keeps an absent comments key absent (byte-stable legacy round-trip)', () => {
  // subtitleStyle is spelled out (lowercase hex) so the fixture isolates the
  // comments-key behaviour: normalizeProject is only byte-idempotent once
  // every defaulted section has been normalized once (a pre-existing quirk -
  // the first-pass seeded bgColor keeps its literal case).
  const legacy = {
    tracks: [{ id: 't', kind: 'video', name: 'V', clips: [] }],
    media: [],
    subtitleStyle: { on: true, size: 48, color: '#ffffff', bottom: 60, outline: true,
      bg: false, bgColor: '#ff8fc7', bgOpacity: 0.9, animation: 'fade', uppercase: false, style: 'classic' }
  };
  const p = V.normalizeProject(JSON.stringify(legacy));
  assert.ok(!('comments' in p), 'legacy projects must not grow a comments key');
  const p2 = V.normalizeProject(JSON.parse(JSON.stringify(p)));
  assert.ok(!('comments' in p2), 'the round-trip must not grow one either');
  assert.equal(JSON.stringify(p2), JSON.stringify(p), 'normalize twice must be byte-identical');
  // explicit null == missing; non-array dropped with a warning
  const nullish = V.normalizeProject({ tracks: [{ id: 't', kind: 'video', name: 'V', clips: [] }], media: [], comments: null });
  assert.ok(!('comments' in nullish));
  const junky = V.normalizeProject({ tracks: [{ id: 't', kind: 'video', name: 'V', clips: [] }], media: [], comments: 'nope' });
  assert.ok(!('comments' in junky));
  assert.ok(junky.warnings.some(w => /comments/.test(w)));
});

test('validate.js repairs present comments: caps, ids, annotations, order, trim', () => {
  const p = V.normalizeProject({
    tracks: [{ id: 't', kind: 'video', name: 'V', clips: [] }],
    media: [],
    comments: [
      { time: 9.9, author: 'A'.repeat(60), label: 'L'.repeat(40), text: 'T'.repeat(600) },
      { time: 1, author: 'B', text: 'sorted', id: 'dup' },
      { time: 1.0001, author: 'B', text: 'sorted', id: 'dup' }, // duplicate id -> regenerated
      'junk', // dropped
      { time: 5, author: 'C', text: 'ann', annotations: [
        { kind: 'rect', x: 0.1, y: 0.1, w: 0.2, h: 0.2 },
        { kind: 'nonsense' },      // dropped
        { kind: 'arrow', x1: 0 }   // half arrow dropped
      ] }
    ]
  });
  assert.equal(p.comments.length, 4);
  // time-sorted (r3 makes 1.0001 == 1; tie-break keeps insertion order)
  assert.equal(p.comments[0].author, 'B');
  assert.equal(p.comments[1].author, 'B');
  assert.equal(p.comments[2].author, 'C');
  assert.equal(p.comments[3].time, 9.9);
  // caps match feedback.js
  const a = p.comments[3];
  assert.equal(a.author.length, fb.FEEDBACK_LIMITS.author);
  assert.equal(a.label.length, fb.FEEDBACK_LIMITS.label);
  assert.equal([...a.text].length, fb.FEEDBACK_LIMITS.text);
  // ids are unique; one 'dup' survived, the other was regenerated
  const ids = p.comments.map(c => c.id);
  assert.equal(new Set(ids).size, 4);
  assert.ok(ids.includes('dup'));
  assert.ok(ids.some(id => /^comment_/.test(id)));
  // annotations repaired through the geometry builders
  assert.equal(p.comments[2].annotations.length, 1);
  assert.equal(p.comments[2].annotations[0].kind, 'rect');
  // canonical key order, same as store.js writes
  assert.deepEqual(Object.keys(a), ['id', 'time', 'author', 'label', 'text']);
  assert.ok(p.warnings.some(w => /Review comment/.test(w)));
  // over-cap trims with a warning (multicamGroups precedent)
  const many = V.normalizeProject({
    tracks: [{ id: 't', kind: 'video', name: 'V', clips: [] }],
    media: [],
    comments: Array.from({ length: V.LIMITS.comments + 1 }, (_, i) => ({ time: i, text: 't' + i }))
  });
  assert.equal(many.comments.length, V.LIMITS.comments);
  assert.ok(many.warnings.some(w => /Too many review comments/.test(w)));
});

// ============================================================================
// Sprint 110-A (task-170): Review-Flow Engine - the APPEND-ONLY additions to
// feedback.js (status model N62/N65, frame-grid anchoring, walkthrough model,
// status-chip sheet captions). Every legacy pin above stays untouched; the
// goldens in this section were captured from the PRE-append engine (S110-A
// byte-stability evidence). node:test trap: ALWAYS two-arg test(name, fn).
// ============================================================================

// ---------- COMMENT_STATUSES + status normalization ----------

test('S110 COMMENT_STATUSES is the frozen open/resolved/approved registry', () => {
  assert.deepEqual(fb.COMMENT_STATUSES, ['open', 'resolved', 'approved']);
  assert.ok(Object.isFrozen(fb.COMMENT_STATUSES));
  assert.throws(() => { fb.COMMENT_STATUSES.push('x'); }, TypeError);
  assert.throws(() => { fb.COMMENT_STATUSES[0] = 'x'; }, TypeError);
  assert.deepEqual(fb.COMMENT_STATUSES.slice(), ['open', 'resolved', 'approved'],
    'a failed mutation must not corrupt the registry');
});

test('S110 normalizeFeedbackPin rides status additively (default open rides no key)', () => {
  // v1 shape: no status -> no key, no new warnings (byte-stable pin)
  const v1 = fb.normalizeFeedbackPin({ time: 1.5, author: 'Alice', label: 'hook', text: 'punchier', id: 'c1' });
  assert.deepEqual(v1.pin, { time: 1.5, author: 'Alice', label: 'hook', text: 'punchier', id: 'c1' });
  assert.deepEqual(v1.warnings, []);
  assert.ok(!('status' in v1.pin));
  // explicit 'open' == the documented default -> no key (semantically identical)
  const openPin = fb.normalizeFeedbackPin({ time: 1, author: 'a', text: 't', status: 'open' });
  assert.ok(!('status' in openPin.pin));
  assert.deepEqual(openPin.warnings, []);
  // non-default statuses ride, key LAST (canonical order { time, author, label, text, id?, status? })
  const res = fb.normalizeFeedbackPin({ time: 1, author: 'a', text: 't', status: 'resolved' });
  assert.equal(res.pin.status, 'resolved');
  assert.deepEqual(res.warnings, []);
  assert.deepEqual(Object.keys(res.pin), ['time', 'author', 'label', 'text', 'status']);
  const app = fb.normalizeFeedbackPin({ time: 1, author: 'a', text: 't', id: 'c9', status: 'approved' });
  assert.deepEqual(Object.keys(app.pin), ['time', 'author', 'label', 'text', 'id', 'status']);
  // trimmed valid values ride
  assert.equal(fb.normalizeFeedbackPin({ time: 1, text: 't', status: ' resolved ' }).pin.status, 'resolved');
  // junk statuses repair to the default + warning (never throw, never a key)
  for (const junk of ['bogus', 'RESOLVED', '', '   ', 5, null, {}, true]) {
    const { pin, warnings } = fb.normalizeFeedbackPin({ time: 1, author: 'a', text: 't', status: junk });
    assert.ok(!('status' in pin), `status ${String(junk)} must not ride a key`);
    assert.ok(warnings.some(w => /status/.test(w)), `status ${String(junk)} must warn`);
  }
  // undefined == the v1 default: silent
  const noStatus = fb.normalizeFeedbackPin({ time: 1, author: 'a', text: 't', status: undefined });
  assert.ok(!('status' in noStatus.pin));
  assert.deepEqual(noStatus.warnings, []);
});

test('S110 normalizeFeedbackPins rides status through the per-entry path', () => {
  const { pins, warnings } = fb.normalizeFeedbackPins([
    { time: 2, author: 'b', text: 'second', status: 'resolved' },
    { time: 1, author: 'a', text: 'first' }
  ]);
  assert.deepEqual(pins.map(p => p.time), [1, 2]); // sorting is UNCHANGED by status
  assert.ok(!('status' in pins[0]));
  assert.equal(pins[1].status, 'resolved');
  assert.deepEqual(warnings, []);
  // dedupe is UNCHANGED by status: same r3 time + author still collapses, first wins
  const dup = fb.normalizeFeedbackPins([
    { time: 1, author: 'a', text: 'x', status: 'resolved' },
    { time: 1.0001, author: 'a', text: 'x', status: 'approved' }
  ]);
  assert.equal(dup.pins.length, 1);
  assert.equal(dup.pins[0].status, 'resolved');
  assert.ok(dup.warnings.some(w => /duplicate/i.test(w)));
});

test('S110 v1 round-trip: status-less docs export byte-identically (golden pin)', () => {
  // The PRE-append golden: the exact v1 export a status-less project produced
  // before S110 (captured from the engine, byte-for-byte).
  const LEGACY_EXPORT = '{"format":"novacut-review","version":1,"project":"S110","comments":[{"time":2.5,"author":"Alice","label":"hook","text":"punchier intro","id":"cm1"},{"time":7,"author":"Bob","label":"","text":"trim this","id":"cm2"}],"annotations":[{"pinId":"cm2","time":7,"ops":[{"kind":"rect","x":0.2,"y":0.3,"w":0.4,"h":0.2}]}]}';
  const comments = [
    { id: 'cm1', time: 2.5, author: 'Alice', label: 'hook', text: 'punchier intro' },
    { id: 'cm2', time: 7, author: 'Bob', label: '', text: 'trim this',
      annotations: [{ kind: 'rect', x: 0.2, y: 0.3, w: 0.4, h: 0.2 }] }
  ];
  const built = fb.buildReviewDocument(comments, { project: 'S110' });
  assert.deepEqual(built.warnings, []);
  assert.equal(JSON.stringify(built.doc), LEGACY_EXPORT, 'the v1 export must be byte-identical to the pre-append shape');
  assert.ok(!JSON.stringify(built.doc).includes('status'), 'no status key may leak into a v1 export');
  // build -> parse -> build round-trips byte-identically
  const plain = fb.buildReviewDocument(comments.map(c => ({ ...c, annotations: undefined })), { project: 'S110' });
  const s1 = JSON.stringify(plain.doc);
  const p1 = fb.parseReviewDocument(s1);
  assert.deepEqual(p1.errors, []);
  assert.deepEqual(p1.warnings, []);
  const b2 = fb.buildReviewDocument(p1.doc.comments, { project: 'S110' });
  assert.equal(JSON.stringify(b2.doc), s1, 'build->parse->build must be byte-identical');
  // status rides the round-trip: non-default survives, explicit 'open' stays key-less
  const withStatus = [
    { id: 'x1', time: 2.5, author: 'A', label: 'h', text: 't1', status: 'resolved' },
    { id: 'x2', time: 7, author: 'B', label: '', text: 't2', status: 'approved' },
    { id: 'x3', time: 9, author: 'C', label: '', text: 't3', status: 'open' }
  ];
  const built2 = fb.buildReviewDocument(withStatus);
  assert.equal(built2.doc.comments[0].status, 'resolved');
  assert.equal(built2.doc.comments[1].status, 'approved');
  assert.ok(!('status' in built2.doc.comments[2]), "explicit 'open' serializes as the v1 default (no key)");
  const s2 = JSON.stringify(built2.doc);
  // the status key sits LAST in the serialized comment (canonical key order)
  assert.ok(/"text":"t1","id":"x1","status":"resolved"/.test(s2), s2);
  const p2 = fb.parseReviewDocument(s2);
  assert.deepEqual(p2.errors, []);
  const b3 = fb.buildReviewDocument(p2.doc.comments);
  assert.equal(JSON.stringify(b3.doc), s2, 'the status doc must round-trip byte-identically too');
  // junk status on the build path: warning + omitted (the default)
  const junkStatus = fb.buildReviewDocument([{ time: 1, author: 'a', text: 't', status: 'bogus' }]);
  assert.ok(!('status' in junkStatus.doc.comments[0]));
  assert.ok(junkStatus.warnings.some(w => /status/.test(w)));
});

test('S110 parseReviewDocument accepts v1 files with and without status', () => {
  // a v1 file WITHOUT status: exactly the pre-S110 behavior (no warnings, no key)
  const legacy = fb.parseReviewDocument(JSON.stringify({
    format: 'novacut-review', version: 1,
    comments: [{ time: 1, author: 'a', text: 't' }]
  }));
  assert.deepEqual(legacy.errors, []);
  assert.deepEqual(legacy.warnings, []);
  assert.ok(!('status' in legacy.doc.comments[0]), 'the default open rides no key');
  // a v1 file WITH additive status fields (N65: old readers ignore unknown keys)
  const withStatus = fb.parseReviewDocument(JSON.stringify({
    format: 'novacut-review', version: 1,
    comments: [
      { time: 1, author: 'a', text: 't1', status: 'resolved' },
      { time: 2, author: 'b', text: 't2', status: 'open' },
      { time: 3, author: 'c', text: 't3', status: 'junk' },
      { time: 4, author: 'd', text: 't4', status: 'approved' }
    ]
  }));
  assert.deepEqual(withStatus.errors, []);
  assert.equal(withStatus.doc.comments[0].status, 'resolved');
  assert.ok(!('status' in withStatus.doc.comments[1]), "explicit 'open' stays key-less");
  assert.ok(!('status' in withStatus.doc.comments[2]), 'junk status -> the default open');
  assert.ok(withStatus.warnings.some(w => /not a valid status/.test(w)));
  assert.equal(withStatus.doc.comments[3].status, 'approved');
  // the parser never mutates the input (additive tolerance, not rewriting)
  const rawInput = { format: 'novacut-review', version: 1, comments: [{ time: 1, author: 'a', text: 't', status: 'resolved' }] };
  const snapshot = JSON.stringify(rawInput);
  fb.parseReviewDocument(rawInput);
  assert.equal(JSON.stringify(rawInput), snapshot);
});

// ---------- frame-grid anchoring ----------

test('S110 snapToFrame snaps to the nearest frame, round HALF UP', () => {
  // fps 30: t=1.0 -> grid point 30 -> 1s exactly
  const a = fb.snapToFrame(1, 30);
  assert.equal(a.time, 1);
  assert.deepEqual(a.warnings, []);
  // 0.05s @ 30fps = 1.5 frames -> HALF UP -> grid point 2 -> 2/30
  assert.equal(fb.snapToFrame(0.05, 30).time, 2 / 30);
  // exact half-frame @ fps 16: 1/32s = 0.5 frames -> UP -> grid point 1 -> 1/16 (exact binary)
  const c = fb.snapToFrame(1 / 32, 16);
  assert.equal(c.time, 1 / 16);
  assert.equal(c.time, 0.0625);
  // just under half stays down: 0.49 frames -> grid point 0
  assert.equal(fb.snapToFrame(0.49 / 16, 16).time, 0);
  // negative times clamp to 0 with a warning (house convention, both fps paths)
  const neg = fb.snapToFrame(-2, 30);
  assert.equal(neg.time, 0);
  assert.ok(neg.warnings.some(w => /negative/i.test(w)));
  assert.equal(fb.snapToFrame(-2, 0).time, 0, 'clamping survives the junk-fps degrade too');
  // idempotent: snapping a snapped time is a fixed point (fps 30 is FP-exact here)
  const once = fb.snapToFrame(0.05, 30).time;
  assert.equal(fb.snapToFrame(once, 30).time, once);
  // ...and at a non-binary fps like 29.97 (the reason the result is unrounded)
  const once2997 = fb.snapToFrame(1.234567, 29.97).time;
  assert.ok(Math.abs(fb.snapToFrame(once2997, 29.97).time - once2997) < 1e-12, 'idempotent at 29.97 too');
  assert.notEqual(once2997, Math.round(once2997 * 1000) / 1000, 'r3 would destroy 29.97fps frame accuracy');
});

test('S110 frameIndexOf + framesBetween: consistent pair, symmetric grid distance', () => {
  const i1 = fb.frameIndexOf(1, 30);
  assert.equal(i1.index, 30);
  assert.ok(Number.isInteger(i1.index));
  assert.deepEqual(i1.warnings, []);
  // the pair stays consistent: snapToFrame(t).time === frameIndexOf(t).index / fps
  const t = 1.234567;
  const snap = fb.snapToFrame(t, 30);
  const idx = fb.frameIndexOf(t, 30);
  assert.ok(Math.abs(snap.time - idx.index / 30) < 1e-12);
  // the shared round-half-up convention: 1/32 @ 16 -> index 1
  assert.equal(fb.frameIndexOf(1 / 32, 16).index, 1);
  // framesBetween = |idx(b) - idx(a)|, symmetric
  assert.equal(fb.framesBetween(0, 2, 30).frames, 60);
  assert.equal(fb.framesBetween(2, 0, 30).frames, 60, 'symmetric');
  // the index-difference definition (NOT round(|b-a| * fps)): 0.0166s and
  // 0.0332s @ 30fps are grid points 0 and 1 -> 1 frame, while round(|b-a|*fps)
  // = round(0.498) would wrongly say 0.
  const d1 = fb.framesBetween(0.0166, 0.0332, 30);
  assert.equal(d1.frames, 1);
  assert.equal(d1.frames, Math.abs(fb.frameIndexOf(0.0332, 30).index - fb.frameIndexOf(0.0166, 30).index));
  // snapped endpoints land on exact grid counts
  assert.equal(fb.framesBetween(0, fb.snapToFrame(1, 30).time, 30).frames, 30);
  assert.equal(fb.framesBetween(0, 0, 30).frames, 0);
});

test('S110 frame grid degrades on junk fps: raw input + warnings, never throws', () => {
  for (const junk of [0, -5, NaN, Infinity, undefined, null, 'abc', {}, true, '0', '']) {
    const seen = [];
    const opts = { warn: (m) => seen.push(m) };
    // snapToFrame returns the (time-repaired) RAW INPUT, unsnapped
    const s = fb.snapToFrame(1.5, junk, opts);
    assert.equal(s.time, 1.5, `snapToFrame must return the raw time for fps ${String(junk)}`);
    assert.ok(s.warnings.some(w => /fps/.test(w)), `fps ${String(junk)} must warn`);
    // frameIndexOf / framesBetween degrade to the house junk floor 0
    const i = fb.frameIndexOf(1.5, junk, opts);
    assert.equal(i.index, 0);
    assert.ok(i.warnings.some(w => /fps/.test(w)));
    const d = fb.framesBetween(0, 1.5, junk, opts);
    assert.equal(d.frames, 0);
    assert.ok(d.warnings.some(w => /fps/.test(w)));
    // the opts.warn channel carries every warning (house warnings pattern)
    assert.equal(seen.length, 3, `fps ${String(junk)}: all three calls must forward through opts.warn`);
  }
  // valid numeric-string fps still works (house toNum convention)
  assert.equal(fb.snapToFrame(0.05, '30').time, 2 / 30);
  assert.equal(fb.frameIndexOf(1, '30').index, 30);
  assert.equal(fb.framesBetween(0, 1, '30').frames, 30);
  // junk times repair like the pin path (house convention), warned
  const jt = fb.snapToFrame('abc', 30);
  assert.equal(jt.time, 0);
  assert.ok(jt.warnings.some(w => /time/i.test(w)));
  assert.equal(fb.frameIndexOf(NaN, 30).index, 0);
  assert.equal(fb.framesBetween(-5, 2, 30).frames, fb.framesBetween(0, 2, 30).frames, 'negative endpoints clamp to 0');
  // no-opts calls never throw and never require the callback
  assert.deepEqual(fb.snapToFrame(1, 30).warnings, []);
});

// ---------- walkthrough model ----------

test('S110 walkthroughOrder: time-sorted, stable, id-skipping, deduped', () => {
  const pins = [
    { id: 'b', time: 5, author: 'x', text: 'second' },
    { id: 'a', time: 1, author: 'x', text: 'first' },
    { id: 'c', time: 5, author: 'y', text: 'tie - input order wins' }, // tie with b: b first
    { time: 0, author: 'z', text: 'no id - skipped' },
    null, // non-object - skipped
    { id: 'd', time: 'junk', author: 'q', text: 'junk time counts as 0' },
    { id: 'b', time: 99, author: 'dup', text: 'duplicate id - first wins' }
  ];
  assert.deepEqual(fb.walkthroughOrder(pins), ['d', 'a', 'b', 'c']);
  // non-array -> empty list, never throws
  assert.deepEqual(fb.walkthroughOrder('nope'), []);
  assert.deepEqual(fb.walkthroughOrder(null), []);
  // stable tie-break: an all-equal-time list keeps input order
  const tied = [
    { id: 't2', time: 1 }, { id: 't1', time: 1 }, { id: 't3', time: 1 }
  ];
  assert.deepEqual(fb.walkthroughOrder(tied), ['t2', 't1', 't3']);
});

test('S110 nextPin/prevPin WRAP (cyclic) - the documented choice, pinned', () => {
  const order = ['a', 'b', 'c'];
  // stepping past the last pin wraps to the first; before the first -> the last
  assert.deepEqual(fb.nextPin(order, 'c'), { id: 'a', index: 0 });
  assert.deepEqual(fb.prevPin(order, 'a'), { id: 'c', index: 2 });
  assert.deepEqual(fb.nextPin(order, 'a'), { id: 'b', index: 1 });
  assert.deepEqual(fb.prevPin(order, 'c'), { id: 'b', index: 1 });
  // a single-pin order wraps onto itself
  assert.deepEqual(fb.nextPin(['solo'], 'solo'), { id: 'solo', index: 0 });
  assert.deepEqual(fb.prevPin(['solo'], 'solo'), { id: 'solo', index: 0 });
  // total degradation, never throws: unknown id / junk currentId / junk order / empty
  assert.deepEqual(fb.nextPin(order, 'zzz'), { id: null, index: -1 });
  assert.deepEqual(fb.prevPin(order, 42), { id: null, index: -1 });
  assert.deepEqual(fb.nextPin('nope', 'a'), { id: null, index: -1 });
  assert.deepEqual(fb.prevPin(null, 'a'), { id: null, index: -1 });
  assert.deepEqual(fb.nextPin([], 'a'), { id: null, index: -1 });
});

test('S110 the walkthrough drives every pin exactly once per pass', () => {
  const pins = [{ id: 'p3', time: 3 }, { id: 'p1', time: 1 }, { id: 'p2', time: 2 }];
  const order = fb.walkthroughOrder(pins);
  assert.deepEqual(order, ['p1', 'p2', 'p3']); // input order was NOT p1,p2,p3
  // start at the first pin, walk next until the wrap lands back home
  const visited = [order[0]];
  let step = fb.nextPin(order, order[0]);
  while (step.id !== null && step.index !== 0) {
    visited.push(step.id);
    step = fb.nextPin(order, step.id);
  }
  assert.deepEqual(visited, ['p1', 'p2', 'p3'], 'a full pass visits every pin once');
  assert.deepEqual(fb.nextPin(order, 'p3'), { id: 'p1', index: 0 }, '...then wraps home');
  // the reverse pass mirrors it
  const back = [];
  let rev = fb.prevPin(order, order[order.length - 1]);
  while (rev.id !== null && rev.index !== order.length - 1) {
    back.push(rev.id);
    rev = fb.prevPin(order, rev.id);
  }
  assert.deepEqual(back, ['p2', 'p1'], 'the reverse pass walks back to the first pin');
});

test('S110 setPinStatus is pure: new list, edited pin fresh, input untouched', () => {
  const pins = [
    { id: 'a', time: 1, author: 'x', text: 'first' },
    { id: 'b', time: 2, author: 'y', text: 'second', status: 'resolved' },
    { id: 'c', time: 3, author: 'z', text: 'third', annotations: [{ kind: 'rect', x: 0, y: 0, w: 0.1, h: 0.1 }] }
  ];
  const snapshot = JSON.stringify(pins);
  const res = fb.setPinStatus(pins, 'a', 'approved');
  assert.notEqual(res.pins, pins, 'the result must be a NEW list');
  assert.notEqual(res.pins[0], pins[0], 'the edited pin must be a fresh object');
  assert.equal(res.pins[0].status, 'approved');
  assert.equal(res.pins[0].text, 'first', 'other fields ride untouched');
  assert.deepEqual(res.warnings, []);
  // untouched pins keep their exact content (shared refs documented; mutation is not)
  assert.deepEqual(res.pins[1], pins[1]);
  assert.equal(res.pins[2].annotations.length, 1, "the list shape is the caller's - annotations ride");
  assert.equal(JSON.stringify(pins), snapshot, 'the input must never be mutated');
  // 'open' removes the key (the documented default rides no key)
  const backToOpen = fb.setPinStatus(res.pins, 'b', 'open');
  assert.ok(!('status' in backToOpen.pins[1]), "status 'open' must strip the key");
  assert.equal(JSON.stringify(pins), snapshot, 'still untouched');
  // unknown id: content-unchanged list + warning
  const miss = fb.setPinStatus(pins, 'nope', 'resolved');
  assert.deepEqual(miss.pins, pins, 'unknown id -> the same content');
  assert.notEqual(miss.pins, pins);
  assert.ok(miss.warnings.some(w => /not found/i.test(w)));
  // junk id / junk status repair with warnings, never throw
  const junkId = fb.setPinStatus(pins, 42, 'resolved');
  assert.ok(junkId.warnings.some(w => /not found/i.test(w)));
  assert.deepEqual(junkId.pins, pins);
  const junkStatus = fb.setPinStatus(pins, 'a', 'bogus');
  assert.ok(junkStatus.warnings.some(w => /status/.test(w)));
  assert.ok(!('status' in junkStatus.pins[0]), 'junk status -> the default open (no key)');
  assert.deepEqual(junkStatus.pins, pins, 'content unchanged (a had no status)');
  // junk list
  const bad = fb.setPinStatus('nope', 'a', 'resolved');
  assert.deepEqual(bad.pins, []);
  assert.ok(bad.warnings.length >= 1);
});

test('S110 reviewSummary counts buckets + integer progressPct', () => {
  const pins = [
    { id: 'a', time: 1, status: 'open' },
    { id: 'b', time: 2 },                    // missing status -> open
    { id: 'c', time: 3, status: 'resolved' },
    { id: 'd', time: 4, status: 'approved' },
    { id: 'e', time: 5, status: 'bogus' }    // junk status -> open bucket
  ];
  assert.deepEqual(fb.reviewSummary(pins), { total: 5, open: 3, resolved: 1, approved: 1, progressPct: 40 });
  // rounding: 1/3 -> 33.33 -> 33; 2/3 -> 66.67 -> 67
  assert.equal(fb.reviewSummary([{ status: 'resolved' }, { time: 1 }, { time: 2 }]).progressPct, 33);
  assert.equal(fb.reviewSummary([{ status: 'resolved' }, { status: 'approved' }, { time: 1 }]).progressPct, 67);
  // all done -> 100
  assert.equal(fb.reviewSummary([{ status: 'resolved' }, { status: 'approved' }]).progressPct, 100);
  // 0 pins -> all zeros, progressPct 0 (never NaN)
  assert.deepEqual(fb.reviewSummary([]), { total: 0, open: 0, resolved: 0, approved: 0, progressPct: 0 });
  // junk list -> zeros, never throws
  assert.deepEqual(fb.reviewSummary('nope'), { total: 0, open: 0, resolved: 0, approved: 0, progressPct: 0 });
  // junk entries count as open (the conservative unresolved bucket)
  assert.equal(fb.reviewSummary([null, 5, 'x']).open, 3);
});

// ---------- contact-sheet status-chip caption mode ----------

test('S110 contactSheetLayout legacy output is byte-identical (golden pin)', () => {
  // Goldens captured from the PRE-append engine (S110-A evidence): the exact
  // layout objects contactSheetLayout returned before the status-chip mode.
  const LEGACY_10 = { cells: [
    { x: 16, y: 16, w: 146, h: 82.125, col: 0, row: 0 },
    { x: 170, y: 16, w: 146, h: 82.125, col: 1, row: 0 },
    { x: 324, y: 16, w: 146, h: 82.125, col: 2, row: 0 },
    { x: 478, y: 16, w: 146, h: 82.125, col: 3, row: 0 },
    { x: 16, y: 106.125, w: 146, h: 82.125, col: 0, row: 1 },
    { x: 170, y: 106.125, w: 146, h: 82.125, col: 1, row: 1 },
    { x: 324, y: 106.125, w: 146, h: 82.125, col: 2, row: 1 },
    { x: 478, y: 106.125, w: 146, h: 82.125, col: 3, row: 1 },
    { x: 16, y: 196.25, w: 146, h: 82.125, col: 0, row: 2 },
    { x: 170, y: 196.25, w: 146, h: 82.125, col: 1, row: 2 }
  ], width: 640, height: 294.375, warnings: [] };
  const LEGACY_3 = { cells: [
    { x: 16, y: 16, w: 140, h: 78.75, col: 0, row: 0 },
    { x: 164, y: 16, w: 140, h: 78.75, col: 1, row: 0 },
    { x: 16, y: 102.75, w: 140, h: 78.75, col: 0, row: 1 }
  ], width: 320, height: 197.5, warnings: [] };
  const LEGACY_0 = { cells: [], width: 320, height: 32, warnings: [] };
  const input10 = { count: 10, frameW: 640, frameH: 360, gap: 8, margin: 16 };
  assert.deepEqual(fb.contactSheetLayout(input10), LEGACY_10);
  assert.deepEqual(fb.contactSheetLayout({ count: 3, frameW: 320, frameH: 180 }), LEGACY_3);
  assert.deepEqual(fb.contactSheetLayout({ count: 0 }), LEGACY_0);
  // the additive opts paths default to the legacy output: omitted / {} /
  // statusChips:false / null are all byte-identical to the 1-arg call
  assert.deepEqual(fb.contactSheetLayout(input10, {}), LEGACY_10);
  assert.deepEqual(fb.contactSheetLayout(input10, { statusChips: false }), LEGACY_10);
  assert.deepEqual(fb.contactSheetLayout(input10, null), LEGACY_10);
  // junk statusChips: refused with a warning, mode stays off (geometry legacy)
  const junkFlag = fb.contactSheetLayout({ count: 3, frameW: 320, frameH: 180 }, { statusChips: 'yes' });
  assert.deepEqual(
    { cells: junkFlag.cells, width: junkFlag.width, height: junkFlag.height },
    { cells: LEGACY_3.cells, width: LEGACY_3.width, height: LEGACY_3.height },
    'junk statusChips keeps the legacy geometry');
  assert.deepEqual(junkFlag.warnings, ['statusChips "yes" is not true; caption mode off'],
    'the only warning is the refused flag');
});

test('S110 contactSheetLayout status-chip mode adds caption segments (additive)', () => {
  // Goldens captured post-append; the legacy path stays byte-identical (above).
  const r3x = (x) => Math.round(x * 1000) / 1000;
  const input = { count: 3, frameW: 320, frameH: 180 };
  const legacy = fb.contactSheetLayout(input);
  const chips = fb.contactSheetLayout(input, { statusChips: true });
  assert.deepEqual(chips.warnings, []);
  assert.deepEqual(chips, fb.contactSheetLayout(input, { statusChips: true }), 'deterministic');
  assert.equal(chips.cells.length, 3);
  // width unchanged; every cell keeps its legacy fields + a caption segment
  assert.equal(chips.width, legacy.width);
  const captionH = chips.cells[0].caption.h;
  assert.equal(captionH, 11.813, 'default band = r3(0.15 * cellH) = r3(0.15 * 78.75)');
  assert.equal(captionH, r3x(Math.max(1, legacy.cells[0].h * 0.15)), 'the ratio formula holds');
  for (const cell of chips.cells) {
    assert.ok(cell.caption, 'caption segment present');
    assert.equal(cell.caption.x, cell.x);
    assert.equal(cell.caption.w, cell.w);
    assert.equal(cell.caption.h, captionH);
    assert.equal(cell.caption.y, r3x(cell.y + cell.h), 'the band sits directly under the frame area');
  }
  // row 0 stays put; row 1 re-spaces by exactly cellH + captionH + gap
  assert.equal(chips.cells[0].y, 16);
  assert.equal(chips.cells[0].caption.y, 94.75, '16 + 78.75');
  assert.equal(chips.cells[2].y, 114.563, '16 + 1 * (78.75 + 11.813 + 8)');
  assert.equal(chips.cells[2].caption.y, 193.313, '114.563 + 78.75');
  // height grows by exactly rows * captionH (2 rows for 3 cells, auto-cols 2)
  assert.equal(chips.height, 221.126);
  assert.equal(chips.height, r3x(legacy.height + 2 * captionH), 'legacy height + rows * band');
  // opts.captionHeight overrides the band (junk override -> default + warning)
  const tall = fb.contactSheetLayout(input, { statusChips: true, captionHeight: 24 });
  assert.equal(tall.cells[0].caption.h, 24);
  assert.equal(tall.height, 245.5, '32 + 2 * (78.75 + 24) + 8');
  const junkOverride = fb.contactSheetLayout(input, { statusChips: true, captionHeight: -3 });
  assert.ok(junkOverride.warnings.some(w => /captionHeight/.test(w)));
  assert.equal(junkOverride.cells[0].caption.h, captionH, 'junk override falls back to the ratio default');
  // count 0: the empty sheet is the same in both modes (no cells, no bands)
  assert.deepEqual(fb.contactSheetLayout({ count: 0 }, { statusChips: true }),
    { cells: [], width: 320, height: 32, warnings: [] });
});