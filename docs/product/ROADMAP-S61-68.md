# NovaCut Studio — Phase 8 Roadmap (Sprints 61–68 → v2.6.0)

**Theme: Deep Audio.** Phase 8 gives the audio side the depth the video side already has: per-platform loudness targets, a real ducking/sidechain editor, audio-repair presets, a mastering chain, live metering, and a guided cleanup workflow. Lane: features/UI/flow only; business/GTM parked. Everything deterministic/local — FFmpeg DSP we already ship (loudnorm, afftdn, acompressor, sidechain), no ML models, no cloud. NovaCut ALREADY ships: the S40-B per-track audio chain builder, ducking (sidechain), loudnorm, afftdn noise removal, voice presets, TTS/SFX — phase 8 builds editors/presets/metering ON TOP, not replacements.

## 1. Research round 8 (2026-12-10) — signals

| # | Signal | Evidence | Phase-8 response |
|---|---|---|---|
| N37 | **Per-platform LUFS loudness targets are the normalization currency** — YouTube −14 (attenuation-only), Apple Music −16, podcasts ≈−16, music/video cluster −14 | [forasoft LUFS targets 2026](https://www.forasoft.com/learn/audio-for-video/articles-audio/lufs-targets-per-platform-2026), [tonalux streaming loudness 2026](https://tonalux.org/blog/streaming-loudness-normalization-2026-explained) | S61: platform loudness-target presets + one-click master-to-target |
| N38 | **Sidechain/ducking is a craft with routing + recovery decisions** — "put the compressor on the sound you want to duck, follow the trigger and audio paths, set recovery by ear"; ducking decisions interact with the whole project | [ffmpeglab sidechain](https://www.ffmpeglab.com/articles/ffmpeg-sidechain-compression.html), [soundforgepro sidechain routing](https://soundforgepro.com/sidechain-compression/), [Lumexa ducking decisions](https://lumexamedia.com/post/ducking-and-sidechain-compression-the-decisions-that-matter-audio) | S62: ducking editor (threshold/ratio/attack/release) + sidechain routing UI |
| N39 | **Audio repair is a 2026 category** — noise removal (iZotope RX, Descript Studio Sound, Adobe Podcast), de-ess, click cleanup are table-stakes | [Audo noise-removal 2026](https://audo.ai/guides/best-ai-noise-removal-tools), [Filmora noise removal](https://filmora.wondershare.com/ai-efficiency/noise-remover-ai.html) | S63: audio-repair presets (de-ess, click/pop, hum) on the existing afftdn base |
| N40 | **Mastering chain is a documented workflow** — EQ → compressor → limiter, step-by-step signal flow; podcast mastering adds LUFS targets + export | [imseankim mastering chain](https://blog.imseankim.com/mastering-chain-eq-compressor-limiter-complete-guide/), [podmuse podcast mastering](https://www.podmuse.com/post/how-to-master-podcast-audio) | S64: mastering-chain presets extending the S40-B audiochain |

## 2. Sprint specs (engine-first split; GUIs sequential on app.js)

### Sprint 61 — Per-Platform Loudness Targets
- **Engine (S61-A):** NEW `renderer/js/loudness.js` (pure): LOUDNESS_TARGETS registry {youtube:-14, appleMusic:-16, podcast:-16, spotify:-14, tiktok:-14, broadcast:-23 (EBU R128), custom}; targetFor(platformId) → {lufs, tp (true-peak), policy} (the platform's normalization stance — attenuation-only vs normalization); loudnormArgs(target) → the FFmpeg loudnorm I:/TP:/LRA: params; measureLoudness(plan) contract (the GUI runs ffmpeg ebur128/astats; the engine shapes the args + parses the result). Pure, deterministic, junk-tolerant.
- **GUI (S61-B):** a loudness-target picker (platform chips + custom LUFS/TP) in the audio/export surface; one-click "Master to target" applies loudnorm with the target; a measured-loudness readout (LUFS integrated + true-peak) post-render or on-demand.
- **Acceptance:** target registry + loudnorm args hermetic; measured readout parses an ebur128 sample; legacy byte-stability.

### Sprint 62 — Ducking Editor & Sidechain Routing
- **Engine (S62-A):** ducking/sidechain control model extending the existing ducking — DUCKING_DEFAULTS + normalizeDucking({threshold, ratio, attack, release, sidechainSource}) with FFmpeg sidechain-compression filter-string builder (the ffmpeg sidechain/pre+acompressor pattern — VERIFY the filter shape empirically like S40-A); sidechain routing (which track triggers the duck). Pure.
- **GUI (S62-B):** a ducking editor (threshold/ratio/attack/release controls + a sidechain-source picker) in the audio surface; live filter-string preview; the existing ducking behavior preserved as the default when no editor state.
- **Acceptance:** ducking model + filter builder hermetic (empirically-verified FFmpeg shape); routing picker; default behavior byte-stable.

### Sprint 63 — Audio-Repair Presets
- **Engine (S63-A):** NEW `renderer/js/audiorepair.js` (pure): repair presets — de-ess (a ffmpeg de-esser-equivalent or the adrc/deesser family — VERIFY empirically), click/pop removal, hum removal (notch/bandpass at 50/60Hz), noise-floor reduction (afftdn tuning); each preset → a filter chain; compose with the S40-B audiochain. Pure.
- **GUI (S63-B):** a repair-preset picker per audio track/clip (de-ess / de-click / de-hum / denoise) applying the preset chain; intensity control where the filter supports it.
- **Acceptance:** preset filter chains hermetic + empirically-verified; composes with audiochain; junk-tolerant.

### Sprint 64 — Mastering Chain Presets
- **Engine (S64-A):** extend the S40-B audiochain (renderer/js/audiochain.js append) with MASTERING presets — EQ → compressor → limiter → loudness-target chains (the documented mastering workflow), composed with the S61 loudness targets; a mastering-chain builder model. Pure.
- **GUI (S64-B):** mastering-chain presets in the audio-chain builder (the S40-B card) — one-click mastering chains per platform/use-case; the chain composes with the S61 target.
- **Acceptance:** mastering presets hermetic; compose with audiochain + loudness targets; legacy byte-stability.

### Sprint 65 — Audio Metering
- **Engine (S65-A):** NEW `renderer/js/metering.js` (pure): meter models — LUFS integrated/short-term, true-peak, RMS/peak; parse ffmpeg ebur128/astats/volumedetect output into meter readings; a meter-state contract. Pure.
- **GUI (S65-B):** live audio meters (LUFS + peak bars) during playback / a render-preview meter; the meter reads from the engine's parse contract.
- **Acceptance:** meter parsing hermetic (sample ffmpeg outputs); meters render; no playback regression.

### Sprint 66 — Guided Audio-Repair Workflow
- **Engine (S66-A):** NEW `renderer/js/audiocleanup.js` (pure): guided cleanup — noise-floor detection (from the metering/astats data), suggest the right repair preset + intensity per measured condition (deterministic rules: high noise floor → denoise; 50/60Hz hum → de-hum; sibilance → de-ess); a cleanup-plan model. Pure.
- **GUI (S66-B):** a "🧹 Clean audio" guided flow — measure, suggest repairs (with reasons), apply the suggested chain as one undo step; the user can override.
- **Acceptance:** suggestion rules hermetic; cleanup plan = one undo step; composes with S63 presets.

### Sprint 67 — Phase-8 Polish + Audit
- i18n completeness + a11y round for ALL phase-8 surfaces (loudness picker, ducking editor, repair presets, mastering chains, meters, cleanup flow): keyboard/SR/contrast/reduced-motion audit, zh-CN naturalness, coverageReport ≥ 100%. Friction re-measure (audit-table).
- **Acceptance:** coverage held; new surfaces pass the a11y audit; audit-table delivered.

### Sprint 68 — v2.6.0 Release Gate
- Full QA sweep (all suites + export-smoke + perf-probe + staged live CDP smoke over phase-8 surfaces), CHANGELOG v2.6.0, version bump, tag.

## 3. Dependencies & ordering
- **Wave 1 (parallel, disjoint engines):** S61-A (loudness.js) ∥ S62-A (ducking model — append or new) ∥ S63-A (audiorepair.js) ∥ S65-A (metering.js). S64-A (mastering — audiochain append) + S66-A (cleanup) join if slots free.
- **Wave 2 GUIs (sequential on app.js):** S61-B → S62-B → S63-B → S64-B → S65-B → S66-B.
- S64 depends on S61 (loudness targets) + S40-B (audiochain); S66 depends on S63 (repair presets) + S65 (metering) — order accordingly.
- S67 polish after the GUI wave; S68 gate.

## 4. Status board

| Sprint | Theme | Status |
|---|---|---|
| 61 | Per-platform loudness targets | ✅ done — engine ✅ (task-103: 7fa8d26, 7-target LUFS registry + empirically-verified loudnorm args, 24 tests) + GUI ✅ (task-107: export-dialog target picker (7 platforms + custom LUFS/TP), master-to-target one-click (setMix one undo step, persists target on project.mix), measured-readout w/ metering cross-check + honest no-IPC measure seam (measure shows contract + verdict from session text; exporter's pinned −14 stage not retargetable by picker alone — audible path is master-to-target); 47 i18n keys; 213/213; commit 7e32ceb) |
| 62 | Ducking editor & sidechain routing | ✅ done — engine ✅ (task-104: 05867da, sidechaincompress 2-input model, 25 tests) + GUI ✅ (task-110: dedicated Studio ducking card (schema-derived controls + sidechain picker + enable), live filter preview, apply-to-project one undo step via setMix, exporter untouched (carrier-key contract, no audible app-side path w/o exporter change — documented), default byte-stability; 36 i18n keys; 218/218; commit 212dc36) |
| 63 | Audio-repair presets | ✅ done — engine ✅ (task-105: 8e89e4d, empirically-verified repair chains, 18 tests) + GUI ✅ (task-111: dedicated repair card under the audio-chain card, 16 schema-built param controls, canonical-order live filter preview + composed track-signal line, apply via setTrackProp one undo step, conditional export carrier keys (exporter untouched), all-off default byte-stability; ~57 i18n keys; 215/215; commit ec6f12b) |
| 64 | Mastering chain presets | ✅ done — engine ✅ (task-108: 6b1eabf, empirically-verified alimiter + triple byte-parity + live-rendered to target LUFS, 16 tests) + GUI ✅ (task-112: dedicated card in the per-track audio cluster, preset picker + target-mode select + live EQ→compressor→limiter→loudnorm preview, apply via setTrackProp one undo step, carrier-key seam (alimiter can't ride normalizeChain), loudness-target compose; 33 i18n keys; 217/217; commit dda2b76) |
| 65 | Audio metering | ✅ done — engine ✅ (task-106: 7d79ef3, parsers pinned to real FFmpeg captures, 26 tests) + GUI ✅ (task-113: LUFS + peak + RMS meter card (audio-cluster capstone), kind picker from METER_KINDS, copyable meterArgs contract, ?dev=1 ingest feed seam (no generic ffmpeg IPC — main.js untouched), null-never-zero + no-fake-LUFS; 23 i18n keys; 231/231; commit 8bbca34) |
| 66 | Guided audio-repair workflow | ✅ done — engine ✅ (task-109: b96dceb, measurement→repair rules + cleanup plan, 19 tests) + GUI ✅ (task-114: 🧹 Clean-audio card (measure meter-pull/paste/dev-ingest → suggest w/ verbatim reasons → apply one undo step), override checklist = opts.rules subset, cleanup presets ride the S63 repair model (no new carrier keys), honest astats-only floor boundary; 27 i18n keys; 228/228; commit 4a737be) — FULL SUITE 1730/1730 |
| 67 | Phase-8 polish + audit | ✅ done (task-115: AUDIT TABLE — loudness-chip 2.91→5.66 + repair-off-label opacity-dim 2.00→5.34 + meter-bar-fill 2.91→3.67 contrast fixes (accent-ink/deep tokens, hue-locked, recomputed pins), 12 zh naturalness fixes (手艺→诀窍/契约→约定/transliterations), cleanup #cln-empty aria-live, coverage 100% (2583 keys), startup/memory unaffected (6 engines ~131 KB ~5ms zero import side-effects); 3 documented deferrals; 212/212; commit see below) |
| 68 | v2.6.0 release gate | ✅ SHIPPED v2.6.0 — gate: 1733/1733 tests (42 suites), export-smoke all scenarios, perf-probe pass, staged CDP smoke (five audio cards + all session hooks + live meter feed, zero native dialogs, zero page errors); CHANGELOG v2.6.0 + version bump; tagged |

**Release plan:** ✅ **v2.6.0 SHIPPED** (tag on the S68 completion commit, 2026-12-10) — deep-audio phase: per-platform loudness targets, ducking editor, audio-repair presets, mastering chains, metering, guided cleanup + polish/audit. Gate: 1733/1733 tests, export-smoke clean, perf budgets passed, staged CDP smoke (zero native dialogs/page errors). **Phase 8 (sprints 61–68) COMPLETE.** Next: phase 9 (S69–76 → v2.7.0, deep color). Parked business items: PHASE4-KICKOFF.md §5 D1–D10. Master arc: PHASE6-15-PLAN.md.