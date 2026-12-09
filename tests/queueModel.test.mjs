// tests/queueModel.test.mjs - unit tests for the Render Queue v2 pure engine
// (renderer/js/queueModel.js, Sprint 53A, task-90). Fully hermetic: synthetic
// job lists built inline, no ffmpeg, no DOM, no files touched. NOT registered
// in package.json (run via `node --test tests/queueModel.test.mjs` directly).
import test from 'node:test';
import assert from 'node:assert/strict';
import { core } from './helpers.mjs';

const Q = await core('queueModel');
const { QUEUE_PRIORITIES, normalizePriority, orderJobs, resolveDependencies, blockedBy } = Q;

// ---------- inline fixtures ----------

// An S8-shaped exporter job with the v2 additions (priority, dependsOn).
const job = (id, extra = {}) => ({
  id, label: `label-${id}`, path: `C:\\out\\${id}.mp4`,
  settings: { format: 'mp4', quality: 'high' },
  status: 'queued', pct: 0, error: null, ...extra
});
const ids = (arr) => arr.map(j => j.id);
const deepFreeze = (v) => {
  if (v && typeof v === 'object' && !Object.isFrozen(v)) {
    Object.freeze(v);
    for (const k of Object.keys(v)) deepFreeze(v[k]);
  }
  return v;
};

// ---------- QUEUE_PRIORITIES / normalizePriority ----------

test('QUEUE_PRIORITIES is the frozen high->normal->low tier order', () => {
  assert.deepEqual(QUEUE_PRIORITIES, ['high', 'normal', 'low']);
  assert.ok(Object.isFrozen(QUEUE_PRIORITIES));
});

test('normalizePriority: known tiers pass through, junk -> normal', () => {
  assert.equal(normalizePriority('high'), 'high');
  assert.equal(normalizePriority('normal'), 'normal');
  assert.equal(normalizePriority('low'), 'low');
  assert.equal(normalizePriority('urgent'), 'normal');
  assert.equal(normalizePriority('HIGH'), 'normal'); // case-sensitive: junk
  assert.equal(normalizePriority(null), 'normal');
  assert.equal(normalizePriority(undefined), 'normal');
  assert.equal(normalizePriority(2), 'normal');
  assert.equal(normalizePriority({}), 'normal');
  // prototype-pollution guard: hasOwnProperty check, not a bare lookup
  assert.equal(normalizePriority('constructor'), 'normal');
  assert.equal(normalizePriority('toString'), 'normal');
});

// ---------- orderJobs: priority ordering ----------

test('orderJobs: high -> normal -> low tiers', () => {
  const jobs = [
    job('a', { priority: 'low' }),
    job('b', { priority: 'high' }),
    job('c'), // no priority -> normal
    job('d', { priority: 'low' }),
    job('e', { priority: 'high' })
  ];
  assert.deepEqual(ids(orderJobs(jobs)), ['b', 'e', 'c', 'a', 'd']);
});

test('orderJobs: STABLE within a tier by enqueue order', () => {
  const jobs = [
    job('l1', { priority: 'low' }),
    job('h1', { priority: 'high' }),
    job('n1'),
    job('l2', { priority: 'low' }),
    job('n2'),
    job('h2', { priority: 'high' }),
    job('l3', { priority: 'low' })
  ];
  // high: h1, h2 (enqueue order); normal: n1, n2; low: l1, l2, l3
  assert.deepEqual(ids(orderJobs(jobs)), ['h1', 'h2', 'n1', 'n2', 'l1', 'l2', 'l3']);
});

test('orderJobs: junk priority normalises to the normal tier + warning', () => {
  const warnings = [];
  const jobs = [
    job('a', { priority: 'urgent' }),
    job('b', { priority: 'high' }),
    job('c', { priority: null })
  ];
  assert.deepEqual(ids(orderJobs(jobs, { warnings })), ['b', 'a', 'c']);
  assert.equal(warnings.length, 2); // 'urgent' + null warned; absent priority silent
  assert.match(warnings[0], /unknown priority "urgent"/);
  assert.match(warnings[1], /unknown priority null/);
});

test('orderJobs: unknown/absent priority is silent (S8 jobs have none)', () => {
  const warnings = [];
  const jobs = [job('a'), job('b', { priority: 'low' })];
  assert.deepEqual(ids(orderJobs(jobs, { warnings })), ['a', 'b']);
  assert.deepEqual(warnings, []);
});

test('orderJobs: returns a FRESH array of the SAME job references', () => {
  const a = job('a', { priority: 'low' });
  const b = job('b', { priority: 'high' });
  const jobs = [a, b];
  const out = orderJobs(jobs);
  assert.notEqual(out, jobs);
  assert.equal(out[0], b);
  assert.equal(out[1], a);
});

test('orderJobs: dependsOn does NOT affect priority ordering', () => {
  // 'low' job with deps still sits below a 'high' job with no deps:
  // ordering is priority-only; dependencies are resolveDependencies' job.
  const jobs = [
    job('dep-target'),
    job('later', { priority: 'low', dependsOn: ['dep-target'] }),
    job('urgent', { priority: 'high' })
  ];
  assert.deepEqual(ids(orderJobs(jobs)), ['urgent', 'dep-target', 'later']);
});

// ---------- orderJobs: junk tolerance ----------

test('orderJobs: non-array input -> empty list, no throw', () => {
  const warnings = [];
  assert.deepEqual(orderJobs(null, { warnings }), []);
  assert.deepEqual(orderJobs(undefined), []);
  assert.deepEqual(orderJobs('not an array'), []);
  assert.deepEqual(orderJobs({ 0: job('a') }), []);
  assert.match(warnings[0], /jobs must be an array/);
});

test('orderJobs: junk entries dropped with warnings, valid jobs kept', () => {
  const warnings = [];
  const jobs = [
    null,
    job('keep'),
    'a string',
    [],                       // array is not a job object
    { id: '' },               // empty id
    { id: 42 },               // non-string id
    job('keep2', { priority: 'high' })
  ];
  assert.deepEqual(ids(orderJobs(jobs, { warnings })), ['keep2', 'keep']);
  assert.equal(warnings.length, 5); // null, string, array, empty id, numeric id
  for (const w of warnings) assert.equal(typeof w, 'string');
});

test('orderJobs: duplicate ids - first occurrence wins', () => {
  const warnings = [];
  const jobs = [job('dup', { priority: 'low' }), job('dup', { priority: 'high' })];
  const out = orderJobs(jobs, { warnings });
  assert.equal(out.length, 1);
  assert.equal(out[0].priority, 'low'); // the FIRST one
  assert.match(warnings[0], /duplicate job id "dup"/);
});

test('orderJobs: id is trimmed for identity but the job object is untouched', () => {
  // ' a ' and 'a' are the same id -> duplicate; first wins, input unmutated.
  const jobs = [job(' a '), job('a')];
  const snapshot = JSON.parse(JSON.stringify(jobs));
  const out = orderJobs(jobs, { warnings: [] });
  assert.equal(out.length, 1);
  assert.equal(out[0].id, ' a '); // the original object, verbatim
  assert.deepEqual(jobs, snapshot);
});

// ---------- resolveDependencies: topological order + blocking ----------

test('resolveDependencies: a dependent never runs before its dep', () => {
  const jobs = [
    job('render-master'),
    job('make-thumbnail', { dependsOn: ['render-master'] }),
    job('upload', { dependsOn: ['make-thumbnail', 'render-master'] })
  ];
  const res = resolveDependencies(jobs);
  assert.equal(res.ok, true);
  assert.deepEqual(res.cycle, null);
  const order = ids(res.order);
  assert.ok(order.indexOf('render-master') < order.indexOf('make-thumbnail'));
  assert.ok(order.indexOf('make-thumbnail') < order.indexOf('upload'));
  assert.deepEqual(order, ['render-master', 'make-thumbnail', 'upload']);
});

test('resolveDependencies: diamond - both branches before the join', () => {
  const jobs = [
    job('d', { dependsOn: ['b', 'c'] }),
    job('b', { dependsOn: ['a'] }),
    job('c', { dependsOn: ['a'] }),
    job('a')
  ];
  const res = resolveDependencies(jobs);
  assert.equal(res.ok, true);
  const order = ids(res.order);
  assert.deepEqual(order, ['a', 'b', 'c', 'd']);
});

test('resolveDependencies: BLOCKS - the dep job is listed after, order respects it even when declared first', () => {
  // declared order puts the dependent FIRST; the resolved order must move it.
  const jobs = [
    job('child', { dependsOn: ['parent'] }),
    job('parent')
  ];
  const res = resolveDependencies(jobs);
  assert.deepEqual(ids(res.order), ['parent', 'child']);
});

test('resolveDependencies: ready-set ties break by priority, then enqueue order', () => {
  // a, b, c are all ready (no deps): priority picks c (high) first, then
  // among equals enqueue order (a before b). d waits on c.
  const jobs = [
    job('a'),
    job('b'),
    job('c', { priority: 'high' }),
    job('d', { dependsOn: ['c'] })
  ];
  const res = resolveDependencies(jobs);
  assert.deepEqual(ids(res.order), ['c', 'a', 'b', 'd']);
});

test('resolveDependencies: priority beats enqueue order within the ready set', () => {
  const jobs = [
    job('low1', { priority: 'low' }),
    job('high1', { priority: 'high' }),
    job('low2', { priority: 'low' })
  ];
  assert.deepEqual(ids(resolveDependencies(jobs).order), ['high1', 'low1', 'low2']);
});

test('resolveDependencies: empty list -> ok with empty order', () => {
  const res = resolveDependencies([]);
  assert.equal(res.ok, true);
  assert.deepEqual(res.order, []);
  assert.deepEqual(res.warnings, []);
});

test('resolveDependencies: junk priority in a dependency chain is tolerated', () => {
  const warnings = [];
  const jobs = [
    job('parent', { priority: 'weird' }),
    job('child', { dependsOn: ['parent'] })
  ];
  const res = resolveDependencies(jobs, { warnings });
  assert.equal(res.ok, true);
  assert.deepEqual(ids(res.order), ['parent', 'child']);
  assert.equal(warnings.length, 1);
});

// ---------- resolveDependencies: cycle refusal ----------

test('resolveDependencies: two-job cycle refused with a clear error', () => {
  const jobs = [
    job('a', { dependsOn: ['b'] }),
    job('b', { dependsOn: ['a'] })
  ];
  const res = resolveDependencies(jobs);
  assert.equal(res.ok, false);
  assert.deepEqual(res.order, []);
  assert.deepEqual(res.cycle, ['a', 'b', 'a']);
  assert.match(res.error, /dependency cycle refused: a -> b -> a/);
});

test('resolveDependencies: self-dependency is a refused 1-node cycle', () => {
  const jobs = [job('a', { dependsOn: ['a'] })];
  const res = resolveDependencies(jobs);
  assert.equal(res.ok, false);
  assert.deepEqual(res.cycle, ['a', 'a']);
  assert.match(res.error, /a -> a/);
});

test('resolveDependencies: three-job cycle refused (enqueue order decides the path)', () => {
  const jobs = [
    job('x', { dependsOn: ['z'] }),
    job('y', { dependsOn: ['x'] }),
    job('z', { dependsOn: ['y'] })
  ];
  const res = resolveDependencies(jobs);
  assert.equal(res.ok, false);
  assert.deepEqual(res.cycle, ['x', 'z', 'y', 'x']);
});

test('resolveDependencies: cycle deep in a larger graph still refuses (no infinite loop)', () => {
  // The cycle hides behind an acyclic prefix; detection must still find it.
  const jobs = [
    job('root'),
    job('mid', { dependsOn: ['root'] }),
    job('p', { dependsOn: ['q'] }),
    job('q', { dependsOn: ['p'] }),
    job('tail', { dependsOn: ['mid'] })
  ];
  const res = resolveDependencies(jobs);
  assert.equal(res.ok, false);
  assert.deepEqual(res.cycle, ['p', 'q', 'p']);
});

test('resolveDependencies: a cycle + a missing dep - cycle still refused, missing warned', () => {
  const warnings = [];
  const jobs = [
    job('a', { dependsOn: ['b', 'ghost'] }),
    job('b', { dependsOn: ['a'] })
  ];
  const res = resolveDependencies(jobs, { warnings });
  assert.equal(res.ok, false);
  assert.deepEqual(res.cycle, ['a', 'b', 'a']);
  assert.ok(warnings.some(w => /unknown job "ghost"/.test(w)));
});

// ---------- resolveDependencies: missing-dep policy (WARNING, not refusal) ----------

test('missing dependsOn id: WARNING + edge dropped + job runs (documented choice)', () => {
  const warnings = [];
  const jobs = [
    job('a', { dependsOn: ['removed-job'] }), // dep was canceled / never enqueued
    job('b')
  ];
  const res = resolveDependencies(jobs, { warnings });
  assert.equal(res.ok, true); // NOT a refusal
  assert.deepEqual(ids(res.order), ['a', 'b']); // 'a' is not blocked by a ghost
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /job "a" depends on unknown job "removed-job"/);
});

test('missing dependsOn id: a chain through the ghost still runs', () => {
  const warnings = [];
  const jobs = [job('child', { dependsOn: ['ghost', 'parent'] }), job('parent')];
  const res = resolveDependencies(jobs, { warnings });
  assert.equal(res.ok, true);
  assert.deepEqual(ids(res.order), ['parent', 'child']); // ghost edge dropped, real edge kept
  assert.equal(warnings.length, 1);
});

// ---------- resolveDependencies: junk tolerance ----------

test('resolveDependencies: non-array input refused with a clear error', () => {
  const res = resolveDependencies(null);
  assert.equal(res.ok, false);
  assert.match(res.error, /jobs must be an array/);
  assert.deepEqual(res.order, []);
});

test('resolveDependencies: junk entries + junk dependsOn tolerated', () => {
  const warnings = [];
  const jobs = [
    null,
    job('ok'),
    'junk',
    job('dep-junk', { dependsOn: [null, 42, '', '  ', 'ok', 'ok'] }),
    job('dep-array-junk', { dependsOn: 'not-an-array' })
  ];
  const res = resolveDependencies(jobs, { warnings });
  assert.equal(res.ok, true);
  assert.deepEqual(ids(res.order), ['ok', 'dep-junk', 'dep-array-junk']);
  // warnings: null job entry, 'junk' job entry, 4 non-string dep entries
  // (null, 42, '', '  '), 'not-an-array' dependsOn = 7
  assert.equal(warnings.length, 7);
  assert.ok(warnings.every(w => typeof w === 'string' && w.length > 0));
});

test('resolveDependencies: duplicate ids - first wins, later dropped with warning', () => {
  const warnings = [];
  const jobs = [
    job('x', { priority: 'low' }),
    job('x', { priority: 'high' }),
    job('y', { dependsOn: ['x'] })
  ];
  const res = resolveDependencies(jobs, { warnings });
  assert.equal(res.ok, true);
  assert.equal(res.order.length, 2);
  assert.deepEqual(ids(res.order), ['x', 'y']);
  assert.equal(res.order[0].priority, 'low'); // first occurrence
  assert.ok(warnings.some(w => /duplicate job id "x"/.test(w)));
});

// ---------- determinism ----------

test('determinism: identical input -> deep-equal output on every run', () => {
  const mk = () => [
    job('c', { priority: 'low', dependsOn: ['a'] }),
    job('a', { priority: 'high' }),
    job('b', { dependsOn: ['a', 'c'] }),
    job('d', { priority: 'high', dependsOn: ['b'] }),
    job('e')
  ];
  const run1 = resolveDependencies(mk());
  const run2 = resolveDependencies(mk());
  const run3 = resolveDependencies(mk());
  assert.deepEqual(run1, run2);
  assert.deepEqual(run2, run3);
  assert.deepEqual(orderJobs(mk()), orderJobs(mk()));
  assert.deepEqual(orderJobs(mk()), orderJobs(mk()));
});

test('determinism: warnings arrays identical across runs too', () => {
  const mk = () => [
    job('a', { dependsOn: ['ghost', 'ghost'] }), // dup dep deduped -> one warning
    job('b', { priority: 'weird' })
  ];
  const w1 = [];
  const w2 = [];
  const r1 = resolveDependencies(mk(), { warnings: w1 });
  const r2 = resolveDependencies(mk(), { warnings: w2 });
  assert.deepEqual(w1, w2);
  assert.deepEqual(r1.warnings, r2.warnings);
  assert.equal(w1.length, 2); // ghost warned once (deduped), weird priority once
});

// ---------- purity: frozen inputs never mutated ----------

test('purity: deep-frozen inputs - both functions run clean, inputs unchanged', () => {
  const jobs = deepFreeze([
    job('c', { priority: 'low', dependsOn: ['a'] }),
    job('a', { priority: 'high', dependsOn: deepFreeze([]) }),
    job('b', { dependsOn: deepFreeze(['a', 'c']) })
  ]);
  const before = JSON.parse(JSON.stringify(jobs));
  // Must not throw on frozen input (no writes to job objects or deps arrays).
  const ordered = orderJobs(jobs, { warnings: deepFreeze([]) });
  const res = resolveDependencies(jobs);
  // orderJobs is priority-only: a (high), b (normal), c (low).
  assert.deepEqual(ids(ordered), ['a', 'b', 'c']);
  // resolveDependencies additionally respects deps: b waits on a AND c.
  assert.deepEqual(ids(res.order), ['a', 'c', 'b']);
  // Inputs byte-identical after the calls.
  assert.deepEqual(jobs, before);
});

test('purity: frozen cycle input refused without mutation', () => {
  const jobs = deepFreeze([
    job('a', { dependsOn: deepFreeze(['b']) }),
    job('b', { dependsOn: deepFreeze(['a']) })
  ]);
  const before = JSON.parse(JSON.stringify(jobs));
  const res = resolveDependencies(jobs);
  assert.equal(res.ok, false);
  assert.deepEqual(jobs, before);
});

test('purity: output arrays are fresh; opts.warnings sink is the only write', () => {
  const jobs = [job('a'), job('b', { dependsOn: ['a'] })];
  const sink = [];
  const res = resolveDependencies(jobs, { warnings: sink });
  assert.notEqual(res.order, jobs);
  assert.notEqual(res.warnings, sink); // result warnings is its own fresh array
  assert.deepEqual(sink, res.warnings); // mirrored into the caller's array
  const ordered = orderJobs(jobs, { warnings: sink });
  assert.notEqual(ordered, jobs);
});

test('purity: blockedBy never mutates the job or doneIds', () => {
  const j = job('x', { dependsOn: ['a', 'b', 'a'] });
  const done = ['a'];
  const before = JSON.parse(JSON.stringify({ j, done }));
  assert.deepEqual(blockedBy(j, done), ['b']);
  assert.deepEqual({ j, done }, before);
});

// ---------- blockedBy ----------

test('blockedBy: unmet deps only, deduped, order kept; Set or array doneIds', () => {
  const j = job('x', { dependsOn: ['a', 'b', 'c'] });
  assert.deepEqual(blockedBy(j, ['a']), ['b', 'c']);
  assert.deepEqual(blockedBy(j, new Set(['a', 'b', 'c'])), []);
  assert.deepEqual(blockedBy(j, []), ['a', 'b', 'c']);
});

test('blockedBy: junk job / junk deps tolerated', () => {
  assert.deepEqual(blockedBy(null, []), []);
  assert.deepEqual(blockedBy('x', []), []);
  assert.deepEqual(blockedBy({ dependsOn: 'not-array' }, []), []);
  assert.deepEqual(blockedBy(job('x', { dependsOn: [null, 5, ' a '] }), ['a']), []); // trimmed match
  assert.deepEqual(blockedBy(job('x'), ['a']), []); // no dependsOn at all
});