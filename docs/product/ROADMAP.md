# NovaCut Studio — Product Roadmap (Owner: PO track, 8 agile sprints)

> **Phase 2:** sprints 9–20 are planned in [ROADMAP-S9-20.md](<ROADMAP-S9-20.md>) (research round 2 + gap analysis). This file covers phase 1 (v1.2.0, shipped).

**Product thesis.** Sell NovaCut Studio to IG producers and YouTubers as their *daily* editing tool.
CapCut wins on speed/trends, Descript/Opus win on AI cleanup and repurposing, Premiere/DaVinci win on depth.
NovaCut's wedge: **the full creator workflow (long-form + vertical short-form) in one local-first, no-subscription desktop app with a scriptable CLI** — and we close the gap on the AI-era conveniences creators now expect.

## 1. Research summary (what the market proves creators want)

| # | Signal | Evidence | Implication for NovaCut |
|---|--------|----------|------------------------|
| R1 | **Auto captions with word-level animation/keyword highlight** are the #1 requested feature; CapCut even moved auto-captions behind Pro | [CapCut auto-caption tool](https://www.capcut.com/tools/auto-caption-generator), [OpusClip animated captions](https://www.opus.pro/blog/ai-video-editor), [r/CapCut: auto captions became Pro](https://www.reddit.com/r/CapCut/comments/1e3zfbb/warning_auto_captions_is_a_pro_feature_now/) | We already have styled captions; add keyword highlight + word emphasis so captions feel "Pro-tier" while staying free/local |
| R2 | **Silence & filler-word removal** is the top time-saver for talking-head YouTubers ("bad takes, ums, dead space") | [ChatCut silence/filler workflow](https://chatcut.io/blog/remove-silence-filler-words-from-video-2026), [r/NewTubers dead-space removal](https://www.reddit.com/r/NewTubers/comments/1ofvjoh/best_video_editing_program_to_automatically/) | Ship FFmpeg `silencedetect`-based **Auto Cut** (Sprint 1) — offline, private, no upload |
| R3 | **Long-form → shorts repurposing** (OpusClip-style batch clipping) is the hottest YouTuber workflow | [Descript vs OpusClip comparison](https://www.usevyra.com/compare/descript-vs-opus-clip) | Sprint 7 "Shorts Factory": score segments, auto-frame vertical, batch export |
| R4 | **Green screen / chroma key + background replacement** is a standard expectation for promo creators | [Veed chroma key](https://www.veed.io/tools/green-screen-editor/chroma-key-online), [Canva background remover](https://www.canva.com/features/video-background-remover/) | Sprint 4: per-clip chromakey with image/video background replace |
| R5 | **Trending templates** drive Reels/TikTok production speed | [CapCut trending templates 2025](https://www.capcut.com/explore/new-trending-tiktok-template-2025) | Sprint 6: template kit (intro/outro/lower-third/subscribe animations) |
| R6 | **Reels safe zones matter** (top 14% / bottom 35% / 6% sides for 9:16) | [Jem Social Reels safe zone 2026](https://www.jem.social/blog/instagram-reels-safe-zone) | Already shipped (safe-zone guides) — verify numbers per platform each sprint |
| R7 | **AI b-roll / motion graphics without touching a timeline** is emerging demand | [r/SocialMediaMarketing AI agent](https://www.reddit.com/r/SocialMediaMarketing/comments/1tpdy20/ai_agent_that_watches_your_talking_head_footage/) | Sprint 3: scene detection + b-roll suggestions; CLI hook for AI agents to fill B-roll |
| R8 | Creators judge editors by **retention-oriented workflow**: hook, pace, jump cuts, sound design | [Movavi YouTube editing guide](https://www.movavi.com/learning-portal/youtube-video-editing-guide/), [DaVinci YT workflow](https://store.hollyland.com/blogs/creator-hub/davinci-resolve-youtube-video-editing) | Sprint 5 audio kit (noise removal, voice presets, SFX), markers-as-hook-notes |

**What we already have (v1.1.0):** multi-track timeline, 16 transitions, frame-accurate trim, beat-synced montage, title cards, 6 caption styles + animation, watermark, safe zones, auto-ducking, −14 LUFS loudnorm, batch multi-size export, voiceover recording, autosave, headless CLI with JSON contract, CDP-drivable UI.

**Positioning line for sales:** *"CapCut speed, Descript-grade cleanup, Opus-style repurposing — all on your machine, no subscription, scriptable."*

## 2. Sprint plan (each sprint ships a demoable increment + tests)

### Sprint 1 — Talking-Head Turbo (Auto Cut) 🎯 *current*
Silence detection + one-click jump-cut cleanup for talking-head videos.
- Core module `renderer/js/autocut.js`: FFmpeg `silencedetect` analysis (threshold, min duration, padding, max-cut guard), pure planning functions (clip trims + track ripple shifts), plan summary.
- GUI: "✂ Auto Cut" action → dialog with threshold/min-silence sliders, detected-silence preview on the timeline, before/after duration, Apply (ripple-aware), Undo support.
- CLI: `silence` (analyze) and `autocut` (apply) commands, same JSON contract.
- Tests: unit tests for detection parsing + planning; CLI contract tests; `npm test` green.
- **Acceptance:** a 10-min talking-head clip with 30+ pauses is cleaned to a tight cut in ≤2 clicks; project remains valid; CLI produces identical result headlessly.

### Sprint 2 — Caption Pro
Word/keyword emphasis inside cues (`*word*` markup → highlight color + pop), emoji support, caption template packs, auto-split long cues by character count, SRT/VTT export of styled cues.
- **Acceptance:** one-click "punchy captions" makes every cue ≤ 5 words with highlighted keywords; export burns them correctly.
- **Carry-over from Sprint 1:** trailing-silence refinement — when a detected silence runs to the end of the used source range, allow the cut (trim end dead-air) instead of skipping it via the minClipSec guard.

### Sprint 3 — Scene & Shot Intelligence
Scene-change detection (FFmpeg scene filter), scene markers on timeline, auto jump-cut at hard scene changes, b-roll suggestion lane (media library tagging), CLI `scenes` command for AI agents.
- **Acceptance:** importer flags scene changes; one action inserts B-roll clips at low-motion gaps.

### Sprint 4 — Chroma Key Studio
Per-clip green-screen key (FFmpeg chromakey/colorkey), background image/video/color replace, spill/similarity tuning, live preview.
- **Acceptance:** key a green-screen clip over a branded background; export matches preview.

### Sprint 5 — Audio Polish Kit
Noise removal (afftdn), voice presets (podcast/punchy/ASMR-clean), generated SFX pack (whoosh/pop/ding/rise via FFmpeg synthesis — no downloads), fade presets, per-track EQ hints.
- **Acceptance:** "Make it sound professional" one-click chain on voice track; SFX drag-and-drop from library.

### Sprint 6 — Template & Brand Kit
Animated intro/outro/lower-third/subscribe templates (drawtext + animated cards), save-as-template from any selection, brand kit (colors/fonts/watermark presets), template browser in start screen.
- **Acceptance:** new user produces a branded 15s promo from templates in <5 minutes.

### Sprint 7 — Shorts Factory (repurposing)
Highlight scoring (markers + beats + scene energy + speech density), auto-pick N best segments, per-short vertical reframe with blur-fill, caption carry-over, batch export of a week of Shorts in one queue.
- **Acceptance:** one long project → 5 vertical shorts with captions, exported in one action.

### Sprint 8 — Pro Performance & Polish
Proxy media workflow (auto-generated low-res proxies), background export queue with notifications, onboarding tour, shortcut cheat-sheet refresh, a11y pass, full smoke suite (`tools/export-smoke.mjs`, `tools/ui-flow.mjs`), docs + store listing copy.
- **Acceptance:** 4K project edits smoothly via proxies; exports run in background; all suites green; release notes drafted.

## 3. Sprint rituals
- **Backlog:** shared team task board (this workspace), one task per work item with write scopes.
- **Definition of done:** code + tests + `npm test` & `npm run check` green + docs updated (README/CLI.md when user-visible).
- **Review:** PO (lead) reviews diff, runs test suites, updates this file's status column below.

## 4. Status board

| Sprint | Theme | Status |
|---|---|---|
| 1 | Talking-Head Turbo (Auto Cut) | ✅ done — engine + CLI + GUI shipped; 118/118 tests; live-app CDP smoke (dialog + silences IPC) passed |
| 1.5 | Trailing-silence trim refinement | ✅ done — end dead-air now trims (30/30 engine tests, E2E re-verified) |
| 2 | Caption Pro | ✅ done — *keyword* markup + punchy style + ASS burn-in + punchy split + SRT/VTT export (43 tests, live-verified) |
| 3 | Scene & Shot Intelligence | ✅ done — engine (scenes.js + IPC + CLI) + GUI (🎞 Scene cuts dialog, Ctrl+Shift+D, ruler ticks, jump-cuts, B-roll candidates); 25+34 tests |
| 4 | Chroma Key Studio | ✅ done — per-clip chromakey + color/image bg compositing, 480px preview keying @0.35ms/frame, props inspector section, CLI --chroma-* flags; 18+6 tests, real-ffmpeg proof (green-over-blue → 100% blue) |
| 5 | Audio Polish Kit | ✅ done — SFX synth pack (6 effects, real-ffmpeg verified), afftdn noise removal + podcast/punchy/asmr voice presets in the audio graph, 🔊 SFX library modal, 🎚 Sound card mix controls, CLI mix flags + sfx command; 8+6+4 tests |
| 6 | Template & Brand Kit | ✅ done — engine (catalog/card layouts/brand palettes) + UI (✨ Templates modal, Ctrl+Shift+B, live preview, lower-third split flow); 12+7 tests |
| 7 | Shorts Factory | ✅ done — highlights.js scorer (31 tests) + read-only CLI `shorts` (scene/silence cache or ffmpeg re-detect, --out plan) + ⚡ Shorts GUI dialog (Ctrl+Shift+H) materializing one track per short in a single history step; 52+38 tests |
| 8 | Pro Performance & Polish | ✅ done — proxies (lazy 480p cache, session-only registry), background export queue, first-run tour, a11y pass, cheat-sheet refresh, v1.2.0; release gate: 275/275 tests, 10/10 export smoke, ui-flow + live smoke clean |