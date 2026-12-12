# NovaCut Studio — Getting Started

Your first 30 minutes: install the app, make a first cut, add captions, check the delivery
specs, review, export, and archive the project. Everything below happens inside the app —
no media files are required until step 3, and the fast path (step 2) needs none at all.

NovaCut Studio is a local-first desktop editor for Windows: everything it does — proxies,
captions, exports, archives — runs on your machine with the bundled FFmpeg engine. Nothing
is uploaded, there are no subscriptions, and your projects stay your own `.ncproj` files.

---

## 1 · Install and launch (minutes 0–3)

1. Run the **NovaCut Studio setup** (per-user install — no admin rights needed, desktop
   shortcut created), or use the **portable executable** — no installation required.
2. FFmpeg is bundled, so there are no codecs or dependencies to install.
3. Launch the app. The start screen opens: your recent projects, the sample gallery, and
   the **Load sample project** button.

A guided tour offers to walk you through the app on first launch — take it, skip it, or
restart it anytime from **Shortcuts & tips** (`F1`). You don't need it to follow this
guide.

## 2 · The fast path: pick a starter (minutes 3–5)

The start screen's **"1 · What are you making?"** section is a gallery of five curated
starters — real projects built from generated content only (canvas-drawn cards, caption
cues, markers, the project name), with **zero imported files**:

| Starter | Shape | What it builds |
|---|---|---|
| **Podcast intro** | 16:9 | intro + hook cards, an opening caption, a chapter marker |
| **Reels promo** | 9:16 | hook, title and call-to-action cards with confetti, two caption lines, a marker |
| **Tutorial intro** | 16:9 | title + topic cards, two caption lines, a topic marker |
| **Shorts montage** | 9:16 | four beat-sized cards, a caption line, two markers for the drops |
| **Product showcase** | 9:16 | hook, two feature cards, a confetti call-to-action, two caption lines, a marker |

One click builds the project and opens it in the editor, so you can immediately see how
cards, captions and markers behave on a real timeline — then swap in your own footage.
Loading a starter over unsaved work asks you in-app first (discard & load, or cancel).
Build progress rides the status line; a failure tells you what happened.

The toolbar's **🎁 Gallery** button is the same gallery from inside a project — loading a
starter there creates a new project, exactly like the start screen. The older single
**Load sample project** button keeps working beside the gallery.

> Working through a real edit instead? Continue at step 3.

## 3 · Import your media (minutes 5–10)

- Press `Ctrl+I` or **drag files onto the window** — video, audio, image and subtitle
  files all import.
- Imported media lands in the **media bin** (left panel). Hover an item to tag it
  (🏷 chips), rate it (★) or attach search keywords — the organization tools scale to
  large libraries (smart albums, media-bin grouping, a disk report that finds orphaned
  and missing files).
- If a file goes missing later, the **📦 Disk report** lists it with a **🔗 Relink**
  button — point it at a replacement file.

## 4 · Make your first cut (minutes 10–16)

- Drag media from the bin onto the **timeline** (video and audio tracks). Clips snap to
  clip edges and the playhead while you drag.
- **Split** a clip with the razor tool (`R`) or **split at the playhead** (`Ctrl+K`);
  **trim** it in the Inspector (Start / Duration fields) or by dragging its edges.
- **Delete** removes a clip; the context menu and the toolbar carry ripple delete and
  close-gap for tidying the timeline.
- Dead air in a talking-head recording? **Auto Cut** (`Ctrl+Shift+X`) detects silences,
  shows them as a review list you can keep or skip, and ripples the trims — protected
  pauses are never cut.
- **Transitions** appear automatically when two clips on the same track overlap by at
  least 0.1 s — click the yellow diamond to change the type or duration.
- Every edit is one undo step (`Ctrl+Z`, 60 steps deep).

The **first-run checklist** strip above the timeline tracks exactly this path — import →
trim/split → caption → export — with per-step done states, a "what's next" hint and a
progress pill. It's optional: dismiss it with the ✕ once and it stays away.

## 5 · Add captions (minutes 16–20)

- Open the **Captions** tab: **+ Cue** adds a caption at the playhead; **⬆ Import** loads
  `.srt` / `.vtt` / `.ass` files.
- Pick a one-click style (classic, bubble, bold, punchy, highlight, candy, clean), an
  animation, and a position. Type `*keyword*` inside a cue to emphasize it.
- **✂ Punchy** re-times long cues into short ≤5-word phrases; **⏱ word-level timing**
  estimates per-word timings from your audio locally (or imports whisper-style JSON) for
  karaoke-style highlighting.
- **⬇ Export** downloads the cue list as `.srt` or `.vtt` with the emphasis markup intact.

## 6 · Check your delivery specs (minutes 20–23)

Before you burn render time, the **export dialog** (`Ctrl+E`) grows a **Delivery platform**
picker — YouTube, YouTube Shorts, Instagram Reels / Stories / Feed, TikTok, X and Facebook
Feed — with a **conformance badge strip**: one chip per dimension (resolution, aspect
ratio, frame rate, quality, container, audio), mint = pass, butter = warn, red = fail,
each tooltip spelling out what that platform expects. **✨ Apply suggestion** lands the
platform's suggested shape on your settings in one explicit click — nothing changes
silently. The **📦 Publish pack** card renders a whole weekly bundle (masters, verticals,
subtitle files) and reports conformance per target.

## 7 · Review (optional, minutes 23–26)

The **💬 Review** dialog turns feedback into an editing loop: reviewers leave time-stamped
comments (author + label + up to 500 characters), and every comment becomes a pin you can
jump to, mark **Open / Resolved / Approved**, and walk through in time order with
**⏮ / ⏭**. Pins export as annotated frames and as a single contact sheet, and review JSON
files round-trip both ways (the headless twin is the CLI's `feedback-import`).

## 8 · Export (minutes 26–28)

- Choose the **output file**, **format** (MP4 / MOV / WebM / MP3 / WAV), **encoder**
  (Auto ranks your hardware — NVENC / QSV / AMF — with x264 fallback), **resolution**,
  **frame rate** and **quality**.
- Tick extra sizes to render the same edit for several platforms in one go (aspect
  changes use blur fill automatically), and set finishing touches (loudness target,
  auto-ducking) in the dialog.
- **Start export** closes the dialog and rendering continues in the **queue dock** —
  per-job progress, cancel one job or the whole queue, keep editing while it renders.
  Finished files get a **Show in folder** button.

## 9 · Archive the project (minutes 28–30)

Done with a project? The media panel's **📦 Archive** action (beside 📦 Disk) packs the
project plus every media file it references into **one deterministic local file** — a
backup, a machine move, or a hand-off to someone else:

- **Contents preview** shows what will ride along (the project + the referenced-media
  count + file/byte totals + the orphan-excluded count).
- **📦 Create archive** writes the bundle into the app's archives folder.
- The **bundle list** shows name, size and modified time per row — and every row carries
  a **🗑 delete** button behind an in-app confirmation. Deletion is permanent: the bundle
  file leaves the disk and cannot be recovered.
- **↩ Restore…** extracts a bundle and opens the **validation report** — an honest
  ok/not-ok banner plus the missing / extra / size-mismatch rows — and when media entries
  are missing it hands off to the relink wizard.

## Getting your bearings

- **The tour** (`F1` → restart it anytime) walks the v3 surface set: import, timeline,
  creator tools, multicam, covers, review, media management, archive, the language
  switcher, export — the delivery-spec and review-walkthrough details ride inside the
  export and review step copy.
- **The first-run checklist** (step 4) tracks the goal spine — import → trim/split →
  caption → export — plus optional side goals (multicam, covers, archive).
- **Rotating welcome tips** on the start screen rotate through the keyboard shortcuts,
  captions and the gallery.
- **Shortcuts & tips** (`F1`) is the cheat-sheet: every shortcut, the remappable core
  keys, and the help rows for every surface in the app.
- The UI ships in **six languages** (English, 繁體中文（臺灣）, 繁體中文（香港）, Español, Português (BR), हिन्दी)
  — the toolbar locale menu switches instantly.

## Where to go next

- **README** — the full feature list, keyboard shortcuts, export guide, troubleshooting.
- **[docs/CLI.md](CLI.md)** — the headless automation CLI (the same engine, no GUI).
- **[docs/AGENT-MCP.md](AGENT-MCP.md)** — drive the editor from an MCP agent client.
- **[docs/PERF.md](PERF.md)** — performance budgets and measured numbers.
- **[docs/LAUNCH.md](LAUNCH.md)** — release procedure, installer config, crash-log stance.
- **[docs/README-INDEX.md](README-INDEX.md)** — the map of every document.