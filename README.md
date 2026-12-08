# NovaCut Studio

**Make something worth sharing.** 🌸

[![ci](https://github.com/nkyang10/nova-cut-studio/actions/workflows/ci.yml/badge.svg)](https://github.com/nkyang10/nova-cut-studio/actions/workflows/ci.yml)
[![node](https://img.shields.io/badge/node-24-3c873a)](https://nodejs.org)
[![electron](https://img.shields.io/badge/electron-45-47848f)](https://www.electronjs.org)
[![ffmpeg](https://img.shields.io/badge/ffmpeg-6.1-007808)](https://ffmpeg.org)
[![platform](https://img.shields.io/badge/platform-Windows%2010%2F11-0078d4)](https://www.microsoft.com/windows)
[![license](https://img.shields.io/badge/license-MIT-blue)](LICENSE)

![NovaCut Studio editor](docs/screenshot.png)

NovaCut Studio is a bright, friendly desktop video editor for **creators** — YouTubers, Reels/TikTok/Shorts makers and anyone promoting a small brand. It keeps the precision of a real editing suite (multi-track timeline, 16 transitions, frame-accurate trimming, subtitles, voiceover) and adds the things promo videos actually need: **format presets and one-click reframing, beat-synced auto montages, cute title cards, styled captions, a brand watermark, safe-zone guides, auto-ducking + loudness normalisation and batch export in every aspect ratio** — all powered by a bundled FFmpeg engine, **entirely on your machine, with no subscriptions and no uploads.**

It also ships a **headless automation CLI** that drives the exact same project and export engine, so scripts and AI agents can build timelines, analyse beats, plan montages, render preview frames and export finished videos without opening a window.

---

## Features

### Creator toolkit
- **Format presets** for **YouTube (16:9)**, **Shorts & Reels (9:16)**, **IG Feed (1:1)**, **IG Portrait (4:5)** and **Quick HD**, plus custom width/height/fps. Switching format **re-scales your titles, captions and watermark margins** so nothing jumps off-screen.
- **One-click reframing** — every clip has a *fit* mode: **whole frame** (letterbox), **fill** (cover-crop), **blur fill** (soft blurred background, the classic vertical-video look) or **stretch**. Change it per clip or for the whole selection.
- **Beat-synced auto montage** — analyse your music (BPM + beat grid), pick the clips you want and NovaCut builds a cut-on-the-beat promo montage with transitions in one click (`Ctrl+M`).
- **Title card generator** — pastel gradient cards with confetti, stickers and your own text; saved as a PNG and dropped on the timeline at the playhead (`Ctrl+T`).
- **Styled captions** — six one-click styles (classic, bubble, bold, highlight, candy, clean), pop/fade/slide-in animation, sticker background, uppercase, size and position; **✂ Split** breaks long cues into short punchy ones.
- **Brand watermark** — pin a logo to any corner with size, margin and opacity, burned into the export.
- **Safe-zone guides** (`Ctrl+Shift+G`) for platform UI overlays, drawn in the preview and never exported.
- **Auto-ducking** (music dips under your voiceover via a sidechain compressor) and optional **loudness normalisation to −14 LUFS** for social platforms.
- **Batch export** — render the same edit at several sizes at once (e.g. YouTube + Shorts + square) with automatic blur-fill for aspect changes.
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

### Projects & Export
- **Save and load projects** in the native `.ncproj` format (`Ctrl+S` / `Ctrl+Shift+S` / `Ctrl+O`)
- **Autosave + recovery** — unsaved edits are written every 20 seconds; if the app closes unexpectedly the start screen offers to recover them, and the last 8 projects are always one click away
- **Export to MP4, MOV, WebM, MP3, or WAV** — MP4 and MOV use H.264 video with AAC audio; WebM uses VP9/Opus; MP3 and WAV are audio-only
- **Creator sizes** — YouTube 1080p, Shorts/Reels 9:16, IG Feed 1:1, IG Portrait 4:5, HD 720p, 4K, plus custom width × height
- **Batch export** — tick extra sizes and NovaCut renders every one in a row, applying **blur-fill** automatically when the aspect ratio changes
- **Quality presets** (Low / Medium / High) applied to every format — H.264 CRF for MP4/MOV, VP9 CRF for WebM, and bitrate for MP3
- **Frame rate options**: 24, 25, 30, 60 fps, or match source
- **Finishing touches** in the export dialog: loudness normalisation (−14 LUFS), auto-ducking, and a per-export fit override
- **Export progress bar** with **cancel** support — cancelling or a failed encode discards the partial file and never overwrites an existing output
- **Confetti when it's done** 🎉 — plus a *Show in folder* button

### Captions
- Import **.srt, .vtt, .ass** subtitle files alongside your media — they appear in the **Captions tab** of the left panel
- Editable **cue list** with per-cue start/end times and text
- **"+ Cue"** adds a cue at the playhead, **⬆ Import** loads a subtitle file, **✂ Split** breaks long cues into short punchy ones
- **One-click styles** (classic, bubble, bold, highlight, candy, clean) plus **pop / fade / slide-in animation**, sticker background colour and opacity, uppercase, outline, size and bottom margin
- Captions **render live in the preview** and are **burned into the exported video** (with automatic word-wrap and typographic-safe text handling)

### Voiceover Recording
- Click the **🎙 Voice** button in the transport bar to **record directly from your microphone** — a timer shows elapsed recording time; click again to stop
- The recording is saved automatically and **added as a clip on the voiceover track** (created on demand, so ducking can find it)
- Requires microphone permission

---

## Supported Formats

| Category | Formats |
|---|---|
| **Video (import)** | MP4, MOV, MKV, AVI, WebM, M4V, MPG, MPEG, WMV, FLV, TS, M2TS, 3GP, GIF (animated) |
| **Audio (import)** | MP3, WAV, AAC, M4A, FLAC, OGG, WMA, Opus |
| **Images (import)** | JPG, PNG, BMP, WebP, TIFF |
| **Subtitles (import)** | SRT, VTT, ASS, SSA |
| **Export** | MP4 (H.264/AAC), MOV (H.264/AAC), WebM (VP9/Opus), MP3 (audio only), WAV (audio only) |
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

FFmpeg is bundled with NovaCut Studio, so no additional media codecs or dependencies are needed.

---

## Getting Started

![NovaCut Studio start screen](docs/welcome.png)

Create your first promo in six steps:

1. **Pick a format** on the start screen — Shorts/Reels for vertical, YouTube for 16:9 — or press the format chip later to change it (titles and captions re-scale automatically).
2. **Import** your media — drag files onto the window or press `Ctrl+I`.
3. **Drag clips to the timeline** — place them on video and music tracks. Choose a **fit** mode per clip (whole frame / fill / blur fill) so landscape footage sits nicely in a vertical frame.
4. **Make it move** — add transitions by overlapping clips, or press `Ctrl+M` for a **beat-synced montage**, and `Ctrl+T` for a **title card**.
5. **Dress it up** — captions (style + animation), a brand watermark, markers and safe-zone guides.
6. **Export** — `Ctrl+E`, tick extra sizes if you post in several places, and render.

---

## Keyboard Shortcuts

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
| `Ctrl+M` | Auto montage |
| `Ctrl+T` | Title card |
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

---

## How Transitions Work

1. Place two clips on the **same track**.
2. Drag them so they **overlap by at least 0.1 seconds** — a transition appears automatically in the overlap region.
3. Click the **yellow diamond** on the transition to change its **type** (dissolve, wipe, zoom, etc.) or adjust its **duration**.
4. To remove a transition, **right-click** it and choose delete — the right-click menu also offers quick type changes and access to its properties (see below).

---

## Right-Click Menus

Context menus in NovaCut Studio put the most common editing actions one click away. What appears depends on what you right-click:

### Clips
- **Split at Playhead** — cut the clip at the current playhead position
- **Merge with Next** — join this clip with the adjacent clip to its right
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
- **Remove from Library**

---

## Export Guide

1. Press `Ctrl+E` or choose **Export**.
2. Choose the **output file location** and name.
3. Choose the **format** from the Format dropdown: **MP4, MOV, WebM** (video), or **MP3 / WAV** (audio only — the video encoder is skipped entirely, so audio-only exports are fast).
4. Pick a **resolution**: the creator sizes (YouTube 1080p, Shorts/Reels 9:16, IG Feed 1:1, IG Portrait 4:5, HD 720p), 4K, or a custom width × height (not applicable to audio-only formats).
5. Tick **“Also export the other checked sizes”** and select extra sizes to render the same edit for several platforms in one go — aspect changes use **blur fill** automatically.
6. Select a **frame rate**: 24, 25, 30, or 60 fps, or **match source** to your footage.
7. Select a **quality preset** (Low / Medium / High / Custom).
8. Optionally enable **loudness normalisation (−14 LUFS)** and **auto-ducking**, and force a **fit** mode for this render.
9. Click **Start export** and watch the progress bar; you can cancel at any time.

> **Note:** Render time depends on project length, resolution, and your computer's performance. A 1080p project typically renders faster than a 4K project. For fastest results, use **High** or **Medium** quality and export at the resolution your audience needs.

---

## Troubleshooting

| Problem | Solution |
|---|---|
| A file won't import or play | The codec may be unsupported. We recommend **H.264-encoded MP4** sources for best compatibility. |
| Clips show as missing after moving files | Move your media *before* starting a project. If files were moved, simply **re-import** them or relink via the media panel. |
| Export fails | Check that your **destination disk has enough free space** and that you have write permission to the folder. |
| No audio during playback | Make sure the **master volume** is not muted and the track's **mute** button is off. |
| Vertical video looks tiny in the middle | Set the clip's **Fit** to **Blur fill** (or press `F`) to fill the frame with a soft blurred background. |
| Preview is silent on a remote desktop | Some virtual machines have no audio output device; NovaCut keeps previewing silently instead of showing a black frame. |

---

## Automation CLI

NovaCut Studio includes a headless **automation CLI** so AI agents and scripts can operate the full editor without the GUI — import media, build timelines, add transitions and subtitles, set the project format, analyse beats, plan beat-synced montages, add markers/brand/mix settings, render preview frames, and export (including multi-size batches) — using the exact same project and export engine as the GUI, so CLI output is identical to what the GUI produces. Subtitles, transitions, captions styles and creator settings are fully supported headlessly; only voice recording is GUI-only (it needs a microphone).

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
- `montage --project P --shot 1.5 --beat --music music.mp3` — build a beat-synced promo montage track
- `marker --project P --add 3.5 --label hook` — add / rename / remove / clear timeline markers
- `brand --project P --media logo.png --corner br --scale 0.14` — pin a watermark logo
- `mix --project P --ducking true --loudnorm true --music 0.4` — finishing audio settings
- `export --project P --out O [--format mp4|...] [--quality high|medium|low] [--targets "youtube,shorts"]` — render the final video (one file per target)
- `frame --project P --at <sec> --out PNG` — render one preview frame headlessly for visual inspection

**Output contract:** exactly one JSON object on stdout (`{ok:true, command, data}` or `{ok:false, command, error, warnings:[...]}`); progress on stderr as JSON lines. Exit codes: `0` ok, `2` usage/validation error, `3` external tool failure. Projects use the native `.ncproj` format and modifying commands auto-save unless `--no-save`. The CLI runs locally with your permissions and never opens network ports.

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
  project-controlled values (colors, sizes, transition types) are validated before they reach the filter graph.

Run the automated suites (Node 24, no extra dependencies):

```powershell
npm test                        # store, validation, export-graph, CLI-contract, creator and UI-wiring suites
npm run check                   # syntax-check main/preload plus every ESM module
node tests/check-syntax.mjs     # parse-check every ESM module (DOM modules included)
node tools/export-smoke.mjs     # render 9 real exports (fit modes, titles, captions, ducking, brand)
```

The UI itself can be exercised without a human: start the app with a debug port and drive it over CDP
(`?dev=1` exposes `window.__novacut`).

```powershell
$env:NC_DEBUG_PORT='9333'; npx electron .
node tools/ui-flow.mjs 9333     # montage, title card, project round-trip and a real export
node tools/ui-shot.mjs 9333     # writes screenshots of every screen to tools/shots-ui/
```

## License

NovaCut Studio is released under the [MIT License](LICENSE).

The full license text is reproduced below for convenience.

Copyright © NovaCut. Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
