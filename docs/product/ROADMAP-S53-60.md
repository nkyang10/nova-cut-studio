# NovaCut Studio — Phase 7 Roadmap (Sprints 53–60 → v2.5.0)

**Theme: Batch & Automation.** Phase 7 turns NovaCut's single-project editing power into fleet operations: a render queue with priorities and dependencies, a deterministic macro recorder, CSV/template-driven batch variation, reusable project templates, unattended batch rendering, and multi-step automation chains. Lane: features/UI/flow only; business/GTM parked. Everything deterministic/local — **no ML models** (STANCE.md); "automation" here means recorded/replayable *deterministic* actions and data-driven variation, not generated content.

## 1. Research round 7 (2026-12-10) — signals

| # | Signal | Evidence | Phase-7 response |
|---|---|---|---|
| N33 | **A macro/action recorder is an explicitly requested NLE feature** — "recording and replaying a sequence of actions, similar to Actions in Photoshop"; effect presets cover single clips, a macro-style tool covers sequences | [Adobe Premiere feature request](https://community.adobe.com/feature-requests-730/workflow-automation-tool-for-premiere-pro-similar-to-photoshop-s-record-play-1329011), [VS Code Action Recorder](https://marketplace.visualstudio.com/items?itemName=DaryoushAlipourtirotir.action-recorder), [Power Automate desktop flows](https://learn.microsoft.com/en-us/power-automate/desktop-flows/recording-flow) | S54: deterministic macro recorder (store-op interception + replay) |
| N34 | **Render queues with dependencies/priorities are documented post-production practice** — "prepare jobs, check dependencies"; client-editing queues have blockers + worked dependency tables | [HTFS queue explainer](https://howtofilmschool.com/dictionary/queue/), [GGyess dependencies & blockers](https://blog.ggyess.com/en/dependencies-to-resolve-in-client-video-editing-queue/) | S53: render-queue v2 (priorities + dependency ordering) |
| N35 | **CSV/spreadsheet-driven batch generation is a category** — "a spreadsheet as a database to create hundreds of unique video files"; "select up to 50 videos, apply one style to all" | [GenBatch CSV guide](https://genbatch.com/guides/bulk-ai-video-generator-csv), [FluxNote CSV→video](https://fluxnote.io/guides/generate-video-from-csv-data), [BatchEdits](https://batchedits.com/), [Creatomate batch](https://creatomate.com/how-to/batch-video-editing) | S55: batch-from-data (template + CSV → variations) |
| N36 | **Unattended batch rendering** — "queue up dozens of camera views for the machine to process unattended" | [3ds Max batch rendering](https://studio3d.pro/the-complete-guide-to-automatic-batch-rendering-in-3ds-max-2024-2027/), [AE batch render](https://www.plainlyvideos.com/blog/batch-render-in-after-effects) | S57: unattended batch render (multi-project/comp runs + error recovery) |

## 2. Sprint specs

### Sprint 53 — Render Queue v2: Priorities & Dependencies
- Extend the S8 export queue + S35 restart-persistence: jobs carry a **priority** (high/normal/low) and optional **depends-on** job ids; the runner respects priority order and blocks a job until its dependencies complete; dependency cycles are refused with a clear error. Queue panel shows priority + dependency links; reordering respects both. Persisted across restart (S35 mechanism).
- Acceptance: priority ordering + dependency blocking hermetically tested; cycle refusal; restart persistence intact; the existing single-job flow unchanged.

### Sprint 54 — Macro Recorder (deterministic action record + replay) — FLAGSHIP, RISK ITEM
- A **store-operation interceptor** records the deterministic mutator calls a user makes (addClip, setClipProp, applyPreset, trim, etc.) into a named macro (a JSON op-list with params). **Replay** re-applies the op-list — scoped safely: literal replay on the current project, OR batch-apply over a target set (multiple clips / the S55 batch) with the obvious params (time offsets, values) adjusted. NO ML, NO UI-event replay — store-op level only (deterministic, testable).
- Scope guard: the engine agent scopes replay semantics to what stays deterministic + lossless; if general-purpose replay proves too semantic-risky, ship record + literal-replay + batch-apply-over-clips and document the boundary. GUI: record/stop/play controls, macro list, per-macro rename/delete, ?dev=1 hooks.
- Acceptance: recorded op-list round-trips (record → replay reproduces the same store state, hermetic); batch-apply adjusts the documented params; a malformed/junk op-list is refused, never half-applies.

### Sprint 55 — Batch from Data (template + CSV → variations)
- A **batch spec** = a project/template + a CSV/data source (rows) + a per-row mapping (which column feeds which template field/clip property). Generates one variation per row into the queue (extends S53/S8). Reuses the S16 recipes/templates engines where they fit; the CSV parsing + mapping is deterministic/local. A preview shows the first N variations before queuing.
- Acceptance: CSV → N variations hermetically (mapping, junk rows skipped with warnings, column-missing refusal); preview accurate; queue integration via S53.

### Sprint 56 — Project Template Library
- Save the current project's reusable structure (track layout, presets, intro/title sequence, media-bin organization, effect defaults — NOT the media files) as a named **project template**; load one to start a new project from it. Persisted (userData template library, ui-prefs-style). A template gallery UI (list + preview + create-from/delete).
- Acceptance: save → load reproduces the structure hermetically; media refs become placeholders (templates carry no files); gallery CRUD pinned.

### Sprint 57 — Unattended Batch Render
- Extend the queue for **multi-project / multi-comp batch runs**: a batch run processes a list of projects (or compositions) unattended, with per-job error capture (a failing job is logged + skipped, the run continues), a run summary (succeeded/failed/skipped), and resume-from-failure. Builds on S53 priority/dependency + S35 persistence.
- Acceptance: a multi-job run with an injected failure completes the rest + reports the failure; resume works; unattended (no dialog blocking — the S41/S47/S48/S49 in-app-dialog lesson).

### Sprint 58 — Automation Chains (multi-step recipe/preset chains)
- Extend the S16 recipes engine into **chains**: an ordered sequence of recipe/preset steps (e.g. clean-fillers → auto-color → caption-style → export-spec) applied as ONE deterministic pass with a single undo step, previewable before applying. Chain save/load (library, like S56 templates).
- Acceptance: chain = one undo step; step order respected; a failing step aborts cleanly (no partial apply) or skips per policy (document); chain library CRUD pinned.

### Sprint 59 — Phase-7 Polish + Audit
- i18n completeness + a11y round for ALL phase-7 surfaces (queue v2, macro recorder, batch-from-data, template gallery, batch render, chains): keyboard/SR/contrast/reduced-motion audit (the S43/S51 patterns), zh-CN naturalness, coverageReport ≥ the house standard. Friction re-measure of the new surfaces (audit-table method).
- Acceptance: coverage held; new surfaces pass the a11y audit; audit-table delivered.

### Sprint 60 — v2.5.0 Release Gate
- Full QA sweep (all suites + export-smoke + perf-probe + staged live CDP smoke over phase-7 surfaces), CHANGELOG v2.5.0, version bump, tag.

## 3. Dependencies & ordering
- **Wave 1 (parallel, disjoint engines):** S53 (queue v2 model) ∥ S54 (macro recorder engine) ∥ S55 (batch-from-data engine). S56 (template library) may join if a slot frees.
- **Wave 2 GUIs (sequential on app.js):** S53-B → S54-B → S55-B → S56-B → S57-B → S58-B (each GUI on top of its engine; app.js ownership sequential per house rule).
- S59 polish after the GUI wave; S60 gate.
- S57 (unattended batch render) builds on S53's queue model — order S53 before S57.

## 4. Status board

| Sprint | Theme | Status |
|---|---|---|
| 53 | Render queue v2 (priorities + dependencies) | ✅ done — engine ✅ (task-90: 6392a22, 37 tests) + GUI ✅ (task-96: app-side scheduler — priority selects + dependency chips + blockedBy waiting hints, resolveDependencies feeds the serial gate so execution order == resolver order, cycle-error banner runs NOTHING, persistence migration with defaults; 22 i18n keys; 175/175; commit eb6016e) |
| 54 | Macro recorder (deterministic record + replay) | ✅ done — engine ✅ (task-91: 6affedf, wrapper-based zero-store-change, 21 tests) + GUI ✅ (task-97: Studio-panel record/stop/play, ui-prefs macro library (cap 64), 10 wrapper-routed edit call sites, literal+batch replay w/ refusal toasts, golden-pin collisions resolved w/o editing existing tests, capture boundaries documented; 48 i18n keys; 1538/1538; commit ba3f753) |
| 55 | Batch from data (template + CSV) | ✅ done — engine ✅ (task-92: f251f16, quote-aware CSV + mapping + variation generation, 37 tests) + GUI ✅ (task-98: toolbar 📊 Batch dialog — CSV browse/paste, template/recipe selector, auto column-mapping over detected headers, variation preview w/ coerced-param chips, per-row project snapshots feeding the appliers, queued via the S53-B funnel, row-failure toast cap; 56 i18n keys; 191/191; commit a8913b4) |
| 56 | Project template library | ✅ done — engine ✅ (task-93: 78eb030, extract/apply + media placeholders + refuse-or-repair validation, 28 tests) + GUI ✅ (task-99: Studio-card gallery, save-as-template (cap 64) + new-from-template, templates.json persistence via existing IPC (zero main.js/preload change), WIRED relink-placeholder hand-off (openRelinkBatch placeholder mode reuses the S26-C machinery), fresh-project install boundary (validate.js drops path:'' so install rides newProject + state swap); 32 i18n keys; 190/190; commit cf93498) |
| 57 | Unattended batch render | ✅ done — engine ✅ (task-94: a5bf2ba, failure-capture-and-continue + resume, 31 tests) + GUI ✅ (task-100: 🤖 toolbar dialog — queue-jobs/ recent-projects sources, run-plan preview w/ cycle refusal, execute hook via the S53-B funnel → S8 path (100% app.js-side), failure-continue + resume-merge-by-id, test-pinned zero-native-dialog guarantee, restart via S35/S53-B persistence; 57 i18n keys; 203/203; commit 1433a01) |
| 58 | Automation chains (recipe/preset chains) | ✅ done — engine ✅ (task-95: aefdcd9, ABORT all-or-nothing + recipes-composed patch, 23 tests) + GUI ✅ (task-101: Studio-card library (chains.json via existing IPC) + modal step builder (recipes/presets + params), composed-patch preview, one-undo apply through the recipe path w/ exact rollback, abort-policy UX, store-private mirrors flagged as the one divergence risk; ~78 i18n keys; 203/203; commit d3b1e75) — FULL SUITE 1573/1573 |
| 59 | Phase-7 polish + audit | ✅ done (task-102: AUDIT TABLE — template-save-modal Esc-sweep GAP FIXED (stuck dialog), chain param key-input aria-label collision fixed, --nc-danger retokenized #D93B3B→#C62828 + new --nc-accent-ink #C2255C (all phase-7 priority/status/plan/chain inks AA, hue-locked, recomputed pins), 13 zh curly-quote→「」 normalization, recording gradient fixed at source; coverage 100% (2363 keys); startup/memory unaffected (6 modules = 190.6 KB, ~16.5ms eval); 4 documented deferrals; 186/186; commit see below) |
| 60 | v2.5.0 release gate | ✅ SHIPPED v2.5.0 — gate: 1579/1579 tests (36 suites), export-smoke all scenarios, perf-probe pass, staged CDP smoke (macro/template/chain cards + batch/batch-render dialogs + cycle banner + all phase-7 dev hooks, zero native dialogs, zero page errors); CHANGELOG v2.5.0 + version bump; tagged |

**Release plan:** ✅ **v2.5.0 SHIPPED** (tag on the S60 completion commit, 2026-12-10) — batch & automation phase: queue v2 (priorities + dependencies), macro recorder, batch-from-data, template library, unattended batch render, automation chains + polish/audit. Gate: 1579/1579 tests, export-smoke clean, perf budgets passed, staged CDP smoke (zero native dialogs/page errors). **Phase 7 (sprints 53–60) COMPLETE.** Next: phase 8 (S61–68 → v2.6.0, deep audio). Parked business items: PHASE4-KICKOFF.md §5 D1–D10. Master arc: PHASE6-15-PLAN.md.