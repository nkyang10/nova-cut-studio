# NovaCut Studio — Phase 6 Roadmap (Sprints 45–52 → v2.4.0)

**Theme: Foundations & Deferred Debt.** Phase 6 pays down the cross-phase backlog (the deferrals each phase honestly logged), then lands research-driven quality-of-life wins and a post-2.3 friction re-audit. Lane: features/UI/flow only; business/GTM parked. Everything deterministic/local.

## 1. Research round 6 (2026-12-10) — signals

| # | Signal | Evidence | Phase-6 response |
|---|---|---|---|
| N28 | **Batch editing is a productized category** — "select up to 50 videos, apply one style (silence removal, captions, zooms, cropping) to all" | [BatchEdits](https://batchedits.com/), [Creatomate batch guide](https://creatomate.com/how-to/batch-video-editing) | Seeds phase 7 (batch & automation); phase 6 lays groundwork only |
| N29 | **Render queues with dependencies/priorities are documented post-production practice** — "prepare jobs, check dependencies, distinguish a queue from a cue" | [HTFS queue explainer](https://howtofilmschool.com/dictionary/queue/) | Seeds phase 7 render-queue v2 |
| N30 | **FFmpeg sidechain compression / ducking is a known technique** + podcast ducking craft ("a duck applied before the edit goes wrong after it"; music should follow every cut) | [ffmpeglab sidechain](https://www.ffmpeglab.com/articles/ffmpeg-sidechain-compression.html), [mubert ducking](https://mubert.com/blog/audio-ducking-podcast-music-under-voice) | Seeds phase 8 (deep audio: ducking editor, sidechain routing) |
| N31 | **Waveform + vectorscope monitoring is a grading staple** (VEGAS/FCP comparison: "timeline-based color adjustments with waveform and vectorscope monitoring") | [worldmetrics 2026 color grading](https://worldmetrics.org/best/color-grading-video-software/) | Seeds phase 9 (deep color: scopes via signalstats) |
| N32 | **Media-bin organization + project management are everyday QoL pain** — color-coded bins, relink without breaking projects, automate imports, recent projects | [Premiere bins](https://helpx.adobe.com/premiere/desktop/organize-media/file-organization/bins-overview.html), [filmit.io 2026 guide](https://filmit.io/blog/manage-media-assets-in-premiere-pro-2026-guide), [post-production folder structure](https://thepostflow.com/post-production/take-your-efficiency-to-the-next-level-with-a-professional-post-production-folder-structure/) | S49 (recent projects/switcher) + S50 (media-bin polish) |

## 2. The backlog pool being paid down (honest deferrals from phases 4–5)
1. **timeline.js canvas inks below AA** (S43 deferral #1): beat ticks `#CDB4FF` (1.2–1.8:1), suggestion-diamond strokes (zoom-in 2.35, broll 3.01 on ruler) — non-text lane aids but text-adjacent. → **S45**
2. **`--nc-text-muted` house token ~3.6:1 on white** (S43 deferral #3): used on hints/empty-states across all sprints; needs its own sprint. → **S46**
3. **Destructive Overdub replacement** (S42 deferral): S42 shipped the non-destructive overlay; destructive in-place segment replacement needs a new store surface. → **S47**
4. **coverPlans id-cap UX** (S41 note): the 64-cap is silent. → **S48**
5. **loadSampleProject sequential-reload confirm ergonomics** (S41 note): concurrent re-entry fixed (S41); a sequential reload on a dirty project still hits the native `confirm()` — by design, but the ergonomics (in-app dialog / explicit "discard & reload") are worth polishing. → **S48**

## 3. Sprint specs

### Sprint 45 — Timeline Canvas Ink AA (backlog #1)
- timeline.js paint ONLY: darken `COLORS.beat` (beat ticks) + the suggestion-diamond strokes (zoom-in/cut-in/broll/graphic) to WCAG AA (≥4.5:1 for text-adjacent, ≥3:1 graphical-object per WCAG 1.4.11) against their actual ruler/clip backgrounds. Preserve hue families (diamonds↔badges stay one family). A test recomputes the ratios from the shipped constants.
- Acceptance: every canvas ink that is text-adjacent or a sole graphical indicator passes its AA threshold; hue families intact; LOD gating untouched.

### Sprint 46 — Muted-Token Contrast Sprint (backlog #2)
- style.css ONLY (house-wide): audit every use of `--nc-text-muted` (and sibling muted tokens); darken to AA (≥4.5:1 on their real backgrounds) where used as readable text; reclassify genuinely-decorative uses. Add contrast pins. Do NOT touch app.js/timeline.js logic — document any inline/hardcoded muted colors found elsewhere for a follow-up ticket.
- Acceptance: coverageReport + contrast pins green; no visual regression on the Sugar Studio palette (hue preserved, lightness adjusted).

### Sprint 47 — Destructive Overdub Replacement (backlog #3)
- NEW store surface: an in-place segment-replacement API (one history step) — e.g. `replaceSegmentWithAudio(clipId, segStart, segEnd, audioPath)`: trims/mutes the original speech window and places the TTS wav aligned to it, reconciling neighbors (the deleteWordRange + clip-split precedents). wordtiming.js engine support for segment boundaries. GUI: a "🔊 Replace (destructive)" action beside the S42 overlay variant, with a confirm + undo hint.
- Acceptance: destructive replace is one undo step; original track intact elsewhere; overlay variant unchanged; byte-stability preserved.

### Sprint 48 — Cover-Plans Cap UX + Sample-Reload Ergonomics (backlog #4+#5)
- coverPlans 64-cap: surface it (disable save + explain at cap, or list-and-replace flow) in the Cover Studio runtime-built section. loadSampleProject sequential dirty-project reload: replace/augment the native `confirm()` with an in-app dialog (house modal) offering "discard & reload sample" — keep the guard, improve the ergonomics.
- Acceptance: cap is visible + actionable; sample reload never uses a blocking native dialog under automation; both pinned.

### Sprint 49 — Recent Projects + Project Switcher (N32 QoL)
- A recent-projects list (paths + last-opened, ui-prefs or a small store slice), quick-open from the welcome screen + a toolbar/switcher affordance, unsaved-changes guard on switch (in-app dialog, not native confirm). READ the openProjectPath/doNew flows first.
- Acceptance: recent list persists; switching guards dirty state in-app; no native blocking dialogs.

### Sprint 50 — Media-Bin Organization Polish (N32)
- READ mediaorg.js first (tags/albums/smart-albums/findMedia). Candidates (pick after reading, document): color-coded bins/folders over the bin grid, watch-folder auto-import, or bin grouping improvements. Keep it deterministic/local.
- Acceptance: the chosen improvement is shipped + pinned; mediaorg contract unchanged or extended additively.

### Sprint 51 — Friction Audit #2 (post-2.3 re-measure)
- The S35-style audit-table method, re-run post-phase-5: startup time, memory on large projects, undo depth on transcript-heavy sessions, autosave reliability, relink polish, queue-restart. Measure → fix real gaps within scope → document deferrals. AUDIT TABLE report (item → before → fixed/deferred+why → after).
- Acceptance: audit table delivered; real gaps fixed; deferrals reasoned.

### Sprint 52 — v2.4.0 Release Gate
- Full QA sweep (all suites + export-smoke + perf-probe + staged live CDP smoke over phase-6 surfaces), CHANGELOG v2.4.0, version bump, tag.

## 4. Dependencies & ordering
- **Wave 1 (parallel, disjoint files):** S45 (timeline.js paint) ∥ S46 (style.css token).
- **Wave 2 (sequential on app.js + store.js):** S47 → S48 → S49 → S50 → S51.
- S52 gate after wave 2.

## 5. Status board

| Sprint | Theme | Status |
|---|---|---|
| 45 | Timeline canvas ink AA | ✅ done (task-83: COLORS.beat #CDB4FF→#3107a3 (alpha-modeled 1.1–1.3 → 3.14–6.81), suggestion diamonds → S43 badge inks by identity (zoom-in 5.71 / cut-in 5.97 / broll 6.49 / graphic 6.81 on ruler); beat ticks classified sole-graphical ≥3:1 (4.5 unreachable at alpha 0.5 over near-white — documented); pins in timeline-lod.test.mjs w/ alpha src-over blend + badge-ink family lock; 128/128; commit 2cf7b8f) |
| 46 | Muted-token contrast sprint | ✅ done (task-84: --muted #8A7B93→#74667C lightness-only hue-locked; --nc-text-muted 3.57–3.94 → 4.84–5.34 AA on all 4 real surfaces; --nc-text-soft/--nc-text already AA untouched; recomputing contrast pins + hue/tier stance locks; 1 decorative reclass noted; 4-item follow-up ticket list (app.js status-chip inks fail AA — next sprint candidate); 112/112; commit 7c366c1) |
| 47 | Destructive Overdub replacement | ✅ done (task-85: store replaceSegmentWithAudio — TRIM mode (audio tracks, speed-aware source cut + ripple-by-delta reconcile) / MUTE mode (video tracks, picture stays, voice on Overdub track), one-history-step bulk surgery, hard errors throw pre-pass; wordtiming wordRangeBounds; GUI in-app confirm modal (no native confirm — S41 lesson) + destructive action beside the S42 overlay; mediaId-not-audioPath (house split: store never touches fs); 22 i18n keys; 254/254; commit b810934) |
| 48 | Cover-plans cap UX + sample-reload ergonomics | ✅ done (task-86: cap = live count chip + disable/explain with overwrite escape (cap never blocks a replace), pure coverPlanSaveVerdict; sample-reload = in-app #sample-confirm-modal w/ one-shot consent (native confirm never fires on the sample path, other callers keep it), S41 coalescing guard intact; 12 i18n keys; 246/246; commit 2e8f16d) |
| 49 | Recent projects + switcher | ✅ done (task-87: recent list in ui-prefs (cap 12, case-fold dedupe, recorded via rememberProject), 🕘 toolbar popover + welcome quick-open (single source), in-app save/discard/cancel guard reusing the S48 dialog pattern — zero native confirm on the quick-open path; pre-existing Ctrl+O/Ctrl+N confirms left as-is (out of scope); 15 i18n keys; 197/197; commit e0bf076) |
| 50 | Media-bin organization polish | ✅ done (task-88: color-coded collapsible groups by kind/tag (MEDIA_GROUP_MODES + curated 12-color palette + djb2 hash, section-driven render w/ ONE shared item path, ui-prefs persisted), collapse + count badges rode along; watch-folder auto-import CONSIDERED+DEFERRED (fs.watch IPC = different risk class), standalone sort deferred (smart albums cover it); 14 i18n keys; 173/173; commit 2a70be4) |
| 51 | Friction audit #2 | ✅ done (task-89: AUDIT TABLE — status-chip AA FIXED (tokenized --nc-status-ok/warn/fail hue-locked, all ≥4.5 + in-family sweep), queue-restart DATA-LOSS FIXED (unacked Interrupted list rides snapshot, two-launch live proof), startup 614-635ms (4x under budget), memory +5.4MB/5000-clip (no gap), autosave/relink re-verified live; UNDO-DEPTH regression (96MB cap → ~20 steps on word-timed fixtures) deferred by the agent then RESOLVED by lead follow-up 8ddef23 (cap 96→288MB restores 60-step promise, cap-agnostic pin); 205/205; commit 9afcef1) |
| 52 | v2.4.0 release gate | ✅ SHIPPED v2.4.0 — gate: 1347/1347 tests (33 suites), export-smoke all scenarios, perf-probe pass, staged CDP smoke (grouping/recent/cover-cap/overdub/canvas surfaces, zero native dialogs, zero page errors); CHANGELOG v2.4.0 + version bump; tagged |

**Release plan:** ✅ **v2.4.0 SHIPPED** (tag on the S52 completion commit, 2026-12-10) — foundations & deferred-debt phase: canvas/muted/status-chip AA, destructive overdub, cover-cap + sample-reload UX, recent projects, media-bin grouping, friction audit #2 (+ undo-cap 288MB follow-up). Gate: 1347/1347 tests, export-smoke clean, perf budgets passed, staged CDP smoke (zero native dialogs, zero page errors). **Phase 6 (sprints 45–52) COMPLETE.** Next: phase 7 (S53–60 → v2.5.0, batch & automation). Parked business items: PHASE4-KICKOFF.md §5 D1–D10. Master arc: PHASE6-15-PLAN.md.