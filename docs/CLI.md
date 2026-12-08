# NovaCut Studio — Automation CLI

NovaCut Studio ships with a **headless automation CLI** that lets AI agents and scripts operate the full editor — import media, build a timeline, add transitions and subtitles, render preview frames, and export final video — without ever opening the GUI.

---

## Why a CLI?

A graphical editor is built for human eyes and mouse; a CLI is built for programs. With the automation CLI:

- **AI agents can operate the editor programmatically.** An agent doesn't need vision-based clicking — it issues exact commands and gets exact results.
- **Structured feedback enables self-correction.** Every command returns machine-readable JSON. An agent can run `validate`, read the warnings, fix the problem, and re-check in a tight loop.
- **Preview frames make results inspectable.** The `frame` command renders a PNG at any timestamp, so an agent can literally *see* what the edit looks like at a given moment and iterate.
- **Deterministic, scriptable pipelines.** Whole edit jobs can be scripted, versioned, and replayed.

---

## Invocation

```text
# From source / development checkout
node cli/cli.mjs <command> [options]

# Installed app (PowerShell)
& "C:\Program Files\NovaCut Studio\NovaCut Studio.exe" --cli <command> [options]
```

The CLI accepts the exact same commands and options in both forms. All project files are `.ncproj` — the same format the GUI saves and loads, so a project edited by the CLI opens identically in the GUI and vice versa. Modifying commands **auto-save the project** unless you pass `--no-save`.

---

## Output Contract

- **stdout carries exactly one JSON object** per invocation:
  - Success: `{ "ok": true, "command": "...", "data": { ... } }`
  - Failure: `{ "ok": false, "command": "...", "error": "...", "warnings": [ ... ] }`
- **Progress goes to stderr** as JSON lines: `{ "type": "progress", "command": "export", "pct": 42, "seconds": 13.5 }`
- **Exit codes:**

| Code | Meaning | What to do |
|---|---|---|
| `0` | Success | Parse `data` from stdout. |
| `2` | Usage / validation error | Bad argument, missing file, invalid value. Fix the arguments and retry. |
| `3` | External tool failure | FFmpeg or the OS failed (missing file, codec, disk). Inspect `error` and `warnings`, then decide whether to retry. |

---

## Commands

| Command | Key options | Returns |
|---|---|---|
| `help` | — | List of available commands and usage. |
| `new` | `--out P` | Creates a new empty `.ncproj` at path `P`. |
| `status` | `--project P` | Project summary: tracks, clips, media, subtitles, duration. |
| `validate` | `--project P` | Warnings: overlapping clips, out-of-range clips, missing media. |
| `import` | `--project P` `--files "a,b,c"` | Probes each file and adds it to the media library; returns media ids. |
| `add` | `--project P` `--media <nameOrId>` `--at <sec>` `[--track video\|audio\|first\|id]` | Places a clip on the timeline; returns the new clip id. |
| `split` | `--project P` `--clip <id>` `--at <sec>` | Splits a clip at a time; returns the two new clip ids. |
| `trim` | `--project P` `--clip <id>` `--start <sec>` `--end <sec>` | Trims a clip to a source range. |
| `move` | `--project P` `--clip <id>` `--to <sec>` `[--track <id>]` | Moves a clip to a new time (and optionally track). |
| `props` | `--project P` `--clip <id>` `[--speed --volume --opacity --muted --fade-in --fade-out --scale --rotation --x --y --title --title-on --title-size]` | Reads or updates clip properties. |
| `transition` | `--project P` `--clip <id>` `--type <fade\|fadeblack\|wipeleft\|...\|zoomin>` `[--duration]` | Adds/sets a transition between overlapping clips. |
| `delete` | `--project P` `--clip <id>` | Removes a clip from the timeline. |
| `subtitle-import` | `--project P` `--file F.srt\|vtt\|ass` | Imports a subtitle file as cues. |
| `subtitle-add` | `--project P` `--start` `--end` `--text` | Adds one subtitle cue. |
| `subtitle-list` | `--project P` | Lists all subtitle cues. |
| `export` | `--project P` `--out O` `[--format mp4\|mov\|webm\|mp3\|wav]` `[--width --height --fps --quality high\|medium\|low]` | Renders the project to a video/audio file; streams progress to stderr. |
| `frame` | `--project P` `--at <sec>` `--out PNG` | Renders one preview frame headlessly to a PNG so an agent can visually inspect the result. |

---

## Recommended Agent Loop

The CLI is designed for a tight feedback loop. A typical agent session:

```text
1. LOAD      status   → understand the current project (tracks, clips, duration)
2. MUTATE     add / split / transition / props / subtitle-*  → build or refine the edit
3. VALIDATE   validate → read warnings (overlaps, out-of-range, missing media)
4. PROBE      export a low-quality draft, or render `frame` PNGs at key timestamps
5. INSPECT    read the JSON feedback and look at the PNG(s)
6. ADJUST     fix whatever the feedback revealed → go back to 2
7. FINAL      export at full quality
```

### Concrete Example Session

```text
# 1. Start a project and import media
node cli/cli.mjs new --out C:\edit\promo.ncproj
node cli/cli.mjs import --project C:\edit\promo.ncproj --files "C:\media\intro.mp4,C:\media\product.mp4"
```

```json
{ "ok": true, "command": "import",
  "data": { "imported": [
    { "id": "m1", "name": "intro.mp4", "duration": 12.4, "width": 1920, "height": 1080 },
    { "id": "m2", "name": "product.mp4", "duration": 31.0, "width": 1920, "height": 1080 } ] } }
```

```text
# 2. Place clips, trim the intro, add a transition and a title
node cli/cli.mjs add --project C:\edit\promo.ncproj --media intro.mp4 --at 0 --track first
node cli/cli.mjs trim --project C:\edit\promo.ncproj --clip c1 --start 0 --end 5
node cli/cli.mjs add --project C:\edit\promo.ncproj --media product.mp4 --at 4.5 --track first
node cli/cli.mjs transition --project C:\edit\promo.ncproj --clip c2 --type fade --duration 0.5
node cli/cli.mjs props --project C:\edit\promo.ncproj --clip c2 --title "NovaCut Promo" --title-on true --title-size 64
```

```text
# 3. Check the edit is structurally sound
node cli/cli.mjs validate --project C:\edit\promo.ncproj
```

```json
{ "ok": true, "command": "validate",
  "data": { "valid": true, "warnings": [] } }
```

```text
# 4. Visually inspect a frame at t=6s before committing to a full render
node cli/cli.mjs frame --project C:\edit\promo.ncproj --at 6 --out C:\edit\check.png

# 5. Draft export at low quality to sanity-check pacing
node cli/cli.mjs export --project C:\edit\promo.ncproj --out C:\edit\draft.mp4 --quality low

# 6. Final export
node cli/cli.mjs export --project C:\edit\promo.ncproj --out C:\edit\promo.mp4 --format mp4 --quality high --fps 30
```

The agent then opens (or feeds to a vision model) `check.png`, sees the title placement is wrong, fixes it with `props ... --x 960 --y 540`, re-renders the frame, and only then runs the final export.

---

## Exit Codes & Error Handling

- **Exit code 2 (usage/validation error):** the command itself was malformed — wrong flag, nonexistent clip id, bad timestamp. Fix the arguments and retry; retrying the *same* arguments will not help.
- **Exit code 3 (external tool failure):** FFmpeg or the OS failed — e.g. a source file disappeared, a codec is unsupported, or the output disk is full. Read `error` and the `warnings` array in the JSON, address the underlying condition (re-import missing media, free disk space, pick a different format), then retry.
- Always parse **stdout as JSON** rather than matching text; stderr is for progress lines only and may be empty.
- When `ok:false`, the `warnings` array often contains partial diagnostics (e.g. which clips overlap) even though the overall result failed.

---

## Notes

- **One codebase, identical output.** The CLI shares the exact same project and export engine as the GUI — there is no separate "headless" implementation. Anything the CLI produces is byte-identical in behavior to GUI output: the same `.ncproj` files, the same encodes, the same transitions and subtitles.
- **Subtitles and transitions are fully supported headlessly.** You can import `.srt`/`.vtt`/`.ass`, add and list cues, and create every transition type via CLI; they render and burn in exactly as in the GUI.
- **Voice recording is GUI-only.** It requires a live microphone device, which a headless process cannot provide. Everything else the GUI can do, the CLI can do.

---

## Security

The CLI runs **locally with the user's own permissions** and never opens network ports. It reads and writes only the files you point it at (projects, media, exports). There is no background service, no remote control channel, and no data leaves the machine unless you explicitly export to a network-mounted path.