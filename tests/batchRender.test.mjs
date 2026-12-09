// tests/batchRender.test.mjs - unit tests for the Unattended Batch Render
// pure engine (renderer/js/batchRender.js, Sprint 57A, task-94). Fully
// hermetic: synthetic lists built inline, fake handlers stand in for ffmpeg,
// no DOM, no files spawned. NOT registered in package.json (run via
// `node --test tests/batchRender.test.mjs` directly).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import nodePath from 'node:path';
import { core } from './helpers.mjs';

const B = await core('batchRender');
const { BATCH_STATUSES, buildBatchRun, runBatch, runSummary, resumeFromFailure } = B;

// ---------- inline fixtures ----------

// A compList entry: the S8/queueModel v2 job shape the batch composes with.
const entry = (id, extra = {}) => ({
  id, label: `label-${id}`, path: `C:\\out\\${id}.mp4`,
  settings: { format: 'mp4', quality: 'high' }, ...extra
});
const ids = (arr) => arr.map(j => j.id);
const planIds = (plan) => plan.map(s => s.id);
const resultIds = (results) => results.map(r => r.id);
const deepFreeze = (v) => {
  if (v && typeof v === 'object' && !Object.isFrozen(v)) {
    Object.freeze(v);
    for (const k of Object.keys(v)) deepFreeze(v[k]);
  }
  return v;
};
// A scripted fake executor: returns the per-id outcome from a map; 'throw:x'
// throws, { ok:false } fails with the mapped error, anything else succeeds.
const fakeHandler = (outcomes) => ({
  execute: async (step) => {
    const o = outcomes[step.id];
    if (typeof o === 'string' && o.startsWith('throw:')) throw new Error(o.slice(6));
    if (o && typeof o === 'object') return o;
    return { ok: true };
  }
});

// ---------- BATCH_STATUSES ----------

test('BATCH_STATUSES is the frozen status list', () => {
  assert.deepEqual(BATCH_STATUSES, ['succeeded', 'failed', 'skipped']);
  assert.ok(Object.isFrozen(BATCH_STATUSES));
});

// ---------- buildBatchRun: ordering composes with queueModel ----------

test('buildBatchRun: priority tiers high -> normal -> low, stable within a tier', () => {
  const items = [
    entry('a', { priority: 'low' }),
    entry('b', { priority: 'high' }),
    entry('c'), // no priority -> normal
    entry('d', { priority: 'low' }),
    entry('e', { priority: 'high' })
  ];
  const run = buildBatchRun(items);
  assert.equal(run.ok, true);
  assert.deepEqual(planIds(run.plan), ['b', 'e', 'c', 'a', 'd']);
  assert.deepEqual(run.plan.map(s => s.seq), [0, 1, 2, 3, 4]);
  assert.deepEqual(run.warnings, []);
});

test('buildBatchRun: dependencies order the batch (dep before dependent)', () => {
  const items = [
    entry('master'),
    entry('short-1', { dependsOn: ['master'] }),
    entry('short-2', { dependsOn: ['master'] })
  ];
  const run = buildBatchRun(items);
  assert.equal(run.ok, true);
  const order = planIds(run.plan);
  assert.equal(order[0], 'master');
  assert.deepEqual(order.slice(1).sort(), ['short-1', 'short-2']);
});

test('buildBatchRun: a LOW-priority dep still runs before a HIGH-priority dependent', () => {
  // Priority picks among READY jobs; a blocked high-priority job waits.
  const items = [
    entry('base', { priority: 'low' }),
    entry('urgent', { priority: 'high', dependsOn: ['base'] })
  ];
  const run = buildBatchRun(items);
  assert.deepEqual(planIds(run.plan), ['base', 'urgent']);
});

test('buildBatchRun: a dependency CYCLE refuses the whole batch (queueModel policy)', () => {
  const items = [
    entry('x', { dependsOn: ['y'] }),
    entry('y', { dependsOn: ['x'] })
  ];
  const run = buildBatchRun(items);
  assert.equal(run.ok, false);
  assert.deepEqual(run.plan, []);
  assert.match(run.error, /dependency cycle refused/);
  assert.deepEqual(run.cycle, ['x', 'y', 'x']);
});

test('buildBatchRun: self-dependency is refused too', () => {
  const run = buildBatchRun([entry('solo', { dependsOn: ['solo'] })]);
  assert.equal(run.ok, false);
  assert.deepEqual(run.cycle, ['solo', 'solo']);
});

// ---------- buildBatchRun: junk tolerance ----------

test('buildBatchRun: non-array list refuses with a warning', () => {
  const warnings = [];
  const run = buildBatchRun('not-a-list', { warnings });
  assert.equal(run.ok, false);
  assert.deepEqual(run.plan, []);
  assert.match(run.error, /batch list must be an array/);
  assert.deepEqual(warnings, ['batch list must be an array']); // opts sink rides
});

test('buildBatchRun: junk entries are dropped with warnings', () => {
  const warnings = [];
  const run = buildBatchRun(
    [null, 42, [], entry('ok'), 'junk', entry('also-ok')],
    { warnings }
  );
  assert.equal(run.ok, true);
  assert.deepEqual(planIds(run.plan), ['ok', 'also-ok']);
  assert.equal(warnings.filter(w => /is not an object - dropped/.test(w)).length, 4); // null, 42, [], 'junk'
});

test('buildBatchRun: id-less entries get a deterministic synthesized item-N id + warning', () => {
  const warnings = [];
  // A projectList shape: { name, ... } with no id of its own.
  const items = [
    { name: 'Project A', tracks: [] },
    entry('named'),
    { name: 'Project B' }
  ];
  const run = buildBatchRun(items, { warnings });
  assert.equal(run.ok, true);
  assert.deepEqual(planIds(run.plan), ['item-0', 'named', 'item-2']);
  assert.equal(warnings.filter(w => /has no usable id - synthesized/.test(w)).length, 2);
  // Labels fall back to the project name for reports/events.
  assert.equal(run.plan[0].label, 'Project A');
  assert.equal(run.plan[2].label, 'Project B');
  // Deterministic: same list -> same synthesized ids.
  assert.deepEqual(planIds(buildBatchRun(items).plan), planIds(run.plan));
});

test('buildBatchRun: duplicate ids - first wins, later dropped + warned', () => {
  const warnings = [];
  const run = buildBatchRun([entry('dup', { label: 'first' }), entry('dup', { label: 'second' })], { warnings });
  assert.deepEqual(planIds(run.plan), ['dup']);
  assert.equal(run.plan[0].job.label, 'first');
  assert.match(warnings.find(w => /duplicate entry id "dup"/.test(w)) || '', /first occurrence wins/);
});

test('buildBatchRun: junk priority normalises to normal + warning', () => {
  const warnings = [];
  const run = buildBatchRun([entry('a', { priority: 'urgent' }), entry('b', { priority: 'high' })], { warnings });
  assert.equal(run.plan.find(s => s.id === 'a').priority, 'normal');
  assert.equal(run.plan.find(s => s.id === 'b').priority, 'high');
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /unknown priority "urgent"/);
});

test('buildBatchRun: junk dependsOn is tolerated (missing dep = warning + edge dropped)', () => {
  const warnings = [];
  const run = buildBatchRun(
    [entry('a', { dependsOn: 'not-an-array' }), entry('b', { dependsOn: ['ghost', 7, ' a ', 'a'] })],
    { warnings }
  );
  assert.equal(run.ok, true);
  // 'not-an-array' -> no deps; 'ghost' missing -> edge dropped with the
  // queueModel MISSING-DEP warning; ' a ' trims to 'a'; duplicate dep deduped.
  assert.deepEqual(planIds(run.plan), ['a', 'b']); // a is unblocked, so first
  assert.match(warnings.find(w => /dependsOn is not an array/.test(w)) || '', /treated as no dependencies/);
  assert.match(warnings.find(w => /depends on unknown job "ghost"/.test(w)) || '', /dependency ignored/);
  assert.deepEqual(run.plan.find(s => s.id === 'b').dependsOn, ['ghost', 'a']);
});

test('buildBatchRun: empty list is a valid empty batch', () => {
  const run = buildBatchRun([]);
  assert.equal(run.ok, true);
  assert.deepEqual(run.plan, []);
  assert.deepEqual(run.warnings, []);
});

// ---------- runBatch: happy path + events ----------

test('runBatch: a buildBatchRun plan runs to completion, in plan order', async () => {
  const run = buildBatchRun([entry('a'), entry('b'), entry('c')]);
  const events = [];
  const results = await runBatch(run, {
    execute: async () => ({ ok: true }),
    onEvent: (e) => events.push(e)
  });
  assert.deepEqual(resultIds(results), ['a', 'b', 'c']);
  assert.ok(results.every(r => r.status === 'succeeded' && r.error === null));
  assert.deepEqual(events.map(e => e.type), [
    'run-start',
    'job-start', 'job-settle',
    'job-start', 'job-settle',
    'job-start', 'job-settle',
    'run-end'
  ]);
  assert.equal(events[0].total, 3);
  assert.deepEqual(
    { succeeded: events.at(-1).succeeded, failed: events.at(-1).failed, skipped: events.at(-1).skipped },
    { succeeded: 3, failed: 0, skipped: 0 }
  );
});

test('runBatch: results carry the plan metadata + the ORIGINAL job reference', async () => {
  const a = entry('a', { priority: 'high', dependsOn: [] });
  const run = buildBatchRun([a]);
  const results = await runBatch(run, { execute: async () => ({ ok: true }) });
  assert.equal(results[0].job, a); // same reference, never copied
  assert.equal(results[0].priority, 'high');
  assert.deepEqual(results[0].dependsOn, []);
});

// ---------- runBatch: failure-capture-and-continue ----------

test('runBatch: a THROWING job is captured as failed and the run CONTINUES', async () => {
  const run = buildBatchRun([entry('a'), entry('b'), entry('c')]);
  const started = [];
  const results = await runBatch(run, {
    execute: async (step) => {
      started.push(step.id);
      if (step.id === 'b') throw new Error('ffmpeg exited 1');
      return { ok: true };
    }
  });
  assert.deepEqual(started, ['a', 'b', 'c']); // c still ran: no abort
  assert.deepEqual(results.map(r => [r.id, r.status]), [
    ['a', 'succeeded'], ['b', 'failed'], ['c', 'succeeded']
  ]);
  assert.equal(results[1].error, 'ffmpeg exited 1');
});

test('runBatch: { ok:false, error } return is captured as failed; junk errors get a default', async () => {
  const run = buildBatchRun([entry('a'), entry('b')]);
  const results = await runBatch(run, {
    execute: async (step) => step.id === 'a' ? { ok: false, error: 'disk full' } : { ok: false }
  });
  assert.equal(results[0].status, 'failed');
  assert.equal(results[0].error, 'disk full');
  assert.equal(results[1].status, 'failed');
  assert.match(results[1].error, /job "b" failed/);
});

test('runBatch: a failed dep SKIPS its dependent (execute never called), transitively', async () => {
  const items = [
    entry('base'),
    entry('mid', { dependsOn: ['base'] }),
    entry('leaf', { dependsOn: ['mid'] }),
    entry('free')
  ];
  const run = buildBatchRun(items);
  const called = [];
  const results = await runBatch(run, {
    execute: async (step) => {
      called.push(step.id);
      if (step.id === 'base') throw new Error('boom');
      return { ok: true };
    }
  });
  assert.deepEqual(called, ['base', 'free']); // mid + leaf never executed
  assert.deepEqual(results.map(r => [r.id, r.status]), [
    ['base', 'failed'], ['mid', 'skipped'], ['leaf', 'skipped'], ['free', 'succeeded']
  ]);
  assert.match(results[1].error, /dependency "base" is failed/);
  assert.match(results[2].error, /dependency "mid" is skipped/); // transitive
});

test('runBatch: a dep MISSING from the run is treated as satisfied (MISSING-DEP-IN-RUN)', async () => {
  // 'gone' was dropped at plan time (queueModel MISSING-DEP POLICY), so the
  // resume case works: a dep id absent from this run never deadlocks it.
  const items = [entry('x', { dependsOn: ['gone'] })];
  const run = buildBatchRun(items);
  // 'gone' is missing from the run entirely -> MISSING-DEP-IN-RUN: satisfied.
  const results = await runBatch(run, { execute: async () => ({ ok: true }) });
  assert.deepEqual(results.map(r => [r.id, r.status]), [['x', 'succeeded']]);
});

test('runBatch: missing execute handler skips every job as data, never throws', async () => {
  const run = buildBatchRun([entry('a'), entry('b')]);
  const results = await runBatch(run, {});
  assert.deepEqual(results.map(r => [r.id, r.status]), [['a', 'skipped'], ['b', 'skipped']]);
  assert.equal(results[0].error, 'no execute handler provided');
});

test('runBatch: a broken onEvent listener never stalls the run', async () => {
  const run = buildBatchRun([entry('a'), entry('b')]);
  const results = await runBatch(run, {
    execute: async () => ({ ok: true }),
    onEvent: () => { throw new Error('listener exploded'); }
  });
  assert.deepEqual(resultIds(results), ['a', 'b']);
  assert.ok(results.every(r => r.status === 'succeeded'));
});

test('runBatch: invalid plans return [] with warning events, never throw', async () => {
  for (const bad of [null, undefined, 42, 'plan', {}, { ok: false, error: 'cycle refused' }, { ok: true }]) {
    const events = [];
    const results = await runBatch(bad, { onEvent: (e) => events.push(e), execute: async () => ({ ok: true }) });
    assert.deepEqual(results, [], `expected [] for ${JSON.stringify(bad)}`);
    assert.ok(events.some(e => e.type === 'warning'), `expected a warning event for ${JSON.stringify(bad)}`);
  }
  // A refused buildBatchRun plan (cycle) feeds straight in as []:
  const cyclic = buildBatchRun([entry('x', { dependsOn: ['y'] }), entry('y', { dependsOn: ['x'] })]);
  assert.deepEqual(await runBatch(cyclic, { execute: async () => ({ ok: true }) }), []);
});

// ---------- runSummary ----------

test('runSummary: counts + errors detail list for failed jobs', () => {
  const results = [
    { id: 'a', status: 'succeeded', error: null },
    { id: 'b', status: 'failed', error: 'ffmpeg exited 1' },
    { id: 'c', status: 'skipped', error: 'dependency "b" is failed' },
    { id: 'd', status: 'succeeded', error: null },
    { id: 'e', status: 'failed' } // error-less failure still reported
  ];
  const s = runSummary(results);
  assert.deepEqual(s, {
    succeeded: 2, failed: 2, skipped: 1,
    errors: [
      { id: 'b', label: 'b', error: 'ffmpeg exited 1' },
      { id: 'e', label: 'e', error: 'failed' }
    ]
  });
});

test('runSummary: junk input -> zeroed report, never throws', () => {
  assert.deepEqual(runSummary(null), { succeeded: 0, failed: 0, skipped: 0, errors: [] });
  assert.deepEqual(runSummary('nope'), { succeeded: 0, failed: 0, skipped: 0, errors: [] });
  assert.deepEqual(runSummary([null, 3, 'x', { status: 'weird' }]), { succeeded: 0, failed: 0, skipped: 0, errors: [] });
  assert.deepEqual(runSummary([]), { succeeded: 0, failed: 0, skipped: 0, errors: [] });
});

// ---------- resumeFromFailure ----------

test('resumeFromFailure: failed + skipped jobs in order, succeeded excluded', async () => {
  const items = [
    entry('a'),
    entry('b'),
    entry('c', { dependsOn: ['b'] }),
    entry('d')
  ];
  const run = buildBatchRun(items);
  const results = await runBatch(run, fakeHandler({ b: 'throw:nope' }));
  const remaining = resumeFromFailure(results);
  // b failed; c skipped (dep b failed); a + d succeeded and are NOT resumed.
  assert.deepEqual(planIds(remaining), ['b', 'c']);
  assert.deepEqual(remaining.map(s => s.seq), [0, 1]);
  assert.equal(remaining[0].job, results[1].job); // original entry reference kept
  assert.deepEqual(remaining[0].dependsOn, []);
  assert.deepEqual(remaining[1].dependsOn, ['b']); // dep edge preserved for re-planning
});

test('resumeFromFailure: replaying the remaining plan finishes the batch', async () => {
  const items = [entry('a'), entry('b'), entry('c', { dependsOn: ['b'] })];
  const run = buildBatchRun(items);
  const first = await runBatch(run, fakeHandler({ b: 'throw:nope' }));
  const remaining = resumeFromFailure(first);
  // Second pass: b now succeeds, so c (previously skipped) runs too.
  const second = await runBatch(remaining, fakeHandler({}));
  assert.deepEqual(second.map(r => [r.id, r.status]), [['b', 'succeeded'], ['c', 'succeeded']]);
  const merged = [...first.filter(r => r.status === 'succeeded'), ...second];
  assert.deepEqual(runSummary(merged).errors, []);
  assert.equal(runSummary(merged).succeeded, 3);
});

test('resumeFromFailure: a skipped job whose dep already succeeded re-runs', async () => {
  // Skip via a failed dep, then resume with the dep FIXED in an earlier
  // position of the same resume plan (plan order keeps deps first).
  const items = [entry('base'), entry('mid', { dependsOn: ['base'] })];
  const run = buildBatchRun(items);
  const results = await runBatch(run, fakeHandler({ base: 'throw:x' }));
  const remaining = resumeFromFailure(results);
  assert.deepEqual(planIds(remaining), ['base', 'mid']);
  const second = await runBatch(remaining, fakeHandler({}));
  assert.deepEqual(second.map(r => r.status), ['succeeded', 'succeeded']);
});

test('resumeFromFailure: junk/empty input -> []', () => {
  assert.deepEqual(resumeFromFailure(null), []);
  assert.deepEqual(resumeFromFailure('nope'), []);
  assert.deepEqual(resumeFromFailure([]), []);
  assert.deepEqual(resumeFromFailure([null, 5, { status: 'succeeded', id: 'ok' }, { status: 'failed' }]), []);
});

// ---------- determinism ----------

test('determinism: identical inputs produce byte-identical outputs', async () => {
  const items = [
    entry('m', { priority: 'high' }),
    entry('s1', { dependsOn: ['m'], priority: 'low' }),
    entry('s2'),
    { name: 'NoId' }
  ];
  const snapshot = JSON.stringify(items);
  const r1 = buildBatchRun(items);
  const r2 = buildBatchRun(items);
  assert.deepEqual(r1, r2);
  assert.equal(JSON.stringify(items), snapshot); // inputs untouched

  const handler = fakeHandler({ s2: 'throw:flake' });
  const run1 = await runBatch(r1, handler);
  const run2 = await runBatch(r1, handler);
  assert.deepEqual(run1, run2);
  assert.deepEqual(runSummary(run1), runSummary(run2));
  assert.deepEqual(resumeFromFailure(run1), resumeFromFailure(run2));
});

// ---------- purity / frozen inputs ----------

test('purity: frozen inputs work; outputs are fresh; inputs never mutated', async () => {
  const items = deepFreeze([
    entry('a', { dependsOn: ['b'] }),
    entry('b', { priority: 'high' }),
    entry('c')
  ]);
  const before = JSON.stringify(items);
  const run = buildBatchRun(items);
  assert.equal(run.ok, true);
  assert.notEqual(run.plan, items); // fresh array
  assert.ok(run.plan.every(s => !Object.isFrozen(s))); // steps are fresh objects
  const results = await runBatch(run, fakeHandler({}));
  assert.notEqual(results, run.plan);
  assert.equal(JSON.stringify(items), before); // nothing written to the input
  // Frozen results feed resume fine (resume reads, never writes):
  deepFreeze(results);
  const remaining = resumeFromFailure(results);
  assert.deepEqual(remaining, []); // all succeeded
});

// ---------- unattended contract ----------

test('unattended contract: the module has no dialog/DOM/node paths', () => {
  const src = fs.readFileSync(nodePath.resolve('renderer', 'js', 'batchRender.js'), 'utf8');
  for (const forbidden of ['window.', 'document.', 'alert(', 'confirm(', 'prompt(', 'require(']) {
    assert.ok(!src.includes(forbidden), `batchRender.js must not contain "${forbidden}"`);
  }
  // Its only import is the read-only queueModel composition (no node: imports).
  const imports = [...src.matchAll(/import\s+.*?from\s+'([^']+)'/g)].map(m => m[1]);
  assert.deepEqual(imports, ['./queueModel.js']);
  assert.ok(!/^import .*from 'node:/m.test(src), 'no node: imports');
});