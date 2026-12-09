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