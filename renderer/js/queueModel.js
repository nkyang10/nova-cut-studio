// renderer/js/queueModel.js - Render Queue v2 pure engine (Sprint 53A, task-90).
//
// Research N34 (phase-7): render queues with dependencies/priorities are
// documented post-production practice (HTFS queue explainer; the GGyess
// dependencies/blockers worked example). This module is the PURE model that
// S53-B (the GUI sprint) wires into the export dock later. It sits ALONGSIDE
// the S8 live queue in exporter.js (queueJobs: { id, label, path, settings,
// status, pct, error }) and the S35 restart persistence in app.js (ui-prefs
// 'exportQueue' key) - it never imports them and they never import it.
//
// Job model (extends the S8 exporter job shape, does not replace it):
//   priority  - 'high' | 'normal' | 'low'; anything else normalises to
//               'normal' (junk-tolerant, warned when a warnings array is
//               supplied). Default 'normal'.
//   dependsOn - OPTIONAL array of OTHER job ids in the same list. A job is
//               blocked until every id it depends on has completed.
//
// House contract (same as pacing.js / publishpack.js pure helpers):
//   - pure ESM: no DOM, no node: imports, no module-level mutable state.
//   - deterministic: identical input -> byte-identical output, every run.
//   - junk-tolerant: malformed jobs/deps never throw; they are dropped or
//     normalised, and (when the caller supplies opts.warnings - an array)
//     each drop/normalisation pushes one human-readable warning.
//   - non-mutating: input arrays, job objects and dependsOn arrays are never
//     written to (frozen-input safe); output arrays are always fresh.
//
// API:
//   QUEUE_PRIORITIES            frozen ['high', 'normal', 'low'] tier order.
//   normalizePriority(raw)      -> 'high'|'normal'|'low' (junk -> 'normal').
//   orderJobs(jobs, opts)       -> priority-ordered list (high->normal->low,
//                                  STABLE within a tier by enqueue order);
//                                  warnings ride opts.warnings when supplied.
//   resolveDependencies(jobs, opts)
//                               -> { ok, order, warnings } execution order
//                                  that never places a job before its
//                                  dependsOn; dependency CYCLES are refused
//                                  with { ok: false, error, cycle }.
//   blockedBy(job, doneIds)     -> the dependsOn ids of one job that are not
//                                  in doneIds yet (GUI "waiting on ..." hint).
//
// MISSING-DEP POLICY (documented choice): a dependsOn id that is NOT in the
// job list is a WARNING, not a refusal - the edge is dropped and the job
// runs. Rationale: in this app a missing dep almost always means the dep was
// canceled (clearFinishedExports drops it), never enqueued, or lost across
// the S35 restart (ui-prefs restores {label, path, settings} only - a
// persisted dependsOn would point at ids that no longer exist). Refusing the
// whole queue because one dep vanished would deadlock the dock; a dep that
// can never complete must not block its dependents forever. The warning lets
// the GUI surface it (toast / dock note) instead of failing silently.
//
// CYCLE POLICY: any cycle (including a self-dependency) is REFUSED outright -
// resolveDependencies returns { ok: false, error, cycle } and an empty order.
// Detection is an explicit DFS (state-marked, no recursion into 'done'
// nodes), so a cycle can never spin into an infinite loop; the reported
// cycle path is deterministic (first cycle found walking the sanitized list
// in enqueue order).

export const QUEUE_PRIORITIES = Object.freeze(['high', 'normal', 'low']);

const PRIORITY_RANK = Object.freeze({ high: 0, normal: 1, low: 2 });

// A raw priority value -> a known tier. Junk (null, numbers, 'urgent', ...)
// normalises to 'normal' - the S8 queue has no priority concept at all today,
// so every pre-v2 job is 'normal' by construction.
export function normalizePriority(raw) {
  return typeof raw === 'string' && Object.prototype.hasOwnProperty.call(PRIORITY_RANK, raw)
    ? raw
    : 'normal';
}

// ---------- internal sanitize pass (shared by both public functions) ----------

// Sanitized job: { job (the ORIGINAL reference, never copied/written),
// id, rank, index (enqueue position), deps (string[], deduped, order kept) }.
// Junk rules (all warned when the caller supplied opts.warnings):
//   - non-array jobs            -> empty result + one warning.
//   - non-object / array entry  -> dropped + warning.
//   - missing/empty/non-string id -> dropped + warning (the queue engine
//     identifies jobs by id; the S8 exporter ids are 'eqj-N' strings).
//   - duplicate id              -> the FIRST occurrence wins, later ones are
//     dropped + warning (a second job claiming an id would make dependency
//     resolution ambiguous).
//   - junk priority             -> 'normal' + warning.
//   - dependsOn not an array    -> treated as NO deps + warning (orderJobs
//     does not inspect dependsOn at all; resolveDependencies warns here).
//   - non-string dependsOn entry -> dropped + warning.
function sanitizeJobs(jobs, warn) {
  if (!Array.isArray(jobs)) {
    warn('jobs must be an array');
    return null;
  }
  const out = [];
  const seenIds = new Set();
  for (let i = 0; i < jobs.length; i++) {
    const job = jobs[i];
    if (!job || typeof job !== 'object' || Array.isArray(job)) {
      warn(`job at index ${i} is not an object - dropped`);
      continue;
    }
    const id = typeof job.id === 'string' ? job.id.trim() : '';
    if (!id) {
      warn(`job at index ${i} has no usable id - dropped`);
      continue;
    }
    if (seenIds.has(id)) {
      warn(`duplicate job id "${id}" - dropped (the first occurrence wins)`);
      continue;
    }
    seenIds.add(id);
    const norm = normalizePriority(job.priority);
    if (job.priority !== undefined && job.priority !== norm) {
      warn(`job "${id}" has unknown priority ${JSON.stringify(job.priority)} - treated as 'normal'`);
    }
    const rank = PRIORITY_RANK[norm];
    let deps = [];
    if (job.dependsOn !== undefined && job.dependsOn !== null) {
      if (Array.isArray(job.dependsOn)) {
        const seenDep = new Set();
        for (const d of job.dependsOn) {
          if (typeof d !== 'string' || !d.trim()) {
            warn(`job "${id}" dependsOn contains a non-string entry - ignored`);
            continue;
          }
          const key = d.trim();
          if (seenDep.has(key)) continue; // duplicate dep entry: dedupe silently
          seenDep.add(key);
          deps.push(key);
        }
      } else {
        warn(`job "${id}" dependsOn is not an array - treated as no dependencies`);
      }
    }
    out.push({ job, id, rank, index: out.length, deps });
  }
  return out;
}

// ---------- orderJobs ----------

// Priority-ordered view of the queue: high -> normal -> low, STABLE within a
// tier by enqueue order (the input array order - V8's Array#sort is stable,
// and the comparator only ever compares tiers, so enqueue order decides
// every tie). Junk/duplicate/missing-id jobs are dropped per sanitizeJobs.
// dependsOn does NOT affect this ordering (that is resolveDependencies' job);
// the returned array is fresh, the job objects are the SAME references.
// Warnings follow the house pattern: pushed into opts.warnings when the
// caller supplies an array, otherwise dropped (nothing throws).
export function orderJobs(jobs, opts) {
  const sink = (opts && Array.isArray(opts.warnings)) ? opts.warnings : null;
  const warn = (msg) => { if (sink) sink.push(msg); };
  const clean = sanitizeJobs(jobs, warn);
  if (!clean) return [];
  // Copy then stable-sort by tier rank only: equal ranks keep input order
  // (Array#sort is stable per spec; the comparator never reorders equals).
  const sorted = clean.slice().sort((a, b) => a.rank - b.rank);
  return sorted.map(s => s.job);
}

// ---------- resolveDependencies ----------

// Dependency-respecting execution order. Semantics:
//   - a job may only run after EVERY dep in its (sanitized) dependsOn has
//     completed; the returned order guarantees that by construction.
//   - among jobs that are ready at each step (all deps done), the one with
//     the HIGHEST priority goes first; ties break by enqueue order. So the
//     order is both topologically valid AND priority-aware - exactly what a
//     render queue pump wants.
//   - a dep id missing from the list: WARNING + the edge is dropped (see the
//     MISSING-DEP POLICY header note) - the job is NOT blocked by it.
//   - any cycle (including self-dependency): REFUSED - { ok: false, error,
//     cycle: [a, b, ..., a] }, empty order, nothing runs. Detection is a
//     deterministic DFS, so cycles can never loop forever.
// Returns { ok, order, warnings }; on refusal order is [].
export function resolveDependencies(jobs, opts) {
  const warnings = [];
  const warn = (msg) => { warnings.push(msg); if (opts && Array.isArray(opts.warnings)) opts.warnings.push(msg); };
  const clean = sanitizeJobs(jobs, warn);
  if (!clean) return { ok: false, error: 'jobs must be an array', cycle: null, order: [], warnings };

  const byId = new Map();
  for (const s of clean) byId.set(s.id, s);

  // Edge pass: dep -> dependents. Missing ids are warned + dropped here (the
  // documented policy); self-refs are KEPT (they are a 1-node cycle, and the
  // DFS below refuses them with a clear path).
  const dependents = new Map();   // depId -> [dependentId, ...] (enqueue order)
  const indeg = new Map();        // job id -> unresolved in-list dep count
  const depsOf = new Map();       // job id -> its sanitized in-list dep ids
  for (const s of clean) {
    const inList = [];
    for (const dep of s.deps) {
      if (!byId.has(dep)) {
        warn(`job "${s.id}" depends on unknown job "${dep}" - dependency ignored (job will not be blocked by it)`);
        continue;
      }
      inList.push(dep);
    }
    depsOf.set(s.id, inList);
    indeg.set(s.id, inList.length);
    for (const dep of inList) {
      if (!dependents.has(dep)) dependents.set(dep, []);
      dependents.get(dep).push(s.id);
    }
  }

  // Cycle detection: iterative-marked DFS over dep -> dependent edges,
  // walking jobs in enqueue order (deterministic). state: 1 = on stack,
  // 2 = fully done. A back edge to a stack node closes the cycle path.
  const state = new Map();
  let cycle = null;
  for (const s of clean) {
    if (cycle || state.get(s.id)) continue;
    const stack = [];
    // Explicit stack DFS (no JS recursion - a long chain must not blow the
    // call stack, and the loop below is fully deterministic).
    const frame = { id: s.id, next: 0 };
    stack.push(frame);
    state.set(s.id, 1);
    while (stack.length && !cycle) {
      const top = stack[stack.length - 1];
      const deps = depsOf.get(top.id) || [];
      if (top.next < deps.length) {
        const dep = deps[top.next++];
        const st = state.get(dep) || 0;
        if (st === 1) {
          // Back edge: cycle = the stack slice from dep's frame, closed.
          const start = stack.findIndex(f => f.id === dep);
          cycle = stack.slice(start).map(f => f.id).concat(dep);
        } else if (st === 0) {
          state.set(dep, 1);
          stack.push({ id: dep, next: 0 });
        }
      } else {
        state.set(top.id, 2);
        stack.pop();
      }
    }
  }
  if (cycle) {
    return {
      ok: false,
      error: `dependency cycle refused: ${cycle.join(' -> ')}`,
      cycle,
      order: [],
      warnings
    };
  }

  // Kahn topological sort with the deterministic ready-pick: among jobs with
  // zero unresolved deps, take the lowest priority rank, then the lowest
  // enqueue index. n is a render-queue size, so the O(n^2) ready scan is
  // fine and keeps the pick order trivially reproducible.
  const ready = [];
  for (const s of clean) if (indeg.get(s.id) === 0) ready.push(s.id);
  const order = [];
  while (ready.length) {
    let best = 0;
    for (let k = 1; k < ready.length; k++) {
      const a = byId.get(ready[k]);
      const b = byId.get(ready[best]);
      if (a.rank < b.rank || (a.rank === b.rank && a.index < b.index)) best = k;
    }
    const id = ready.splice(best, 1)[0];
    order.push(byId.get(id).job);
    for (const depId of dependents.get(id) || []) {
      const left = indeg.get(depId) - 1;
      indeg.set(depId, left);
      if (left === 0) ready.push(depId);
    }
  }
  return { ok: true, order, cycle: null, warnings };
}

// ---------- blockedBy ----------

// GUI hint helper: which dependsOn ids of ONE job are still unmet? doneIds is
// an array or Set of completed job ids. Non-string dep entries are ignored;
// duplicates are deduped; order follows dependsOn. NOTE: an id that is not
// in the job list at all is reported as unmet here too - resolveDependencies
// is the authority that drops such edges with a warning (MISSING-DEP POLICY).
export function blockedBy(job, doneIds) {
  if (!job || typeof job !== 'object' || !Array.isArray(job.dependsOn)) return [];
  const done = doneIds instanceof Set ? doneIds : new Set(Array.isArray(doneIds) ? doneIds : []);
  const out = [];
  const seen = new Set();
  for (const d of job.dependsOn) {
    if (typeof d !== 'string' || !d.trim()) continue;
    const key = d.trim();
    if (seen.has(key) || done.has(key)) continue;
    seen.add(key);
    out.push(key);
  }
  return out;
}