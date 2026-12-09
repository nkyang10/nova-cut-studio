# NovaCut Studio — Phase 4 Roadmap (Sprints 29–36 → v2.2.0)

**Scope directive (product owner, 2026-12-09): features, UI design, and flow ONLY.** Business/GTM items from [PHASE4-KICKOFF.md](PHASE4-KICKOFF.md) (pricing D2, SEA G3, agency pilots G2, benchmark marketing, EU sequencing D8, bus factor D9, MCP dev-channel marketing G4) are PARKED — not deleted; they resume on owner decision. The local-ASR feature (G1/D1) is parked too until the stance amendment is decided; S34 ships its friction-reducing substitute instead.

**Research round:** the phase-4 signal source is the expert panel ([PHASE4-KICKOFF.md](PHASE4-KICKOFF.md), [PANEL-YOUTUBER.md](PANEL-YOUTUBER.md), [PANEL-MEDIA.md](PANEL-MEDIA.md)) — both panelists ran live 2026 searches; their pain rankings and flow critiques are the acceptance-criteria anchor for this phase. Diagnosis: **"the gap is friction, not features."**

## 1. Phase-4 theme — Friction Kill

Every sprint removes a measured workflow tax from a real editing day (Aiden's Tuesday narrative): caption acquisition, CJK deliverables, auto-cut review, repurposing control, podcast angle cutting, weekly bundle throughput, upload-prep metadata, and the table-stakes seams (import robustness, undo depth, queue durability, relink UX, big-file proxies).

## 2. Sprint specs (engine-first split per house pattern)

### Sprint 29 — Auto Cut Review Flow (pain #2: ~10% of cuts need manual undo EVERY video)
- **Engine (S29-A):** autocut.js — protected-pause model (regions per media/clip that planAutoCut never cuts, ±pad); review-list model (plan items with accept/reject state, batch ops, jump targets); sensitivity presets per video type (talking-head/vlog/podcast → threshold/min-silence pairs). store.js — addProtectedPause/removeProtectedPause/protectedPausesFor APIs (one history step each) + validate.js normalization (legacy byte-stability). CLI: `autocut --list` (review-list JSON out), `--presets <type>`.
- **GUI (S29-B):** Auto Cut dialog redesign to a two-pane review flow — detected-cuts list (accept/reject per cut, select all/none, click-to-jump, live before/after duration) + "🛡 Protect this pause" at playhead + sensitivity preset picker; timeline shows protected zones (autocut-stripe convention); protected pauses visibly excluded from the plan.
- **Acceptance:** reject 30 of 45 cuts without hunting; a protected pause survives any plan; preset switch re-plans deterministically; hermetic tests + one-undo-step applies.

### Sprint 30 — CJK/Bilingual Subtitle Pipeline (pain #3: EN audio + zh-CN subs is the standard deliverable, currently manual)
- **Engine (S30-A):** subtitles.js — CJK-aware line-breaking (no mid-word breaks; kinsoku rules: line never STARTS with 、。」』）etc., never ENDS with 〖《「『; max chars/line per platform); export profiles registry: `youtube-srt` (SRT, separate-track semantics documented), `reels-burned` (ASS burned-in), `generic-srt`; font strategy = system detection via existing fontFor + documented fallback stack (Microsoft YaHei → Noto Sans CJK → SimSun → sans), NO bundling (license cost decision parked). exporter.js — profile-aware ASS Fontname (extends the S19-A CJK routing), SRT export per profile, byte-identity for non-CJK Latin flows (golden tests).
- **GUI (S30-B):** Captions tab — export-profile picker + line-break preview (shows the wrapped result per profile) + burned-in vs SRT explanation; SRT round-trip validation (export → re-import → no drift; table-stakes item).
- **Acceptance:** one action yields a platform-correct zh-CN subtitle deliverable from EN audio; no mid-word CJK breaks; kinsoku violations = 0 in tests; Latin exports byte-identical.

### Sprint 31 — Publish Pack Export (pain #9: 14 deliverables/week, queue chaining is one-at-a-time)
- **Engine (S31-A):** NEW renderer/js/publishpack.js (pure): publishPackPlan(project, opts={targets:[master4k, master1080, vertical×N, subs-variants]}) → ordered job list (queue specs from the S8 queue shape + S24 exportSpec conventions), naming conventions per target, dependency ordering (subs variants after their master); determinism + junk tolerance. exporter.js/queue integration per the S24 job-opts mechanism (staggered: after S30-A frees exporter.js).
- **GUI (S31-B):** "📦 Publish pack" dialog — target checkboxes (defaults per project aspect), naming preview, one click → queued batch with per-job progress (existing queue panel); pack presets saved (ui-prefs pattern).
- **Acceptance:** one project → whole weekly bundle queued in one action; queue survives across dialog closes; naming collision-free.

### Sprint 32 — Shorts Factory v2 (pain #4: black-box scores + center-crop reframe + no per-short cover)
- **Engine (S32-A):** highlights.js — score breakdown exposure (per-segment reasons already computed: marker weights, scene density, beat alignment, silence penalties → surface as structured breakdown, no behavior change to scoring); reframe improvement: deterministic subject-bias heuristic (left/center/right + auto from scene-cut/energy analysis where cheap — NO models per stance); per-short cover/title fields in the short model.
- **GUI (S32-B):** Shorts dialog — "why this score" expandable breakdown per short; reframe bias control (auto/L/C/R + live crop preview on the short's clips); per-short cover picker (from cover studio plans or frame grab) + on-screen title text; export honors cover/title.
- **Acceptance:** every score shows its reasons; reframe is user-controllable and deterministic; a short exports with its chosen cover/title in one action.

### Sprint 33 — Podcast Multicam Auto-Switch (pain #5: 60-min 2-cam episode = manual angle grind, ~90 min)
- **Engine (S33-A):** multicam.js — audioEnergyPlan(group, clips, opts): per-window per-angle audio energy (existing PCM decode path or ffmpeg astats per segment — deterministic), propose editable switch plan (loudest-mic-wins with hysteresis to avoid flutter); driftCorrection: per-angle correlationSync against the reference angle refines offsets automatically (S13 engine reuse) with before/after report.
- **GUI (S33-B):** Multicam modal — "⚡ Auto-switch plan" button (energy-based, feeds the existing switch-plan preview overlay, editable) + "🎯 Correct drift" action per group (offset deltas shown, one-undo apply).
- **Acceptance:** sync → auto-plan → apply cuts a 2-cam episode's angle work to review-only; drift corrected to ±0.05s on synthetic delayed audio; plan stays editable.

### Sprint 34 — Sponsor Kit + Upload Metadata + ASR Helper (pains #7/#8/#10 + caption-acquisition friction substitute)
- **Engine (S34-A):** brand-kit sponsor block model (disclaimer card + lower-third + loudness preset as a template-plan fragment — templates.js extension); chapters/description skeleton generator (markers + transcript → chapter list with timecodes + description skeleton text — pure, deterministic); ASR acquisition helper: audio-extract preset command (48k mono wav optimised for ASR) + documented one-command path + import validation feedback (the parked G1's friction-reducing substitute — no model bundled).
- **GUI (S34-B):** one-click "Insert sponsor block" at playhead (brand-kit picker); "Export chapters & description" action (txt/md download); caption tab gains "Prepare audio for ASR" helper button + import-status guidance.
- **Acceptance:** sponsor block inserts with correct loudness in one step; chapters match markers + transcript; ASR helper produces an importable-audio artifact with clear next-step guidance.

### Sprint 35 — Table-Stakes UX Audit + Flow Polish (Aiden's table-stakes list)
- **Audit + fix pass (measure first, fix real gaps):** (1) import robustness — mixed frame rates/VFR screen capture absorbed silently (auto fps detection at import; CapCut-parity); (2) undo depth + autosave trust on 1h+ projects; (3) keyboard-first completeness + REMAPPABLE shortcuts (new: shortcut editor UI); (4) export queue survives app restart (persist pending jobs); (5) SRT/VTT round-trip (with S30); (6) relink as ONE dialog (batch relink UX polish); (7) proxies automatic per-project for big files (threshold on clip count/resolution — "don't make me think about proxies"); (8) thumbnail phone-scale preview + exact-spec A/B export pack (Q4: 1280×720 <2MB, filename conventions).
- **Acceptance:** each of the 8 items measured (before/after numbers in the report) and fixed or documented-with-reason; shortcut editor persists; queue restore works.

### Sprint 36 — v2.2.0 Release Gate
Full QA sweep (all suites + export-smoke + perf-probe + live CDP smoke over phase-4 surfaces), CHANGELOG v2.2.0, version bump, tag.

## 3. Dependencies & ordering
- Wave 1 (parallel, disjoint): S29-A (autocut/store/validate) ∥ S30-A (subtitles/exporter) ∥ S33-A (multicam).
- Wave 2: S32-A (highlights — independent) + GUI sprints sequential on app.js: S29-B → S30-B → S33-B → S32-B (order = impact).
- S31-A staggered after S30-A (exporter.js); S31-B after S31-A.
- S34 after Wave 2 GUIs (templates.js + app.js); S35 last (touches everything, audit-first); S36 gate.
- Engine-first split keeps agents collision-free; app.js/index.html ownership stays sequential across GUI sprints (house rule).

## 4. Status board

| Sprint | Theme | Status |
|---|---|---|
| 29 | Auto Cut Review Flow | ✅ done — engine ✅ (task-60: per-media protected pauses, review-list model, AUTOCUT_PRESETS, CLI --presets/--list; 250/250; commit 3125425) + GUI ✅ (task-64: two-pane cut review list w/ reject→re-plan flow (working-silences filtering, verdicts survive re-plans via (clipId,inPoint) keys), 🛡 protect-this-pause ±0.5s + teal timeline zones (LOD-gated), preset chips w/ slider precedence, ac-min step 0.05, 27 i18n keys; full suite 1021/1021; commit 9f9a915) + release-robust version pin fix |
| 30 | CJK/Bilingual Subtitles | ✅ done — engine ✅ (task-61: kinsoku-aware breakCjkLine, SUBTITLE_PROFILES (youtubeSrt 42/20, reelsBurned 32/16, genericSrt), cuesToSrtProfiled, CJK_FONT_FALLBACK via existing fontFor; 95/95; c5d2048) + GUI ✅ (task-66: profile picker w/ effective-profile marking, pre-wrap kinsoku preview (probe-verified firing under all 3 profiles), profiled SRT wiring + warnings toast, VTT documented-unprofiled, round-trip validation tests, 17 i18n keys; 199/199; commit cd552df) |
| 31 | Publish Pack Export | ✅ done — engine ✅ (task-63: 7-target registry, ordered collision-safe plans, DEFAULT_PACKS, S8/S24 composition, zero exporter changes; 23/23; e7bf086) + GUI ✅ (task-69: pack dialog w/ ui-prefs presets (cap 8), queue mapping per composition contract (fps at queue time, encoder from dialog selection), subs SRT/VTT instant downloads + subsBurned shipped as a queue burn-in RENDER (no exporter touch; project-native geometry documented loudly), output-dir reuse, 43+11 i18n keys; 97/97; commit 1e97610) |
| 32 | Shorts Factory v2 | ✅ done — engine ✅ (task-65: breakdown ledger sum-to-total invariant, reframeCropX bias geometry, coverSource/titleText model; 93/93; 9713016) + GUI ✅ (task-68: 🔍 why-this-score 7-row panel w/ proportional bars, bias chips + 264×148 crop schematic, per-short cover → ".cover.png" SIDECAR (frame-grab via hidden media element / card via drawCard / plan → documented fallback), title BAKED via first-clip title snapshot (frozen exporter path, zero exporter changes), cropX advisory documented, 32 i18n keys; 163/163; commit 9d6f7ff); GATE NOTE: v2.2.0 live smoke must empirically verify the hidden-video frame grab (agent could not launch Electron) |
| 33 | Podcast Multicam Auto-Switch | ✅ done — engine ✅ (task-62: audioEnergyPlan hysteresis state machine 26ms/60min + correlationSync drift correction ±0.05s; 62/62; dff0e6c) + GUI ✅ (task-67: ⚡ energy auto-switch proposal → existing preview overlay (nothing written, ✂ Apply is the only materializer), 🎯 drift panel (old→new + deltas + confidence) + one-step bulk offset apply via S13-B precedent, apply-flow fix for fresh-group dead-end (approved deviation, headless-verified), 38 i18n keys; 130/130; commit 7385a1f) |
| 34 | Sponsor Kit + Metadata + ASR Helper | ✅ done (task-70: sponsor block (disclaimer card reusing the hook layout + single-phase lower-third + mixPatch loudnorm/voicePreset via existing setMix), uploadmeta.js chapters/description skeleton (🤝 marker convention, md/txt), CLI chapters + audio-for-asr (48k mono wav, voice-track media), GUI sponsor insert + 📄 Chapters + 🎙 ASR audio buttons w/ next-step guidance, whisper-import error hints, ~35 i18n keys; 237/237; commit d7b5902) |
| 35 | Table-Stakes UX Audit + Polish | ⚪ planned |
| 36 | v2.2.0 Release Gate | ⚪ planned |

**Release plan:** v2.2.0 after S36. Phase-3 baseline: v2.1.0 tagged (e1d7189), gate 908/908 tests. Parked business items: PHASE4-KICKOFF.md §5 D1–D10.