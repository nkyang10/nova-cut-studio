# NovaCut Studio — Phase 3 Roadmap (Sprints 21–28 → v2.1.0)

Product owner lens: selling to **IG producers and YouTubers** as their daily editing tool. Positioning: "CapCut speed, Descript-grade cleanup, Opus-style repurposing — all on your machine, no subscription, scriptable." Phase 2 (v1.3.0 + v1.4.0 + v2.0.0) delivered multicam, covers, encoders, review, media mgmt, i18n, a11y, launch hardening. Phase 3 closes the biggest remaining gap vs. the category leaders and cashes in the agent story.

## 1. Research round 3 (2026-12-09) — signals

| # | Signal | Evidence | Phase-3 response |
|---|---|---|---|
| N14 | **Text-based editing is the category-defining workflow** — Descript's core: delete a sentence in the transcript, the video cuts; "genuinely the most innovative approach in a decade" for dialogue content | [Descript Review 2026](https://aivideopicks.com/posts/descript-review-2026.html), [aisaastoolkit review](https://aisaastoolkit.com/blog/descript-review-2026) | S21/S22: transcript-driven editing built on the shipped word-timing engine (S11) + whisper-JSON import — local, no cloud transcription dependency |
| N15 | **One-click filler-word removal** is Descript's "borderline magical" feature (catches ~90% of um/uh; saves 1-2 h/video); no traditional NLE has it; locked behind $24/mo plans | [Descript review](https://aivideopicks.com/posts/descript-review-2026.html), [toolsbrief](https://toolsbrief.org/descript-review-2026/) | S21: filler detection (en + zh fillers) from transcript/word timings → one-click plan cleanup; free, local |
| N16 | **Thumbnail A/B testing is a paid-extension workflow** (TubeBuddy: upload 2-3 thumbnails, test on YouTube side; preview tool shows thumbnails in feed/sidebar/search contexts) | [TubeBuddy A/B](https://www.tubebuddy.com/tools/youtube-thumbnail-test), [TubeBuddy preview](https://www.tubebuddy.com/thumbnail-preview), [how-to 2026](https://www.youtube.com/watch?v=ZP4iQBuvGr4) | S23: cover studio gains context previews (feed/sidebar/grid mockups) + the existing A/B variant set feeds a "ready for TubeBuddy/YouTube Test&Compare" export naming scheme |
| N17 | **Repurposing tools compete on speed + reframing + caption quality** (Opus Clip/Klap/Vizard comparison space); creators want one long video → batch of social-ready shorts | [fluxnote comparison](https://fluxnote.io/guides/repurpose-long-form-video-to-shorts), [vizard 2026](https://vizard.ai/blog/best-ai-video-clipping-tools-2026), [motionlabs](https://www.motionlabs.live/blog/repurpose-long-videos-into-short-form-content/) | S24: Shorts Factory 2.0 — one-action pipeline per short (9:16 reframe + punchy captions + queued export), batch "export all" |
| N18 | **Agentic AI is table stakes in 2026** (autonomous agents, text-based edits via Firefly; CapCut ships EditPilot + MCP-style plugins) | [loopdesk trends](https://loopdesk.ai/blog/ai-video-editing-trends-2026), [digen trends](https://resource.digen.ai/ai-video-editing-software-trends-2026/), [CapCut EditPilot](https://www.youtube.com/watch?v=joWN7yXPHsc), [capcutpilot bulk automation](https://capcutpilot.com/) | S25: MCP server + recipes deepened with the new engines (transcript, covers, multicam, feedback, media); recipe recorder GUI stretch |
| N19 | **Voice isolation / Studio Sound is the AI-audio bar** (Resolve Voice Isolation, Premiere Enhance Speech, Descript Studio Sound) — but cloud/AI-dependent; local FFmpeg has no isolation model | [Resolve guide](https://www.youtube.com/watch?v=tLciBRJcGLg), [Premiere isolation](https://store.hollyland.com/blogs/creator-hub/isolate-vocals-in-premiere-pro) | Out of scope for local-first (no deps, no models); S27 documents the stance + hardens what we have (noise-remove, voice presets); revisit if a small local model becomes viable |
| N20 | **Performance on 1h+ recordings is the top power-user complaint** (Descript transcript lag, stuttering playback) — our LOD helps the timeline; transcript panels need the same discipline | [Descript review limitations](https://aivideopicks.com/posts/descript-review-2026.html) | S22/S27: virtualized transcript rendering + project health report (media sizes, orphans, proxy coverage) |
| N21 | **Bulk project automation exists** (CapcutPilot: point at media folders → bulk-create projects with imports+subtitles) | [capcutpilot.com](https://capcutpilot.com/) | S25 stretch: CLI/MCP "batch new project from folder" recipe pattern (our CLI already scripts this — document the recipe) |

Carried backlog folded into phase 3: i18n extraction remainder (~40%) → S26; bulk-mutation store API → S22; batch relink wizard → S26; AMF/libaom encoder variants → S26; S16-C recipe recorder → S25 stretch.

## 2. Sprint specs (8 sprints, engine-first split per house pattern)

### Sprint 21 — Transcript Editing Engine (text-based editing core)
NEW `renderer/js/transcript.js` (pure ESM): build transcript model from cues + word timings + clip ranges; word-range → clip cut ops (autocut/flatten semantics, speed-aware, r6); filler detection (en: um/uh/er/like/you know…; zh: 嗯/那个/就是/然后… configurable lists) with gap-pause fallback when no word timings; planFillerCuts (pad, merge adjacent, min-fragment floor); CLI `transcript-clean --project P [--fillers en,zh] [--dry-run]`. **Acceptance:** deleting a word range in a transcript model yields exactly the clip ops that remove it (ripple-safe, undo-friendly); filler plan removes N fillers with zero sub-minClip fragments; hermetic tests.

### Sprint 22 — Transcript Editing GUI + bulk store API
Transcript panel (media bin side or dock — house pattern): word chips from the model (click-to-seek, selection → delete → ops through store), filler highlight toggle + "🧹 Clean fillers" one-click (plan → apply, one history step), zh/en filler list picker; virtualized rendering for 1h+ transcripts (N20); bulk-mutation store API (multi-op single history step — closes the S18-B "N undo steps" backlog note). **Acceptance:** select 3 sentences → delete → timeline ripples correctly in ONE undo step; 10k-word transcript scrolls without lag.

### Sprint 23 — Thumbnail Context Previews
Cover studio: preview a cover in platform UI contexts (YouTube feed row, sidebar small, search results, IG grid/Reels grid mockups — pure canvas/CSS mockups from the plan blocks); export naming aligned to A/B testing workflows (Cover A/B/C already exists — add per-context export pack). Engine: `coverContexts.js` or covers.js append (pure mockup geometry). **Acceptance:** one cover renders in 4+ context mockups; N16 workflow (export 3 variants for TubeBuddy/YouTube Test&Compare) documented.

### Sprint 24 — Repurposing Pipeline 2.0 (Shorts Factory → one-action shorts)
Engine: `shorts` pipeline planner — per short: 9:16 reframe ops (props fit blur/cover from presets), punchy caption style application, export job spec (target/resolution/codec); GUI: per-short "⚡ Make it a Short" one-click materialize + "Export all shorts" queued batch (S8 export queue); CLI `shorts --materialize --export` (documented; export via existing exporter path). **Acceptance:** pick 3 shorts → one action each produces a queued 1080×1920 export with captions; batch export runs through the queue with per-job progress.

### Sprint 25 — Agent Surface Deepening (MCP + recipes)
MCP server: new tools for transcript-clean, covers (plan/variants), multicam (sync/plan), feedback (import/export), media org (tags/albums/snapshots); recipes: new ops mirroring them (filler-clean, cover-generate, broll-suggest); recipe recorder GUI (record mutator actions → .ncrecipe) = stretch; docs/AGENT-MCP.md refresh. **Acceptance:** an external agent connects over stdio MCP and completes a transcript-cleanup + cover-generation edit unattended; N21 batch-project recipe documented.

### Sprint 26 — Backlog Bundle (i18n completion + relink + encoders)
i18n extraction remainder (~40%: dynamic toasts, sink literals, select options, data-driven labels — catalogize presets/templates/covers/sfx label tables); batch relink wizard (multi missing-media in one dialog — store API needed, in scope here); AMF HEVC/AV1 + libaom-av1 encoder variants (empirically verified, S15-D pattern). **Acceptance:** coverage report ≥ 90% of visible strings; relink 5 missing media in one pass; new encoder ids export-verified or honestly fallback-warned.

### Sprint 27 — Project Health & Large-Project Performance
Project health report (media sizes via S18 disk IPC, orphan/missing counts, proxy coverage, transcript/word-timing cache sizes, LOD tier at current zoom); large-project guards (transcript virtualization verify, thumbnail budget, save-time profiling for 1h+ projects); voice-isolation stance documented (N19 — local-first, no models; harden noise-remove/voice-preset docs). **Acceptance:** health report renders in <2s on a 1000-clip project; documented stance + measured large-project behavior.

### Sprint 28 — v2.1.0 Release Hardening
Full QA sweep (all suites + export-smoke + perf-probe + live CDP smoke over new surfaces), store-listing copy refresh (transcript editing + filler cleanup are the headline bullets), CHANGELOG v2.1.0, version bump, tag. **Acceptance:** clean gate; v2.1.0 tagged.

## 3. Dependencies & ordering
S21 (transcript engine) unblocks S22 (GUI) and feeds S25 (MCP tool) + S26 (i18n of new strings). S23/S24 are independent feature pillars. S25 after S21-S24 engines land (tools mirror them). S26 is parallel-safe (encoders/relink/i18n areas). S27 after S22 (transcript virtualization) + S18 IPC. S28 is the gate. Engine-first split keeps 2-3 agents collision-free per wave; app.js/index.html ownership stays sequential across GUI sprints.

## 4. Status board

| Sprint | Theme | Status |
|---|---|---|
| 21 | Transcript Editing Engine | ✅ done (task-48: transcript.js — model builder (cue.words verbatim / tokenize+even fallback, orphan words, 20k cap), deleteWordRange span planner (min-fragment swallow, per-track ripple, whole-clip removal), en/zh filler detection (atoms+phrases / substring-in-atom / pause fallback), planFillerCuts, CLI transcript-clean w/ autocut-pattern applier, 31/31 + 161/161; commit a646b9d); GUI 🔨 in progress (task-50) |
| 22 | Transcript GUI + bulk store API | ✅ done (task-50: transcript modal w/ virtualized word chips (max 249/10k rendered, 2.47%), click-drag/shift-click selection-delete, filler highlight + 🧹 Clean fillers (locked-track-filtered, CLI parity), applyTranscriptPlan bulk API (one history step, CLI applier semantics, throw-before-mutate), Ctrl+Shift+T, 45 i18n keys, 166/166; commit 17ef743) |
| 23 | Thumbnail Context Previews | ✅ done — engine ✅ (task-49: covers.js append — 5 mockup contexts, crop rules, contextPackNames, 36/36; commit aabd441) + GUI ✅ (task-52: live mockup canvas w/ platform chrome + grid neighbors + crop-sampled thumb, 0.25-8x scale slider, context-pack export at full crop resolution, 21 i18n keys, 41/41 covers + 49/49 wiring/i18n; commit aaa9c2f) |
| 24 | Repurposing Pipeline 2.0 | ✅ done — engine ✅ (task-51: shortspipeline.js — blur default w/ aspect rationale, punchy style refs, score/start batch ordering, CLI --materialize/--export-queue/--fit; commit 935f6be) + GUI ✅ (task-53: per-row ⚡ Make it a Short (fit chips + live rationale + caption-style chips, one-history-step materialize w/ caption patch riding the same step), 📦 Export all shorts via per-job project snapshots (cues remapped w/ word timings, collision-safe CJK paths, queue panel progress), backward-compatible exporter job-opts pass, 19 i18n keys, 107/107; commit 88c82a0) |
| 25 | Agent Surface Deepening | ⚪ planned (after 21-24 engines) |
| 26 | Backlog Bundle (i18n/relink/encoders) | ⚪ planned |
| 27 | Project Health & Perf | ⚪ planned (after 22) |
| 28 | v2.1.0 Release Hardening | ⚪ planned (gate) |

**Release plan:** v2.1.0 after S28. Phase-2 baseline: v2.0.0 tagged (c9478f7), gate 731/731 tests.