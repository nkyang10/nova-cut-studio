# NovaCut Studio — Store & Marketplace Listing

Sprint 20 launch doc (owner: docs/S20-B). Copy for the v2.0.0 listing aimed at the product's
two core audiences — **YouTube producers** and **IG/Reels/Shorts creators** — plus the
keyword set, the screenshot shot-list and the privacy blurb. Release logistics live in
[LAUNCH.md](LAUNCH.md); measured performance claims live in [PERF.md](PERF.md).

**Product thesis (unchanged from the roadmap):** the daily editing tool for IG producers &
YouTubers — CapCut speed, Descript-grade cleanup, Opus-style repurposing, **on your machine,
no subscription, scriptable**.

---

## Title options

| # | Title | Angle |
|---|---|---|
| 1 | **NovaCut Studio — Free Video Editor for Creators** | plain, search-friendly |
| 2 | **NovaCut Studio — Edit, Caption & Export Without Subscriptions** | pricing wedge |
| 3 | **NovaCut Studio — The Local-First Video Editor for YouTube & Reels** | privacy + audience |
| 4 | **NovaCut Studio — Beat-Sync Montages, Multicam & AV1 Export on Your Machine** | feature density |

## Tagline options

1. *Make something worth sharing.* (the product's existing line — brand continuity)
2. *Your edits never leave your machine. Neither does your money.* (privacy + free)
3. *From raw takes to Reels-ready in one sitting.* (speed promise)
4. *The editor your AI agent can drive, too.* (agent channel — see bullets)

## Short description (~160 chars, store metadata)

> Free desktop video editor for YouTubers & Reels creators: beat-sync montages, multicam sync,
> karaoke captions, cover studio, HEVC/AV1 export. Local-first, no subscription. Windows.

## Long description (store body)

NovaCut Studio is a bright, friendly desktop video editor built for the way creators
actually work: shoot on whatever, cut on the beat, post everywhere.

**For YouTube producers** — multi-track timeline with frame-accurate trimming, 16 transitions,
**motion keyframes** (Ken Burns, drift, spin-in), a **Color Studio** with LUTs and one-click
auto color, **multicam** waveform auto-sync with live-cut switching for podcast and multi-angle
shoots, and a **Cover Studio** that designs YouTube-sized thumbnails with safe-zone guides and
exports **A/B/C variants in one action** (Test & Compare parity).

**For IG & Shorts creators** — format presets for 9:16, 1:1 and 4:5 that re-scale titles and
captions automatically, **blur-fill reframing**, **beat-synced auto montages** (`Ctrl+M`),
one-click **silence removal**, **Shorts Factory** (score your timeline for postable highlight
moments and materialise them as shorts), **styled captions with word-level karaoke timing**,
and **safe-zone guides** for platform UI overlays.

**Voice & sound** — record narration from your mic or generate it with **offline Windows
text-to-speech** (no cloud TTS), a built-in locally-synthesised SFX library, noise removal,
voice presets, auto-ducking and −14 LUFS loudness normalisation for social platforms.

**Speed that respects your machine** — bundled FFmpeg engine, **hardware encoders** (NVENC /
QSV / AMF alongside x264/x265/SVT-AV1, incl. HEVC and AV1 output), proxy media for smooth
scrubbing, a background export queue that keeps rendering while you keep editing, and a
level-of-detail timeline that stays fluid on **1000+ clip** projects.

**Scriptable & agent-ready** — a headless **CLI** drives the exact same project and export
engine (build timelines, analyse beats, plan montages, render frames, export batches — one
JSON object per command), declarative **.ncrecipe** automation files replay entire workflows,
and a **dependency-free MCP server** lets Claude/ChatGPT-style agents operate the editor
directly over Model Context Protocol.

**Yours, fully** — entirely local: no uploads, no account, no telemetry, no subscription.
Multilingual UI — English, 繁體中文（臺灣）, 繁體中文（香港）, Español, Português (BR), हिन्दी; keyboard-first accessibility, Windows 10/11. MIT licensed.

## Feature bullets (listing feature list)

- 🌸 **Local-first & free** — every feature runs on your machine; no account, no uploads, no subscription, no telemetry
- 🎬 **Multi-track timeline** — zoomable, snapping, marquee select, frame stepping, 16 transitions, 60-step undo
- 🎥 **Multicam & Sync** — waveform auto-sync of angle clips (local decode, confidence badges) + live-cut switching with scene-snapped plans
- 🖼 **Cover Studio** — YouTube/Shorts/IG sizes, 5 templates, safe-zone guides, one-click **A/B/C variant set** (YouTube *Test & Compare* parity)
- 🎨 **Color Studio** — exposure/contrast/saturation/temperature, 5 built-in LUTs, one-click auto color, before/after compare
- ✨ **Motion keyframes** — position/scale/rotation with Ken Burns, Drift and Spin-in presets; FFmpeg time-expression export
- 💬 **Review & Feedback** — timestamped comment pins, annotated frame export, contact sheets, review-file round-trip — the collab loop without servers
- ⚡ **Beat-synced montages + Shorts Factory** — BPM analysis, cut-on-the-beat promos, highlight-scored shorts materialised in one undo step
- ✂️ **Auto Cut & Scene cuts** — silence removal with ripple trim; shot-change markers, jump-cuts and B-roll suggestions, all local
- 📝 **Transcript-era captions** — 7 styles, word-level karaoke timing from local audio (or whisper-style JSON import), `.srt`/`.vtt` export, translation round-trip
- 🗣 **Voice Kit** — mic recording + **offline Windows TTS** narration, pitch/speed tools, noise removal, voice presets, local SFX library
- 🚀 **HEVC/AV1 + hardware encoding** — NVENC/QSV/AMF detection with honest speed notes, x264/x265/SVT-AV1 fallbacks, batch export in every aspect ratio
- 🤖 **CLI + MCP agent channel** — 30+ headless commands with a strict JSON contract, `.ncrecipe` automation files, dependency-free stdio MCP server (17 typed tools)
- 📦 **Media management** — tags, star ratings, keywords, smart albums, disk report, project version snapshots with one-click restore
- 🌏 **EN · 繁體中文（臺／港） · ES · PT-BR · HI** — full UI localisation across six locales with a locale switcher; keyboard-first a11y, high-contrast theme
- 🖥 **Windows 10/11 x64** — installer or portable exe; MIT licensed

## Keyword set (SEO / store tags)

**Primary:** video editor for YouTubers · free video editor no subscription · Reels editor ·
Shorts maker · multicam sync software · thumbnail maker · AV1 export · HEVC video editor

**Secondary:** beat sync video editor · auto cut silence removal · karaoke captions ·
text to speech voiceover offline · video editing CLI · AI agent video editing MCP ·
local video editor privacy · no upload video editor · loudness normalization −14 LUFS ·
batch export vertical video · Ken Burns keyframes · LUT color grading · contact sheet review ·
video editor Windows 10/11 · portable video editor · 中文 視頻剪輯軟件 · CapCut alternative
free · Descript alternative free · Opus Clip alternative local

**Avoid:** any "AI video generator" phrasing (the product is an editor, not a generator —
the roadmap's stance: generative models are not our lane) and any cloud-collab claim.

## Screenshot shot-list

Capture with the app's own tooling where possible (`tools/ui-shot.mjs <port>` writes every
screen to `tools/shots-ui/`; the debug-port recipe is in [LAUNCH.md](LAUNCH.md) §5).
Order = listing order; first image is the hero.

| # | Surface | What it must show | Why it sells |
|---|---|---|---|
| 1 | **Main editor** (hero) | timeline with a mixed video+audio edit, preview frame, transport bar — a real project, not lorem clips | the product at a glance |
| 2 | **Export dialog** | encoder chooser visible (NVENC/AV1 family + speed notes), creator sizes, quality presets | "fast + modern codecs" proof |
| 3 | **Cover Studio** | the A/B/C variant grid with safe-zone overlay on | thumbnail/cover audience hook |
| 4 | **Multicam dialog** | angle list with sync offsets + confidence badges; timeline angle badges (A/B/C) | podcast/multi-angle hook |
| 5 | **Captions tab** | karaoke word-highlight mid-cue + style chips | creator-caption hook |
| 6 | **Color Studio** | before/after compare on a flat clip, LUT chips visible | grading credibility |
| 7 | **Motion inspector** | keyframe diamonds on a clip + Ken Burns preset row | motion-workflow hook |
| 8 | **Shorts Factory / Scene cuts dialog** | scored highlight list or scene ticks on clips | repurposing hook |
| 9 | **CLI in a terminal** | one real command + its JSON output line (e.g. `montage` or `shorts`) | scriptable/agent audience |
| 10 | **zh-TW / zh-HK UI** | the same main editor in 繁體中文（臺／港）with the locale switcher visible | localisation proof (traditional-Chinese marketplaces) |

Shot rules: 1920×1080 (or the store's required ratio), no OS chrome, no personal media in
frame (use the bundled `testmedia` sample project), consistent pastel theme visible in every
shot. Regenerate all GUI shots from a clean profile right before the release so tour banners,
recent-project lists and user data never leak into the listing.

## Privacy blurb (listing + about box)

> **Your edits stay yours.** NovaCut Studio runs entirely on your machine: media is never
> uploaded, there's no account, no telemetry and no subscription — every feature, including
> text-to-speech and audio analysis, is computed locally with the bundled FFmpeg engine.
> Crash reporting is opt-in and writes plain-text logs to your own disk only (never sent
> anywhere). The project is MIT licensed; the portable build needs no installation at all.

## Honest-limits box (recommended for the listing footer)

- Windows 10/11 x64 only (macOS/Linux: the CLI engine is portable, the GUI shell is not shipped).
- No cloud collaboration or cross-device sync — by design (review files round-trip as JSON instead).
- Text-to-speech uses the voices installed on your Windows machine.
- Generative AI video is deliberately out of scope — NovaCut edits what you shot.