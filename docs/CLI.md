# NovaCut Studio — Automation CLI

NovaCut Studio ships with a **headless automation CLI** that lets AI agents and scripts operate the editor — import media, build a timeline, add transitions and subtitles, render preview frames, and export final video — without ever opening the GUI.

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
# From source / development checkout (recommended in development)
node cli/cli.mjs <command> [options]

# Installed app (PowerShell)
& "C:\Program Files\NovaCut Studio\NovaCut Studio.exe" --cli <command> [options]
```

The CLI accepts the same commands and options in both forms. All project files are `.ncproj` — the same format the GUI saves and loads, so a project edited by the CLI opens in the GUI and vice versa. Modifying commands **auto-save the project** unless you pass `--no-save` (see below).

> Development note: launching the GUI executable with `--cli` from a source checkout (`electron . --cli ...`) depends on the main process choosing the source paths; use `node cli/cli.mjs ...` in development.

> Packaged builds: the **installed** app and `dist/win-unpacked` forward arguments and stdout, so `"NovaCut Studio.exe" --cli <command>` behaves exactly like the dev CLI (verified exit codes 0/2). The single-file **portable** build does not forward argv/stdout; use the installed build for scripted automation.

---

## Output Contract

- **stdout carries exactly one JSON object** per invocation:
  - Success: `{ "ok": true, "command": "...", "data": { ... } }`
  - Failure: `{ "ok": false, "command": "...", "error": "...", "warnings": [ ... ] }`
- **Progress goes to stderr** as JSON lines only: `{ "type": "progress", "command": "export", "pct": 42, "seconds": 13.5 }`
  (Node's module-type warning is silenced by `renderer/js/package.json`, so stderr never mixes warnings into progress.)
- **Exit codes:**

| Code | Meaning | What to do |
|---|---|---|
| `0` | Success (also used by `validate` for a readable-but-invalid project — check `data.valid`) | Parse `data` from stdout. |
| `2` | Usage / validation error | Bad or missing argument, invalid value, missing file, locked track, unknown transition type, `speed`/`fps`/`width`/`height` ≤ 0, `frame --at` beyond the timeline, or an unknown flag on a strict command (`shorts`/`recipe`/`covers`/`library`/`bundle`). Fix the arguments and retry. |
| `3` | External tool failure | FFmpeg or ffprobe failed (missing file, codec, disk). Inspect `error` and `warnings`, then decide whether to retry. |

- Always parse **stdout as JSON** rather than matching text.
- When `ok:false`, the `warnings` array often carries partial diagnostics (e.g. which import files were skipped and why).

---

## Commands

| Command | Key options | Returns (`data`) |
|---|---|---|
| `help` | — | Available commands, usage, notes. |
| `new` | `--out P` `[--no-save]` | `{ out, name, saved }`. Creates a new empty `.ncproj` at `P` (not written with `--no-save`). |
| `status` | `--project P` | `{ name, width, height, fps, duration, tracks[], clips[], media[], subtitles[], subtitleCount, preset, markers[], brand, mix, beats, warnings[] }`. |
| `validate` | `--project P` | `{ valid, errors[], warnings[] }`. Repairs are reported as warnings; unreadable files exit `2`. |
| `import` | `--project P` `--files "a,b,c"` | `{ imported: [{ id, name, kind, duration, width, height }], skipped: [{ file, reason }], count }`. Paths are resolved to absolute local paths. |
| `add` | `--project P` `--media <nameOrId>` `--at <sec>` `[--track video\|audio\|first\|id]` | `{ clipId, start, trackName }`. |
| `split` | `--project P` `--clip <id>` `--at <sec>` | `{ newClipId, clipIds: [firstId, secondId] }`. |
| `trim` | `--project P` `--clip <id>` `--start <sec>` `--end <sec>` | `{ clipId, start, duration }` (minimum duration 0.1 s). |
| `move` | `--project P` `--clip <id>` `--to <sec>` `[--track <id>]` | `{ clipId, start, trackId }`. Incompatible or locked targets exit `2`. |
| `props` | `--project P` `--clip <id>` `[--speed --volume --opacity --muted --fade-in --fade-out --scale --rotation --x --y --title --title-on --title-size --fit contain\|cover\|blur\|stretch]` `[--chroma-on true\|false --chroma-color #RRGGBB --chroma-similarity 0..1 --chroma-blend 0..1 --chroma-bg-media <nameOrId\|none> --chroma-bg-color #RRGGBB]` | Updated clip properties (`speed, volume, opacity, muted, fadeIn, fadeOut, transform, title`). `--speed` must be > 0. The chroma flags merge into the clip's `chroma` state (partial flags keep the rest). |
| `transition` | `--project P` `--clip <id>` `--type <fade\|fadeblack\|wipeleft\|...\|zoomin>` `[--duration]` | `{ clipId, transition }`. Type is validated against the 16 supported types; duration is clamped to the available overlap. |
| `delete` | `--project P` `--clip <id>` | `{ deleted }`. A locked track exits `2` and leaves the clip untouched. |
| `subtitle-import` | `--project P` `--file F.srt\|vtt\|ass` | `{ file, imported, skipped, subtitleCount }`. |
| `subtitle-add` | `--project P` `--start` `--end` `--text` | `{ subtitleCount }`. |
| `subtitle-list` | `--project P` | `{ cues: [{ id, start, end, text }], count }`. |
| `transcript-import` | `--project P` `--file F.json` | `{ imported, cues, warnings }`. Snaps caption words onto a whisper-style word-timing JSON (`[{word,start,end}]`, `{words:[...]}` or `{alignment:{words:[...]}}`); greedy match in timeline order, times are timeline seconds as-is. `imported` counts the cues that received timings; unmatched words become warnings. |
| `transcript-clean` | `--project P` `[--fillers "en,zh"\|csv-list]` `[--min-pause S]` `[--pad S]` `[--dry-run]` `[--no-save]` | `{ words: { wordCount, cueCount, clipCount, fillerCount }, cutCount, removedSec, fillers: [{ from, to, filler, start, end, confidence }], warnings }`. The text-based editing core: builds the transcript model from the caption cues, detects filler words and long pauses and cuts them out of the timeline like autocut cuts silences (ripple, min-fragment merge). FFmpeg-free; exit 2 when the project has no transcript words. |
| `transcript-search` | `--project P` `--query "..."` `[--media <nameOrId>]` `[--limit N]` `[--whole-word]` | `{ query, hits: [{ mediaId, clipId, time, text, context, score }], warnings, indexedMedia[], unindexedMedia[] }`. READ-ONLY spoken-word footage search over the captioned media: ranked cue-level hits — every query term must match (whole-word matches outrank substring; diacritic/case tolerant; CJK matches by substring inside the word atom); `context` is an ~12-word snippet with `*term*` markers. Media without cues cannot be searched. Exit 2 on an unknown `--media` or a junk `--limit`. |
| `feedback-import` | `--project P` `--file F.json` `[--dry-run]` `[--no-save]` | `{ imported, comments, warnings, markersAdded, commentsAdded, commentsSkipped }`. Ingests a Review & Feedback Lite file (`{format:"novacut-review",version:1,comments:[...]}`): comments are clamped to the timeline and attached twice — as 💬 jump markers AND full-fidelity `project.comments` entries (annotations matched pinId → exact time → nearest comment); re-imports dedupe on time + author + text (skipped entries are counted, never silent). |
| `export` | `--project P` `--out O` `[--format mp4\|mov\|webm\|mp3\|wav]` `[--width --height --fps --quality high\|medium\|low]` `[--targets "youtube,shorts,square"]` `[--loudnorm true\|false]` `[--ducking true\|false]` `[--fit contain\|cover\|blur\|stretch]` `[--encoder nvenc\|qsv\|h264_amf\|h264_vaapi\|h264_videotoolbox\|libx264\|auto\|x265\|hevc\|svt-av1\|libaom-av1\|hevc_nvenc\|av1_nvenc\|hevc_qsv\|av1_qsv\|hevc_amf\|av1_amf ...]` `[--encoder-preset <per-family>]` `[--benchmark]` | `{ out, seconds, exitCode: 0, outputs: [{ out, label, width, height, fps, seconds }], benchmark?, warnings[] }`; streams progress to stderr. Batch targets write `<name>.<targetId>.mp4` and use `blur` fit when the aspect ratio changes. `--encoder auto` ranks the best hardware H.264 encoder available (x264 fallback); an encoder that is not compiled in or fails at runtime falls back to `libx264` with a warning — the export never fails because of encoder choice. `--benchmark` times the primary render and adds `data.benchmark { encoder, elapsedMs, fps, sizeBytes, speedupVsSoftware }`. |
| `frame` | `--project P` `--at <sec>` `--out PNG` `[--width W] [--height H] [--fps N] [--quality low\|medium\|high]` | `{ png, seconds, warnings[] }`. `--out` must end in `.png`; `--at` must be inside the timeline. Width/height default to the project frame; text scales to the requested frame. |
| `preset` | `--project P` `--name <youtube\|shorts\|square\|portrait\|landscape720>` **or** `[--width --height --fps]`; `--list` without `--project` | `{ preset, width, height, fps, aspect }`. Titles, captions and watermark margins are re-scaled to the new frame. `--list` returns `{ presets[], targets[] }`. |
| `marker` | `--project P` `--add <sec> [--label text]` \| `--rename <id> [--label]` \| `--remove <id>` \| `--clear` | `{ added?, removed?, renamed?, markers: [{ id, time, label }], count }`. |
| `brand` | `--project P` `[--on true\|false] [--media <nameOrId\|none>] [--corner tl\|tc\|tr\|ml\|mr\|bl\|bc\|br] [--scale 0..1] [--margin px] [--opacity 0..1]` | The stored `brand` object plus the resolved `media` name. `--media` must be an image; setting it turns the watermark on. |
| `mix` | `--project P` `[--ducking true\|false] [--loudnorm true\|false] [--music 0..2] [--voice 0..2]` `[--noise-remove true\|false] [--voice-preset podcast\|punchy\|asmr\|none]` | The stored `mix` object. `--noise-remove` adds FFmpeg `afftdn` denoising to every audio track; `--voice-preset` applies a fixed voice chain (podcast / punchy / asmr) before ducking. |
| `sfx` | `--list` \| `--generate --id <whoosh\|pop\|ding\|rise\|click\|swipe> --out W.wav [--volume 0..1]` | `{ sfx: [...] }` or `{ id, out, seconds }`. Synthesizes a sound-effect WAV locally with FFmpeg lavfi (no downloads). `--out` is required for generation. |
| `tts` | `--text "..." --out W.wav [--voice "Name"] [--rate -10..10] [--pitch -10..10]` | `{ out, voice, usedVoice, fellBack, rate, pitch, warnings[] }`. Narration via Windows SAPI (no project needed; Windows only — exit 2 elsewhere). `--out` is required and must be `.wav`; text over 5000 characters truncates with a warning; an uninstalled voice falls back to the default with a warning; pitch rides a local FFmpeg pass that keeps the duration. |
| `beats` | `--project P` `[--media <nameOrId>] [--max-seconds N]` | `{ media, bpm, beats, onsets, duration, sampleRate }`. Decodes the audio with FFmpeg and caches the grid in the project so `montage --beat` can use it. |
| `montage` | `--project P` `[--media "a,b,c"]` `[--shot 2]` `[--transition fade]` `[--transition-duration 0.35]` `[--beat]` `[--music <nameOrId>]` `[--duration sec]` `[--track-name "Promo"]` | `{ track, trackId, shots, total, beatSynced, clips, music }`. Builds a new video track of shots (optionally cut exactly on the cached beat grid) and drops the music bed underneath. Without `--duration` the montage fills the music length, otherwise one pass over the clips. |
| `silence` | `--project P` `--media <nameOrId>` `[--threshold-db N]` `[--min-silence S]` `[--presets talkinghead\|vlog\|podcast]` | `{ media: { id, name }, thresholdDb, minSilenceSec, silences: [{ start, end, duration }] }`. Read-only FFmpeg `silencedetect` analysis of one media file; times are source seconds. `--presets` layers a sensitivity preset (talkinghead −25 dB/0.35 s aggressive · vlog −35 dB/0.5 s moderate, the defaults · podcast −45 dB/0.8 s conservative); explicit flags override the preset. |
| `autocut` | `--project P` `[--track <id\|name\|kind>]` `[--threshold-db N]` `[--min-silence S]` `[--pad S]` `[--max-cut S]` `[--presets talkinghead\|vlog\|podcast]` `[--list]` `[--dry-run]` `[--no-save]` | `{ dryRun, cuts, removedSec, durationBefore, durationAfter, ops[], warnings[] }`. The talking-head cleanup: detects silences in every clip's media (once per file), plans ripple trims — cut clips become contiguous fragments — and applies them unless `--dry-run`. Same engine and results as the GUI's ✂ Auto Cut dialog. `--presets` layers a sensitivity preset (flag > preset > default); `--list` previews the review list (one entry per planned cut) without applying or saving; media `protectedPauses` (GUI-marked never-cut regions, ± pad) are skipped with a warning. |
| `scenes` | `--project P` `--media <nameOrId>` `[--threshold 0..1]` | `{ media: { id, name }, threshold, scenes: [{ time, score }] }`. Read-only scene-change detection (FFmpeg `select='gt(scene,T)',showinfo`); `time` is source seconds, `score` is `null` on FFmpeg builds that don't expose scene scores. |
| `shorts` | `--project P` `[--count 3]` `[--target-sec 50]` `[--min-sec 15]` `[--max-sec 90]` `[--scenes true\|false]` `[--silences true\|false]` `[--materialize]` `[--export-queue]` `[--fit blur\|cover]` `[--dry-run]` `[--no-save]` `[--out plan.json]` | `{ dryRun, summary: { count, totalSec, avgScore }, shorts: [{ start, end, duration, score, reasons[], suggestedTitle, clips[] }], materialized?, jobs?, warnings[] }`. Read-only highlight scoring (markers, scene density, beat alignment, silence penalties) planning non-overlapping Shorts. Fast + ffmpeg-free by default (uses the project scene cache); `--scenes/--silences true` re-run FFmpeg detection per clip media. `--materialize` applies each planned short as its own new 9:16 reframe track (fit from the plan — `blur` by default when the aspect differs from 1080×1920, `--fit` overrides); `--export-queue` emits per-short export job specs into `data.jobs` (queue execution stays GUI-side). Plain planning never writes the project. `--out` writes the plan JSON (must end `.json`). |
| `recipe` | `--list` \| `--check F.ncrecipe` \| `--run F.ncrecipe --project P [--dry-run] [--no-save]` | `{ recipes[], schema }` / `{ valid, errors[], warnings[] }` / `{ recipe, steps, results[], warnings[], durationBefore?, durationAfter? }`. Runs declarative `.ncrecipe` JSON edits (ordered mutator ops: preset/import/add/split/trim/move/props/transition/delete/subtitle-*/marker/brand/mix/autocut + recipe-only subtitle-style; `props` supports `scope:'all'` wildcards). `--check` is strict (exit 2 lists every validation error); `--run` auto-saves, fail-fast at the first bad step; `--dry-run`/`--no-save` chain steps against a throwaway copy and never write the project. Builtins: `vertical-reframe-pack`, `caption-punchy-pack`, `clean-audio-pack`, `shorts-repurpose-pack` — all ffmpeg-free and id-free (the shorts pack runs on ANY project: no plannable highlights simply creates no tracks). |
| `covers` | (no project) `[--template bold-banner\|face-circle\|arrow-callout\|split-compare\|big-number]` `[--size youtube\|shorts\|igSquare\|igPortrait]` `[--headline --subtext --caption --before --after --number]` `[--palette <candy\|mint\|sunset\|ocean\|grape\|midnight\|json>]` `[--variant N]` `[--variants 1..5]` | `{ mode, plan, fileName, warnings }` or `{ mode: "variants", count, variants: [{ name, fileName, plan }], warnings }`. Cover Studio plans — deterministic, PROJECT-FREE, nothing is ever written (covers are deliverables, not project state); text fields are capped/repaired with warnings; `--variants 1..5` emits the A/B set instead of one plan. |
| `chapters` | `--project P` `[--format md\|txt]` `[--out F]` `[--handle H]` `[--tags "a,b"]` | `{ chapters: [{ time, title }], description, warnings, format, out? }`. Turns the project markers into upload chapters (sorted, `mm:ss` / `hh:mm:ss` timecodes, blank labels become "Chapter N", junk markers skipped) + the upload description skeleton (title, chapters block, handle/link placeholders, optional Tags line, sponsor-disclaimer slot when a 🤝 sponsor marker exists). READ-ONLY; `--out` writes the description text, otherwise data-only; `--format` other than md\|txt exits 2. |
| `audio-for-asr` | `--project P` `--media <nameOrId\|all>` `--out W.wav` | `{ out (string\|string[]), media: [{ id, name, out }], sampleRate, channels, warnings }`. Exports the speech audio as a 48 kHz mono WAV (pcm_s16le) for an EXTERNAL local ASR (whisper etc.) — no model is bundled, the wav is the hand-off. `--media all` selects every media on voice-role tracks; several usable media render one wav each (`<stem>-N.wav`), a single media writes exactly to `--out`. Exit 2 on usage problems, 3 on ffmpeg failure. |
| `library` | `--list --engine <id>` `[--library-dir D]` \| `--apply --project P --engine <id> --entry <id\|name>` `[--targets csv]` `[--library-dir D]` `[--dry-run]` `[--no-save]` | list: `{ engine, source, dir?, file?, entries[], count, warnings[] }`; apply: the per-engine result plus `saved` (false for `--no-save`/`--dry-run`). The headless library surface over the nine engines (looks / luts / textTemplates / textPresets / gradeRecipes / chains / recipes / templates / presets): the six file engines load STRICTLY from `--library-dir` (or `NOVACUT_LIBRARY_DIR` — the CLI never guesses a userData path; a missing dir/file is exit 2), templates/presets/recipes are engine-owned catalogs. Apply matrix (never faked): looks/luts/textTemplates/textPresets/gradeRecipes ride the engines' group-apply functions; chains compose via `chainToPatch` and replay through the recipe path (the GUI's unsupported-ops boundary mirrored); recipes replay the built-in packs; presets apply as the project-level caption-style patch; **templates REFUSE** with a precise reason. `--targets` restricts the clip targets (default: every clip on unlocked tracks; locked tracks stay untouched with a warning). `--no-save` replays against a throwaway copy and never writes the project (like `--dry-run`, but the result reports `dryRun:false, saved:false`). |
| `bundle` | `--export --library-dir D --out B [--engines csv] [--creator label]` \| `--import --in B [--library-dir D] [--apply]` | `{ out\|in, libraryDir?, engines?, manifest?, report: { ok, accepted, rejected[], warnings[] }, landed?, notLanded? }`. The preset interchange surface (riding `renderer/js/presetio.js`): **export** assembles the six file engines' libraries into one versioned JSON bundle (per-entry validation on the way out; the no-local-paths rule refuses machine-specific paths with a reason; a missing library file is skipped WITH a warning, a corrupt file is exit 2; writes ONLY the `--out` deliverable). **import** DEFAULT mode is the REPORT (nothing is written; structural breakage is exit 2 with every error listed); `--apply` LANDS the accepted entries into the library files — all-or-nothing per engine, existing identities skipped + reported, re-imports never overwrite, engine-owned catalog entries ride `data.notLanded` with a precise reason. |

---

## Recommended Agent Loop

The CLI is designed for a tight feedback loop. A typical agent session:

```text
1. LOAD      status   → understand the current project (tracks, clips, duration)
2. MUTATE     add / split / transition / props / subtitle-*  → build or refine the edit
3. VALIDATE   validate → read valid/errors/warnings (repairs, overlaps, missing media)
4. PROBE      export a low-quality draft, or render `frame` PNGs at key timestamps
5. INSPECT    read the JSON feedback and look at the PNG(s)
6. ADJUST     fix whatever the feedback revealed → go back to 2
7. FINAL      export at full quality
```

### Concrete Example Session

```text
# 1. Start a project and import media (paths are stored absolute)
node cli/cli.mjs new --out C:\edit\promo.ncproj
node cli/cli.mjs import --project C:\edit\promo.ncproj --files "C:\media\intro.mp4,C:\media\product.mp4"
```

```json
{ "ok": true, "command": "import",
  "data": { "count": 2,
    "imported": [
      { "id": "m1", "name": "intro.mp4", "kind": "video", "duration": 12.4, "width": 1920, "height": 1080 },
      { "id": "m2", "name": "product.mp4", "kind": "video", "duration": 31.0, "width": 1920, "height": 1080 } ],
    "skipped": [] } }
```

```text
# 2. Place clips, trim the intro, add a transition and a title
node cli/cli.mjs add --project C:\edit\promo.ncproj --media intro.mp4 --at 0 --track first
node cli/cli.mjs trim --project C:\edit\promo.ncproj --clip c1 --start 0 --end 5
node cli/cli.mjs add --project C:\edit\promo.ncproj --media product.mp4 --at 4.5 --track first
node cli/cli.mjs transition --project C:\edit\promo.ncproj --clip c1 --type fade --duration 0.5
node cli/cli.mjs props --project C:\edit\promo.ncproj --clip c2 --title "NovaCut Promo" --title-on true --title-size 64
```

```text
# 3. Split a clip at 2 s (returns both ids)
node cli/cli.mjs split --project C:\edit\promo.ncproj --clip c2 --at 2
```

```json
{ "ok": true, "command": "split",
  "data": { "newClipId": "c4", "clipIds": ["c2", "c4"] } }
```

```text
# 4. Check the edit is structurally sound
node cli/cli.mjs validate --project C:\edit\promo.ncproj
```

```json
{ "ok": true, "command": "validate",
  "data": { "valid": true, "errors": [], "warnings": [] } }
```

```text
# 5. Visually inspect a frame at t=6s before committing to a full render
node cli/cli.mjs frame --project C:\edit\promo.ncproj --at 6 --out C:\edit\check.png

# 6. Draft export at low quality to sanity-check pacing
node cli/cli.mjs export --project C:\edit\promo.ncproj --out C:\edit\draft.mp4 --quality low

# 7. Final export
node cli/cli.mjs export --project C:\edit\promo.ncproj --out C:\edit\promo.mp4 --format mp4 --quality high --fps 30
```

The agent then opens (or feeds to a vision model) `check.png`, sees the title placement is wrong, fixes it with `props ... --x 960 --y 540`, re-renders the frame, and only then runs the final export.

### Creator promo session (vertical + beat-synced)

```text
# 1. Vertical project, import the shoot + the music, add a logo
node cli/cli.mjs new    --out C:\edit\reel.ncproj
node cli/cli.mjs preset --project C:\edit\reel.ncproj --name shorts
node cli/cli.mjs import --project C:\edit\reel.ncproj --files "C:\footage\a.mp4,C:\footage\b.mp4,C:\footage\logo.png,C:\music\track.mp3"

# 2. Tempo + beat grid, then a montage cut on those beats with the music underneath
node cli/cli.mjs beats   --project C:\edit\reel.ncproj --media track.mp3
node cli/cli.mjs montage --project C:\edit\reel.ncproj --shot 1.5 --beat --music track.mp3 --track-name "Reel cut"

# 3. Finishing touches: captions style, watermark, markers, ducking + loudness
node cli/cli.mjs subtitle-import --project C:\edit\reel.ncproj --file C:\footage\captions.srt
node cli/cli.mjs brand  --project C:\edit\reel.ncproj --media logo.png --corner tr --scale 0.12 --opacity 0.85
node cli/cli.mjs marker --project C:\edit\reel.ncproj --add 0.5 --label hook
node cli/cli.mjs mix    --project C:\edit\reel.ncproj --ducking true --loudnorm true --music 0.4

# 4. One render for every platform
node cli/cli.mjs export --project C:\edit\reel.ncproj --out C:\edit\reel.mp4 --targets "youtube,square" --quality high
```

### Talking-head cleanup (auto cut)

```text
# 1. See what the detector finds before touching the edit
node cli/cli.mjs new     --out C:\edit\talk.ncproj
node cli/cli.mjs import  --project C:\edit\talk.ncproj --files "C:\footage\take3.mp4"
node cli/cli.mjs add     --project C:\edit\talk.ncproj --media take3.mp4 --at 0
node cli/cli.mjs silence --project C:\edit\talk.ncproj --media take3.mp4 --threshold-db -35 --min-silence 0.6

# 2. Preview the plan, then apply it (cuts become contiguous fragments, rippled left)
node cli/cli.mjs autocut --project C:\edit\talk.ncproj --dry-run
node cli/cli.mjs autocut --project C:\edit\talk.ncproj --min-silence 0.5 --pad 0.12

# 3. Tighten the pace further with a beat-synced montage of the best takes
node cli/cli.mjs beats   --project C:\edit\talk.ncproj --media music.mp3
node cli/cli.mjs export  --project C:\edit\talk.ncproj --out C:\edit\talk.mp4 --targets "youtube,shorts"
```

---

## Limits & validation

Project files are validated and normalized on every load (`renderer/js/validate.js`), in the GUI and the CLI alike. Repairs never crash a load; they are reported as `warnings` (in `validate` output and in `data.warnings` of `status`/`export`/`frame`).

- **Size limits:** ≤ 64 tracks, ≤ 5000 media items, ≤ 5000 clips and ≤ 5000 subtitle cues per project. Exceeding a limit is an error (exit `2`).
- **Time limit:** times (`start`, `inPoint`, `duration`, `--at`, `--to`, `--start`, `--end`) are clamped to `0 .. 1e7` seconds; a negative or absurd `--at` is rejected (exit `2`).
- **Media paths must be local and absolute** (`C:\dir\file`, `C:/dir/file`, `\\server\share\file`, `/posix/path`). Remote URLs (`http://`, `rtmp://`, ...), control characters and relative paths are dropped with a warning, and clips referencing dropped media are dropped too. `import` resolves `--files` to absolute paths for you. Media duration must be in `(0, 86400]` seconds.
- **Clips:** `start >= 0`, `duration > 0`, `speed > 0`, `inPoint >= 0`; numeric strings are coerced, out-of-range values clamped, and clips with non-numeric timing, non-positive duration/speed or an unknown `mediaId` are dropped with a warning. Duration is clamped to the remaining media (`media.duration - inPoint`).
- **Defaults:** missing `transform`, `title`, fade, volume, opacity, `muted` and `transition` fields are filled in.
- **Ids:** duplicate or missing ids are regenerated (with a warning); `__proto__`, `constructor` and `prototype` keys are rejected.
- **Overlaps and transitions:** overlapping clips are reconciled — an overlap of at least 0.1 s becomes a transition whose duration is clamped to `min(overlap, previous.duration, next.duration)`; a smaller overlap pushes the later clip forward. The last clip on a track never carries a transition, and unknown transition types fall back to `fade`.
- **Subtitles:** cues with non-numeric times are dropped; `end > start` is enforced (inverted cues are repaired with a warning).

### Saves, atomicity and concurrency

- Every modifying command writes `<project>.tmp` and then renames it over the project, so a killed process never leaves a truncated `.ncproj`.
- Writes are serialized with a `<project>.lock` file and a read-modify-write cycle: two simultaneous CLI invocations (e.g. concurrent `import`s) queue up instead of overwriting each other, so no media is lost. A lock older than 60 s is treated as stale and removed automatically; delete the `.lock` file by hand if a crashed process left one behind.
- `--no-save` is a boolean flag: `--no-save`, `--no-save true` and `--no-save=true` skip the write; `--no-save false` and `--no-save=false` save. `new` honours `--no-save` too (nothing is created on disk).
- Failed commands never write: validation happens before the file is touched.

---

## Exit Codes & Error Handling

- **Exit code 2 (usage/validation error):** the command itself was malformed — missing value, nonexistent clip/track id, bad timestamp, unknown transition type, `speed`/`fps`/`width`/`height` ≤ 0, `frame --at` beyond the timeline, a `.png` requirement for `frame`, a locked track on `delete`/`move`/`add`, an unknown flag on a strict command, or an `import` where no file could be reached at all. A duplicate-only import is an idempotent success (`imported: []`, `count: 0`) — it adds nothing and is not a usage error.
- **Exit code 3 (external tool failure):** FFmpeg or ffprobe failed — e.g. a source file disappeared, a codec is unsupported, or the output disk is full. Read `error` and the `warnings` array, address the underlying condition (re-import missing media, free disk space, pick a different format), then retry.
- `validate` exits `0` whenever the project file can be read; inspect `data.valid`, `data.errors` and `data.warnings` to decide what to fix. Unparseable JSON or a missing project file exits `2`.
- When `ok:false`, `warnings` often contains partial diagnostics (e.g. which clips overlap) even though the overall result failed.

---

## Notes

- **One codebase.** The CLI imports the exact same core modules as the GUI (`renderer/js/store.js`, `exporter.js`, `subtitles.js`, `validate.js`, `presets.js`, `beat.js`, `montage.js`) — there is no separate "headless" implementation. The same `.ncproj` files, encodes, transitions and subtitles are produced, subject to the validation limits above.
- **Fonts for burned-in text.** The rounded OFL fonts live in `renderer/assets/fonts`; the CLI points FFmpeg's `drawtext` at them automatically. Override the directory with `NOVACUT_FONTS` if you deploy the CLI elsewhere (the packaged build ships them as `cli/assets/fonts`).
- **Subtitles, transitions and creator settings are fully supported headlessly.** Import `.srt`/`.vtt`/`.ass`, add and list cues, create every transition type, set the format preset, detect beats, plan a montage, pin a watermark and tune the mix.
- **Beat detection** decodes the track to mono 16 kHz PCM with FFmpeg (first 300 s by default; `--max-seconds` overrides) and caches `{ bpm, times, mediaId }` in the project, so `montage --beat` works offline afterwards.
- **Voice recording is GUI-only.** It requires a live microphone device, which a headless process cannot provide.
- **Large filter graphs** are written to a temporary script file (`-filter_complex_script`) so Windows' 32 767-character command-line limit is never hit, and long titles/subtitles are rendered through temporary UTF-8 text files so apostrophes and quotes survive.
- **Temporary files** live under `os.tmpdir()` and are deleted when the command finishes.

---

## Security

The CLI runs **locally with the user's own permissions** and never opens network ports. It reads and writes only the files you point it at (projects, media, exports). There is no background service, no remote control channel, and no data leaves the machine unless you explicitly export to a network-mounted path.
