# NovaCut Studio

**Make something worth sharing.** 🌸

[![ci](https://github.com/nkyang10/nova-cut-studio/actions/workflows/ci.yml/badge.svg)](https://github.com/nkyang10/nova-cut-studio/actions/workflows/ci.yml)
[![node](https://img.shields.io/badge/node-24-3c873a)](https://nodejs.org)
[![electron](https://img.shields.io/badge/electron-45-47848f)](https://www.electronjs.org)
[![ffmpeg](https://img.shields.io/badge/ffmpeg-6.1-007808)](https://ffmpeg.org)
[![platform](https://img.shields.io/badge/platform-Windows%2010%2F11-0078d4)](https://www.microsoft.com/windows)
[![license](https://img.shields.io/badge/license-MIT-blue)](LICENSE)

![NovaCut Studio editor](docs/screenshot.png)

NovaCut Studio is a bright, friendly desktop video editor for **creators** — YouTubers, Reels/TikTok/Shorts makers and anyone promoting a small brand. It keeps the precision of a real editing suite — multi-track timeline, frame-accurate trimming, subtitles, voiceover — and adds what promo videos actually need: format presets with one-click reframing, beat-synced montages, one-click silence removal, styled captions, batch export in every aspect ratio and a background render queue. **Everything runs on your machine: bundled FFmpeg, no subscriptions, no uploads.**

It also ships a **headless automation CLI** and a dependency-free **MCP server**, so scripts and AI agents can build timelines and export finished videos without opening a window ([docs/CLI.md](docs/CLI.md) · [docs/AGENT-MCP.md](docs/AGENT-MCP.md)). The UI speaks **six languages** — English, 繁體中文（臺灣）, 繁體中文（香港）, Español, Português (BR) and हिन्दी — with a toolbar switcher.

---

## Features

### 🎬 Create
- **Format presets & one-click reframing** — YouTube 16:9, Shorts/Reels 9:16, IG Feed 1:1, IG Portrait 4:5 and Quick HD, plus custom size/fps; switching re-scales titles, captions and watermark margins so nothing jumps off-screen. Every clip gets a fit mode: whole frame, fill, blur fill or stretch (`F` cycles).
- **Beat-synced auto montage** — analyse your music locally (BPM + beat grid), pick the clips and get a cut-on-the-beat promo with transitions in one click (`Ctrl+M`). The beat-grid lane, **snap to beats** and **auto-montage to beat** keep every cut musical.
- **Auto Cut (silence removal)** — detects silences and dead air, previews every planned cut in a keep/skip review list, protects pauses you mark, and trims them out with a ripple (`Ctrl+Shift+X`). Sensitivity presets for talking head / vlog / podcast.
- **Scene cuts** — shot-change detection with markers at every scene, jump-cuts at scene changes and B-roll candidates for long shots (`Ctrl+Shift+D`).
- **Multicam & sync** — group 2+ camera angles, sync them by waveform correlation (per-angle confidence badges), plan live-cut rotations, and let podcast mode auto-switch on audio energy.
- **⚡ Shorts Factory** — scores your timeline for postable highlight moments, proposes titled shorts and materialises them as their own tracks; **export all** turns the plan into background 9:16 jobs with reframe + captions (`Ctrl+Shift+H`).
- **Cover Studio** — platform-sized thumbnails (YouTube / Shorts / IG Square / IG Portrait) with five templates, brand palettes, A/B variant sets and live platform-mockup previews.
- **Title cards, templates & brand kit** — pastel title cards with confetti and stickers (`Ctrl+T`); branded intro / outro / hook / lower-third templates in six palettes plus a sponsor block (`Ctrl+Shift+B`); a brand watermark pinned to any corner and burned into the export.
- **Motion keyframes** — animate position, scale and rotation with one-click presets (Ken Burns / Drift / Spin-in); `Ctrl+Shift+K` keys all four properties at the playhead.
- **Kinetic typography & text styling** — 20 title animations, shadow / gradient / stroke / background effects, a 3×3 layout grid with safe-zone guides, one-click text presets and lower-third templates.
- **🔍 Find moment** — search your footage by what is *spoken* (word timings or local estimates), jump to any hit and drop B-roll suggestions at the playhead.
- **📈 Pacing toolkit** — cut-density histogram, static-hold shading and a fast/slow verdict with pattern-interrupt suggestions you can apply in one click.
- **Start fast** — the start screen's gallery builds a real project from one of five curated starters (podcast intro, Reels promo, tutorial intro, Shorts montage, product showcase) — no media files needed — and a dismissible first-run checklist tracks your first export goal by goal.

### 🎞 Edit
- **Multi-track timeline** — video + audio tracks with mute/lock/hide, zoom & pan, marquee selection, snapping with guide lines, hover tooltips, waveforms, loop playback and frame stepping; a mini-map overview and `[` / `]` clip stepping keep 10k-clip projects fluid (the timeline virtualises above 2000 clips).
- **Trim, split, merge** — razor tool (`R`), split at playhead (`Ctrl+K`), markers (`M`), ripple delete and close gap — with 60 undo/redo steps.
- **Speed & transform** — 0.1×–10× speed, volume with fades, opacity, and position/scale/rotation for picture-in-picture.
- **16 transitions** — overlap two clips and one appears; click its diamond to change type or duration (families below; mechanics in *How Transitions Work*).

| Transition | Description |
|---|---|
| Cross Dissolve | Smooth blend between two clips |
| Fade to Black | Classic dip-to-black scene transition |
| Wipes | Directional reveals (multiple styles) |
| Slides | Push one clip across the frame |
| Circle | Iris open/close effect |
| Radial | Rotational sweep reveal |
| Pixelize | Blocky digital dissolve |
| Zoom | Punch-in / punch-out transition |

- **Safe-zone guides** — platform UI overlays drawn in the preview, never exported (`Ctrl+Shift+G`).
- **Color Studio & grading** — exposure / contrast / saturation / temperature, five built-in LUT looks, ✨ auto color and a before/after compare; grading is per clip, previews live and burns into the export.
- **Deep color toolkit** — LUT browser with `.cube` import and intensity blending, shot match (measure a reference, apply the correction), advanced curves / color balance / channel mixer, group grading (selection / track / sequence) and color scopes (histogram, waveform, vectorscope).
- **Proxy workflow** — big projects get auto-proxies on open/import so scrubbing stays smooth; a proxy-policy planner recommends a shape per source; exports always render from your originals.

### 🎙 Audio
- **Voice kit** — record narration from your microphone (🎙 Voice) or generate it offline with Windows text-to-speech (🗣 Narrate: installed-voice picker, rate and pitch); both land as clips on the voice track at the playhead.
- **SFX library** — whoosh, pop, ding, rise, click and swipe synthesised locally by FFmpeg — one click drops the sting on the timeline.
- **Auto-ducking & loudness** — music dips under your voice via sidechain compression (with a full ducking editor), and per-platform loudness targets (−14 LUFS social, −16 Apple/podcast, −23 EBU R128, or custom LUFS + true-peak) ride every export.
- **Audio chain builder** — ordered per-track chains (noise gate → denoise → EQ → compressor → loudness → volume) with four presets, per-stage bypass and a live filter preview.
- **Repair & master** — de-ess / de-click / de-hum / noise-floor presets, four mastering-chain presets (Podcast / Music / Voice / Broadcast), LUFS + peak metering and a guided measure → suggest → apply cleanup flow.
- **Voice polish** — Podcast / Punchy / ASMR voice presets and export-time noise removal.

### 💬 Captions
- **Import & edit** — .srt / .vtt / .ass files come in as an editable cue list: **+ Cue**, **✂ Split**, **✂ Punchy** (short ≤5-word phrases, emphasis-aware).
- **Word-level timing & karaoke** — per-word timings estimated from local audio (no cloud ASR) or imported whisper-style; words highlight in sync in the preview and burn in as ASS karaoke on export.
- **Styles & emphasis** — seven one-click styles with animation, sticker background, uppercase, size and position; `*emphasis*` markup highlights and burns in.
- **Subtitle profiles** — per-platform line limits (YouTube SRT 42/20, Reels/Shorts burned-in 32/16, Generic 42/21) with a live line-break preview; the profile drives both .srt export and burn-in.
- **📝 Transcript editor** — word-chip text editing: click a word to seek, delete a selection with ripple, clean fillers, bulk-estimate timings, search cues and replace speech with voice (overlay or destructive in-place) (`Ctrl+Shift+T`).
- **Export & hand-offs** — download the cue list as .srt/.vtt with emphasis intact; export a 48 kHz speech wav for an external local ASR; turn markers into upload chapters + a description skeleton.

### 📦 Export & delivery
- **Every format** — MP4 / MOV (H.264 by default; HEVC/AV1 by encoder choice), WebM (VP9/Opus) and MP3/WAV audio-only; quality presets and 24/25/30/60 fps or match source.
- **Encoder selection** — *Auto* ranks the best hardware encoder your machine exposes (NVIDIA NVENC / Intel QSV / AMD AMF / VAAPI, x264 fallback) with honest speed notes; encoder choice never fails an export.
- **Batch export** — tick extra sizes and NovaCut queues every one as its own job, applying blur-fill automatically when the aspect changes.
- **📦 Publish pack** — one click renders the weekly bundle: 4K/1080p masters, verticals, SRT/VTT subtitles and burned-in subs, with a per-job preview.
- **🎯 Delivery specs** — the export dialog checks your settings against eight platforms (YouTube, Shorts, Reels, Stories, Feed, TikTok, X, Facebook) with a live conformance badge strip and one-click apply — before any render burns time.
- **Background export queue** — rendering continues serially in a queue dock (per-job progress, cancel, priority + dependencies, survives restart) so the editor never fights the encoder; confetti when it's done 🎉.
- **Thumbnail / frame export** — `Ctrl+Shift+E` saves the current preview frame as PNG/JPG.

### 🗂 Organize & manage
- **Drag & drop import** — video, audio, image and subtitle files land in the media bin (`Ctrl+I`); select, move and trim clips right on the timeline.
- **Media organization** — tags, 0–5 star ratings and keywords (bulk-apply included), smart albums (saved live filter queries) and color-coded bin grouping.
- **Disk report & relink** — per-file sizes with orphaned/missing detection and a batch relink wizard that fixes every missing file in one pass.
- **Project versions & health** — timestamped snapshots with a safety copy before restore; a one-scan health report (media footprint, proxy coverage, transcript scale, timeline load, save size) with scale predictions for 1h+ projects.
- **📦 Archive bundles** — pack the project + its referenced media into one deterministic local file for backup, machine moves and hand-offs, with validation and relink on restore.
- **💬 Review & feedback** — reviewers leave time-stamped comment pins with annotations; pins export as annotated frames and contact sheets, and review files round-trip as JSON — the collab loop without servers.
- **Autosave & recents** — unsaved edits are written every 20 seconds with a recovery offer on the start screen; the last 12 projects are one click away with an in-app switch guard.

### 🤖 Automate
- **Headless CLI** — a full automation CLI drives the same project and export engine: build timelines, analyse beats, plan montages, render frames, clean transcripts, synthesise narration and export — identical output to the GUI ([docs/CLI.md](docs/CLI.md)).
- **MCP server** — a dependency-free stdio server (24 typed tools) lets Claude/ChatGPT-style agents operate the editor directly; the Studio panel mirrors the whole catalogue ([docs/AGENT-MCP.md](docs/AGENT-MCP.md)).
- **Recipes & chains** — declarative `.ncrecipe` files replay whole workflows step-by-step; automation chains compose recipes and presets with parameter overrides and an all-or-nothing apply.
- **Macros & scripting** — record your edits and replay or batch them; declarative JSON scripts (15 editor operations, loops, no code) with a generated step editor.
- **Batch from data** — turn a CSV into rendered variations with column mapping and a live preview; unattended batch mode renders queue jobs or recent projects with per-failure isolation and resume.
- **Project templates** — save a project's structure (media as placeholders) and start fresh projects from it through the relink wizard.
- **💼 Preset interchange** — export and import every library surface (grading looks, LUTs, text templates, grade recipes, automation chains) as validated bundles.

### 🌸 Built on trust
- **Entirely local** — bundled FFmpeg, no subscriptions, no uploads, no telemetry by default; optional crash reports are plain-text and stay in your app-data folder, and no ML models ship — every audio feature runs on bundled FFmpeg or Windows system components. The full policy lives in [docs/STANCE.md](docs/STANCE.md).
- **Six languages** — English, 繁體中文（臺灣）, 繁體中文（香港）, Español, Português (BR) and हिन्दी, each at 100% coverage, with a toolbar switcher.
- **Accessible** — keyboard-first editing, screen-reader announcements, a high-contrast theme and reduced-motion support (details in the *Accessibility* section below).
- **Fast & proven** — measured startup and 1000-clip timeline budgets ([docs/PERF.md](docs/PERF.md)), nearly 3,000 automated tests and a hardened shell (details in *Quality, testing & security* below).

---

## Supported Formats

| Category | Formats |
|---|---|
| **Video (import)** | MP4, MOV, MKV, AVI, WebM, M4V, MPG, MPEG, WMV, FLV, TS, M2TS, 3GP, GIF (animated) |
| **Audio (import)** | MP3, WAV, AAC, M4A, FLAC, OGG, WMA, Opus |
| **Images (import)** | JPG, PNG, BMP, WebP, TIFF |
| **Subtitles (import)** | SRT, VTT, ASS, SSA |
| **Export** | MP4/MOV — H.264 (default) or HEVC/AV1 by encoder choice, AAC audio; WebM (VP9/Opus); MP3, WAV (audio only) |
| **Projects** | `.ncproj` |

---

## System Requirements

| Requirement | Minimum |
|---|---|
| Operating System | Windows 10 or Windows 11 (64-bit) |
| Processor | x64 processor (Intel or AMD) |
| Memory | 4 GB RAM |
| Storage | Space for the application plus your media files |

---

## Installation

1. Download the **NovaCut Studio** installer (`NovaCut Studio setup.exe`).
2. Run the setup and follow the on-screen instructions.
3. Alternatively, use the **portable executable** — no installation required; simply run it.

The installer is an assisted **per-user** setup (no admin rights required, the install directory is changeable) and creates a desktop shortcut. Everything the app writes locally — autosaves, proxies, caches, recordings, optional crash logs — stays inside its app-data folder; see [docs/LAUNCH.md](docs/LAUNCH.md) for the full launch/release picture.

FFmpeg is bundled with NovaCut Studio, so no additional media codecs or dependencies are needed.

---

## Getting Started

![NovaCut Studio start screen](docs/welcome.png)

Create your first promo in six steps:

1. **Pick a format** on the start screen — Shorts/Reels for vertical, YouTube for 16:9 — or press the format chip later to change it (titles and captions re-scale automatically). In a hurry? The start screen's **"1 · What are you making?"** section is a gallery of five curated starters (podcast intro, Reels promo, tutorial intro, Shorts montage, product showcase) — one click builds a real project from generated content only (cards, captions, markers — no media files needed), and the older **Load sample project** button builds the single generated-content demo (two title cards + a caption cue) you can tweak and export right away. Reloading a starter or the sample over unsaved work asks in-app first — discard & load or cancel (no blocking system dialog). The full first-30-minutes guide lives in [docs/GETTING-STARTED.md](docs/GETTING-STARTED.md).
2. **Import** your media — drag files onto the window or press `Ctrl+I`.
3. **Drag clips to the timeline** — place them on video and music tracks. Choose a **fit** mode per clip (whole frame / fill / blur fill) so landscape footage sits nicely in a vertical frame.
4. **Make it move** — add transitions by overlapping clips, or press `Ctrl+M` for a **beat-synced montage**, and `Ctrl+T` for a **title card**.
5. **Dress it up** — captions (style + animation), a brand watermark, markers and safe-zone guides.
6. **Export** — `Ctrl+E`, tick extra sizes if you post in several places, and render.

> 🌸 **First launch?** A guided tour walks you through import → timeline → creator tools → multicam → covers → review → media management → archive → language switcher → export (the delivery-spec and review-walkthrough details ride inside the export/review step copy), the start screen's gallery builds a real project from one of five curated starters you can export immediately, and a dismissible **first-run checklist** strip above the timeline tracks the goal spine (import → trim/split → caption → export) with a progress pill and a next-step hint. Skip the tour anytime — and restart it whenever you like from **Shortcuts & tips** (`F1`).

---

## Keyboard Shortcuts

The core-loop keys below are **remappable** (S35): open **Shortcuts & tips (`F1`) → ⌨ Keyboard shortcuts**, click a combo, press the new one. Conflicts are refused with a warning, feature shortcuts (`Ctrl+Shift+…`) stay fixed, changes persist on this PC, and **↺ Reset to defaults** restores everything.

| Shortcut | Action |
|---|---|
| `Space` | Play / Pause |
| `J` / `K` / `L` | Rewind 1s / pause / play |
| `Ctrl+I` | Import media |
| `Ctrl+S` | Save project |
| `Ctrl+Shift+S` | Save project as |
| `Ctrl+O` | Open project |
| `Ctrl+N` | New project |
| `Ctrl+E` | Export video |
| `Ctrl+Shift+E` | Save the current frame (thumbnail / cover) |
| `Ctrl+K` | Split at playhead |
| `Ctrl+Shift+K` | Keyframe at playhead (all four motion properties) |
| `Ctrl+M` | Auto montage |
| `Ctrl+Shift+X` | Auto Cut (remove silences) |
| `Ctrl+Shift+D` | Scene cuts (markers / jump-cuts / B-roll) |
| `Ctrl+Shift+H` | ⚡ Shorts Factory (score highlights, create short tracks) |
| `Ctrl+T` | Title card |
| `Ctrl+Shift+T` | Transcript editor (word-level delete, filler cleanup, bulk timing, search, voice replace, destructive in-place replace) |
| `Ctrl+Shift+B` | Templates (intro / outro / hook / lower third / sponsor block) |
| `M` | Add a marker at the playhead |
| `Ctrl+Shift+G` | Toggle safe-zone guides |
| `Ctrl+/` or `F1` | Shortcut cheat-sheet |
| `Ctrl+Z` | Undo |
| `Ctrl+Y` | Redo |
| `Del` | Delete selection |
| `V` | Select tool |
| `R` | Razor (split) tool |
| `F` | Cycle the selected clip's fit mode |
| `Ctrl+A` | Select every clip |
| `←` / `→` | Step one frame (`Shift` = 10 frames) |
| `Home` / `End` | Jump to start / end |
| `Ctrl` / `Alt` + Wheel | Zoom timeline at cursor |
| `Ctrl+0` | Zoom timeline to fit |
| `Ctrl+Shift+W` | Start screen |
| `Tab` | Move focus through every control (toolbar, media bin, dialogs) |
| `Enter` / `Space` | On a focused media bin item: add at playhead / select |
| `Esc` | Close any dialog, menu or the start screen |

---

## Accessibility

NovaCut Studio is built for keyboard-first editing, with an accessibility pass (S8), a round-2 pass (S19-B) and a pre-release round-3 polish pass (S43) over every phase-5 surface (find-moment, beat-sync, pacing, audio chain, cover plans, transcript round 2), plus a round-4 audit (S59) over every phase-7 surface (queue v2, macro recorder, batch-from-data, project template library, unattended batch render, automation chains), a round-5 pre-gate audit (S67) over every phase-8 deep-audio surface (loudness target picker, ducking editor, repair presets, mastering chain, audio meter, guided cleanup) and a round-6 pre-gate audit (S75) over every phase-9 color-cluster surface (color scopes, LUT browser, shot match, advanced grading, grading looks, group grading):

- **Keyboard-only editing** — every toolbar button is a native `<button>` (Enter/Space activate), the core loop has shortcuts (import `Ctrl+I`, split `Ctrl+K`, trim via the Inspector's Start/Duration fields, props in the Inspector, export `Ctrl+E`), the media bin is Tab-discoverable (**Enter** adds at the playhead, **Space** selects), rating stars and tag/keyword chips are real buttons, and every dialog manages focus: focus moves in on open, `Tab` is trapped while open, `Esc` closes and focus returns where it came from. Context-menu items are keyboard-operable when open (↑/↓ + Home/End + Enter/Space, `Esc` closes). The S75 round-6 audit made the phase-9 browser lists (🎨 LUT browser, 🎭 Grading looks) keyboard-operable the same way: their rows are Tab-discoverable, **Enter/Space** select exactly like a click, and focus survives the list re-render (the media-bin precedent).
- **Screen readers** — toasts announce through a polite `aria-live` region without stealing focus; async status lines (Auto Cut / Scene cuts / Shorts scoring / Disk scan / Versions / multicam sync) announce as they update; lists (media bin, smart albums, disk report, project versions, review pins) carry list semantics; icon-only buttons carry translated `aria-label`s; sliders and inputs are label-wired (`for=`/`aria-labelledby`); the UI language drives `<html lang>`.
- **High-contrast theme** — the UI rides a semantic token set (`--nc-bg/--nc-surface/--nc-text/--nc-accent/--nc-border/…`); when the OS asks for more contrast (`prefers-contrast: more`) the app switches to a high-contrast palette: body text **17.8:1** on the page background (WCAG AAA), secondary text ≥ 9:1, solid (gradient-free) accent buttons, a solid near-black focus ring, and the decorative sparkle pattern removed.
- **Reduced motion** — `prefers-reduced-motion: reduce` collapses every animation and transition (verified across the S13–S18 surfaces, which reuse the shared keyframes, re-audited for the phase-5 surfaces in S43, and for the phase-7 surfaces in S59 — the recording pulse is the one new phase-7 keyframe and it carries its own gate; the phase-8 audio surfaces add no keyframes or transitions at all — the meter bars and cleanup rows repaint discretely on ingest) and skips the DOM confetti entirely. The one phase-5 keyframe (the media-bin jump flash) keeps a static fallback ring with animation off.
- **Contrast** — every text-adjacent color introduced in phase 5 (snap/snapped badges, pacing verdict + suggestion badges, transcript search-hit highlight) is measured against its real background and holds WCAG AA (≥ 4.5:1); the S43 pass darkened the badge inks that fell short. The S59 round-4 audit re-measured every phase-7 chip/badge/overlay ink the same way (queue dependency chips + priority selects, macro recording states, batch preview chips, batch-render plan status chips, chain step badges + op chips): the brand pink and mint inks that fell under AA as TEXT were re-pointed at hue-locked AA-clearing tokens (`--nc-accent-ink`, `--nc-status-ok`, a darkened `--nc-danger`), and the recording gradients were darkened for their white ink — all ratios recomputed from the shipped CSS in `tests/ui-wiring.test.mjs`, so a future color edit cannot silently regress them. The S67 round-5 audit re-measured every phase-8 surface the same way: the loudness picker's active chip moved off the flat brand pink (white ink measured 2.91:1) onto `--nc-accent-ink` (5.66:1, hue locked), the meter bar fill stepped one lightness deeper (`--nc-accent-deep`, 3.67:1 — WCAG 1.4.11 non-text), and the repair card's off-state opacity dim was dropped for the S59 stance (the operable param labels ride the muted tier instead) — the phase-8 CSS rides the semantic tokens only, so `prefers-contrast: more` re-points every phase-8 color too. Canvas-painted aids (beat ticks, suggestion diamonds, hold shading) ride behind DOM equivalents — the toolbar controls, the pacing suggestion list and the badge chips — so nothing actionable is paint-only. The S75 round-6 audit re-measured the phase-9 color surfaces the same way: the scopes canvas draws were recomputed against the white canvas surface and lifted to WCAG 1.4.11's 3:1 — the histogram channel curves gained a same-hue stroke (the soft .40 fills stay as the decorative wash: at .40 alpha even a pure-black fill caps at 2.85:1), the histogram baseline + vectorscope graticule inks stepped .35/.30 → .65 (3.79:1), the vectorscope scatter rides a hue-locked darkened purple (.55 = 3.19:1); the LUT/looks selection borders stepped one lightness deeper onto `--nc-accent-deep` (3.67:1, the S67 precedent); the waveform quarter gridlines stay the documented decorative scale furniture (the band + mean line carry the measurement); and the phase-9 focus rules moved `:focus` → `:focus-visible` so the generic keyboard ring survives on the match pickers + curves point inputs.
- **Theme stance** — NovaCut ships one deliberate light “Sugar Studio” theme; there is **no automatic dark inversion** (a dark pastel re-tune is its own sprint, not a half-shipped toggle) and `color-scheme: light` keeps form controls pinned to the light theme on dark-mode systems.
- **Languages** — the six shipped locales (EN, 中文（臺）, 中文（港）, ES, PT-BR, HI) with a toolbar locale menu; the default follows the system language (English fallback); every extracted surface, accessible name included, re-renders in the active language. All six catalogs sit at **100% coverage** (the `coverageReport` audit is pinned in `tests/i18n.test.mjs`), and the zh-TW phase-5, phase-7, phase-8 and phase-9 strings carry a naturalness pass (product Chinese, house quote style, no internal sprint tokens in user-facing copy — the S67 pass de-machine-translated the phase-8 audio copy: 「訣竅」 not 「手藝」, 測量命令 not 測量命令「契約」, 母帶已應用 not 已母帶; the S75 pass did the same for the phase-9 color copy: 度量基準 not 度量貨幣, 有界降採樣 not 有界縮小採樣, 不表達意圖 not 不攜帶意圖, and the help rows normalized to the house fragment style).

---

## How Transitions Work

1. Place two clips on the **same track**.
2. Drag them so they **overlap by at least 0.1 seconds** — a transition appears automatically in the overlap region.
3. Click the **yellow diamond** on the transition to change its **type** (dissolve, wipe, zoom, etc.) or adjust its **duration**.
4. To remove a transition, **right-click** it and choose delete — the right-click menu also offers quick type changes and access to its properties (see below).

---

## Right-Click Menus

Context menus in NovaCut Studio put the most common editing actions one click away. What appears depends on what you right-click. Menus are also keyboard-operable once open (↑/↓ to move, Home/End to jump, Enter/Space to run, `Esc` to close), and most actions have a shortcut or panel equivalent listed in **Shortcuts & tips** (`F1`):

### Clips
- **Split at Playhead** — cut the clip at the current playhead position
- **Merge with Next** — join this clip with the adjacent clip to its right
- **Auto Cut silences…** — open the Auto Cut dialog (detect + trim dead air)
- **Scene cuts…** — open the Scene cuts dialog (scene markers, jump-cuts at scene changes, B-roll suggestions)
- **Duplicate** — create a copy of the clip
- **Speed presets** — ×0.5, ×1, ×2, or ×4
- **Add Fade In / Fade Out (1s)** — apply a one-second audio or video fade
- **Add Title Overlay** — attach a styled text overlay to the clip
- **Mute** — toggle the clip's audio
- **Select All on Track** — select every clip on this track
- **Go to Clip Start / End** — jump the playhead to the clip's boundaries
- **Delete** — remove the clip from the timeline

### Multi-Selection
- **Delete N clips** — remove all selected clips at once
- **Clear selection** — deselect everything

### Transitions
- **Delete Transition** — remove the transition
- **Quick type picker** — switch between Cross Dissolve, Fade to Black, Wipe Left, Wipe Right, Slide Left, Slide Right, Circle Open, and Dissolve
- **Open in Properties** — fine-tune the transition in the properties panel

### Empty Lane (track background)
- **Select All** / **Clear Selection**
- **Add Video Track** / **Add Audio Track**
- **Zoom to Fit**
- **Go to Start / End**

### Ruler (time scale above the tracks)
- **Go to Start / End**
- **Zoom to Fit**

### Track Header
- **Rename Track**
- **Mute / Lock / Show** toggles
- **Clear Track** — remove all clips on the track
- **Delete Track**

### Media Library Items
- **Add to Timeline at Playhead**
- **Add to End of Track**
- **🏷 Add tag… / ★ Rate… / 🔑 Add keyword…** — organize a single media
- **Use as Brand Watermark**
- **Remove from Library**

Media items also support **click / Ctrl+click multi-selection** — the bulk bar then offers **🏷 Tag… / ★ Rate… / 🔑 Keyword… / All / Clear** for the whole selection.

---

## Export Guide

1. Press `Ctrl+E` or choose **Export**.
2. Choose the **output file location** and name.
3. Choose the **format** from the Format dropdown: **MP4, MOV, WebM** (video), or **MP3 / WAV** (audio only — the video encoder is skipped entirely, so audio-only exports are fast).
4. Choose an **encoder** (MP4/MOV only — the row hides for WebM and audio-only): *Auto* picks the best hardware H.264 encoder your machine exposes (x264 fallback). The picker lists every probed GPU encoder — NVIDIA NVENC, Intel QSV, AMD AMF (H.264, plus **HEVC/AV1** on supported generations, opt-in only) — and the CPU families **x264** and **x265**, each with its own validated preset ladder. Non-default picks show an honest speed note; encoder choice never fails an export (anything unavailable falls back to x264 with a warning).
5. Pick a **resolution**: the creator sizes (YouTube 1080p, Shorts/Reels 9:16, IG Feed 1:1, IG Portrait 4:5, HD 720p), 4K, or a custom width × height (not applicable to audio-only formats).
6. Tick **“Also export the other checked sizes”** and select extra sizes to render the same edit for several platforms in one go — aspect changes use **blur fill** automatically.
7. Select a **frame rate**: 24, 25, 30, or 60 fps, or **match source** to your footage.
8. Select a **quality preset** (Low / Medium / High / Custom).
9. Optionally enable **loudness normalisation (−14 LUFS)** and **auto-ducking**, and force a **fit** mode for this render. Noise removal and voice presets are project-wide settings under **Studio → 🎚 Sound** and apply to every export.
10. Click **Start export** — the dialog closes and rendering continues in the **background export queue** (bottom-right panel): each job shows its own progress, you can cancel a single job or the whole queue, and finished files get a **Show in folder** button. **Editing continues while renders run** — you can even queue more exports from the same dialog. When the queue drains, a confetti *Done* moment lists every finished file.

> **Note:** Render time depends on project length, resolution, and your computer's performance. A 1080p project typically renders faster than a 4K project. For fastest results, use **High** or **Medium** quality and export at the resolution your audience needs.

---

## Troubleshooting

| Problem | Solution |
|---|---|
| A file won't import or play | The codec may be unsupported. We recommend **H.264-encoded MP4** sources for best compatibility. Odd frame rates (VFR screen captures, 27.5 fps phone exports) are imported with the rate snapped to a nominal fps for stable timeline math, and 10-bit media is flagged at import (S35) — the toast says exactly what was normalized. |
| Clips show as missing after moving files | Move your media *before* starting a project. If files were moved, open the **📦 Disk report** (Media panel) — missing files are listed there with a **🔗 Relink** button (the **batch relink wizard** fixes every missing file in ONE dialog) — or simply **re-import** them. |
| A 1h+ project feels slow | Run **🩺 Project health** (📦 Disk report → 🩺 Project health): it separates media footprint, proxy coverage, transcript scale, timeline load and save size, and points at the surface that fixes each. Big projects (24+ clips or 4K media) get **auto-proxies** on open/import (S35) — scrubbing is smooth from the first second. |
| Export jobs vanished after a restart | They did not: pending jobs are listed in the export queue dock as **Interrupted** (S35). Click **Requeue** on each job you still want — nothing resumes automatically. |
| Export fails | Check that your **destination disk has enough free space** and that you have write permission to the folder. |
| No audio during playback | Make sure the **monitor volume** is not muted and the track's **mute** button is off. Export levels come from clip volume and the project mix, not the monitor slider. |
| Vertical video looks tiny in the middle | Set the clip's **Fit** to **Blur fill** (or press `F`) to fill the frame with a soft blurred background. |
| Preview is silent on a remote desktop | Some virtual machines have no audio output device; NovaCut keeps previewing silently instead of showing a black frame. |

---

## Automation CLI

NovaCut Studio includes a headless **automation CLI** so AI agents and scripts can operate the full editor without the GUI — import media, build timelines, add transitions and subtitles, set the project format, analyse beats, plan beat-synced montages, add markers/brand/mix settings, render preview frames, synthesise text-to-speech narration, and export (including multi-size batches) — using the exact same project and export engine as the GUI, so CLI output is identical to what the GUI produces. Subtitles, transitions, caption styling (via the `recipe` surface), format presets, markers, brand/mix, beats and montages are supported headlessly; only microphone recording is GUI-only (it needs a microphone) — text-to-speech narration works headlessly via `tts`.

```text
# From source
node cli/cli.mjs <command> [options]

# Installed app
& "C:\Program Files\NovaCut Studio\NovaCut Studio.exe" --cli <command> [options]
```

> The single-file **portable** build does not forward command-line arguments or stdout — use the installed build (or `node cli/cli.mjs` from source) for scripted automation.

Most useful commands:

- `status --project P` — project summary: tracks, clips, media, subtitles, markers, brand, mix, beats, duration
- `add --project P --media <nameOrId> --at <sec>` — place a clip on the timeline
- `preset --project P --name shorts` — set the project format (or `--width/--height/--fps`, or `--list`)
- `transition --project P --clip <id> --type <fade|wipeleft|...> [--duration]` — add a transition
- `beats --project P --media music.mp3` — detect tempo + beat grid and cache it in the project
- `scenes --project P --media take.mp4 [--threshold 0.35]` — detect scene/shot changes (source-second timestamps) so agents can plan cut points or B-roll placement
- `silence --project P --media take.mp4` — list detected silences (source seconds)
- `autocut --project P [--dry-run]` — ripple-trim every detected silence out of the timeline (the GUI's ✂ Auto Cut, headless)
- `shorts --project P [--count 3] [--target-sec 50] [--min-sec 15] [--max-sec 90] [--scenes true] [--silences true] [--out plan.json]` — score the timeline for highlight moments and plan non-overlapping shorts (read-only; `--scenes/--silences` re-run ffmpeg detection per clip media, default false stays ffmpeg-free; the GUI's ⚡ Shorts Factory, headless)
- `montage --project P --shot 1.5 --beat --music music.mp3` — build a beat-synced promo montage track
- `marker --project P --add 3.5 --label hook` — add / rename / remove / clear timeline markers
- `brand --project P --media logo.png --corner br --scale 0.14` — pin a watermark logo
- `mix --project P --ducking true --loudnorm true --music 0.4` — finishing audio settings (also `--noise-remove true|false`, `--voice-preset podcast|punchy|asmr|none`)
- `sfx --list` / `sfx --generate --id whoosh --out whoosh.wav` — browse or render the built-in sound effects headlessly (no project needed)
- `tts --text "..." --out narration.wav [--voice "Name"] [--rate -10..10] [--pitch -10..10]` — synthesise narration with Windows SAPI (no project needed; Windows only; the GUI's 🗣 Narrate, headless — pitch rides a local FFmpeg pass and keeps the duration; data `{out, voice, usedVoice, fellBack, rate, pitch, warnings}`)
- `transcript-import --project P --file words.json` — snap caption words onto a whisper-style word-timing file (greedy in-order match, times are timeline seconds; data `{imported, cues, warnings}`)
- `chapters --project P [--format md|txt] [--out F] [--handle H] [--tags "a,b"]` — turn the project markers into upload chapters (sorted `mm:ss` / `hh:mm:ss` timecodes; junk markers skipped) and build the description skeleton (title, chapters block, handle/link placeholders, sponsor-disclaimer slot when a 🤝 marker exists); read-only; data `{chapters, description, warnings, format, out?}` — `--out` writes the file, otherwise data-only (Sprint 34)
- `audio-for-asr --project P --media <nameOrId|all> --out W.wav` — export the speech audio as a **48 kHz mono wav** for an external local ASR (whisper etc.; no model is bundled); `--media all` = every media on voice-role tracks, several media render one wav each (`-N` suffix); data `{out, media, sampleRate, channels, warnings}`; exit 2 usage / exit 3 ffmpeg (Sprint 34)
- `export --project P --out O [--format mp4|...] [--quality high|medium|low] [--targets "youtube,shorts"] [--encoder nvenc|qsv|hevc_nvenc|av1_nvenc|libx264|libx265|auto ...] [--encoder-preset <per-family>] [--benchmark]` — render the final video (one file per target); `--benchmark` times the primary render and reports `data.benchmark { encoder, elapsedMs, fps, sizeBytes, speedupVsSoftware }`; an encoder that is not compiled in or fails at runtime falls back to x264 with a warning — an export never fails because of encoder choice
- `frame --project P --at <sec> --out PNG` — render one preview frame headlessly for visual inspection
- `recipe --list` / `recipe --check pack.ncrecipe` / `recipe --run pack.ncrecipe --project P [--dry-run] [--no-save]` — declarative automation packs (`.ncrecipe` JSON): built-in starter packs, strict schema validation (exit 2 + every error listed), fail-fast replay through the same mutator commands; `--dry-run` previews against a throwaway copy so the project file is never written

**Output contract:** exactly one JSON object on stdout (`{ok:true, command, data}` or `{ok:false, command, error, warnings:[...]}`); progress on stderr as JSON lines. Exit codes: `0` ok, `2` usage/validation error, `3` external tool failure. Projects use the native `.ncproj` format and modifying commands auto-save unless `--no-save`. The CLI runs locally with your permissions and never opens network ports.

**Agent channel (MCP):** from the repo checkout, `node tools/mcp-server.mjs` starts a **dependency-free stdio MCP server** (newline-delimited JSON-RPC 2.0, 24 typed tools with JSON input schemas — the count `tools/list` returns, the S93-B catalogue card mirrors it) that wraps the same CLI contract — Claude, ChatGPT-plugin-style agents and Codex-style runners can operate NovaCut directly, no GUI involved. Integration guide: [docs/AGENT-MCP.md](docs/AGENT-MCP.md).

Full documentation, the complete command reference, and a recommended agent feedback loop: [docs/CLI.md](docs/CLI.md). The map of every document (user guide / CLI / MCP / launch / store / stance / perf / audits): [docs/README-INDEX.md](docs/README-INDEX.md).

---

## Quality, testing & security

NovaCut Studio treats project files as **untrusted input**. `.ncproj` data is schema-validated and normalized on load:
non-finite or non-positive timing is repaired or dropped with a warning, clips that reference missing media are removed
with a warning, remote/relative media paths are rejected, and `__proto__`/`constructor` keys are refused.

The app also runs a hardened shell:

- the local media server requires a **per-launch token** (`/__media/<path>?t=<token>`) and rejects foreign `Host` headers;
- the renderer cannot navigate away from the app origin, and new windows are denied;
- every IPC call is rejected unless it comes from the app origin, and media thumbnails are confined to the user-data folder;
- user text is written to temporary files and passed to FFmpeg with `textfile=` (no filter-string escaping pitfalls), and
  project-controlled values (colors, sizes, transition types) are validated before they reach the filter graph;
- crash reporting is **opt-in and local-only** — default OFF, no telemetry, no network: when enabled, unexpected main-process failures land as plain-text logs (timestamp, version, locale, failure kind, stack trace — never file contents or media) in your app-data folder and stay there. The app itself never phones home; the optional auto-update channel is the only network surface that can ever be enabled and it points at a feed you configure yourself ([docs/LAUNCH.md](docs/LAUNCH.md)).

Run the automated suites (Node 24, no extra dependencies):

```powershell
npm test                        # store, validation, export-graph, CLI-contract, creator and UI-wiring suites
npm run check                   # syntax-check main/preload plus every ESM module
node tests/check-syntax.mjs     # parse-check every ESM module (DOM modules included)
node tools/export-smoke.mjs     # render 10 real exports (fit modes, titles, captions, ducking, brand, still-blur)
node tools/perf-probe.mjs       # launch performance budgets (startup + 1000+ clip timeline LOD) -> docs/PERF.md
```

The UI itself can be exercised without a human: start the app with a debug port and drive it over CDP
(`?dev=1` exposes `window.__novacut`).

```powershell
$env:NC_DEBUG_PORT='9333'; npx electron .
node tools/ui-flow.mjs 9333     # montage, title card, project round-trip and a real export
node tools/ui-shot.mjs 9333     # writes screenshots of every screen to tools/shots-ui/
```

**Sprint 51 friction audit (post-2.3 re-measure).** The S35-style audit-table
method was re-run after phase 5: every item measured on the live app (CDP) or
hermetically, real gaps fixed, the rest deferred with reasons. Headlines —
cold start 614-635 ms to first timeline paint (budget 2500 ms); renderer heap
+5.4 MB on a synthetic 5000-clip project (no retention gap; the media-bin
grouping adds ~0.1 MB); the status-chip inks tokenized + darkened to WCAG AA
(`--nc-status-ok/warn/fail`, 4.75-4.77:1 on their grounds, hue-locked, with
recomputing contrast pins); autosave, relink-from-recent and the export-queue
restart all re-verified live — and one pre-existing queue gap fixed (an
unacked *Interrupted* list now survives a clean app close instead of being
overwritten with the empty live queue). One deferred finding was resolved
immediately after: on word-timed (S42) transcript-heavy 1h projects the undo
snapshots grew ~5x post-phase-5, so the 96 MB history byte cap bound at ~20 of
the promised 60 steps — the cap was raised to **288 MB** (S51 follow-up, lead
decision), restoring the full 60-step depth on the post-phase-5 reference
fixture (60 × 4.75 MB = 285 MB ≤ 288 MB); the cap-agnostic mechanism + the
restored promise are pinned in `tests/store.test.mjs`, and delta snapshots
remain the longer-term fix if heavy projects grow past this.

**Sprint 67 friction audit (phase-8 re-measure).** The S35/S51-style
audit-table method was re-run before the release gate over every phase-8
deep-audio surface (loudness target picker, ducking editor, repair presets,
mastering chain, audio meter, guided cleanup) and every item was measured
hermetically (the static contract suites + the shipped CSS): real gaps fixed,
the rest deferred with reasons. Headlines — the six new engine modules
(loudness / ducking / audiorepair / mastering / metering / audiocleanup,
~131 KB of pure ESM) load in ~5 ms with zero import-time side effects (no
listeners, no timers, no IPC — the startup and memory picture is unchanged;
the GUI surfaces are session-local cards over frozen registries); the
i18n catalogs hold at **100% zh-CN coverage** (2583/2583 keys) with the
phase-8 copy through a naturalness pass; three WCAG contrast gaps were found
and fixed (the loudness active chip 2.91 → 5.66:1, the meter bar fill to
3.67:1 non-text, the repair off-row opacity dim dropped for the S59 stance)
and the a11y round-5 pass verified keyboard/label/announce/Esc coverage
across all six surfaces (the phase-8 CSS adds no motion of any kind).
Deferred with reasons: a copy button on the export dialog's loudness measure
contract (the 📊 meter card already ships the copyable-contract idiom and
the export line is selectable text — a post-gate UX addition); a
`#met-source` live region (the meter readout already announces the reading;
the source line is context, not a state change); an audible ducking filter
preview (the card teaches through the resolved trigger line + the exact
sidechaincompress string — real playback needs the measure IPC seam first).

## License

NovaCut Studio is released under the [MIT License](LICENSE).

The full license text is reproduced below for convenience.

Copyright © NovaCut. Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
