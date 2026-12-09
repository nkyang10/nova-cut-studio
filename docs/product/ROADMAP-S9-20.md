# NovaCut Studio — Phase 2 Roadmap (Sprints 9–20)

**Product thesis (unchanged):** the daily editing tool for IG producers & YouTubers — CapCut speed, Descript-grade cleanup, Opus-style repurposing, **on your machine, no subscription, scriptable**. Phase 1 (v1.2.0, sprints 1–8) shipped Auto Cut, Caption Pro, Scene cuts, Chroma Key, Audio kit, Templates, Shorts Factory, and Pro performance. Phase 2 closes the remaining gaps against the 2026 market and hardens for launch.

## 1. Research round 2 (what changed / what's still missing)

**Method note:** the session's built-in search APIs were degraded (Serper/web_search out of credits; Bing SERPs unusable; DuckDuckGo captcha-blocked; Reddit login-walled). Round 2 recovered via a user-provided **SerpentAPI** key (apiserpent.com, `/api/search/quick`, Google engine) — 6 live queries ran successfully — plus a direct fetch of CapCut's current tool suite (Dec 2026) and a structured gap analysis of NovaCut v1.2.0.

### Signals from live SERP research (SerpentAPI, Google, Dec 2026)
| # | Signal | Evidence | Implication |
|---|--------|----------|-------------|
| N8 | **Transcript-based editing is the category leader's core loop** — Descript "edit like a doc" ($24/mo; creators literally build their own alternatives over pricing) | [descript.com](https://www.descript.com/), [help.descript.com edit-like-a-doc](https://help.descript.com/getting-started/edit-like-a-doc), [towardsai.net DIY transcript editor](https://pub.towardsai.net/i-was-paying-descript-24-a-month-so-i-built-my-own-transcript-based-video-editor-685e66750e44) | S11 word-timing + transcript workflows; the **free/local** transcript editor is a direct wedge against Descript pricing |
| N9 | **Multicam tools sync by waveform or timecode**, handle 10+ cameras; "automatic multicam is a decision engine" | [tryselects.com podcast multicam](https://tryselects.com/use-case/podcast/), [loopdesk.ai multicam tools compared](https://loopdesk.ai/blog/automatic-multicam-editing-tools), [r/premiere sync thread](https://www.reddit.com/r/premiere/comments/1jhba29/best_way_to_create_a_synched_podcast_out_of_this/) | S13: waveform auto-sync + live-cut switching is exactly the expected baseline |
| N10 | **YouTube Test & Compare = 3 thumbnail variants**; safe-zone specs; A/B needs ~1k impressions/wk to be conclusive | [thumbmagic A/B guide](https://www.thumbmagic.co/blog/ab-test-youtube-thumbnails), [BytePlus thumbnail size/safe-zone 2026](https://ai.byteplus.com/resources/youtube-thumbnail-size-and-safe-zone-guide-for-2026) | S14: export **3 cover variants** in one action + safe-zone guides for covers |
| N11 | **HW encoders are a first-class choice** (NVENC/AMF/QSV/VideoToolbox compared everywhere; NVENC AV1 hits ~480fps; x264 still wins some quality cases) | [forasoft encoder comparison 2026](https://www.forasoft.com/learn/video-quality/articles-vqm/encoder-comparison-x264-x265-svt-av1), [remio.net HW encoder comparison](https://remio.net/blog/hardware-encoder-comparison) | S15: detect + let creators choose, keep x264 as quality fallback with parity notes |
| N12 | **MCP servers / agent plugins are THE 2026 distribution channel for video tools** — CapCut ChatGPT plugin, OpusClip/Tella hosted MCP, "6 best video editing MCP servers" listicles; lesson: "if the vendor didn't build a tool for something, the agent can't do it" | [chatcut MCP roundup](https://chatcut.io/blog/best-video-editing-apis-and-mcp), [clueso MCP servers](https://www.clueso.io/blog/best-video-editing-mcp-servers), [vidova agents](https://vidova.ai/blog/best-ai-video-editing-agents), [tella agentic editors](https://www.tella.com/blog/best-agentic-video-editors) | S16 upgraded: beyond recipes, ship a **dependency-free stdio MCP server** wrapping the CLI contract so Claude/ChatGPT-style agents can drive NovaCut directly |
| N13 | **Review/collab expectations**: timestamped comments, draw-on-frame, version tracking (ReviewStudio, Vimeo Review, Flask.do) | [reviewstudio.com](https://reviewstudio.com/video-review-proofing-feedback-tool-lp/), [vimeo collab tools](https://vimeo.com/fr/blog/post/collaborative-video-editing-tools), [flask.do](https://flask.do/video-collaboration) | S17 design confirmed: timestamped pins + annotated frames + version-ish feedback round-trip, serverless |

### Signals from CapCut's live tool suite (fetched 2026-12, https://www.capcut.com/tools)
| # | Signal | Implication |
|---|--------|-------------|
| N1 | **EditPilot** — "turn your direction into edits on the timeline"; **CapCut MCP plugin for ChatGPT/Codex**; AI Content Assistant/Smart Insight | Agentic editing is now a first-class channel. NovaCut's CLI + JSON contract is already 80% of this — add **automation recipes** + an agent-integration pack (S16) |
| N2 | **Transcript editing** promoted as a headline workflow | Text-based editing (edit the words, edit the video) — needs word timing (S11) |
| N3 | Subtitle **translation tools** (e.g. EN→ZH) | Localization workflow: export → translate → re-import, CLI-friendly (S11/S19) |
| N4 | Voice stack: TTS, custom voices, voice enhancer, noise remover, pitch changer, music speed changer | NovaCut has recording + SFX + presets; add **offline TTS voiceover** + pitch/speed tools (S12) |
| N5 | **AI color correction / video enhancer**; background remover; people/text remover | Color tools are table stakes: correction + LUTs + auto-color (S10). AI matting is out of scope for local-first v1 (chroma key covers the classic case) |
| N6 | Generative models (Veo/Sora/Seedance…) inside the editor | Not our lane (cloud, subscriptions); our wedge stays **local + private + free**. No sprint |
| N7 | Meme/sticker generators, caption templates | Casual-creator sticky tools; templates kit exists — extend sticker/emoji assets where cheap (S14) |

### Round-1 carry-over (still valid, cited in ROADMAP.md)
R1 word-level caption animation · R2 silence/filler removal ✅ shipped · R3 long→short repurposing ✅ shipped · R4 chroma key ✅ shipped · R5 trending templates ✅ shipped · R6 Reels safe zones ✅ shipped · R7 AI b-roll/scene ✅ shipped · R8 retention-oriented workflow (hooks, pace, sound design) — partially shipped (markers/Shorts/SFX); retention aids continue in S14/S17.

### v1.2.0 gap analysis (product audit)
1. **No keyframes/motion** — transforms are static; Ken Burns, animated logos, motion text impossible today. (Biggest single gap vs every competitor.)
2. **No color tools** — no exposure/contrast/saturation/temperature/LUT controls, no auto-color.
3. **Captions are cue-level** — no word timing → no karaoke/word-highlight sync (R1's full expression).
4. **Voiceover = mic only** — no TTS, no pitch/speed per clip.
5. **No multicam** — multi-angle shoots (podcasts, vlogs) need sync + switching.
6. **Thumbnails = frame export + title cards** — no dedicated cover/thumbnail studio with templates & A/B variants.
7. **CPU-only encoding** — no NVENC/QSV/AMF detection or selection; 4K exports are slow on capable machines.
8. **No recording/replay of edits** — power users and AI agents can't save/redo workflows (recipes).
9. **No review/feedback loop** — clients/collaborators can't leave timestamped feedback.
10. **Media management is flat** — no tags/star ratings/smart albums; project versioning is 60-step undo only.
11. **English-only UI**, a11y round 1 done but no i18n infra.
12. **No update channel / crash reporting** — launch-readiness gap.

## 2. Sprint plan 9–20 (each ships a demoable increment + tests; releases: 1.3.0 after S12, 1.4.0 after S16, 2.0.0 after S20)

### Sprint 9 — Keyframes & Motion Studio 🎯 *current*
Keyframe system for clip motion: x/y/scale/rotation with ease curves; timeline keyframe lane; Ken Burns & motion presets (punch-in, drift, spin-in); preview interpolation; export via FFmpeg time-expressions (`eval=frame` scale, `rotate='…:t'`, overlay x/y with `t`), byte-identical output for keyframe-free clips. Opacity keyframes deferred (documented).
- **Acceptance:** a photo clip gets a 4s Ken Burns punch-in matching preview in export; undo restores; CLI `props`/recipes can set keyframes.

### Sprint 10 — Color Studio
Per-clip + project color: exposure/contrast/saturation/temperature/tilt via validated `eq`/`colorbalance`/`curves` chains; **.cube LUT** import + bundled starter LUT pack (`lut3d`/`lut` filters); before/after toggle in preview; **auto-color** (signalstats/ blackwhite analysis → corrective eq, pure + testable math in a new `color.js`); project-wide "look" presets.
- **Acceptance:** apply a LUT + auto-color to a flat clip; preview≈export; keyframe-free projects byte-identical.

### Sprint 11 — Transcript-Era Captions (word timing)
Word-level timing without cloud ASR: (a) **audio-envelope word segmentation** — reuse beat.js energy machinery to split cue text into words with estimated boundaries inside each cue (pure, testable); (b) **alignment import** — accept word-timed SRT/Aegisub-style JSON from external tools/agents (CLI `transcript-import`); (c) **karaoke rendering** — per-word highlight synced to timing in preview + ASS export (extends Sprint 2's ASS path); (d) translation round-trip helper (export SRT → agent translates → import back).
- **Acceptance:** a cue's words highlight in sync with speech (envelope-estimated); external word-timed files render karaoke; markup still works.

### Sprint 12 — Voice Kit (TTS + manipulation) → **v1.3.0**
Offline TTS voiceover: Windows SAPI voices via a confined main-process helper (no network), text → wav → voice-track clip; per-clip **pitch/speed** (asetrate/atempo validated chains); voice-enhancer chain extension (de-esser-ish + gate); TTS panel with voice/rate/pitch pickers; CLI `tts` command.
- **Acceptance:** type a script, generate narration on the voice track, ducking/mix apply; pitch/speed audible in export.

### Sprint 13 — Multicam & Sync
Audio-waveform **auto-sync** of angle clips (cross-correlation of decoded envelopes — extends beat.js decoding), sync-offset UI, **live-cut switching**: assign angle per time segment on a multicam group, program track renders the active angle; preview angle viewer.
- **Acceptance:** two angle recordings of the same take sync within ±1 frame tolerance UI; switching segments export correctly.

### Sprint 14 — Thumbnail & Cover Studio → assets
Dedicated 1280×720 cover canvas: text presets (from brand kit), face-circle/arrow/sticker elements (card-system assets), YouTube/IG cover size presets with **safe-zone guides** (N10), **3-variant A/B export in one action** (parity with YouTube Test & Compare), integration with frame export ("use this frame as base").
- **Acceptance:** design 3 cover variants from a video frame in <3 min; batch export all three.

### Sprint 15 — GPU & Performance
Hardware encoder detection (probe `ffmpeg -encoders` → NVENC/QSV/AMF/VA-API; new pure `encoders.js`), encoder + preset selection in export dialog & CLI (`--encoder`), hardware-decode flags where safe, export-time benchmark mode; timeline LOD drawing for 1000+ clip projects. Quality-parity note vs x264 in the UI (N11).
- **Acceptance:** on an NVENC machine, 1080p export ≥2× faster with quality-parity check; software fallback unchanged.

### Sprint 16 — Automation Recipes + MCP Server (EditPilot/agent parity) → **v1.4.0**
**S16-A recipes:** declarative **.ncrecipe** (JSON): ordered ops mirroring mutator commands, schema validation, CLI `recipe --run/--check/--list`, built-in starter recipes; **S16-B MCP server:** dependency-free stdio MCP server (hand-rolled JSON-RPC 2.0: initialize/tools/list/tools/call) exposing the CLI command surface as agent tools (N12 — "if the vendor didn't build a tool for something, the agent can't do it"), plus agent-integration docs (Claude/ChatGPT/Codex + CapCut-EditPilot-style direction-to-timeline via recipes).
- **Acceptance:** a recipe replays identically on a fresh project; an external agent connects over stdio MCP and completes a full edit unattended.

### Sprint 17 — Review & Feedback Lite
Frame-accurate review mode: timestamped comment pins on the timeline (label + author), **annotated frame export** (draw arrows/text/blur over a PNG via canvas — the Flask.do expectation, N13), contact-sheet export (grid of frames + comments as HTML/PNG), feedback import round-trip (CLI `feedback-import` reads a JSON review file) — the client-collab loop without servers.
- **Acceptance:** reviewer exports annotated frames + sheet; author imports feedback JSON and jumps to each pin.

### Sprint 18 — Media & Project Management
Media tags/star ratings/keywords (b-roll lane integration: "suggest tagged media" for scene gaps), smart albums (auto-groups by kind/tag/rating), project **file versioning** (timestamped .ncproj.bak snapshots + restore UI), disk-space report per project media, relink-missing-media wizard improvements.
- **Acceptance:** tag 50 clips, build a smart album, drop tagged B-roll into a scene gap in one action; restore a previous project version.

### Sprint 19 — i18n + A11y Round 2
String-extraction infra (tiny i18n module + catalog), **zh-CN + en** baseline (user locale auto-detect), caption font/locale-awareness (CJK wrapping), keyboard-only editing flow audit (every action reachable), high-contrast theme, screen-reader labels round 2, prefers-color-scheme.
- **Acceptance:** UI runs fully in zh-CN; keyboard-only pass completes a full edit; contrast audit passes.

### Sprint 20 — Launch Hardening → **v2.0.0**
Auto-update channel (electron-updater, signed-feed config), opt-in local crash reporting (no telemetry by default — privacy stance), installer polish (per-user install, shortcuts), first-run experience 2.0 (tour refresh + sample project), performance budgets (startup <2.5s, 1080p timeline 60fps), full QA sweep (all suites + export-smoke + ui-flow + live smokes), store-listing copy (YouTube/IG producer keywords), release 2.0.0.
- **Acceptance:** clean-install → tour → sample project → export in <10 min; update channel verified; all gates green.

## 3. Dependencies & ordering rationale
S9 (keyframes) unblocks motion-heavy work elsewhere; S10/S11/S12 are independent feature pillars; S13 (multicam) reuses S11's audio-decoding machinery; S15/S16 are platform sprints that can run parallel to feature sprints; S17–S19 depend on earlier UX settling; S20 is the gate. Engine-first split (engine task + GUI task per sprint) mirrors the phase-1 pattern that kept 3+ agents collision-free.

## 4. Status board

| Sprint | Theme | Status |
|---|---|---|
| 9 | Keyframes & Motion Studio | ✅ done — engine (keyframes.js: interpolation + FFmpeg time-expression export, byte-identical regression, 40 tests) + GUI (Motion inspector, ◆ add-key-at-playhead, Ken Burns/Drift/Spin-in presets, timeline diamonds with click-to-seek, Ctrl+Shift+K, 44 tests); backlog keyframe t-remapping on split ✅ FIXED (task-24, a3802f1: right-half keys shift by -splitLocal, boundary key → right at t=0) |
| 10 | Color Studio | ✅ done — engine (color.js: eq/colortemperature/lut3d verified vs FFmpeg 6.1.1, 5 procedural .cube looks, auto-color math, ctx.filter preview, 40 tests + golden byte-identity) + GUI (🎨 inspector: sliders, LUT chips, Reset, Compare toggle, ✨ Auto color via signalstats IPC — first-block-wins parser quirk handled); 9/9 wiring |
| 11 | Transcript-Era Captions | ✅ done — engine (envelope word segmentation + whisper-JSON import + karaoke \kf ASS + WYSIWYG preview fill, 20 tests) + UI (⏱ auto-time per-cue/bulk with decoded-audio cache, global alignment, timing chips, word-timings import) + CLI transcript-import (72/72 CLI); backlog: dedicated file-dialog channel (currently reuses openProjectDialog) |
| 12 | Voice Kit (TTS) → v1.3.0 | ✅ SHIPPED v1.3.0 (8838c1f + tag) — SAPI TTS engine + Narrate GUI + CLI tts + ttspipeline sync pins; gate: 455/455 tests, export-smoke 10/10, live CDP smoke 6 modals/0 errors |
| 13 | Multicam & Sync | ✅ done — engine (task-30: multicam.js — NCC waveform sync w/ unambiguous-peak gate (~8ms/60s pair), tape-pause flatten honoring speed≠1, group model in store/validate with legacy byte-stability, 45/45 tests; commit 664ac46) + GUI (task-33: 🎥 group manager, 🔄 sync via getWordAudio PCM path, switch-plan preview/apply w/ one-step undo, timeline angle badges + ruler ticks, 51/51 + 76/76; commit c0ca684); note: bulk-patch writes for offsets/rename (no store mutators — store.js was frozen) |
| 14 | Thumbnail & Cover Studio | ✅ done — engine (task-31: covers.js — 4 platform sizes, 5 templates with declared safe zones, deterministic A/B variant sets, 18/18 hermetic tests; commit 88b323a) + GUI (task-34: 🖼 modal w/ live mini previews, safe-zone overlay, frame layer via pure coverWithFrame, A/B batch export via saveCard path, 24/24 + 21/21; commit 29bff04) |
| 15 | GPU & Performance | ✅ done — engine ✅ (task-19) + integration ✅ (task-32: export-dialog encoder chooser + media:encoders IPC + CLI --encoder/--encoder-preset/--benchmark + HW runtime fallback; commit 3953f56) + LOD ✅ (task-35: 3-tier ladder + density escalation + hysteresis guard; commit ec332ab) + catalog ✅ (task-38: x265/AV1 + HW HEVC/AV1, ffprobe-verified; commit c08a564) + GUI dialog ✅ (task-41: HEVC/AV1 families in export dialog, honest speed notes, mirror-faithfulness pins, 38/38; commit 781b7eb); note: CLI benchmark speedup estimates for new families still 1 (documented) |
| 16 | Automation Recipes + MCP Server → v1.4.0 | 🟡 recipe engine ✅ (task-20: 16 ops + subtitle-style, scope-all wildcards, 3 ffmpeg-free builtins, 64/64 CLI); MCP server ✅ (task-21: dependency-free stdio JSON-RPC 2.0, 17 typed tools, progress notifications, 10/10 hermetic tests, docs/AGENT-MCP.md); GUI recipe recorder = backlog stretch |
| 17 | Review & Feedback Lite | 🟡 engine ✅ (task-36: feedback.js — pins + hardened novacut-review schema (proto-poison-safe), annotation geometry, contact-sheet layout, CLI feedback-import → 💬 markers, 21/21 + 90/90; commit 14e5fb1) + GUI ✅ (task-37: project.comments store closing all 3 carried gaps (full text, persisted annotations, dedupe re-imports), LOD-gated ruler pins w/ click-to-seek + hover tooltip, 💬 modal, annotated frame export (ctx.filter blur + pixelated fallback), contact-sheet PNG, 32/32 + 66/66 + 242/242 extra; commit 759ab59); follow-up: CLI comment-attachment upgrade after S15-D |
| 18 | Media & Project Management | ✅ done — engine ✅ (task-39: mediaorg.js + store/validate model + disk/snapshot IPC w/ confinement + pre-restore safety + retention 10; commit c6aa9c4) + GUI ✅ (task-42: two-row media bin w/ stars + tag/keyword chips + bulk bar, 🗂 smart albums persisted in ui-prefs (projects stay shareable), 📦 disk report w/ orphan select + relink rows, 🕘 versions w/ embedded-stamp dates, 💡 B-roll gap suggestions, disk-assisted single-media relink — the README-promised wizard never existed; batch deferred; live CDP smoke zero exceptions; 29/29 + 45/45; commit 4357b58); backlog: bulk-mutation store API (N undo steps today), batch relink wizard |
| 19 | i18n + A11y Round 2 | ✅ done — i18n ✅ (task-43: i18n.js — 594+6-key en/zh-CN catalogs, t() + fallback chain, ui-prefs locale persistence, EN/中文 switcher, data-i18n walker (59.9% coverage, backlog documented), CJK caption fonts empirically verified (Microsoft YaHei both paths, non-CJK byte-identity pinned); commit 6fd96e1) + a11y r2 ✅ (task-44: modal focus manager over all 20 dialogs, keyboard context menus, Space/Enter double-fire fix, stars→real buttons, ~35 label wirings, aria-live toasts, 15-token theme + prefers-contrast measured AAA 17.76:1 body, light-theme stance documented; 20/20 + 16/16; commit 5d3769c); bug fix queued: dead window.prompt() rename menu items (task-45) |
| 20 | Launch Hardening → v2.0.0 | ✅ SHIPPED v2.0.0 — S20-A product ✅ (task-46: opt-in local crash reporting (log-and-continue, retention 10, zero network — test-pinned), updater scaffold (no dep), NSIS per-user config, 10-step tour + generated-content sample project, v2.0.0 + CHANGELOG; commit b4088ca) ∥ S20-B docs+perf ✅ (task-47: perf-probe — startup 513ms (<2.5s ✅), timeline p95 6.4ms @1160 clips (12ms budget ✅), PERF/LAUNCH/STORE-LISTING docs, README pass; commit 428c731); dead window.prompt() rename menu items ✅ FIXED (task-45, 98b60f9); GATE: 731/731 tests, export-smoke 10/10, perf probe pass, live CDP smoke 12 modals + all v2.0 surfaces + zh-CN auto-detect / 0 errors |

**Release plan:** ✅ v1.4.0 SHIPPED (939a37a, 2026-12-09) — multicam + cover studio, encoder selection, keyframe fix, recipes + MCP. ✅ **v2.0.0 SHIPPED** (tag on the S20 completion commit, 2026-12-09) — review & feedback, media management, i18n zh-CN/en + a11y r2, launch hardening. Gate: 731/731 tests, export-smoke 10/10, perf budgets passed, live CDP smoke clean. Phase 2 (sprints 9–20) COMPLETE. Post-2.0 backlog: i18n extraction remainder (~40%), bulk-mutation store API, batch relink wizard, S16-C recipe recorder (stretch), AMF/libaom encoder variants.