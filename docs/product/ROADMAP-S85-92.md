# NovaCut Studio — Phase 11 Roadmap (Sprints 85–92 → v2.9.0)

**Theme: Performance & Scale.** Phase 11 hardens NovaCut for the projects its buyers actually run: IG producers and YouTubers working with hundreds of clips, 4K sources, and long sessions. NovaCut ALREADY ships: `tools/perf-probe.mjs` (startup/paint/frame budgets + hermetic LOD checks, 1160-clip synthetic project), timeline.js LOD tiers (`lodTier`/`createLodGuard`/`advanceLodGuard`, 400/1500 thresholds), mediaorg.js `projectHealthReport` + `HEALTH_THRESHOLDS`, the proxy source path in preview.js (S8A), queueModel.js/batchRender.js (P7 queue + batch), HISTORY_MAX_BYTES 288MB with the cap-agnostic mechanism pin (S51), autosave + ui-prefs persistence, and the store's whole-project-JSON history. Phase 11 builds scale benchmarking, incremental preview rendering, memory hygiene, startup time, proxy automation, and extreme-scale timeline virtualization ON TOP. Phase discipline carries: **engines pure-ESM + hermetic (no DOM/node top-level imports), performance claims MEASURED (perf-probe extensions + real timings, never vibes), engine-first waves + sequential GUIs on app.js, legacy byte-stability everywhere**. Lane: features/UI/flow only; business/GTM parked.

## 1. Research round 11 (2026-12-10) — signals

| # | Signal | Evidence | Phase-11 response |
|---|---|---|---|
| N49 | **Frame caching / layer caching is the render-speed lever** — exploiting frame similarity + cached render stages is the established way real-time video tooling stays fast | [ReFrame: Layer Caching for Accelerated Inference (arXiv 2025)](https://arxiv.org/html/2506.13814v1), [Enhancing and Optimizing the Render Cache (ResearchGate)](https://www.researchgate.net/publication/220852914_Enhancing_and_Optimizing_the_Render_Cache) | S86: incremental preview rendering — an LRU frame-cache policy engine + invalidation rules + hit-rate telemetry |
| N50 | **Data-heavy Electron apps need deliberate memory hygiene** — profiling, virtualization, worker threads, and process limits are the documented levers | [Electron Memory Optimization: Fixing Leaks in Data-Heavy Apps (2026)](https://tibicle.com/blog/electron-memory-optimization-fixing-leaks-in-data-heavy-apps) | S87: memory hygiene — history/snapshot budget model + retention guidance surfaced in-app |
| N51 | **Proxy automation is best-practice table-stakes** — proxy resolution matched to the offline editing resolution (4K→1080p/720p typically suffices), fast storage for hot proxies, bandwidth-aware placement | [Automating Proxy Generation for Media Workflows (2026)](https://www.archiware.com/blog/automating-proxy-generation-for-media-workflows/), [How to build a proxy editing workflow (2026)](https://studio-supplies.com/blogs/guides/how-to-build-proxy-editing-workflow) | S89: proxy policy engine — source-aware recommendations + auto-proxy batch riding the existing queue |
| N52 | **Startup budgets are won by lazy-loading and phase discipline** — Electron performance guides + plugin-heavy editors converge on measured boot phases and deferred non-critical wiring | [Optimizing Desktop Apps with Electron: Performance insights (2026)](https://redskydigital.com/au/optimizing-desktop-apps-with-electron-performance-and-security-insights/), [neovim lazy-load startup discussion](https://www.reddit.com/r/neovim/comments/1whrnhi/how_do_i_make_my_nvim_load_faster/) | S88: startup-time engine — phase ledger + deferral plan model measured against perf-probe budgets |

**Internal signals (measured, this repo):** perf-probe passes at 1160 clips/5 tracks/560s (startup ≤2500ms, paint ≤12ms, frame ≤16.7ms budgets — `docs/PERF.md`); the S51 undo-cap incident proved snapshot size × depth is the memory pressure point (96MB→288MB fix); timeline LOD thresholds 400/1500 are pinned but untested beyond ~1200 clips; the proxy path exists (S8A) but generation is manual.

## 2. Sprint specs (engine-first split; GUIs sequential on app.js)

### Sprint 85 — Large-Project Hardening & Scale Benchmarks
- **Engine (S85-A):** NEW `renderer/js/scalemodel.js` (pure): a scale model — operation-cost estimates for timeline work at N clips (insert/select/LOD tier transition/health scan/serialize), tier-boundary warnings extending the mediaorg HEALTH_THRESHOLDS stance, a synthetic-project generator spec (deterministic seed → clip/track/cue distributions) shared with the perf-probe ladder, and budget predicates (what stays under paint/frame budgets at which N). Pure, deterministic, frozen-input purity, junk-tolerant.
- **GUI (S85-B):** scale reporting in the project-health dialog (tier status at the current N + the engine's budget predicates) + a `tools/perf-probe.mjs` extension: a scale ladder (100→500→1000→2000→5000 clips) measured and written into `docs/PERF.md` (measured section refresh is the tool's existing behavior).
- **Acceptance:** scale model hermetic + deterministic; ladder measured on the real machine (numbers in docs/PERF.md); health dialog reports tier + budgets; no regressions in the existing probe.

### Sprint 86 — Incremental Preview Rendering
- **Engine (S86-A):** NEW `renderer/js/previewcache.js` (pure): an LRU frame-cache POLICY model — cache keys (mediaId, time-quantum, transform/style hash), eviction policy tied to a byte budget, invalidation rules per edit kind (clip prop change → that clip's entries; rescale/format change → frame-keyed entries invalidated; title/style edits → composite-hash invalidation), hit-rate/miss-reason stats model, and a warm-up window policy (playhead-adjacent frames first). The engine is the POLICY; preview.js stays the executor (documented seam — GUI sprint may wire additively). Pure.
- **GUI (S86-B):** a preview-cache surface (Studio card or health-dialog row — decide by reading the preview flow): on/off toggle, byte budget, live hit-rate readout from the engine's stats, "clear cache" action; additive preview.js wiring if (and only if) it can keep legacy behavior byte-stable when the cache is off.
- **Acceptance:** cache policy hermetic + deterministic; invalidation rules pinned per edit kind; hit-rate telemetry honest (measured, not simulated); cache-off path byte-stable.

### Sprint 87 — Memory Hygiene
- **Engine (S87-A):** NEW `renderer/js/memoryguard.js` (pure): a memory hygiene model — history snapshot budget analysis (per-entry bytes estimated from project JSON size × depth against HISTORY_MAX_BYTES; the S51 incident is the pinned precedent), retention guidance (undo depth vs project size curves), long-session pressure signals (autosave payload size, library file sizes, word-timings volume — the S51 285MB inflation path), and recommendation predicates (what to trim/suggest at which pressure). Pure, deterministic.
- **GUI (S87-B):** a memory-hygiene surface (health-dialog section or Studio card — decide): budget bar (history bytes vs cap), undo-depth guidance at the current project size, pressure signals with honest "measured vs estimated" labels, and the documented trim actions (e.g. clear undo history as an explicit user action with an in-app confirm — NO native dialogs).
- **Acceptance:** budget model hermetic + pinned against the S51 numbers; guidance honest (estimates labeled); no silent trims.

### Sprint 88 — Startup Time
- **Engine (S88-A):** NEW `renderer/js/startuptrace.js` (pure): a startup-phase ledger model — named boot phases (welcome/media-scan/first-paint/hook-install/etc.) with measured durations fed in, budget predicates from the perf-probe budgets (2500ms startup), a deferral-plan model (which boot wiring can ride after first paint and the measured saving each deferral buys), and a regression-check model (phase over budget → which deferrals to apply). Pure.
- **GUI (S88-B):** actual boot deferrals in app.js within the measured budget (the GUI sprint owns the app.js surgery — house discipline: each deferral keeps its behavior pinned), a startup-report line in the health dialog (phases + budgets + verdict), and `?dev=1` hooks feeding measured phase durations.
- **Acceptance:** startup measured before/after (perf-probe numbers in docs/PERF.md); every deferral behavior-pinned; no phase regresses past budget.

### Sprint 89 — Proxy Automation
- **Engine (S89-A):** NEW `renderer/js/proxypolicy.js` (pure): a proxy policy model — source resolution/codec/duration → recommended proxy resolution/bitrate/format (N51: 4K→1080p/720p offline-editing match; codec-aware encode choices riding the encoders.js registry stance), auto-proxy thresholds (when a source is "big enough" to deserve a proxy), storage-placement guidance (fast-storage note, honest about what the app can and cannot know), and a batch proxy-generation PLAN composing with queueModel.js (P7 queue semantics — jobs, not execution). Pure.
- **GUI (S89-B):** a proxy-policy card (Studio media cluster — document placement): per-source recommendations, an auto-proxy toggle + thresholds, and "generate proxies for selection/library" feeding the existing queue (the queue executes; the policy plans). Composes with the S8A proxy source path.
- **Acceptance:** policy model hermetic; recommendations empirically sane against the bundled encoders (encode shapes probe-verified like S63/S64); queue integration one-plan-many-jobs; legacy proxy path untouched.

### Sprint 90 — Extreme-Scale Timeline Virtualization
- **Engine (S90-A):** NEW `renderer/js/lanemodel.js` (pure): virtual-lane window math for extreme scale — visible-range computation from scroll/zoom state, stripe/diamond/label culling windows, LOD tier interaction (timeline.js lodTier/lodClipDetail), a mini-map viewport model, and hit-testing for off-screen-but-near clips (selection by keyboard at 10k clips). Pure, deterministic.
- **GUI (S90-B):** lane virtualization in the timeline rendering path (additive: the full-render path stays for small N; virtualization engages past a pinned threshold) + a mini-map strip (decide placement by reading timeline.js's draw()); keyboard navigation at extreme N pinned.
- **Acceptance:** virtualization hermetic + measured (paint budget at 5000+ clips from the S85 ladder); full-render byte-stability below threshold; mini-map honest.

### Sprint 91 — Phase-11 Polish + Audit (round 8)
- i18n completeness + a11y round 8 for ALL phase-11 surfaces (scale/health reporting, cache surface, memory hygiene, startup report, proxy policy, mini-map): keyboard/SR/contrast/reduced-motion audit, zh-CN naturalness, coverageReport ≥ 100%. Friction re-measure (audit-table method — the S83 pattern; deliver `docs/product/AUDIT-S91.md`).
- **Acceptance:** coverage held; new surfaces pass the a11y audit; audit-table delivered.

### Sprint 92 — v2.9.0 Release Gate
- Full QA sweep (all suites + export-smoke + perf-probe INCLUDING the new scale ladder + staged live CDP smoke over phase-11 surfaces), CHANGELOG v2.9.0, version bump, tag.

## 3. Dependencies & ordering
- **Wave 1 (parallel, disjoint new-module engines):** S85-A (scalemodel.js) ∥ S86-A (previewcache.js) ∥ S87-A (memoryguard.js) ∥ S89-A (proxypolicy.js).
- **Wave 2 (parallel, disjoint new-module engines):** S88-A (startuptrace.js) ∥ S90-A (lanemodel.js).
- **Wave 3 GUIs (sequential on app.js):** S85-B → S86-B → S87-B → S88-B → S89-B → S90-B (order by engine readiness; S88-B owns the app.js boot surgery and lands after the reporting surfaces so its pins see the final boot shape).
- S91 polish after the GUI wave; S92 gate.
- Shared-resource note: S85-B and S88-B both touch `tools/perf-probe.mjs`/`docs/PERF.md` — S85-B lands first (ladder), S88-B extends the same tool (startup phases); sequential GUI order keeps them disjoint in time.

## 4. Status board

| Sprint | Theme | Status |
|---|---|---|
| 85 | Large-project hardening & scale benchmarks | 🟡 engine ✅ (task-142: scalemodel.js — PERF.md-calibrated cost model + 495-combination LOD parity matrix + xorshift32 generator (validate-proven); 40 tests; commit aae0837) + GUI ✅ (task-148: S85-B landed 49a2ab8 — health-dialog scale section (scalemodel-composed verdict/tier/budget rows) + --ladder 5-rung measurement into PERF.md (tier parity 100/100, 5000-rung divergence recorded as data); 368/368) |
| 86 | Incremental preview rendering | 🟡 engine ✅ (task-143: previewcache.js — zero-import LRU policy: source-time frame quantum, per-edit-kind invalidation planner, deterministic reducer eviction, strict disabled pass-through; 45 tests; commit 18a9f5f) + GUI ✅ (task-149: S86-B landed 447944f — ⚡ Preview cache Studio card + additive preview.js offscreen-layer executor (gate-before-decode hit blit, off path pinned legacy, keyframed/blur-fill excluded) + store change-path invalidation feed; smoke 93.4% real hit rate, usedBytes exactly 8294400; 484/484) |
| 87 | Memory hygiene | 🟡 engine ✅ (task-144: memoryguard.js — S51-calibrated snapshot budget (4.753MB fixture exact), linear depth curve, HEALTH_THRESHOLDS-anchored severities, estimated-vs-measured labels; 31 tests; commit e699154) + GUI ✅ (task-150: S87-B landed 21fbe56 — health-dialog memory section (measured stack bytes vs 288MB cap + projection, S51-anchored severities, four pressure signals) + additive store API (getHistoryStats/trimHistoryTo) + confirm-gated trim verified through real undos; 458/458) |
| 88 | Startup time | 🟡 engine ✅ (task-146: startuptrace.js — zero-import 21-phase boot map with app.js line refs, three-band verdict on prePaintMs, 7 deferral candidates as DATA, regression model, versioned baseline; 40 tests; commit 42d08ac) + GUI ✅ (task-151: S88-B landed b701288 — 5 deferrals applied / 2 skipped documented (dialog-build adjacency, dev-hooks zero-cost), 21-phase ledger feed + health-dialog startup section + versioned baseline, PERF.md anchors refreshed (576→597/895→910) + ladder section restored with provenance, startup 607→597ms; 397/397) |
| 89 | Proxy automation | 🟡 engine ✅ (task-145: proxypolicy.js — N51 resolution-match tiers riding the encoders registry, auto-proxy predicates mirroring PROXY_4K_MIN_DIM, queue-compatible batch plan, calibrated estimates; 43 tests; commit 59dc264); GUI queued (S89-B) |
| 90 | Extreme-scale timeline virtualization | 🟡 engine ✅ (task-147: lanemodel.js — visible-range + culling windows (binary-search proven vs linear on 10k), scalemodel viewport IMPORT + LOD parity matrix, mini-map model, O(1)-within-track nav, VIRTUALIZE_THRESHOLD 2000; 36 tests; commit c6947e3); GUI queued (S90-B) |
| 91 | Phase-11 polish + audit (round 8) | ⚪ planned |
| 92 | v2.9.0 release gate | ⚪ planned |

**Release plan:** v2.9.0 after S92. Phase-10 baseline: v2.8.0 tagged (a9a299a), gate 2178/2178 tests (60 suites). Parked business items: PHASE4-KICKOFF.md §5 D1–D10. Master arc: PHASE6-15-PLAN.md.