// renderer/js/batchRender.js - Unattended Batch Render engine (Sprint 57A, task-94).
//
// Research N36 (phase-7): "queue up dozens of views for the machine to
// process unattended" - a creator hands the app a LIST of renders and walks
// away. This module is the PURE orchestration layer on top of the S53-A queue
// model (queueModel.js: orderJobs/resolveDependencies/blockedBy - imported
// READ-ONLY, never patched): it PLANS a batch run, DRIVES the run as a pure
// state-machine that never aborts on a single failure, SUMMARISES the outcome,
// and RESUMES from failure. The actual ffmpeg work is the GUI/exporter's job:
// the engine hands each planned step to handlers.execute() and treats whatever
// comes back (return value OR throw) as data.
//
// UNATTENDED CONTRACT (the S41/S47/S48/S49 in-app-dialog lesson): this module
// NEVER blocks on a dialog. No window/alert/confirm/prompt, no DOM, no node:
// imports. Every failure, skip and plan refusal is surfaced as DATA (results /
// warnings / events); the GUI decides whether to toast, badge the dock, or
// open a modal after the run settles. An unattended run must never sit
// waiting for a human.
//
// House contract (same as queueModel.js / pacing.js / publishpack.js):
//   - pure ESM: no DOM, no node: imports, no module-level mutable state.
//   - deterministic: identical input -> byte-identical output, every run.
//     No clocks, no randomness. runBatch is async only because handlers may
//     be (the real exporter is); the state-machine itself has no timers.
//   - junk-tolerant: malformed lists/entries/steps never throw; they are
//     dropped or normalised, and (when the caller supplies opts.warnings - an
//     array, or handlers.onEvent for runBatch) each drop/normalisation pushes
//     one human-readable warning.
//   - non-mutating: input arrays, entry objects and dependsOn arrays are never
//     written to (frozen-input safe); outputs are always fresh arrays/objects.
//     step.job / result.job keep the SAME reference as the input entry (the
//     queueModel same-reference policy): the executor needs the caller's own
//     object (e.g. the S24B per-job project snapshot), and the engine never
//     copies or writes it.
//
// INPUT KINDS (deliverable: "projectList or compList"): buildBatchRun takes a
// duck-typed LIST and accepts either kind in the same array:
//   - a compList / queue job list: S8-shaped entries { id, label, path,
//     settings, project?, priority?, dependsOn? } (the queueModel v2 job
//     shape - id/priority/dependsOn are the batch-relevant fields).
//   - a projectList: project-ish entries that only carry { name, ... } - no
//     id of their own. Entries WITHOUT a usable string id get a deterministic
//     synthesized id `item-<inputIndex>` (warned), so a bare project list
//     plans just as well as a queue list. Entries with duplicate ids keep the
//     FIRST occurrence (later ones dropped + warned - the queueModel rule).
//
// API:
//   BATCH_STATUSES              frozen ['succeeded', 'failed', 'skipped'].
//   buildBatchRun(items, opts)  -> { ok, plan, cycle, warnings, error? }
//       Ordered run plan across the WHOLE batch, composed with queueModel's
//       resolveDependencies: priority-aware (high->normal->low among ready
//       jobs) AND dependency-aware (a job never runs before its dependsOn).
//       A dependency cycle REFUSES the whole batch exactly like
//       resolveDependencies ({ ok: false, error, cycle, plan: [] }) - a
//       cyclic batch has no valid start. plan steps are
//       { id, label, priority, dependsOn, seq, job } in execution order
//       (seq = planned position); job is the ORIGINAL input entry reference.
//   runBatch(plan, handlers)    -> Promise<results>
//       Drives the plan as a pure serial state-machine (one job at a time, in
//       plan order - the S8 pump's serial model, unattended). handlers:
//         execute(step) -> result | Promise<result>: the GUI/exporter hook.
//           step.job is the caller's entry. RESULT NORMALISATION POLICY:
//           { ok: false, error } -> failed (error = the given string, or a
//           generated default); anything else returned -> succeeded; a THROW
//           (sync or rejected) -> failed with the error message captured.
//         onEvent(event) -> void: OPTIONAL observer. Events: run-start
//           { total }, job-start { id, label, seq }, job-settle
//           { id, label, status, error }, run-end { succeeded, failed,
//           skipped }, warning { message }. A broken listener is caught and
//           ignored - it must never stall the run (exporter.js emitQueue rule).
//       FAILURE-CAPTURE-AND-CONTINUE: a failing job is captured (marked
//       failed, error recorded, event emitted) and the run CONTINUES with the
//       next job - one bad render never aborts the batch. FAILED-DEP POLICY:
//       a job whose dependsOn contains a job that did NOT succeed is marked
//       'skipped' (execute is NOT called) - a dependent of a failed render
//       would render garbage, and skipping is resumable. MISSING-DEP-IN-RUN
//       POLICY (mirrors queueModel's MISSING-DEP POLICY): a dependsOn id that
//       is not part of the current run is treated as SATISFIED (assumed done
//       in an earlier run - the resume case) - it never deadlocks the run.
//       A plan with no execute handler marks every job 'skipped'
//       ('no execute handler provided') instead of throwing. Returns a fresh
//       results array: { id, label, status, error, priority, dependsOn, job }
//       in execution order (the same references the plan carried).
//   runSummary(results)         -> { succeeded, failed, skipped, errors[] }
//       REPORT shape (documented choice): succeeded/failed/skipped are COUNTS
//       (the dock badge line "12 succeeded, 2 failed, 1 skipped"); errors is
//       the detail list [{ id, label, error }] for FAILED jobs only (skips
//       carry their reason on the result row itself). Junk input -> zeroed
//       report, never a throw.
//   resumeFromFailure(results)  -> plan-step array (the remaining plan)
//       RESUME SUPPORT: the steps for every job that did NOT succeed
//       (failed + skipped), in the original execution order - which keeps
//       every dependency ahead of its dependents, so replaying the resume
//       plan re-renders the failed work and re-plans the skipped dependents
//       (their deps are either retried first or already done). Succeeded jobs
//       are NOT re-run. The output is a bare step array, which runBatch
//       accepts directly as a plan. Pairs with the S35 restart persistence
//       pattern: the GUI may persist results (they are plain data) and resume
//       a batch across restarts; the engine itself stays stateless.
//
// COMPOSITION: imports queueModel.js ONLY (resolveDependencies +
// normalizePriority, read-only). It never imports exporter.js / app.js /
// store.js; the S57-B GUI wires buildBatchRun output into the existing S8
// enqueue/export path and persists runBatch results per the S35 pattern.
import { resolveDependencies, normalizePriority } from './queueModel.js';

export const BATCH_STATUSES = Object.freeze(['succeeded', 'failed', 'skipped']);

// ---------- internal helpers ----------

// A deterministic synthesized id for an entry with no usable string id (a
// bare projectList entry). Index-based, so ids can never collide within one
// batch, and stable across runs (determinism).
const synthesizedId = (index) => `item-${index}`;

// Display label for an entry: label -> name -> id, in that order (a
// projectList entry's name doubles as its label in reports/events).
function entryLabel(entry, id) {
  if (typeof entry.label === 'string' && entry.label.trim()) return entry.label.trim();
  if (typeof entry.name === 'string' && entry.name.trim()) return entry.name.trim();
  return id;
}

// dependsOn sanitisation - the queueModel rules, applied to raw entries so
// the ordering pass receives clean wrappers: non-array -> no deps + warning;
// non-string/empty entries dropped + warning; duplicates deduped silently;
// trimmed keys kept in declaration order.
function sanitizeDeps(rawDeps, id, warn) {
  if (rawDeps === undefined || rawDeps === null) return [];
  if (!Array.isArray(rawDeps)) {
    warn(`batch entry "${id}" dependsOn is not an array - treated as no dependencies`);
    return [];
  }
  const deps = [];
  const seen = new Set();
  for (const d of rawDeps) {
    if (typeof d !== 'string' || !d.trim()) {
      warn(`batch entry "${id}" dependsOn contains a non-string entry - ignored`);
      continue;
    }
    const key = d.trim();
    if (seen.has(key)) continue; // duplicate dep entry: dedupe silently
    seen.add(key);
    deps.push(key);
  }
  return deps;
}

// ---------- buildBatchRun ----------

// Normalize the input list into { entry (original reference), id, wrapper }
// records. wrapper = { id, label, priority, dependsOn } - a CLEAN job object
// for resolveDependencies (its own sanitize pass then finds nothing to
// re-warn, so every warning in the result comes from exactly one place).
function normalizeEntries(items, warn) {
  if (!Array.isArray(items)) {
    warn('batch list must be an array');
    return null;
  }
  const out = [];
  const seenIds = new Set();
  for (let i = 0; i < items.length; i++) {
    const entry = items[i];
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      warn(`entry at index ${i} is not an object - dropped`);
      continue;
    }
    let id = typeof entry.id === 'string' ? entry.id.trim() : '';
    if (!id) {
      id = synthesizedId(i);
      warn(`entry at index ${i} has no usable id - synthesized "${id}"`);
    }
    if (seenIds.has(id)) {
      warn(`duplicate entry id "${id}" - dropped (the first occurrence wins)`);
      continue;
    }
    seenIds.add(id);
    const priority = normalizePriority(entry.priority);
    if (entry.priority !== undefined && entry.priority !== priority) {
      warn(`entry "${id}" has unknown priority ${JSON.stringify(entry.priority)} - treated as 'normal'`);
    }
    const dependsOn = sanitizeDeps(entry.dependsOn, id, warn);
    const wrapper = { id, label: entryLabel(entry, id), priority, dependsOn };
    out.push({ entry, id, wrapper });
  }
  return out;
}

// Public: the ordered run plan for the whole batch. See the header for the
// refusal/warning policies. opts.warnings (an array) receives every warning
// in addition to the returned warnings array.
export function buildBatchRun(items, opts) {
  const warnings = [];
  const warn = (msg) => {
    warnings.push(msg);
    if (opts && Array.isArray(opts.warnings)) opts.warnings.push(msg);
  };
  const clean = normalizeEntries(items, warn);
  if (!clean) {
    return { ok: false, error: 'batch list must be an array', cycle: null, plan: [], warnings };
  }

  // Compose with the S53-A engine: dependency + priority ordering across the
  // batch. resolveDependencies sanitises the (already clean) wrappers again;
  // the only warnings it can add are MISSING-DEP ones, which ride along.
  const resolved = resolveDependencies(clean.map(c => c.wrapper));
  for (const w of resolved.warnings) warn(w);

  if (!resolved.ok) {
    return {
      ok: false,
      error: resolved.error,
      cycle: resolved.cycle,
      plan: [],
      warnings
    };
  }

  const byId = new Map(clean.map(c => [c.id, c]));
  const plan = resolved.order.map((wrapper, seq) => {
    const c = byId.get(wrapper.id);
    return {
      id: c.id,
      label: c.wrapper.label,
      priority: c.wrapper.priority,
      dependsOn: c.wrapper.dependsOn.slice(), // fresh; the input is never written
      seq,
      job: c.entry // SAME reference as the input entry (same-reference policy)
    };
  });
  return { ok: true, plan, cycle: null, warnings };
}

// ---------- runBatch ----------

// Sanitize whatever runBatch was handed into plan steps. Accepts BOTH the
// buildBatchRun result object ({ ok, plan }) and a bare step array (the
// resumeFromFailure output). Warnings ride the run's onEvent as
// { type: 'warning', message } (the unattended contract: data, not dialogs).
function normalizePlanSteps(plan, warn) {
  let list = null;
  if (Array.isArray(plan)) {
    list = plan;
  } else if (plan && typeof plan === 'object') {
    if (plan.ok === false) {
      warn(typeof plan.error === 'string' && plan.error ? plan.error : 'batch plan refused');
      return [];
    }
    if (!Array.isArray(plan.plan)) {
      warn('batch plan is missing a plan array');
      return [];
    }
    list = plan.plan;
  } else {
    warn('batch plan must be a buildBatchRun result or an array of steps');
    return [];
  }
  const out = [];
  const seen = new Set();
  for (let i = 0; i < list.length; i++) {
    const s = list[i];
    if (!s || typeof s !== 'object' || Array.isArray(s)) {
      warn(`plan step at index ${i} is not an object - dropped`);
      continue;
    }
    const id = typeof s.id === 'string' ? s.id.trim() : '';
    if (!id) {
      warn(`plan step at index ${i} has no usable id - dropped`);
      continue;
    }
    if (seen.has(id)) {
      warn(`duplicate plan step id "${id}" - dropped (the first occurrence wins)`);
      continue;
    }
    seen.add(id);
    const dependsOn = [];
    const seenDep = new Set();
    if (Array.isArray(s.dependsOn)) {
      for (const d of s.dependsOn) {
        if (typeof d !== 'string' || !d.trim()) {
          warn(`plan step "${id}" dependsOn contains a non-string entry - ignored`);
          continue;
        }
        const key = d.trim();
        if (seenDep.has(key)) continue;
        seenDep.add(key);
        dependsOn.push(key);
      }
    }
    out.push({
      id,
      label: (typeof s.label === 'string' && s.label.trim()) ? s.label.trim() : id,
      priority: normalizePriority(s.priority),
      dependsOn,
      seq: out.length,
      job: (s.job && typeof s.job === 'object') ? s.job : null
    });
  }
  return out;
}

// Public: drive the batch as a pure serial state-machine. See the header for
// the failure-capture-and-continue / failed-dep / missing-dep policies.
// handlers.execute and handlers.onEvent are the ONLY caller hooks; both are
// defensive (a throwing/rejecting execute is captured as a failed job; a
// broken listener is caught and ignored). Never throws, never blocks.
export async function runBatch(plan, handlers) {
  const h = (handlers && typeof handlers === 'object') ? handlers : null;
  const emit = (event) => {
    if (h && typeof h.onEvent === 'function') {
      try { h.onEvent(event); } catch (_e) { /* a broken listener must not stall the run */ }
    }
  };
  const steps = normalizePlanSteps(plan, (msg) => emit({ type: 'warning', message: msg }));
  if (!steps.length) return [];

  const results = [];
  const statusById = new Map(); // id -> 'succeeded' | 'failed' | 'skipped'
  emit({ type: 'run-start', total: steps.length });

  for (const step of steps) {
    // FAILED-DEP POLICY: a dep that did not succeed (failed OR skipped -
    // transitive) blocks this job. MISSING-DEP-IN-RUN: a dep id absent from
    // this run is assumed satisfied (resume case), never a deadlock.
    let unmet = null;
    for (const dep of step.dependsOn) {
      const depStatus = statusById.get(dep);
      if (depStatus === undefined) continue; // not in this run: assumed done
      if (depStatus !== 'succeeded') { unmet = { dep, depStatus }; break; }
    }
    if (unmet) {
      const reason = `dependency "${unmet.dep}" is ${unmet.depStatus}`;
      const result = {
        id: step.id, label: step.label, status: 'skipped', error: reason,
        priority: step.priority, dependsOn: step.dependsOn.slice(), job: step.job
      };
      results.push(result);
      statusById.set(step.id, 'skipped');
      emit({ type: 'job-settle', id: step.id, label: step.label, status: 'skipped', error: reason });
      continue; // the run CONTINUES - a blocked job is data, not an abort
    }

    emit({ type: 'job-start', id: step.id, label: step.label, seq: step.seq });
    let status = 'succeeded';
    let error = null;
    if (typeof (h && h.execute) !== 'function') {
      // Engine misuse is still DATA: every job skips with a reason, nothing throws.
      status = 'skipped';
      error = 'no execute handler provided';
    } else {
      try {
        // RESULT NORMALISATION POLICY: { ok: false, error } -> failed;
        // anything else returned -> succeeded; a throw -> failed + message.
        const res = await h.execute(step);
        if (res && typeof res === 'object' && res.ok === false) {
          status = 'failed';
          error = (typeof res.error === 'string' && res.error)
            ? res.error
            : `job "${step.id}" failed`;
        }
      } catch (err) {
        status = 'failed';
        error = String((err && err.message) || err);
      }
    }
    const result = {
      id: step.id, label: step.label, status, error,
      priority: step.priority, dependsOn: step.dependsOn.slice(), job: step.job
    };
    results.push(result);
    statusById.set(step.id, status);
    emit({ type: 'job-settle', id: step.id, label: step.label, status, error });
  }

  const summary = runSummary(results);
  emit({ type: 'run-end', succeeded: summary.succeeded, failed: summary.failed, skipped: summary.skipped });
  return results;
}

// ---------- runSummary ----------

// Public: the report shape. succeeded/failed/skipped are COUNTS; errors is
// the [{ id, label, error }] detail list for FAILED jobs. Junk input (non-
// array, junk rows) is tolerated: zeroed/partial report, never a throw.
export function runSummary(results) {
  const summary = { succeeded: 0, failed: 0, skipped: 0, errors: [] };
  if (!Array.isArray(results)) return summary;
  for (const r of results) {
    if (!r || typeof r !== 'object') continue;
    if (r.status === 'succeeded') {
      summary.succeeded++;
    } else if (r.status === 'failed') {
      summary.failed++;
      summary.errors.push({
        id: typeof r.id === 'string' ? r.id : null,
        label: typeof r.label === 'string' ? r.label : (typeof r.id === 'string' ? r.id : ''),
        error: typeof r.error === 'string' && r.error ? r.error : 'failed'
      });
    } else if (r.status === 'skipped') {
      summary.skipped++;
    }
  }
  return summary;
}

// ---------- resumeFromFailure ----------

// Public: the remaining plan after a run - one step per job that did NOT
// succeed (failed + skipped), in the original execution order (dependencies
// stay ahead of dependents). The output is a bare step array that runBatch
// accepts directly. Succeeded jobs are excluded: resume never re-renders
// finished work. Junk rows are dropped silently-tolerantly (nothing throws);
// a result without a usable id cannot become a step and is skipped.
export function resumeFromFailure(results) {
  if (!Array.isArray(results)) return [];
  const out = [];
  for (const r of results) {
    if (!r || typeof r !== 'object') continue;
    if (r.status !== 'failed' && r.status !== 'skipped') continue;
    const id = typeof r.id === 'string' ? r.id.trim() : '';
    if (!id) continue; // an id-less result cannot be re-planned
    out.push({
      id,
      label: (typeof r.label === 'string' && r.label.trim()) ? r.label.trim() : id,
      priority: normalizePriority(r.priority),
      dependsOn: Array.isArray(r.dependsOn)
        ? r.dependsOn.filter(d => typeof d === 'string' && d.trim()).map(d => d.trim())
        : [],
      seq: out.length,
      job: (r.job && typeof r.job === 'object') ? r.job : null
    });
  }
  return out;
}