# NovaCut Studio — Phase 5 Roadmap (Sprints 37–44 → v2.3.0)

**Scope lane (owner directive carried from phase 4): features, UI design, and flow only.** Business/GTM decisions (PHASE4-KICKOFF.md §5 D1–D10) remain parked. Everything below is deterministic/local — no ML models bundled (STANCE.md), no cloud, no subscriptions.

## 1. Research round 5 (2026-12-09) — signals

| # | Signal | Evidence | Phase-5 response |
|---|---|---|---|
| N22 | **Searching footage by spoken words is a recognized killer workflow** — Resolve IntelliSearch, Reelback ("the fastest way to find any spoken moment in your raw footage"), and even a one-time-purchase local-Whisper product (ClipCatalog) are built around it | [Resolve text-based editing/IntelliSearch](https://tryuncle.com/learn/davinci-resolve/davinci-resolve-text-based-editing-tutorial-search-footage-by-spoken-words), [Reelback](https://www.reelback.io/blog/search-video-footage-by-transcript), [ClipCatalog offline](https://clipcatalogpro.com/use-cases/search-videos-by-spoken-words) | S37: global transcript search across all imported word timings → jump-to-moment; pairs with the S34 ASR helper (prepare-audio → user runs whisper → import → search) |
| N23 | **Retention editing is the 2027 trend + craft language**: pacing curves (fast explanation micro-cuts 10–15s vs slow-focus holds ≤40s), pattern interrupts, dynamic cutting (zooms/cut-ins on talking segments) | [fueler 2027 trends](https://fueler.io/blog/top-video-editing-trends-to-watch), [air.io advanced retention](https://air.io/en/youtube-hacks/advanced-retention-editing-cutting-patterns-that-keep-viewers-past-minute-8), [vortexxcel 12 techniques](https://vortexxcel.com/retention-editing-techniques-2026/) | S39: pacing view (cut-density histogram), hold/pause overlays, deterministic pattern-interrupt suggestions (long static hold → zoom/cut-in prompt), hook-marker weighting already exists in highlights |
| N24 | **Beat-synced cutting is a productized feature** (Canva Beat Sync, vidio.ai beat-sync editor) for montages/social energy | [Canva Beat Sync](https://www.canva.com/features/beat-sync/), [vidio.ai](https://www.vidio.ai/tools/beat-sync-video-editor) | S38: beat grid on music clips (beat.js envelope already ships), snap-cuts-to-beat, auto-montage-to-beat flow (montage.js exists) |
| N25 | **Podcast audio chain is a known pro workflow** (EQ → manual normalization → compression → volume); AI noise removal is table stakes, tools are collapsing four-app workflows into one | [r/podcasting workflow](https://www.reddit.com/r/podcasting/comments/fit5e7/what_is_your_editing_workflow/), [CreateGears 2026](https://www.creategears.com/reviews/best-podcast-tools-creators-2026), [Flowstacker](https://flowstacker.ai/picks/best-podcast-editing-software/) | S40: explicit per-track audio chain builder (deterministic FFmpeg DSP: gate/noise-remove → EQ → compressor → loudnorm → volume; presets + per-track state; afftdn/voice-presets/loudnorm already ship — this makes the chain visible and ordered) |
| N26 | 2027 trend list confirms our lane: AI rough cuts ✅ (Auto Cut + transcript editing), vertical-first ✅ (Shorts + publish pack), generative B-roll & auto-dubbing = out of lane (ML/cloud) | [fueler trends](https://fueler.io/blog/top-video-editing-trends-to-watch), [magichour 2027 guide](https://magichour.ai/blog/top-ai-video-editing-trends-and-tools) | No phase-5 work; deterministic B-roll *suggestion* upgrade folds into S37 (keyword → tagged-media match via mediaorg findMedia) |
| N27 | Phase-4 known backlog: loadSampleProject double-call hangs renderer; saveCard hardcodes .png (no JPEG cover writes); plan-cover registry missing (coverSource 'plan' falls back); no profiled VTT; cropX advisory-only | phase-4 agents' reports + ROADMAP-S29-36.md | S41: backlog bundle |

## 2. Sprint specs (engine-first split per house pattern)

### Sprint 37 — Spoken-Word Footage Search (flagship, N22)
- **Engine (S37-A):** NEW `renderer/js/footageSearch.js` (pure ESM): buildSearchIndex(project) → per-media word index from cues/words (whisper-imported or envelope-estimated via wordtiming.js); querySearch(index, query, opts={caseSensitive?, wholeWord?, maxResults?}) → ranked hits [{mediaId, clipId, time, text, context, score}] (substring + word-boundary ranking, diacritic-tolerant for zh, multi-term AND); suggestBrollFromQuery(index, mediaList, query) → tagged-media matches via mediaorg findMedia (N26 deterministic B-roll suggestion); CLI `transcript-search --project P --query Q [--media M] [--limit N]`.
- **GUI (S37-B):** "🔍 Find moment" (toolbar or media-bin): query box → live results (media thumbnail/name, timecode, context snippet with highlighted terms) → click = jump timeline to moment (seek + flash) or "add clip at playhead"; per-media index status (timed/estimated/none) + "prepare audio" integration (S34 ASR helper) + import hints; keyboard-navigable results.
- **Acceptance:** query across a multi-media project returns ranked hits with snippets in <100ms hermetic; jump-to-moment seeks exactly; no-timings media shows guidance, never crashes.

### Sprint 38 — Beat-Synced Cutting (N24)
- **Engine (S38-A):** beat.js EXTEND: beatGrid(samples, opts) → detected beat times from the existing energy envelope (peak-picking with min-interval + tempo stability check — deterministic DSP, no models); snapTimesToBeats(times, grid, opts={maxSnapSec?}) → snapped cut times; montageToBeats(beatTimes, clipCount, opts) → beat-aligned montage plan (extends montage.js semantics).
- **GUI (S38-B):** music clips show a beat-grid marker lane (timeline paint, LOD-gated); "snap cuts to beats" action on selection (preview snap deltas before apply, one history step); "⚡ Auto-montage to beat" flow (pick music + clip pool → beat-grid plan → materialize via existing montage path).
- **Acceptance:** synthetic metronome audio → beat grid within ±20ms; snapping is previewable + one-undo; montage plan length matches beat count.

### Sprint 39 — Retention & Pacing Toolkit (N23)
- **Engine (S39-A):** NEW `renderer/js/pacing.js` (pure): cutDensityMap(project, opts={windowSec}) → per-window cut counts + silence/pause data (from autocut cache or fresh detect); holdAnalysis(project) → static-hold intervals (clip segments without cuts/motion markers ≥ holdThresholdSec, default 8s per the slow-focus guidance); patternInterruptSuggestions(holds, markers, opts) → deterministic suggestions [{time, type:'zoom-in'|'cut-in'|'broll'|'graphic', reason}] (long hold + no marker → suggest; open-loop markers (hook/gold) → pacing-curve check); pacingVerdict(map) → {mode:'fast'|'slow'|'mixed', verdict, hints} per the 10–15s/≤40s guidance bands.
- **GUI (S39-B):** "📈 Pacing" view (timeline overlay mode or panel): cut-density histogram lane, hold regions shaded, suggestion markers clickable (apply zoom/cut-in via existing keyframe/props mechanisms); pause-map integration with S29 protected pauses.
- **Acceptance:** density map matches known cut positions hermetically; holds detected at threshold; suggestions deterministic + each maps to an existing apply mechanism.

### Sprint 40 — Audio Chain Builder (N25)
- **Engine (S40-A):** NEW `renderer/js/audiochain.js` (pure): chain model [{stage:'gate'|'noiseRemove'|'eq'|'compressor'|'loudnorm'|'volume', params}] with per-stage FFmpeg filter builders (afftdn, firequalizer/treble/bass, acompressor, loudnorm, volume — all shipped FFmpeg filters; deterministic param clamping + preset chains: podcast-voice, punchy, asmr extend the existing voice presets); chainToFilters(chain) → filter string; store/validate: project.audioChains per-track state (legacy byte-stability).
- **GUI (S40-B):** audio track inspector: chain builder (stage list with add/remove/reorder, per-stage param sliders, preset dropdown, A/B bypass toggle, live estimated-filter preview string); exporter wires per-track chains into the existing mix path (document the ordering vs ducking/loudnorm).
- **Acceptance:** chain → filter string deterministic + FFmpeg-valid (smoke-render a chain); presets match voice-preset parity; per-track state byte-stable.

### Sprint 41 — Phase-4 Backlog Bundle
loadSampleProject idempotence (double-call guard); JPEG cover writes (saveCard extension or new main.js IPC — quality parameter, the S35 budget-walk helpers finally used); plan-cover registry (project.coverPlans + covers modal save/load + shorts coverSource 'plan' resolution); profiled VTT variant (subtitles.js cuesToVttProfiled); cropX motion consumption — deterministic column-energy analysis via ffmpeg (extract downscaled grayscale frames → per-column variance → motion centroid → bias hint; document the cost/accuracy trade-off; fallback to user bias when analysis unavailable).

### Sprint 42 — Transcript Round 2
Bulk auto-timing across the whole project (estimateWordTimings for every cue lacking words — batched, progress UI); Overdub-style word replacement STRETCH (replace a spoken word/filler with TTS-synthesized audio via the S12 kit: generate short wav, swap the clip segment — only if the engine work stays contained; document); transcript-search integration (S37 index feeds the transcript panel: search-in-transcript).

### Sprint 43 — i18n + A11y Round 3
All phase-5 surfaces through t() (target ≥96% coverage maintained), zh-CN naturalness pass on new strings, a11y r3 (keyboard flow audit of new surfaces, SR labels, focus management, contrast check on new overlays).

### Sprint 44 — v2.3.0 Release Gate
Full QA sweep (all suites + export-smoke + perf-probe + live CDP smoke over phase-5 surfaces), CHANGELOG v2.3.0, version bump, tag.

## 3. Dependencies & ordering
- Wave 1 (parallel, disjoint): S37-A (footageSearch.js new + cli) ∥ S38-A (beat.js/montage.js) ∥ S40-A (audiochain.js new + store/validate).
- Wave 2 GUIs sequential on app.js: S37-B → S38-B → S39-B → S40-B.
- S39-A engine independent (pacing.js new) — can join wave 1 if a slot frees.
- S41/S42 after GUI wave; S43 after all surfaces land; S44 gate.

## 4. Status board

| Sprint | Theme | Status |
|---|---|---|
| 37 | Spoken-Word Footage Search | ✅ done — engine ✅ (task-72: 9f15904, 194/194, index 20-26ms / queries 5-16ms on 71,200 words) + GUI ✅ (task-76: 🔍 Find moment modal — ranked snippets w/ escape-pinned *mark* marking, jump-to-moment (setPlayhead + selection repaint + scroll nudge), addMediaAtPlayhead per hit, lazy PCM re-estimation via S33-B getWordAudio (fire-and-forget, first results on fallback then sharper re-run), b-roll tag strip, 39 i18n keys; 98/98; commit 2882fba) |
| 38 | Beat-Synced Cutting | ✅ done — engine ✅ (task-73: 91e3c32, ±20ms verified) + GUI ✅ (task-77: LOD-gated beat lane on music clips (state.beatGrids session pattern, detail.stripes/badge gating), 🥁 snap-cuts preview + one-history-step setClipProp bulk apply, ⚡ auto-montage-to-beat via montageToBeats → applyMontage with live beatCoverage preview; 41 i18n keys; 106/106; commit 63fc56c) |
| 39 | Retention & Pacing Toolkit | ✅ done — engine ✅ (task-75: c421aa3, 28.8ms/5000-clip synthetic) + GUI ✅ (task-78: Studio-panel surface (verdict badge + hints + windowSec select + DOM histogram) + timeline paint appends (hold shading detail.stripes-gated, type-coloured suggestion diamonds comment-pin-gated), all four apply wirings on existing mechanisms (kenBurnsPunchIn hold-localised / split+scale batch / Find moment / Templates), on-demand silence detection NEVER writing the Auto Cut cache (test-pinned); 48 i18n keys; 110/110; commit 937abe9) |
| 40 | Audio Chain Builder | ✅ done — engine ✅ (task-74: 744994b, 105/105) + GUI ✅ (task-79: Studio-card builder w/ track selector (canvas track headers = no DOM panel — documented adaptation), bypass-SKIP semantics (preview == save-then-export), schema-driven params + presets + copyable filter preview, CONTAINED exporter splice (denoise→CHAIN→ducking-hears-processed→loudnorm), legacy byte-identity proven; ~64 i18n keys; 153/153; commit 5ac9e18) |
| 41 | Phase-4 Backlog Bundle | ✅ done (task-80: ALL FIVE FIXED — loadSampleProject in-flight-promise guard (root cause: sync confirm() under CDP = permanent block, pinned), JPEG covers via magic-byte-safe saveCard format hint + S35 budget walk driving real files, plan-cover registry (coverPlans {planId:record}, 64 cap, runtime-built Cover Studio section, Shorts 'plan' source resolves), cuesToVttProfiled wired to Captions+publish-pack, FULL motion pipeline (columnEnergy→centroid→bias, motion:analyze IPC 32×18×12 gray frames, user bias always wins, live-verified on clip1.mp4); 26 i18n keys × 2; 381/381; commit 0524659) |
| 42 | Transcript Round 2 | ✅ done (task-81: PCM-envelope bulk auto-timing (getWordAudio decode cache, no fake even-distribution fallback, one-pushHistory batch w/ cancel + failure isolation — static-pinned), Overdub overlay word-replace SHIPPED via S12 TTS on a dedicated 'Overdub' voice-role track (non-destructive; destructive variant deferred w/ reason, zero new IPC), cue-scoped transcript search reusing querySearch + hitsToCueIndexes bridge (mint highlight, Find-moment cross-ref documented); 31 i18n keys × 2; 186/186; commit adbad89) |
| 43 | i18n + A11y Round 3 | ⚪ planned |
| 44 | v2.3.0 Release Gate | ⚪ planned |

**Release plan:** v2.3.0 after S44. Phase-4 baseline: v2.2.0 tagged (404428e), gate 1098/1098 tests. Parked business items: PHASE4-KICKOFF.md §5 D1–D10.