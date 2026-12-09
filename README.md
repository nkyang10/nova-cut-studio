# NovaCut Studio

**Make something worth sharing.** 🌸

[![ci](https://github.com/nkyang10/nova-cut-studio/actions/workflows/ci.yml/badge.svg)](https://github.com/nkyang10/nova-cut-studio/actions/workflows/ci.yml)
[![node](https://img.shields.io/badge/node-24-3c873a)](https://nodejs.org)
[![electron](https://img.shields.io/badge/electron-45-47848f)](https://www.electronjs.org)
[![ffmpeg](https://img.shields.io/badge/ffmpeg-6.1-007808)](https://ffmpeg.org)
[![platform](https://img.shields.io/badge/platform-Windows%2010%2F11-0078d4)](https://www.microsoft.com/windows)
[![license](https://img.shields.io/badge/license-MIT-blue)](LICENSE)

![NovaCut Studio editor](docs/screenshot.png)

NovaCut Studio is a bright, friendly desktop video editor for **creators** — YouTubers, Reels/TikTok/Shorts makers and anyone promoting a small brand. It keeps the precision of a real editing suite (multi-track timeline, 16 transitions, frame-accurate trimming, subtitles, voiceover) and adds the things promo videos actually need: **format presets and one-click reframing, beat-synced auto montages, one-click silence-removing Auto Cut, cute title cards, styled captions, a brand watermark, safe-zone guides, tag/rating/smart-album organization for large media libraries, disk-space and project-version reports, auto-ducking + loudness normalisation, batch export in every aspect ratio and a background export queue that keeps rendering while you keep editing** — all powered by a bundled FFmpeg engine, **entirely on your machine, with no subscriptions and no uploads.**

It also ships a **headless automation CLI** that drives the exact same project and export engine, so scripts and AI agents can build timelines, analyse beats, plan montages, render preview frames and export finished videos without opening a window. Declarative **automation recipes** (`.ncrecipe`) replay whole workflows step-by-step, and a dependency-free **MCP server** lets Claude/ChatGPT-style agents drive the editor directly ([docs/AGENT-MCP.md](docs/AGENT-MCP.md)). The UI ships in **English and 简体中文** with a toolbar locale switcher.

---

## Features

### Creator toolkit
- **Format presets** for **YouTube (16:9)**, **Shorts & Reels (9:16)**, **IG Feed (1:1)**, **IG Portrait (4:5)** and **Quick HD**, plus custom width/height/fps. Switching format **re-scales your titles, captions and watermark margins** so nothing jumps off-screen.
- **One-click reframing** — every clip has a *fit* mode: **whole frame** (letterbox), **fill** (cover-crop), **blur fill** (soft blurred background, the classic vertical-video look) or **stretch**. Change it per clip or for the whole selection.
- **Beat-synced auto montage** — analyse your music (BPM + beat grid), pick the clips you want and NovaCut builds a cut-on-the-beat promo montage with transitions in one click (`Ctrl+M`).
- **Auto Cut (silence removal)** — the talking-head time-saver: NovaCut detects silences and dead air in your video clips (`Ctrl+Shift+X`), previews them as dark stripes on the timeline, and trims them out with a ripple. The dialog is a **review flow**: every planned cut is a list row you can jump to and **keep or skip** (the applied plan re-derives instantly from what you keep — no more manual undoing of every auto-cut), 🛡 **Protect this pause** marks the pause around the playhead as untouchable (painted as teal stripes; Auto Cut never cuts through it), and **sensitivity presets** (Talking head / Vlog / Podcast) seed the tunable threshold and min-silence length. Everything runs locally.
- **Scene cuts** (`Ctrl+Shift+D`) — shot-change intelligence: detect scene changes in your video clips (tunable threshold), see them as purple ticks on the clips and ruler, drop **📍 markers at every scene**, **✂ jump-cut** at scene changes, and get **B-roll candidates** for every long shot with a one-click drop onto a B-roll track. Everything runs locally.
- **🎥 Multicam & Sync** — group 2+ video clips as the **camera angles** of one take: the dialog lists every group with per-angle offsets, and **Sync angles** decodes each angle's audio locally and **waveform-correlates it against angle A** (per-angle offset + confidence badge — low-confidence angles are flagged, never blocked). Plan a **live-cut switch rotation** (fixed interval, optionally **snapped to scene boundaries**), preview it as **group-colored ticks on the ruler**, and **Apply cut plan** rebuilds the angles into a back-to-back multicam program in a single undo step. **Podcast mode**: **⚡ Auto-switch plan** decodes every angle locally and proposes an editable switch plan from **audio energy** — loudest-mic-wins with hysteresis so close calls never flutter — painted as the same ruler ticks, and nothing is cut until you apply it; **🎯 Correct drift** re-runs the correlation against angle A and refines the stored offsets into a reviewable **old → new + confidence** table before writing them in a single undo step. A 60-min 2-cam episode goes from angle-by-angle grind to **review-only**. Grouped clips wear an **A/B/C angle badge** and a **group-colored edge** on the timeline.
- **🖼 Cover Studio** — platform-sized thumbnails without leaving the editor: **YouTube 16:9, Shorts/Reels 9:16, IG Square 1:1 and IG Portrait 4:5** sizes, **five cover templates** (bold banner, face circle, arrow callout, split compare, big number) with live mini previews, brand-palette swatches, a **toggleable safe-zone guide** and a full-size live canvas. **📸 Use current frame** grabs the preview frame at the playhead and drops it into the face circle (or as the full-frame backdrop), and **🧪 Generate A/B set** builds a deterministic **Cover A/B/C** variant set (rotating palettes, mirrored odd variants — YouTube *Test & Compare* style) that exports as full-size PNGs in one click. The **Cover plans** registry (left column) saves the current cover fields under a name for one-click reload — a live count chip shows usage against the 64-plan cap, and when the registry is full the save action explains itself: saving over an existing name replaces it, removing a plan frees a slot.
- **Thumbnail context previews** — inside Cover Studio, the **Context preview** row paints your current cover live into real platform mockups — **YouTube feed row, sidebar tile, search-results row, IG profile grid and Reels grid** — each with its own crop rule (full / centred square / centred 9:16), grey text placeholders, dimmed grid neighbours around the highlighted cell and a **mockup scale slider** (0.25×–8×). **⬇ Export context pack** renders every A/B variant into the selected context — or all five at once — at full resolution and saves slug-safe `…-cover-{variant}-{context}` PNGs to the cards folder (no set generated yet? the live cover rides as a single variant).
- **💬 Review & Feedback** — the creator-collab loop without servers: reviewers leave **time-stamped comments** (author + label + up to **500 characters** — the full text lives in the project, unlike the 💬 *marker* labels the headless CLI writes, which truncate at 120). The **💬 Review dialog** pins feedback at the playhead, lists every pin sorted by time with **jump-to-pin** and delete, and round-trips **novacut-review JSON** files — **import dedupes** (same time + author + text is skipped, so re-importing a review file never duplicates), and **annotations** (arrows, text blocks, rect zones, blur regions in fraction-of-frame coordinates) are **persisted with the comment**. Every pin exports as an **annotated frame** (the preview frame at the comment time with its annotation overlays drawn on — blur regions use a canvas filter with a pixelated-downscale fallback), and the whole set exports as a single **contact-sheet PNG** (one thumbnail per comment + author/label/time captions). Comment pins ride the timeline ruler as **💬 chips** (level-of-detail gated, click-to-seek); the headless twin is the CLI's `feedback-import`.
- **Motion keyframes** — animate any video clip's **position, scale and rotation**: the Inspector's *Motion* section shows the live value at the playhead, **◆** keys a property with one click (or removes its key), and the **Ken Burns / Drift / Spin-in** presets fill the whole clip in a single undo step. Keyframe diamonds ride the clip's top edge on the timeline — click one to seek to it — and **`Ctrl+Shift+K`** keys all four properties at the playhead at once.
- **Color Studio** — grade any video clip **or photo** in the Inspector's *Color* section: **exposure, contrast, saturation and temperature** sliders, a built-in **LUT pack** (Teal & Orange, Vintage Fade, B & W Classic, Warm Golden, Cool Movie), **✨ Auto color** that samples the frame at the playhead and applies corrective values in one click, a one-click **Reset**, and a **before/after compare** toggle. Grading is per clip, previews live and burns into the export — every change is one undo step.
- **⚡ Shorts Factory** (`Ctrl+Shift+H`) — one long project → a week of Shorts: NovaCut scores your timeline for postable highlight moments (marker labels, scene-change clusters, beat alignment, dead-air penalties), proposes the best non-overlapping shorts with titles and scores, and **materialises each one as its own video track** in a single undo step — speed, volume, fit and transform carried over from your original edit. Scene-cut and Auto-Cut data sharpen the scores when available; headless twins live in the CLI (`shorts`). **Repurposing Pipeline 2.0** builds on it: every row previews its 9:16 plan and offers a one-click **⚡ Make it a Short** with a **reframe choice** (blur-fill by default when your aspect differs from 9:16 — the whole frame stays visible over a blurred background; cover crops to fill — and a source-fit default when the aspects already match) plus a **caption-style picker** (punchy et al.) — the track and the caption patch land in ONE undo step. **📦 Export all shorts** turns the whole plan into background export-queue jobs (one per short, 1080×1920 high quality, reframe + captions applied per job via a project snapshot, your captions remapped into each short's window) — the timeline stays untouched and per-job progress rides the queue panel. **Shorts Factory v2** makes the scoring and the packaging transparent: every row grows a **🔍 Why this score** panel (the signed breakdown ledger — marker weight, scene density, beat alignment, silence/short-window penalties, total — as colored bars, reasons preserved), a **reframe bias chip row** (⬅ left / ⬌ center / ➡ right) with a live **crop-window preview** canvas showing where the 9:16 window sits on your frame, and a per-short **cover picker** (📷 frame at a chosen time / 🎨 generated card style / 📋 existing cover plan) plus an **on-screen title input** (defaults to the suggested title). Export-all bakes the title into the video through the snapshot's per-clip title path and drops a **`.cover.png` sidecar** (1080×1920 — frame grab cropped at the current bias, or the generated card) next to every exported short, so Shorts Factory stays one-stop instead of "export, then re-edit for the cover" (the video itself is never cover-burned — platforms take thumbnails as separate uploads; cover-plan references are stored but not yet resolved by the exporter, falling back to a frame cover with a warning).
- **Title card generator** — pastel gradient cards with confetti, stickers and your own text; saved as a PNG and dropped on the timeline at the playhead (`Ctrl+T`).
- **Templates & brand kit** (`Ctrl+Shift+B`) — one-click creator templates in six brand palettes: **branded intro**, **outro/subscribe card** with an @handle chip, **hook card** and a **styled lower third** that splits your footage and animates name + role over it. Live preview before you insert, and card templates drop at the playhead (or at the end, for outros). The list also carries the **🤝 Sponsor block** (Sprint 34): a one-click paid-promotion bundle — disclaimer card + brand-safe lower third with the sponsor @handle + a loudness/voice finishing patch (loudnorm −14 LUFS + the Podcast voice preset) applied to the project mix — plus a 🤝 timeline marker that feeds the upload-metadata exports below.
- **Styled captions** — seven one-click styles (classic, bubble, bold, punchy, highlight, candy, clean), pop/fade/slide-in animation, sticker background, uppercase, size and position; **✂ Split** chops long cues into chunks, **✂ Punchy** re-times them into short ≤5-word phrases, **⏱ word-level timing** auto-estimates per-word timings from local audio (or imports whisper-style JSON) for karaoke-style highlighting, and **⬇ Export** downloads the cue list as **.srt** or **.vtt** with `*keyword emphasis*` intact.
- **Brand watermark** — pin a logo to any corner with size, margin and opacity, burned into the export.
- **Safe-zone guides** (`Ctrl+Shift+G`) for platform UI overlays, drawn in the preview and never exported.
- **Auto-ducking** (music dips under your voiceover via a sidechain compressor) and optional **loudness normalisation to −14 LUFS** for social platforms.
- **Per-platform loudness targets (S61-B)** — the export dialog grows a **Loudness target** picker (Finishing touches): platform chips for **YouTube / Apple Music / Podcast / Spotify / TikTok / Broadcast (EBU R128)** — the research-N37 target registry (−14 LUFS social consensus, −16 Apple/podcast, −23 EBU R128) — plus a **custom LUFS + true-peak** pair, and the selected target **rides every export job** (`loudnormTarget` + the byte-parity-pinned `loudnessFilter` in the job settings). **💿 Master to target** composes the platform loudnorm for the final mix with the S61-A engine (`masterToTarget`: single-pass, or two-pass when a measurement is available) and arms it in **ONE undo step**, persisting the exact target on the project mix; **📏 Measure loudness** shows the exact ebur128 + astats measure contract and compares any measurement reading with the target — integrated LUFS + true-peak deltas, a per-policy verdict (attenuate-only vs normalize) and the S65-A metering engine's cross-check of the same text (the measurement feed is the `?dev=1` `ingestLoudnessMeasure` hook until a dedicated loudness-measure IPC lands — documented boundary).
- **Ducking editor & sidechain routing (S62-B)** — the Studio panel grows a **🎚 Ducking** editor on the research-N38 sidechain engine (S62-A): **threshold / ratio / attack / release** controls bound to the verified `sidechaincompress` ranges, a **sidechain-source picker** over your tracks (which track's audio ducks the music — the voice-role auto-resolution the shipped ducking uses included), an **enable toggle** and a **live FFmpeg filter preview** (the composed `sidechaincompress` string, copyable). The **defaults ARE the shipped ducking** — the byte-stability contract: an untouched editor changes nothing, and the export summary keeps the shipped auto-ducking literal until you edit. **💾 Apply to project** persists the model on the project mix in **ONE undo step** (arming the ducking gate together), and the state **rides every export job** (`duckingParams` + `duckingFilter` in the job settings — the READ-ONLY exporter keeps its byte-parity-pinned ducking stage; the carrier keys are the documented app-side seam a future exporter ducking-awareness reads).
- **Audio-repair presets (S63-B)** — the Studio panel grows a **🩹 Audio repair** card on the research-N39 fix-it engine (S63-A): four **toggleable repairs** — **De-Esser** (native `deesser`, intensity + max-reduction + detector blend), **Click / Pop Remover** (`adeclick` intensity/window/overlap/order/burst), **Hum Remover** (50/60 Hz high-Q notch + optional 2nd/3rd harmonics) and **Noise Floor Removal** (`afftdn` floor/reduction/tracking/profile) — each with **schema-bound param controls** built from the engine's verified FFmpeg ranges. A **live filter preview** shows the `composeRepairChains` string (canonical signal order: de-click → de-hum → denoise → de-ess — impulses before the denoiser, static notches before the dynamic de-esser) plus the **composed track-signal line** when the track also carries a chain. **💾 Apply repairs** composes with the track's audio chain (`composeWithAudioChain` — repairs slot **in front** of the chain stages) and persists the model on `track.audioRepair` in **ONE undo step**; the applied state **rides every export job** (`audioRepairs` + `audioRepairFilters` in the job settings — the READ-ONLY exporter keeps its chain splice untouched; the carrier keys are the documented app-side seam a future exporter repair-awareness reads).
- **Mastering chain presets (S64-B)** — the Studio panel grows a **🎚 Mastering chain** card on the research-N40 mastering engine (S64-A): the four **named presets** — **Podcast / Music / Voice / Broadcast Master** — each a frozen **EQ → compressor → lookahead-limiter** chain per the documented mastering workflow, with a **live filter preview** of the composed `masteringChainToFilters` string (byte-parity with the S40-B chain builder and the S61 loudnorm shape) and the **resolved target LUFS** readout. The loudness target **composes with the S61 export picker** (`applyMasteringTarget`: the preset's own target, or the dialog's platform target captured at apply time). **💾 Apply mastering** persists the master on `track.mastering` in **ONE undo step** (↺ clears it, also one step); the applied state **rides every export job** (`audioMastering` + `audioMasteringFilters` — the READ-ONLY exporter keeps its chain splice untouched; the mastered graph's `alimiter` stage is outside the S40-B stage vocabulary, so the carrier keys are the documented app-side seam a future exporter mastering-awareness reads).
- **Audio metering GUI (S65-B)** — the Studio panel grows a **📊 Audio meter** card — the measurement capstone of the audio surface — on the phase-8 deep-audio metering engine (S65-A): a **LUFS meter + a peak meter** (bars + numeric readouts over the documented −40…−5 LUFS / −60…0 dBFS scales) plus the **RMS readout**, all rendering the engine's `readMeter(kind, text)` contract for the three measure kinds — **ebur128** (`ebur128=peak=true`: integrated LUFS + true peak, no RMS), **astats** (sample peak + RMS level — never a fake LUFS, no K-weighting) and **volumedetect** (max_volume + the mean_volume RMS-like surrogate) — with **null → muted dash** handling (a missing reading is never a zero) and the per-kind unit notes. The card shows the exact `meterArgs` FFmpeg measure contract for the chosen kind (copyable — run it, feed the stderr back). The feed seam is the `?dev=1` `ingestMeterReading` hook: main.js has **no generic ffmpeg-analysis IPC** (the `media:silences` / `media:scenes` handlers are filter-specific), so a dedicated meter IPC — running `meterArgs` via `runProcess` and returning the raw stderr — would feed the same hook (documented boundary; the S61-B `ingestLoudnessMeasure` text is the same ebur128 stderr a future measure IPC runs).
- **Guided audio cleanup (S66-B)** — the Studio panel grows a **🧹 Clean audio** card — the guided **measure → suggest → apply** flow — on the phase-8 deep-audio cleanup engine (S66-A). **MEASURE** by pulling the 📊 meter session reading (the **astats** kind only — the documented derivation boundary: only astats carries a noise floor), pasting raw FFmpeg measure output (its `Noise floor dB` lines are the floor source; a parseAstats RMS-trough surrogate covers the rest), or feeding structured measurements through the `?dev=1` `ingestCleanupMeasure` hook. **SUGGEST** runs the engine's `suggestRepairs` / `buildCleanupPlan` — the documented thresholds fire the rules (noise floor above −50 dBFS → denoise, hum → de-hum, sibilance band above −35 dBFS → de-ess, clicks → de-click) and every suggested repair lists a **reason quoting the measured value** (the engine's verbatim text). The **override checklist** recomposes the plan from the ticked rules subset (`opts.rules`), with the composed cleanup filter previewed live. **💾 Apply cleanup** feeds the plan's presets through the **same repair apply** as the 🩹 card — the whole plan persists on `track.audioRepair` in **ONE undo step** and rides every export job through the existing `audioRepairs` / `audioRepairFilters` carrier keys (**no new keys**; the READ-ONLY exporter is untouched — the carrier keys are the documented app-side seam). Junk measurements degrade to an empty plan and never throw.
- **Title layout & positioning (S80-B)** — the Studio panel's text cluster grows a **📐 Title layout** card (directly under 🔤 Text templates) — the positioning GUI on the phase-10 text layout engine (S80-A): a **3×3 position grid** (horizontal left/center/right × vertical top/middle/bottom — `title.x/y` is the alignment reference point and the block clamps inside the safe zone minus margins, so the margins/safe zone win over the anchor), **margins** (top/right/bottom/left px, the engine's 48 default), a **safe-zone guide** (off / **action-safe 90%** / **title-safe 80%** — the classic SMPTE-style broadcast insets) painted as a **view-only overlay canvas** over the preview (a dedicated element — it never contaminates the frame grabs or the export; the live frame is the PROJECT's, not the engine's reference frame), plus **line height / letter spacing / word spacing / max chars per line** (0 = no wrap) with the greedy wrap preview. Every knob writes through the engine's **`normalizeTextLayout`** as the SINGLE path (merge-over-current → normalize → **ONE `setClipProp('title', …)`** = **ONE undo step** per gesture, the warnings channel surfaced as toast + inline warn row) on the new additive **`clip.title.layout`** carrier key (validate.js passes unknown top-level title keys through untouched — probed; the S77-B `title.kinetic` precedent; **absent until your first edit**, so old projects round-trip byte-stably; the store's format rescale touches only `title.x/y/size` and the layout is **frame-relative by construction**, so it survives any project format without rescaling). The card goes live **only for a clip with its title switched on** (the ✨/🔤 cards and the inspector switch titles on — this card never creates one implicitly), and the **live layout preview** canvas rides the project frame 1:1 through the engine's own `layoutToDrawtext` geometry (anchor crosshair, safe-zone rect, margin-shrunk content rect, wrapped lines, an honest "the anchor was moved" note) — UI-only; **exporter.js / preview.js stay UNTOUCHED** (`layoutToDrawtext` / `layoutToSubtitlePosition` are the documented seams for a later export-wiring sprint). The `?dev=1` hooks `getTextLayoutSession` / `tlySetLayoutNow` expose the session for automation parity.
- **Subtitle styling & burn-in (S79-B)** — the Captions tab grows a **🎨 Caption style & burn-in** card (directly under the legacy caption controls) — the styling GUI on the phase-10 subtitle engine (S79-A, empirically verified against the bundled FFmpeg 6.1.1 with zero libass warnings): the **legacy CAPTION_STYLES base presets stay** (the preset patch + id ride ONE undo step and the chips above stay in sync — `project.subtitleStyle.style` remains a legacy id, the legacy contract), while the **S79-A knobs** — font (rounded/ui) + **explicit font family name** (empty = the engine's per-script Arial/CJK routing), size, text/highlight/outline colours, **outline toggle + width (0 = auto) + colour**, **background box + colour + opacity**, bottom margin, **left/right margins (empty = the engine's 6%-of-width auto)**, the **3×3 `\an1..9` position grid**, bold/italic/uppercase, the subtitle animation and the **karaoke switch** — all write through the engine's **`normalizeSubtitleStyle`** as the SINGLE path (merge-over-current → normalize → legacy id re-attached → **ONE undo step** per action burst) with the warnings channel surfaced (toast + inline warn row — unnormalized state is never written). The **karaoke preview** rides the engine's word-timing model honestly: the cue under the playhead (else the first cue) runs `karaokeTiming`/`activeKaraokeWord` at a scrubbable sample time (the playhead wins inside the cue window), the inter-word gap mirrors the engine's CJK rule — and a cue with **no word-timings** says so instead of faking words. **Burn-in vs soft track** (mode + ASS/SRT format) persists on the new additive **`project.subtitleBurn = { mode, format }`** key (validate.js passes unknown top-level project keys through — probed; absent stays absent until the first write; the exporter stays UNTOUCHED — the key is the documented seam for a later export-wiring sprint), and the **soft-track refusal is surfaced, never silent**: the app's exports ride MP4, the engine REFUSES an ASS stream into mp4/mov/m4v, so the card shows the refusal + the engine's own message + the sensible alternatives (MKV container, or the one-click **"Use SRT instead"** fix — SRT rides mov_text into MP4). The **live styled preview** is UI-only HTML (size/colour/outline/box/margins/position/italic/uppercase all visibly apply at an illustrative scale — the exporter's rendering is the authority at export time). The `?dev=1` hooks `getCaptionStyleSession` / `csSetStyleNow` / `csSetBurnNow` / `csBurnConfigNow` expose the session for automation parity.
- **Text templates / lower thirds (S78-B)** — the Studio panel's text cluster grows a **🔤 Text templates** card (directly under ✨ Text animation) — the lower-thirds / text-template browser (research N47: table-stakes for a creator editor) — on the phase-10 text & layout engine (S78-A): browse the **eleven built-in text templates grouped by category** (**lower thirds / title cards / quote / social overlays** — Classic / Minimal / Bold Bar lower thirds, Centered / Neon Pop / Elegant title cards, Quote Card / Highlight Quote, Social Handle / Callout / Badge) plus your **saved custom templates**, **preview the patch** a template applies (position / size / colour / animation / background knobs, **frame-scaled to your project** from the 1920×1080 reference frame — WYSIWYG) and **💧 Apply to clip** in **ONE undo step**: the template's **patch semantics** ride the engine's whole contract — a knob the patch mentions **overrides** the clip's title, a knob it does not **keeps** it — the title **switches on** (templates never carry `text` — that is your content) and positions/sizes scale like the store's format rescale. The **kinetic-animation caveat** is wired per S77-B: a template's `animation` field carries the **four legacy ids only** (the engine drops a kinetic id with a warning; validate.js whitelists `title.animation` and would repair a kinetic value to fade anyway), so kinetic animations ride the additive **`title.kinetic`** carrier (the ✨ card's job) — applying a template that **mentions** animation **clears the carrier** (null = absent, the S77-B legacy-pick contract) so the template's own animation renders, while a template that does not mention animation keeps the clip's carrier untouched (absent-stays-absent), and 💾 Save from clip toasts the caveat instead of silently losing a kinetic motion. **💾 Save from clip** captures the selected clip's current title style (the ten knobs — never the text) as a reusable template; custom templates persist to **`<userData>/text-templates.json`** — ALL-OR-NOTHING serialize/deserialize, strict write, lenient read (the `looks.json` precedent), cap 64, and the built-in registry always wins over a same-id library entry. The `?dev=1` hooks `getTextTemplateSession` / `ttSelectNow` / `ttSaveNow` / `ttDeleteNow` / `ttApplyNow` expose the session for automation parity.
- **Kinetic typography (S77-B)** — the Studio panel grows a **✨ Text animation** card — the kinetic-typography GUI (research N45: kinetic typography is a 2026 category) — on the phase-10 text & layout engine (S77-A): the **full 20-animation kinetic set** (the four legacy title animations plus sixteen kinetic ids — kinetic slides, hard-edge wipes, scale bounces & zoom-in, pulse & flicker oscillations, an exit-only fade, and the typewriter / word-stagger / line-stagger families) **grouped seven ways** (legacy / slides / wipes / scale / pulse / exit / typewriter-stagger), a **live canvas preview** looping the pick on a sample title through the engine's own state function (what loops in the card is what the export renders), and **💧 Apply to clip** in **ONE undo step**. A kinetic pick rides the additive **`title.kinetic`** carrier key (validate.js whitelists `title.animation` only, so the carrier passes through untouched) and renders through the exporter's **additive** drawtext cases — the engine's generated alpha/x/y + fontsize expressions, the CENTER_X/CENTER_Y anchors, chained per-step drawtext for the step families — with the preview canvas mirroring the same state. A legacy pick clears the carrier and rides the untouched legacy path **byte-for-byte**, and an unknown id still falls back to fade. The `?dev=1` hooks `getKineticSession` / `ktSetAnimation` / `ktApplyNow` expose the session for automation parity.
- **Group grading (S74-B)** — the Studio panel grows a **🧩 Group grading** card — the color cluster’s **workflow capstone** (scopes → LUT → match → advanced → looks → group grading) — on the phase-9 color-workflow engine (S74-A), implementing Premiere’s Color workspace model (research N43: grading at the **sequence, group and clip** levels + B-roll matching): the clip level stays the inspector’s 🎨 Color section and the look level stays 🎭 Grading looks, so this card is the **GROUP/SEQUENCE** level. Pick a **GROUP** — the **current selection**, **a track’s clips** or the **whole sequence** (the engine’s `resolveGroup` validates + dedupes them) — choose a **GRADE** (**a color patch** from the four basic knobs — a knob you move overrides the group, one you leave at 0 carries no intent and keeps each clip’s value, the engine’s overlay semantics — or **a LOOK** from the looks library, resolved through the engine’s documented priority chain with the same libraries the 🎭 card feeds), **preview** the dry-run update (how many clips it grades + the grade summary + the first warning — the pure engine’s own verdict), and **💧 Apply to group** in **ONE undo step**: the one-undo-step contract — ONE `groupGrade` call shapes the whole group as ONE updates array, then the house bulk pattern (`pushHistory()` once + `setClipProp(…, false)` per clip + one change emit) commits it exactly once. The **B-roll row adopts the engine’s `autoMatchBRoll`** (the S71-B per-clip pass stays as its documented fallback): sample an **A-roll reference** with the deterministic clip guard + bounded settle grab, select the B-roll clips, and **🎞 Match selection to reference** aligns every selection to the reference in **ONE undo step** (cap 24 clips per pass, playhead restored afterwards). **Saved grade recipes** round-trip the grade intent through the engine’s `serializeGrade`/`parseGradeRecipe` — 💾 save, ▶ load, 🗑 delete — persisted to **`<userData>/grade-recipes.json`** (the `looks.json` precedent; cap 32). The `?dev=1` hooks `getGradeSession` / `ggSetGroupMode` / `ggSetGrade` / `ggApplyNow` / `ggSaveRecipeNow` / `ggLoadRecipeNow` / `ggDeleteRecipeNow` / `ggSampleRefNow` / `ggMatchBRollNow` / `ggPreviewGrade` expose the session for automation parity.
- **Grading looks (S73-B)** — the Studio panel grows a **🎭 Grading looks** card — the color cluster’s capstone (scopes → LUT → match → advanced → looks) — on the phase-9 looks engine (S73-A): browse the **nine built-in looks grouped by category** (**cinematic / conversion / creative** — Teal & Orange, Cool Movie, Warm Golden, Cool Dusk, Vintage Film, B & W Classic, Clean Commercial, Night Vision, Bleach Bypass) plus your **saved custom looks**, **preview the patch** a look applies (the knob values + the resolved LUT — library-entry references land as the pack id or `.cube` path `color.js` accepts), and **💧 Apply to clip** in **ONE undo step**: the look’s **patch semantics** ride the engine’s whole contract — a knob the patch mentions **overrides** the clip, a knob it does not **keeps** it — grading **forces on** and the clip’s LUT is **kept or overlaid per the patch** (the patch composes into the existing `clip.color` fields; the export rides `buildColorFilters` unchanged). **💾 Save from clip** captures the selected clip’s current grade (four knobs + the LUT only when the clip carries one) as a reusable look; custom looks persist to **`<userData>/looks.json`** — ALL-OR-NOTHING serialize/deserialize, strict write, lenient read (the `luts.json` precedent), cap 64, and the built-in registry always wins over a same-id library entry. The `?dev=1` hooks `getLooksSession` / `lkSelectNow` / `lkSaveNow` / `lkDeleteNow` / `lkApplyNow` expose the session for automation parity.
- **Shot match (S71-B)** — the Studio panel grows a **🎯 Shot match** card — the reference-matching workflow (research N43: shot/color matching is a workflow) — on the phase-9 match engine (S71-A): pick a **reference clip** and a **target clip** and **📷 sample** both frames through the 📊 Color scopes card's bounded preview-canvas grab — a deterministic **clip guard** only samples while the picked clip is under the playhead (a mismatch offers the fix: scrub onto it, or **⏎ Go**), and a bounded **settle wait** rides the paused seek's async decode, so what you see on the preview is what gets measured (WYSIWYG, grading included). When both sides land, the engine derives the **exposure / contrast / saturation / temperature correction** from the measured frame stats; the **correction preview** shows four **editable knobs** (the Color Studio slider convention: −1…1, step 0.05 — preview-only until Apply) with a **before/after readout** (the target frame's measured luma/chroma vs the reference's). **💧 Apply to target** composes the full `clip.color` state through `matchClipColor` — the clip's **LUT is preserved**, grading **forces on** — and commits in **ONE undo step**; **🎞 Match B-roll selection** aligns every selected clip to the sampled reference **per clip** (each clip gets its own correction, LUT kept), the whole pass landing as **ONE undo step** (the house bulk pattern: `pushHistory()` once + `setClipProp(…, false)` per clip + one change emit), capped at **24 clips per pass** with a self-explaining refusal, and the playhead is restored to where you left it afterwards. The `?dev=1` hooks `getMatchSession` / `cmSampleSideNow` / `cmComputeMatchNow` / `cmApplyMatchNow` / `cmMatchBRollNow` expose the session for automation parity.
- **Advanced grading (S72-B)** — the Studio panel grows a **🎛 Advanced grading** card — deep color grading (research N44: FFmpeg color-grading filters are deep) — on the phase-9 deep-color engine (S72-A): a **curves editor** (master + R/G/B per-channel **control points** — [x, y] pairs, ≥ 2 points per curve, min x gap 0.005, max 32 points; a point-list UI whose every point set rides the engine's `normalizeCurves` cleaner, so a GUI-shaped point can never reach the filter string), the **9 color-balance knobs** (shadows / midtones / highlights × R / G / B, −1…1 — the documented ffmpeg midtone-mask quirk is documented in the hint, not compensated) and the **9 channel-mixer gains** (rr…bb, −2…2, row = output channel; the **alpha gains are deliberately absent** — the opacity stage owns `colorchannelmixer=aa`), all **composing with the existing exposure/contrast/saturation/temperature knobs + LUT** in the fixed export order eq → colortemperature → lut3d → curves → colorbalance → colorchannelmixer. **The live preview keeps the S10 contract**: `previewFilterString` is UNCHANGED and shows the basic knobs only — the advanced stages are **EXPORT-ONLY** in this wave (the LUT precedent), the export is the reference, and the card's **export-filter line** prints the composed `buildAdvancedColorFilters` fragments so you see exactly what rides the render. Every control is a **live edit** in card state (the S71-B gesture); **💧 Apply to clip** composes the full `clip.color` state (repair + grading **forces on** + the basic knobs/LUT kept) and commits in **ONE undo step** — a switched-off section writes `undefined`, which every consumer reads as **absent** (the absent-stays-absent byte-stability contract). The card grades the **selected clip** and re-seeds on clip switch; `?dev=1` hooks `getAdvancedSession` / `agSeedNow` / `agResetNow` / `agApplyNow` expose the session for automation parity.
- **LUT browser (S70-B)** — the Studio panel grows a **🎨 LUT browser** card — the 3D LUT management category (research N42) — on the phase-9 LUT engine (S70-A): browse **pack looks, custom `.cube` files and saved library entries** in one list (kind filter included), pick a LUT, set the **intensity** and **💧 Apply to clip** in **ONE undo step** — the apply rides the existing `clip.color.lut` field through `composeClipColor` (color grading forces on). The **intensity slider (0–100%)** drives the engine's bit-exact `split → lut3d → mix=weights` blend: full strength rides the untouched exporter path **byte-for-byte like S10**, while partial blends ride every export job as app-side **carrier keys** (`clipLutBlend` data half + `clipLutBlendFilters` composed `lutIntensityArgs` segments for custom `.cube` clips — the READ-ONLY exporter stays untouched; the blend's `[lutmix out]` label is a filter_complex piece the comma-joined color stage cannot carry, so the carrier keys are the documented app-side seam a future exporter LUT-blend awareness reads). **📂 Import .cube** validates every picked file through the engine — a malformed `.cube` is **refused with the reason verbatim** (tolerated warnings, e.g. ffmpeg's value clamps, ride the success toast); the library saves named entries to **`<userData>/luts.json`** — ALL-OR-NOTHING serialize/deserialize, strict write, lenient read (the chains.json precedent). The `?dev=1` hooks `getLutSession` / `lutValidate` / `ingestLutFile` expose the session for automation parity.
- **Color scopes (S69-B)** — the Studio panel grows a **📊 Color scopes** card — the grading measurement capstone (research N41: video scopes are the grading measurement currency) — on the phase-9 scopes engine (S69-A): a **histogram** (RGB + Rec.601 luma level distribution), a **waveform monitor** (per-column luma min/max band + mean line across the recent sample window) and a **vectorscope** (BT.601 full-range Cb/Cr chroma scatter with the classic graticule, gray anchored at the centre). The **sampling feed** is the GUI's job — the engine never reads video (the S41 bounded-decode precedent, canvas-preview path): the preview canvas at the playhead is grabbed and **downscaled to ≤192 px wide**, throttled to **~8 samples/s** during playback with one trailing sample, kept in a **6-frame ring** for the waveform window, and the vectorscope subsamples via the engine's `stride`. Scopes update on **clip/playhead change** (moving across clips re-keys the ring — no mixed-clip waveform), measure the **WYSIWYG composited frame** (your grading included), and degrade to **empty axes** (the engine's always-shaped-empty fallback) when no clip sits under the playhead. The `?dev=1` hooks `getScopesSession` / `scopesSampleNow` expose the session for automation parity.
- **Audio polish kit** — **noise removal** strips hiss and hum from your audio, **voice presets** (Podcast / Punchy / ASMR) give your voice track a finished sound on export, and the built-in **🔊 SFX library** (whoosh, pop, ding, rise, click, swipe) synthesises transitions and stings locally with FFmpeg — one click renders the wav and drops it on an SFX track at the playhead.
- **Voice Kit** — record narration from your microphone (**🎙 Voice**) or generate it from text with offline Windows text-to-speech (**🗣 Narrate**: installed-voice picker, rate and pitch sliders, 5000-character script counter); both land as clips on the voice track at the playhead, and the headless twin of the narrate dialog is the CLI's `tts` command.
- **Batch export** — render the same edit at several sizes at once (e.g. YouTube + Shorts + square) with automatic blur-fill for aspect changes; every size becomes its own job in the background export queue.
- **📦 Publish pack** — one click renders the whole weekly bundle: the dialog's preset chips (**Weekly bundle**, **Social pack**, or your own saved **custom** selections — persisted in the app's preferences) tick the deliverable set from the target registry (**4K/1080p masters**, **9:16 and 1:1 verticals**, **SRT/VTT subtitle files**, **burned-in subs**), with a live per-job preview (file name, geometry, quality, order), a file-name prefix (defaults to the slugified project name) and the subtitle-profile picker. **Queue pack** feeds every video job into the background export queue (high quality = CRF 18, blur-fit reframes, your encoder choice, per-job progress on the queue panel) and downloads the subtitle files immediately; burned-in subs render at your project's own size with captions forced on. Output lands in the export dialog's picked folder (or one prompt when none was picked).
- **🔍 Find moment** — search your footage by what is *spoken* in it: the dialog indexes every captioned clip live (whisper-imported **word timings** are used verbatim; plain cues are **estimated** — decoded audio sharpens the envelope timings lazily in the background, evenly-distributed words keep them searchable meanwhile) and a live query ranks cue-level hits with the **marked context snippet**, an **mm:ss.s timecode** and a one-click **jump-to-moment** (playhead seek + clip highlight + timeline scroll). A **whole-word** toggle tightens matching; every hit and every **B-roll suggestion** matched by tags/keywords offers **＋ Add at playhead**. An index-status panel shows per-media **word-timings / estimated / not-indexed** badges, and unindexed clips get the 🎙 ASR-audio hand-off hint. The headless twin is the CLI's `transcript-search`.
- **🥁 Beat-synced cutting** — music clips on the timeline grow a **beat-grid lane**: the audio is decoded locally (the same word-timing PCM path), beats come from the onset engine and paint as ticks along the clip with a **BPM / confidence chip** on it. **🥁 Snap to beats** moves the selected clips' cut points onto the nearest beat behind a **preview list** (timecode, signed delta, snapped/kept badge) in ONE undo step, and **⚡ Auto-montage to beat** plans a montage whose every cut lands on a detected beat — shot count, duration and **beat coverage** previewed first — materialised through the same applier as the 🎬 montage, music bed included.
- **📈 Pacing toolkit** — the retention-editing pass over your timeline (Studio · Pacing): a **cut-density histogram** (per-window cut counts at an adjustable 5–30s window, silences riding as dots), **static-hold shading** on the timeline (long cut-free stretches, level-of-detail gated), a **fast / slow / mixed verdict badge** with hints from the 10–15s micro-cut band vs the 40s slow-focus ceiling, and **pattern-interrupt suggestions** (zoom-in / cut-in / B-roll / graphic) as clickable timeline diamonds and list rows — each with a one-click **Apply** wired to the existing surfaces: the Ken Burns punch-in keyframes (hold-localised, one undo step), split+scale (one undo step), or jump-to-time + Find moment / Templates. Silences ride the **Auto Cut cache** when present, otherwise a local ffmpeg detection pass (one pass per media, documented cost); the analysis is session-local, re-runs on every edit and never touches the Auto Cut cache.
- **🎛 Audio chain builder** — per-track processing chains (Studio · Audio chain): an ordered stage list with add / remove / reorder over the six-stage registry (**noise gate · noise removal · EQ · compressor · loudness normalize · volume** — one stage per type), per-stage param controls derived from the engine schema, **four chain presets** (Podcast voice / Punchy / ASMR / Broadcast — voice-preset parity, but editable), per-stage **bypass** (a bypassed stage drops out of the preview AND the saved chain) and a **live FFmpeg filter preview** (monospace, copyable). Saving commits **ONE undo step** per track (Clear removes the entry in one step too); the exporter splices each track's chain into the audio graph right after clip assembly and the global denoise — before ducking analysis and the final-mix loudness — and video tracks process their embedded audio exactly like audio tracks. The r/podcasting pro chain "EQ → normalization → compression → volume" that used to mean four apps now fits in one chain.
- **🎬 Macro recorder (S54-B)** — the Photoshop-"Actions"-style NLE feature: press **● Record** (Studio panel → Macro recorder) and make your edits — the captured actions ride the recorder's strict wrapper surface (add clip at playhead/end, single-clip delete, fit cycle, keyframes-at-playhead, pacing zoom-in, destructive voice replace) — then press **■ Stop** and the macro lands in your library (the app's `ui-prefs` file, never inside the `.ncproj`; cap 64; an empty capture is never saved). Every library row offers **▶ Play** (literal re-apply onto the current project) or **⧉ Batch** over the selected clips (the recorded anchor clip is retargeted onto every target, absolute time params shift with each target, value params apply unchanged), plus per-row **rename** and **delete**. A replay that cannot resolve every reference is **refused before the first mutation**, and a mid-replay divergence **rolls back exactly** — a macro never half-applies, and the refusal reason surfaces as a toast. Bulk feature flows and the Properties/canvas panels are outside the v1 capture surface (documented boundary).
- **📊 Batch from data (S55-B)** — the spreadsheet-as-a-database workflow: open the dialog (📊 toolbar button, next to 📦 Publish pack), **pick a .csv file or paste rows** (header row first), and select an **S16 template or built-in recipe**. The **column-mapping UI** lists the source's parameter fields and maps each one to a detected CSV column (auto-matched when the names line up); the **preview** shows the first N variations (row number, CSV line, fields and the exact params the appliers will receive) with the engine's warnings surfaced verbatim — a mapping that references a missing column **refuses the whole batch** and junk rows are skipped line-by-line. **Queue batch** composes with the existing appliers — template rows run `buildTemplate(params)` and ride the house card/overlay pipeline, recipe rows feed the coerced props patch through `executeRecipe` per row — and queues **one background render job per row** (each job carries its own project snapshot with that row's variation applied; the timeline stays untouched), through the queue v2 funnel.
- **📋 Project template library (S56-B)** — save the current project's **structure** as a reusable template: **💾 Save as template** (Studio panel → Template library) captures the track layout, format preset, effect defaults, intro/title sequence and media-bin organization through a name + description dialog — every media file becomes a **placeholder**, never a path or a byte (templates never carry media, only the metadata the relink flow needs). The library lives in the app's **`templates.json`** file (userData, written through the existing userData IPC, never inside the `.ncproj`; cap 64; strict write / lenient read — one corrupt entry never eats the library). Every row previews the name, description and a **track/clip/bin summary** and offers **📂 New** — start a **fresh** project from the template; its placeholder media ride the existing **batch-relink wizard** (placeholder mode: one pick per row, probe-checked, ONE undo step), which the new project opens automatically. A template that cannot be validated is **refused before anything applies** (never half-applies), and template ids stay unique across saves. Merging a template into an **existing** project is out of scope (the engine's deterministic sequential ids would need a re-identification pass — documented boundary).
- **🤖 Unattended batch (S57-B)** — research N36's *"queue up dozens of views for the machine to process unattended"*, on top of the S57-A batch engine: open the dialog (**🤖 toolbar button**, next to 📊 Batch from data) and pick a **batch source** — the current **queue jobs** (waiting + rendering, priority/dependency meta included) or your **recent projects** (each renders from its saved file, read at run time and never overwritten; output lands next to the project file, no output picker). The **run plan** previews the engine's execution order (priority-aware + dependency-safe; a **dependency cycle refuses the whole batch** with the path named, exactly like the queue dock) and every engine warning surfaces verbatim. **▶ Start batch** runs unattended through the queue v2 funnel → the real exporter pump: one job at a time, **every failure captured and the run continues** (a dependent of a failed render is skipped, never rendered garbage), progress riding the plan rows as data — **zero native dialogs** anywhere on the run path, and closing the dialog (✕/Esc) never stops the run. On settle you get the **summary** (succeeded/failed/skipped + per-failure detail) and **↻ Resume remaining** re-runs exactly the failed + skipped jobs (dependencies stay ahead of dependents; succeeded work is never re-rendered). Batch jobs ride the queue's **restart persistence** (the ui-prefs snapshot + the dock's Interrupted/Requeue list — never auto-resumed); snapshot-carrying jobs are the documented exception (not restorable — resume the batch instead).
- **🔗 Automation chains (S58-B)** — the recipe-level workflow composer on top of the S58-A chains engine: open the builder (**🛠 Build chain…**, Studio panel → Automation chains) and stack **ordered steps** — each a **built-in recipe or format preset** with its own **param overrides** (op-keyed arg overrides for recipes; width/height/fps for presets) — add/remove/**reorder** them, give the chain a **name + description**, and the **patch preview** shows exactly what the engine composed: the **per-step plan** (kind, ref, op chips, override counts) and the **composed op list** (the frozen `patch.ops` data, step-tagged) — all recomputed live as you edit. **▶ Apply chain** feeds those ops through **the recipe execution path** (`executeRecipe` + a GUI project-api) inside **ONE undo step** — the applier surface is history-free by contract (commit=false mutators + direct mutations under the single history entry, the applyAutoCutPlan/multicam-rebuild pattern), and **the ABORT policy is surfaced**: if any step fails the **whole chain refuses** (the failedStep + errors ride a `role="alert"` banner, APPLY disables, and a mid-apply divergence **rolls back exactly** — nothing half-applies, like the macro engine). Ops the live GUI applier cannot run (the ffmpeg/transcript/plan pipelines + the read-only deliverable ops) refuse the whole chain **before the first mutation**, flagged per-step in the preview (documented boundary). The **chain library** lives in the app's **`chains.json`** file (userData, written through the existing userData IPC, never inside the `.ncproj`; cap 64; strict write / all-or-nothing load — one bad entry refuses the whole library, an unreadable file degrades to empty). Every row previews the **step/op counts** + description and offers **▶ Load** (into the builder), **✎ rename** and **🗑 delete**; saving over an existing name replaces it.
- **Background export queue** — pressing *Start export* closes the dialog and rendering continues in a compact **queue dock** (bottom-right): per-job progress, cancel a single job or the whole queue, *Show in folder* on finished files — and the editor stays fully usable while renders run.
- **Thumbnail / frame export** (`Ctrl+Shift+E`) — save the current preview frame as a PNG/JPG cover.
- **Markers** (`M`), **ripple delete**, **close gap**, **beat grid**, **waveforms**, **autosave + recent projects** and a **start screen** that remembers where you left off.

### Multi-Track Timeline
- **Video and audio tracks** arranged on a shared, zoomable timeline
- **Track controls**: mute, lock, and toggle visibility per track
- **Hover tooltips** — rest the cursor on any clip to see its name, timeline range, source range, and playback speed at a glance
- **Marquee (rubber-band) selection** — drag on an empty timeline area to select multiple clips at once; hold `Shift` or `Ctrl` while dragging to **add** to the current selection, and click on empty space to **clear** the selection
- **Middle mouse button drag** pans the timeline horizontally
- **Snapping** — clips automatically snap to clip edges and the playhead, with **cyan dashed guide lines** appearing while you drag
- **Loop playback** and **frame stepping** for frame-accurate review

### Timeline Navigation
- **`Shift` + mouse wheel** scrolls the timeline horizontally
- **`Ctrl` or `Alt` + mouse wheel** zooms in and out **centered on the cursor position**, so you can zoom precisely into the area you're working on
- **`Ctrl+0`** or the **Fit** button zooms the timeline to fit the entire project in view

### Import & Organization
- Import **video, audio, image, and subtitle** files via **drag & drop** or the import dialog (`Ctrl+I`)
- **Select, move, and trim** clips directly on the timeline
- **Razor split tool** (`R`) to cut clips exactly where you click
- **Split at playhead** (`Ctrl+K`) for quick cuts at the current position
- **Merge adjacent clips** back into a single clip
- **Undo/redo** with 60 history steps — every edit is reversible

### Media & Project Management
- **Media organization** — tag clips with **chips** (case-insensitive, up to 12 per media), rate them **0–5 stars** (click a star to set, click the current rating to clear) and attach **search keywords** — all from the media panel (hover a clip); every change is one undo step
- **Bulk organization** — *tag 50 clips* in a few clicks: **click + Ctrl+click** to select media (or **All**), then apply a tag, a rating or a keyword to the whole selection from the bulk bar
- **🗂 Smart albums** — saved filter sets (**kinds, tags, minimum rating, keyword, name contains**) query the library live and follow every import, tag and rating change; results are drag-to-timeline or one-click **at playhead / at end**, and applying an album filters the media panel. Albums are saved in your **app data folder** (the same `ui-prefs` file as the tour flag) — *not* inside the `.ncproj` — so projects stay shareable
- **🎨 Media-bin grouping** (Sprint 50) — the **Group** picker above the media list folds the bin into **color-coded collapsible groups**: by **kind** (video / images / audio / other) or by **tag** (multi-tag clips appear in every matching group; untagged media land in their own group). Each group header carries a **color chip**, a **count badge** and a **collapse toggle**; the mode and the collapsed groups persist in the same `ui-prefs` file (never inside the `.ncproj`), and grouping composes with smart albums and the bulk bar
- **📦 Disk report** — what the library costs on disk: per-file sizes, **orphaned** media (no clip references them), **missing** files and totals, with used/orphaned/missing filters and size sorting. One click **selects all orphaned media** for bulk cleanup, and every missing row offers **🔗 Relink** — point the media at a replacement file (kind-checked, one undo step)
- **🔗 Batch relink wizard** — **Relink missing…** (disk report) lists every missing file at once: pick a replacement per row (kind-matched — the original extension is shown and every pick is kind-checked), then **Relink all** in **ONE undo step**. Each replacement is existence-checked and probed (dimensions/duration/fps) before it touches the project; results arrive as per-row toasts
- **🕘 Project versions** — one-click **snapshots** of the project file: a plain sibling copy with the timestamp **embedded in its name** (no manifest files), the **newest 10 kept** automatically. **Restore** takes a pre-restore **safety copy** first (it counts toward the cap and is itself restorable), then reloads the editor from the restored file
- **🩺 Project health** — one scan of the numbers that decide how a project feels (**📦 Disk report** → **🩺 Project health**): media footprint on disk (total / orphaned / missing), session proxy coverage, transcript scale, timeline load (the LOD tier your clip density expects) and project file size — each with an OK / attention / fix-needed chip and a link into the surface that fixes it. Built for 1h+ recordings: the scan is pure math over existing state plus the disk report's own IPC, so a 1000-clip project assembles the whole report in milliseconds
- **💡 B-roll for short shots** — the Scene cuts dialog flags **shots and clips too short to carry the edit** (scene cache when analyzed, otherwise a clip-length heuristic) and suggests **rated video/photo candidates** for them — one click drops the pick onto the B-roll lane

### Transitions
NovaCut Studio's transition system is built directly into the timeline:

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

Transitions are created simply by **overlapping two clips** on the same track — no menus, no keyframes. Click the transition's yellow diamond to change its type or duration, and right-click to remove it.

### Clip Properties
- **Speed control** from **0.1x to 10x** (slow motion and time-lapse)
- **Volume** adjustment with **fade in / fade out**
- **Opacity** for layering clips
- **Position, scale, and rotation** for picture-in-picture and motion effects
- **Title text overlays** with full styling control

### Performance
- **Proxy media** — while you edit, NovaCut generates cached low-res proxies so large clips scrub and preview smoothly; exports always render from your original files. **Auto-proxies (S35)**: on big projects (24+ clips or any 4K media) proxies are generated automatically when you open or import the project — no scrubbing warm-up, no thinking about proxies. Toggle it in the Studio panel (*⚡ Playback proxies*)
- **Serial rendering, responsive UI** — FFmpeg renders one job at a time and the export queue simply holds the rest, so the editor never fights the encoder for the main thread
- **Level-of-detail timeline (1000+ clip projects)** — every paint picks a detail tier from the visible-clip geometry (full detail → simplified → flat rects), and a session perf guard degrades detail after consecutive over-budget paints and recovers slowly (hysteresis), so scrolling and zooming huge projects stays fluid. Budgets + measured numbers: [docs/PERF.md](docs/PERF.md)
- **🩺 Project health scan (1h+ projects)** — the one-screen answer to "why does my long recording feel heavy": media footprint, proxy coverage, transcript scale, timeline load and save size in one scan, with the thresholds documented in code (`HEALTH_THRESHOLDS` in `renderer/js/mediaorg.js`). The guards behind it are verified, not assumed: the transcript chip flow stays virtualized (worst-case DOM chips ≈ 2.5% of a 10k-word document), media thumbnails are 200-px single-frame JPEGs, proxies are 480p with a content-hash cache, and a synthetic 1-hour project (1200 clips + 9000 words) serializes to ~2 MB in ~5 ms
- **Hardware-accelerated encoding** — the export dialog detects NVIDIA NVENC / Intel QSV / AMD AMF / VAAPI encoders and lets you pick them instead of CPU x264 (details under *Projects & Export* below)

### Projects & Export
- **Save and load projects** in the native `.ncproj` format (`Ctrl+S` / `Ctrl+Shift+S` / `Ctrl+O`)
- **Recent projects + quick switcher (S49)** — the last **12** opened projects (path + last-opened time; deduped by path, junk-tolerant, app-level prefs — never inside the `.ncproj` file) are one click away on the start screen and in the new 🕘 **Recent** toolbar switcher. Switching away from a project with unsaved changes asks **in-app** — *💾 Save & switch* / *🗑 Discard & switch* / *Cancel* — never a native dialog
- **Autosave + recovery** — unsaved edits are written every 20 seconds; if the app closes unexpectedly the start screen offers to recover them, and the last 8 projects are always one click away. The status bar shows when the last autosave landed, and repeated autosave failures (full disk, permissions) raise a warning instead of failing silently (S35). Undo keeps a full 60-step depth even on 1h+ transcript-heavy projects (the history byte cap was raised to 96 MB in S35, then to 288 MB in the S51 follow-up after phase-5 word-timings inflated the snapshots ~5x — 60 steps hold on the post-phase-5 reference fixture)
- **Export queue survives restart (S35)** — pending export jobs are persisted (app-level prefs, never inside the shared `.ncproj` file) and listed in the queue dock as *Interrupted* after a crash or restart. Nothing resumes on its own: each job has an explicit **Requeue** / **Discard**
- **Render queue v2 — priorities & dependencies (S53-B)** — every queue-dock job carries its own **priority** (High / Normal / Low) and a **“depends on…”** link: the runner hands jobs to the renderer in a dependency-valid, priority-aware order (the dock displays the queue in priority order, and a waiting job shows *⏳ waiting on …*), while a **dependency cycle is refused with a clear error — nothing starts until you remove or change the link**. Priority + dependencies ride the restart snapshot like the job itself (older snapshots without the fields load as normal priority / no dependencies). A job already handed to the renderer cannot be recalled — edits to it apply to display and persistence
- **Export to MP4, MOV, WebM, MP3, or WAV** — MP4 and MOV default to H.264 video with AAC audio; WebM uses VP9/Opus; MP3 and WAV are audio-only
- **Encoder selection** — *Auto* ranks the best hardware H.264 encoder your machine exposes (NVIDIA NVENC, Intel QSV, AMD AMF, VAAPI — x264 fallback). The picker also lists probed **HEVC/AV1 GPU encoders** (opt-in — they never win Auto) and the CPU families **x264** (maximum compatibility) and **x265**, each with a validated preset ladder and an honest speed note ("faster than x264 medium — A/B before delivery" for hardware; "slower than x264 — pick it for file size, not speed" for software). SVT-AV1 is catalogued but not compiled into the bundled FFmpeg build (the CLI falls back to x264 with a warning). The CLI mirrors the whole surface: `--encoder`, `--encoder-preset`, `--benchmark`
- **Creator sizes** — YouTube 1080p, Shorts/Reels 9:16, IG Feed 1:1, IG Portrait 4:5, HD 720p, 4K, plus custom width × height
- **Batch export** — tick extra sizes and NovaCut queues every one as its own render job, applying **blur-fill** automatically when the aspect ratio changes
- **Quality presets** (Low / Medium / High) applied to every format — H.264 CRF for MP4/MOV, VP9 CRF for WebM, and bitrate for MP3
- **Frame rate options**: 24, 25, 30, 60 fps, or match source
- **Finishing touches** in the export dialog: loudness normalisation (−14 LUFS), auto-ducking, and a per-export fit override
- **Background export queue** — renders run in a non-blocking **queue dock** with per-job progress bars; cancel one job or all of them, and keep editing while they render. Cancelling or a failed encode discards the partial file (`.part` atomic write) and never overwrites an existing output
- **Confetti when it's done** 🎉 — plus a *Show in folder* button on every finished job

### Captions
- Import **.srt, .vtt, .ass** subtitle files alongside your media — they appear in the **Captions tab** of the left panel
- Editable **cue list** with per-cue start/end times and text
- **"+ Cue"** adds a cue at the playhead, **⬆ Import** loads a subtitle file, **✂ Split** chops long cues into chunks
- **✂ Punchy** breaks cues into short, punchy phrases (≤5 words, punctuation- and conjunction-aware, never splitting `*emphasis*` pairs) and re-times them across the original cue window
- **⏱ Word-level timing** — **Time all cues** (or the ⏱ button on a single cue) estimates per-word timings from the audio underneath the captions (voiceover track first) using local signal analysis — no cloud ASR, nothing leaves your machine; **⬆ Word timings** imports a whisper-style `.json` file (the picker opens on `.json` by default) and snaps its words onto the cues in order. Failed or zero-match imports tell you exactly what to check (expected JSON shapes, "was this file generated from this video's audio?")
- **🎙 ASR audio** (Sprint 34) — one click exports a **48 kHz mono wav** of the project's speech audio (voice-role tracks first) into your app data folder for an **external local ASR** (whisper etc.) — **no model is bundled**, nothing is uploaded; the toast walks you through the hand-off: run your local ASR on the wav, then import the result via **⬆ Word timings**. Headless twin: `audio-for-asr` (see the Automation CLI section)
- **📄 Chapters & description** (Sprint 34) — your timeline **markers become upload chapters** (sorted `mm:ss` / `hh:mm:ss` timecodes) and one click downloads the **description skeleton**: title, chapters block, handle/link placeholders, an optional tags line and a **sponsor-disclaimer slot** that appears automatically when a 🤝 sponsor block was inserted. Headless twin: `chapters` (see the Automation CLI section)
- Word-timed cues render **karaoke**: words highlight in sync with speech in the preview and burn in as ASS `\kf` karaoke on export; each timed cue shows a ⏱ chip (word count + spoken range) with a ✕ to clear the layer
- Type `*keyword*` inside a cue for **emphasis** — highlighted words in the preview and burned into the export
- **⬇ Export** downloads the whole cue list as **.srt** or **.vtt** (format select beside the button) — cues are sorted by start time, times are clamped to valid ranges, `*emphasis*` markup is preserved and the **.srt** path re-wraps every line through the selected **subtitle profile** (next bullet)
- **📐 Subtitle profiles** — per-platform line-limit specs with a live **line-break preview**: **YouTube SRT** (42 Latin / 20 CJK chars per line), **Reels / Shorts burned-in** (32 / 16, 🔥 badge) and **Generic SRT** (42 / 21 fallback). The preview wraps the cue under the playhead — or a mixed EN+中文 sample when your cues are Latin-only — with kinsoku-aware CJK breaking, exactly as the export writes it, so line breaks never need a text editor round-trip again. The selection persists per project and drives **both** routes: ⬇ Export (.srt re-wrap) and burned-in captions (the exporter wraps per profile; CJK renders through the system font fallback stack — nothing is bundled)
- **📝 Transcript editor** (`Ctrl+Shift+T`) — text-based editing on the word level: every caption word becomes a clickable chip (**click** seeks the playhead to it, **drag / Shift+click** selects a range); **✂ Delete selection** cuts the selected words out of the timeline as **one undo step** with ripple shifts, min-fragment merge and whole-clip removal (words outside every clip are marked as orphans and deleting them is a no-op). **🧹 Clean fillers** detects filler words (built-in EN/中文 lists + your own comma-separated extras, language picker included) and long pauses locally and cuts them in the same one-undo-step bulk pass; filler hits paint on the chips with a highlight toggle. The chip flow is **virtualized** (windowed rendering by scroll position), so even 10k-word transcripts scroll without lag. The same engine powers the headless `transcript-clean` CLI command
- **📝 Transcript round 2** — three more panel actions on the same chip flow: **⏱ Estimate all timings** bulk-estimates word timings for every cue that lacks them (the PCM envelope path through the same decode cache as the Captions-tab auto-timer; per-cue failures skip with a warning, a **cancelable n/m progress row** keeps long runs honest, and the whole batch lands as **ONE undo step**), **a cue-scoped search box** that reuses the 🔍 Find moment engine against the transcript — matching cues highlight in mint and clicking a chip seeks into the cue (Find moment stays the **footage-scoped** tool: it searches raw clips by spoken words), and **🔊 Replace with voice**, the Overdub-style stretch: type a replacement, the local voice engine synthesizes it and drops it **aligned to the selection on a dedicated Overdub track** — an honest **overlay, not surgery**: the original speech stays underneath and the clip trims/mutes like any other
- **🔊 Destructive in-place replace** (Sprint 47) — the other half of the voice-replace pair, right beside it: **🔊 Replace (destructive)** swaps the selected speech window **in place** instead of overlaying. An **in-app confirm modal** (never a native popup) shows the window's timecodes, the replacement text and what will happen before anything is synthesized — then the swap lands as **ONE undo step** (Ctrl+Z restores the original speech): on a track that can host the voice the window is **cut out of the clip** and the track **ripples** around the new voice (speed-aware source math, fragments follow the transcript-cut precedent); on a video track the window is **muted** (the picture stays) and the voice lands aligned on the **Overdub** track, with an overhang warning when it runs long. Single-clip selections only — a spanning range tells you to narrow it down; orphan selections and locked tracks refuse with the delete-flow's toasts
- **One-click styles** (classic, bubble, bold, punchy, highlight, candy, clean) plus **pop / fade / slide-in animation**, sticker background colour and opacity, uppercase, outline, size and bottom margin
- Captions **render live in the preview** and are **burned into the exported video** (with automatic word-wrap and typographic-safe text handling)

### Voiceover Recording
- Click the **🎙 Voice** button in the transport bar to **record directly from your microphone** — a timer shows elapsed recording time; click again to stop
- The recording is saved automatically and **added as a clip on the voiceover track** (created on demand, so ducking can find it)
- Requires microphone permission

### Voice Kit & Narration
- Click the **🗣 Narrate** button in the transport bar (right beside 🎙 Voice) to **generate narration from text** — Windows speaks your script **offline** with the built-in System.Speech engine (no cloud TTS, nothing leaves your machine)
- The dialog offers a **script box** with a live character counter (5000-character cap), a **voice picker** listing every installed Windows voice (name, gender and culture, refreshed on every open), and **Rate** / **Pitch** sliders (−10…10 each, with readouts)
- **Generate narration** saves the wav into your app data folder and drops it as a clip on a **voice track at the playhead** (the track is created on demand — exactly the placement 🎙 Voice recordings get); anything unusual (text truncation, an unavailable voice falling back to the default, a skipped pitch pass) is reported as a warning toast, and a failed run never leaves a phantom clip
- **Pitch** is applied with a local FFmpeg pass (`asetrate → aresample → atempo`), so the narration keeps its original duration while the voice moves up or down
- Three voices of narration, side by side in the transport bar: **🗣 Narrate** (text-to-speech), **🎙 Voice** (microphone recording, above) and **🔊 SFX** (synthesised sound effects, below)
- Headless: `tts --text "..." --out narration.wav` synthesises the same way from the command line (see the Automation CLI section below)
- Windows only: System.Speech ships with Windows — on other platforms the Narrate dialog and the `tts` CLI command report a clear error instead of failing silently

### SFX Library & Voice Polish
- Click **🔊 SFX** in the transport bar to browse the built-in effects — **whoosh, pop, ding, rise, click and swipe**
- Every effect is **synthesised locally by FFmpeg** (no downloads, no network): **Generate** renders the wav and drops it as a clip on an **SFX track at the playhead** (the track is created on demand); generating again refreshes the sound and plants a fresh clip
- **Noise removal** (Studio tab → 🎚 Sound) denoises every audio track with FFmpeg's `afftdn` on export — a local DSP pass, no models and no downloads
- **Voice presets** shape your voice-role tracks on export: **Podcast** (warm, present, gently compressed), **Punchy** (bright, fast, loud — great for hooks) or **ASMR** (soft, close and calm) — every preset is a local FFmpeg chain
- **Voice-isolation stance:** NovaCut does not ship ML source separation or any AI model — every audio feature above runs on the bundled FFmpeg engine or Windows system components, and nothing is ever uploaded. The full policy (and what a future model-based feature would have to satisfy) lives in [docs/STANCE.md](docs/STANCE.md)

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

1. **Pick a format** on the start screen — Shorts/Reels for vertical, YouTube for 16:9 — or press the format chip later to change it (titles and captions re-scale automatically). In a hurry? **Load sample project** on the start screen builds a generated-content demo (two title cards + a caption cue — no media files needed) you can tweak and export right away. Reloading the sample over unsaved work asks in-app first — **discard & load sample** or cancel (no blocking system dialog).
2. **Import** your media — drag files onto the window or press `Ctrl+I`.
3. **Drag clips to the timeline** — place them on video and music tracks. Choose a **fit** mode per clip (whole frame / fill / blur fill) so landscape footage sits nicely in a vertical frame.
4. **Make it move** — add transitions by overlapping clips, or press `Ctrl+M` for a **beat-synced montage**, and `Ctrl+T` for a **title card**.
5. **Dress it up** — captions (style + animation), a brand watermark, markers and safe-zone guides.
6. **Export** — `Ctrl+E`, tick extra sizes if you post in several places, and render.

> 🌸 **First launch?** A guided tour walks you through import → timeline → creator tools → multicam → covers → review → media management → language switcher → export, and the start screen's **Load sample project** button builds a generated-content demo you can export immediately. Skip the tour anytime — and restart it whenever you like from **Shortcuts & tips** (`F1`).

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
- **Languages** — EN + zh-CN with a toolbar locale switcher; every extracted surface, accessible name included, re-renders in the active language. The catalogs sit at **100% zh-CN coverage** (the `coverageReport` audit is pinned in `tests/i18n.test.mjs`), and the phase-5, phase-7, phase-8 and phase-9 strings carry a naturalness pass (product Chinese, house quote style, no internal sprint tokens in user-facing copy — the S67 pass de-machine-translated the phase-8 audio copy: 「诀窍」 not 「手艺」, 测量命令 not 测量命令「契约」, 母带已应用 not 已母带; the S75 pass did the same for the phase-9 color copy: 度量基准 not 度量货币, 有界降采样 not 有界缩小采样, 不表达意图 not 不携带意图, and the help rows normalized to the house fragment style).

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
| No audio during playback | Make sure the **master volume** is not muted and the track's **mute** button is off. |
| Vertical video looks tiny in the middle | Set the clip's **Fit** to **Blur fill** (or press `F`) to fill the frame with a soft blurred background. |
| Preview is silent on a remote desktop | Some virtual machines have no audio output device; NovaCut keeps previewing silently instead of showing a black frame. |

---

## Automation CLI

NovaCut Studio includes a headless **automation CLI** so AI agents and scripts can operate the full editor without the GUI — import media, build timelines, add transitions and subtitles, set the project format, analyse beats, plan beat-synced montages, add markers/brand/mix settings, render preview frames, synthesise text-to-speech narration, and export (including multi-size batches) — using the exact same project and export engine as the GUI, so CLI output is identical to what the GUI produces. Subtitles, transitions, captions styles and creator settings are fully supported headlessly; only microphone recording is GUI-only (it needs a microphone) — text-to-speech narration works headlessly via `tts`.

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

**Agent channel (MCP):** from the repo checkout, `node tools/mcp-server.mjs` starts a **dependency-free stdio MCP server** (newline-delimited JSON-RPC 2.0, 17 typed tools with JSON input schemas) that wraps the same CLI contract — Claude, ChatGPT-plugin-style agents and Codex-style runners can operate NovaCut directly, no GUI involved. Integration guide: [docs/AGENT-MCP.md](docs/AGENT-MCP.md).

Full documentation, the complete command reference, and a recommended agent feedback loop: [docs/CLI.md](docs/CLI.md).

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
