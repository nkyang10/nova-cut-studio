# NovaCut Studio — Automation CLI contract review

**Scope:** `cli/cli.mjs` (599 lines) behaviour vs `docs/CLI.md` + README "Automation CLI" (`README.md:231-253`). Renderer internals reviewed only where the CLI contract depends on them (`renderer/js/{store,exporter,subtitles,util}.js`, `main.js` CLI branch).
**Method:** 255 executed CLI invocations (every matrix item in the brief), each captured to `review/artifacts/cli/results/<id>.json` with stdout, stderr and exit code. No project source, docs or `testmedia/` were modified.
**Artifacts:** `review/artifacts/cli/{run-matrix.mjs,extra-cases.mjs,special.mjs,dump-args.mjs,stats.mjs,analyze.mjs}`, `fixtures/`, `media/`, `out/`, `results/`, `logs/`.
**Environment:** node v24.22.3, Windows 10, ffmpeg/ffprobe-static, Electron dev tree + packaged `dist/win-unpacked`.

## Verdict

The stdout contract holds and the command surface is broad, but the CLI is **not safe for the documented agent loop**: several mutating commands return `ok:true` while doing nothing (locked-track delete, last-clip transition, minimum-duration transition), every transition type except `fade` renders as `fade`, two exit-code classes contradict the docs, and there is no atomic write or concurrency guard on `.ncproj`. Docs also promise JSON keys (`valid`, `imported`) that the implementation never emits.

## Contract statistics (verified by execution)

| Metric | Result |
|---|---|
| Invocations recorded | 255 — exit 0: **167**, exit 2: **75**, exit 3: **13**, timeouts: 0 |
| stdout = exactly one JSON object | **253/255** (2 failures: dev-mode `electron . --cli`, no JSON at all) |
| stdout parses as JSON on errors | 253/253 parseable runs |
| stderr = progress JSON lines only | **violated in 253/255**: 251 runs carry the 4-line Node module-type warning, the 2 dev-electron runs carry an `ERR_MODULE_NOT_FOUND` stack |
| `--no-save` leaves file byte-identical | 6/6 tested mutating commands (props/import/trim/delete/split/subtitle-add) — but `new` ignores it |
| Encode determinism (repeat export) | identical SHA256 (`X06`) |
| Packaged `NovaCut Studio.exe --cli help` | exit 0, valid JSON (works) |
| Dev `electron . --cli help` | **exit 2, no JSON** (broken) |

## Findings

| ID | Sev | Title | Location | Verified |
|---|---|---|---|---|
| CLI-01 | Critical | `delete` on a locked track reports success while the clip survives | cli/cli.mjs:442-450; store.js:323-347 | execution |
| CLI-02 | Critical | Every transition type except `fade` silently renders as `fade`; `--type` never validated | renderer/js/exporter.js:304-307,161-164; cli/cli.mjs:427-440 | execution |
| CLI-03 | High | `props --speed 0`/negative accepted → export dies with `Invalid array length`; `validate` reports clean | cli/cli.mjs:402; exporter.js:19-27 | execution |
| CLI-04 | High | `transition` on the last clip returns `ok:true` but transition is silently cleared | cli/cli.mjs:427-440; store.js:177-180 | execution |
| CLI-05 | High | `--duration 0.1` (the documented minimum) silently removes the transition (float rounding) | cli/cli.mjs:434-436; store.js:161-181 | execution |
| CLI-06 | High | Documented JSON keys do not exist: `validate.valid`, `import.imported`, split "two ids", `status.clips/subtitles`, `props` read mode | docs/CLI.md:94-118; cli/cli.mjs:263-369 | execution |
| CLI-07 | High | Exit-code contract broken: invalid fps/width → 3 (not 2); missing/probe-failed import file → 0 (not 2/3); frame out-of-range → 3 | cli/cli.mjs:315-342,491-545 | execution |
| CLI-08 | High | Dev-mode `electron . --cli` resolves `cli.mjs` inside the Electron dist dir → `ERR_MODULE_NOT_FOUND`, exit 2, no JSON | main.js:25-39 | execution |
| CLI-09 | High | Concurrent imports lose an update: both report `ok:true`, one media vanishes (5/5 trials) | cli/cli.mjs:315-341 | execution |
| CLI-10 | High | Non-atomic save: killed process leaves a 0-byte `.ncproj` (2/24 trials) | cli/cli.mjs:126-128 | execution |
| CLI-11 | Medium | `move --track` invalid/incompatible/locked is silently ignored while returning `ok:true` | cli/cli.mjs:385-395; store.js:204-226 | execution |
| CLI-12 | Medium | `add` ignores track lock and accepts image media on an audio track (clip can never render) | cli/cli.mjs:344-359; store.js:145-157,228-231 | execution |
| CLI-13 | Medium | Negative `--at/--to/--start` silently clamped to 0; `--at 1000000000` accepted | cli/cli.mjs:347,374,388 | execution |
| CLI-14 | Medium | Import accepts any extension (`.txt` video, `.srt` as media) and swallows ffprobe failure as exit 0 | cli/cli.mjs:315-341,160-166 | execution |
| CLI-15 | Medium | `--no-save` quirks: `new` ignores it; `--no-save false` skips saving; `--no-save=true` saves | cli/cli.mjs:126-128,255-261,61-76 | execution |
| CLI-16 | Medium | `--format` vs `--out` extension never checked: webm→`.mp4` writes mp4/vp9/opus, mp3→`.mp4` writes mp4, mp4→`.webm` leaves a 264-byte corrupt file | cli/cli.mjs:491-515 | execution |
| CLI-17 | Medium | Odd `--width 101` silently produces 100×1080 output | cli/cli.mjs:500-501 | execution |
| CLI-18 | Medium | `frame` does not enforce PNG: `--out x.mp4` writes an MP4 but returns `{png:...}`; at/beyond duration → exit 3 | cli/cli.mjs:517-545 | execution |
| CLI-19 | Medium | stderr is not "progress only": 4-line `MODULE_TYPELESS_PACKAGE_JSON` warning on 251/255 runs | package.json (no `"type":"module"`); cli/cli.mjs:20-22 | execution |
| CLI-20 | Medium | `subtitle-import` silently "repairs" inverted cues (5→2 becomes 5→5.5); `subtitle-add` accepts negative start | cli/cli.mjs:452-483; subtitles.js:37,52 | execution |
| CLI-21 | Medium | Docs overclaim GUI parity ("everything else the GUI can do") — no track ops, undo/redo, subtitle edit/remove, project settings, media removal | docs/CLI.md:146-148 | static |
| CLI-22 | Medium | `.ncproj` is not identical to GUI's: CLI rounds duration to 3 dp / fps to 2 dp, omits width/height for audio media (music 15.047 vs ffprobe 15.046531) | cli/cli.mjs:165-182 vs main.js:239-248 | execution |
| CLI-23 | Low | Comma in filename is unimportable; duplicate basenames create ambiguous media and `add` picks the first silently | cli/cli.mjs:318,348 | execution |
| CLI-24 | Low | `--key=value` syntax unsupported: optional flags silently ignored (`--track=audio` used `first`, `--quailty low` used medium) | cli/cli.mjs:61-76 | execution |
| CLI-25 | Low | Values beginning with `--` impossible: `--text "--x"` / `--title "--x"` fail as missing value | cli/cli.mjs:68 | execution |
| CLI-26 | Low | Corrupt projects leak raw JS errors (`state.project.tracks is not iterable`, `Cannot read properties of undefined (reading 'map')`, BOM JSON error) | cli/cli.mjs:113-124 | execution |
| CLI-27 | Low | `new --out` silently overwrites an existing file; directory target → raw `EISDIR` | cli/cli.mjs:255-261 | execution |
| CLI-28 | Low | Progress is sparse and never reaches 100 (single line, pct 99.1 for a 1.7 s export) | cli/cli.mjs:188-220 | execution |
| CLI-29 | Low | Numeric parser accepts hex (`--at 0x10` → start 16) | cli/cli.mjs:86-90 | execution |
| CLI-30 | Low | Packaged-mode stdout starts with a stray CRLF before the JSON object | main.js:37-44 | execution |

## Top findings — repro and observed output

**CLI-01 — locked-track delete lies.** `node cli/cli.mjs delete --project review/artifacts/cli/fixtures/locked.ncproj --clip <clipId>`
→ exit 0, `{"ok":true,"command":"delete","data":{"deleted":"mxe5sd5ytovexxv"}}`; `status` afterwards: `locked:true`, `clipsLeft:1`, `clipStillPresent:true`. `deleteSelection` skips locked tracks (store.js:329) but still returns `true`, and the CLI never re-checks (`results/I03-delete-on-locked-track.json`).

**CLI-02 — transition type ignored.** `transition --type wipeleft --duration 0.3` stores `{"type":"wipeleft","duration":0.3}` and exits 0, but `dump-args.mjs` shows `xfade=transition=fade` for both `fade` and `wipeleft` projects; exported files are byte-identical (`SHA256 09C1126B…F340`, `out/tx-fade.mp4` = `out/tx-wipeleft.mp4`). `prevClipFor(labels, label)` compares `l.label === label.label` where `label` is a **string**, so it always returns `null` and the exporter defaults to `fade` (exporter.js:304-307, 161-164). `--type notatransition` also exits 0 and renders a fade. Docs claim every type renders (`docs/CLI.md:147`).

**CLI-03 — speed 0 / negative.** `props --speed 0` → exit 0, `speed:0`; `validate` → `{"warnings":[]}`; `export` → exit 2 `{"ok":false,"command":"export","error":"Invalid array length"}`. `atempoChain(0)` never advances (`s /= 0.5` stays 0), pushing until V8 throws at length 134,217,728 (~1 GB, 0.6–1.2 s). `--speed -1` also sets `duration:-8` (negative) and exports the same RangeError. No validation, no clear message.

**CLI-04 / CLI-05 — silent transition loss.** Last clip: `transition --clip <last> --type fade` → exit 0, `data.transition:null` (cleared by `reconcileTrack`, store.js:177-180). Minimum duration: `transition --duration 0.1` → exit 0, `data.transition:null`, second clip pushed from 0.7 s to 1 s — `1 - 0.1 = 0.8999999999999999`, overlap `0.09999999999999998 < MIN_TRANSITION 0.1`, so the transition is deleted. Requesting the documented minimum therefore produces **no** transition (`results/X05`, `H19`, `H20`).

**CLI-06 — documented JSON keys absent.** Docs example (`docs/CLI.md:115-118`) promises `{"valid":true,"warnings":[]}`; actual `{"ok":true,"command":"validate","data":{"warnings":[]}}`. Docs example (`94-99`) promises `data.imported[{id,name,duration,width,height}]`; actual `data.added[{id,name,kind,duration}]` + `data.skipped[]`. `split` returns `{"newClipId":"…"}` only (first half keeps the original id). `status` keys: `name,width,height,fps,duration,tracks,media,subtitleCount` — no top-level `clips`/`subtitles`. `props --clip X` (no flags) exits 2 `no clip properties given`, so the documented "reads or updates" read mode does not exist.

**CLI-07 — exit-code classes.** `export --fps 0` / `--fps -1` / `--width 0` / `--width -100` → **exit 3** with `ffmpeg export failed (exit 4294967274)`; docs say invalid value = exit 2. `import --files testmedia/nope.mp4` → **exit 0** `{"ok":true,…,"skipped":[{"file":…,"reason":"file not found"}]}`; docs say missing file = exit 2. `import` of a plain-text `.mp4` → exit 0, reason `ffprobe failed on … (exit 1): ` (empty diagnostics), although docs say external-tool failure = exit 3. `frame --at 100` (beyond a 1 s timeline) → exit 3 `ffmpeg exited 0 but produced no PNG`.

**CLI-08 — dev-mode path resolution.** `$env:ELECTRON_RUN_AS_NODE=''; node_modules\electron\dist\electron.exe . --cli help --user-data-dir=review\artifacts\cli\udata` → **exit 2**, stdout `"\r\n"` (no JSON), stderr `Error [ERR_MODULE_NOT_FOUND]: Cannot find module 'C:\…\video-editing\node_modules\electron\dist\cli\cli.mjs' imported from C:\…\main.js`. `process.resourcesPath` is truthy in dev too, so `appRoot = dirname(execPath)` points into the Electron dist tree. The packaged binary works: `dist\win-unpacked\NovaCut Studio.exe --cli help` → exit 0 with valid JSON (`results/O01…O04`). `node cli/cli.mjs` is unaffected.

**CLI-09 / CLI-10 — lost updates and torn writes.** Two simultaneous imports on one project: both exit 0 and report `added:1`, final project contains only **1** media in 5/5 trials (`results/N01`). Killing a save mid-write on a 24.6 MB project (baseline 224 ms, 24 kill trials) left **0-byte** `.ncproj` twice (`Unexpected end of JSON input`) and 1 byte short six times; `fs.writeFileSync` truncates in place, there is no temp-file + rename.

**CLI-11 / CLI-12 — silent no-ops.** `move --track tv2locked --to 3` → exit 0 `{"start":0,"trackId":"<original>"}` (nothing moved); `move --track audio`/`--track bogus` moves time on the original track and reports success. `add … --track video` on a locked track succeeds (clip added, duration 10→23 s); `add --media still.png --track audio` succeeds (`trackName:"Audio 1"`) and inflates the timeline to 5 s while the image never renders.

## Doc-vs-implementation table

| Doc claim (file:line) | Documented | Observed | Verdict |
|---|---|---|---|
| stdout one JSON object (CLI.md:34) | always | 253/255 (2 dev-electron runs emit none) | mostly true |
| progress on stderr as JSON lines (37) | only progress | +4 Node warning lines on 251/255 runs | **false** |
| exit 0/2/3 semantics (38-44, 135-141) | 2 = bad arg/missing file/invalid value; 3 = tool failure | validation→3, missing import file→0, probe failure→0 | **false** |
| `new --out P` (53) | creates project | works; also overwrites silently and ignores `--no-save` | partial |
| `status` (54) | tracks, clips, media, subtitles, duration | no top-level `clips`/`subtitles`; `subtitleCount` only | partial |
| `validate` (55, 115-118) | `{valid, warnings}` | `{warnings}` only | **false** |
| `import` (56, 94-99) | `{imported:[{id,name,duration,width,height}]}` | `{added:[{id,name,kind,duration}],skipped}` | **false** |
| `add` (57) | new clip id | `{clipId,start,trackName}` | true |
| `split` (58) | "the two new clip ids" | `{newClipId}`; first half keeps original id | **false** |
| `trim` (59) | trims to a **source** range | sets timeline start/duration; `inPoint` unchanged | **false** |
| `move` (60) | new time + optional track | invalid/locked/incompatible track silently ignored | **false** |
| `props` (61) | reads or updates | read mode exits 2 | **false** |
| `transition` (62) | `fade…zoomin` enum | no validation; all types render as `fade`; last clip cleared | **false** |
| `delete` (63) | removes clip | locked track: success, clip remains | **false** |
| `subtitle-import` (64) | srt/vtt/ass | any extension parsed as SRT; inverted cues silently rewritten | partial |
| `subtitle-add` (65) | start/end/text | negative start accepted; `--`-prefixed text impossible | partial |
| `export` (67) | format/quality/width/height/fps | fps/width unvalidated (→3); out extension never checked | partial |
| `frame` (68) | PNG | any extension accepted (can write MP4) | partial |
| auto-save unless `--no-save` (28) | all modifying commands | `new` ignores `--no-save`; value forms invert behaviour | **false** |
| identical output to GUI (146) | byte-identical | encode args identical (same `buildExportArgs` + same `-progress/-nostats/-y` as main.js:299) but `.ncproj` media duration/fps rounding differs | partial |
| every transition type renders headlessly (147) | all | all render as `fade` | **false** |
| everything else the GUI can do (148) | parity | no track ops, undo/redo, subtitle edit/remove/style, project settings, media removal | **false** |
| never opens network ports (152-154) | none | no net imports in cli.mjs; HTTP server guarded by `if (!cliMode)` (main.js:363) | true |
| installed-app `--cli` form (25) | works | packaged exe works; dev `electron . --cli` broken | partial |

## Notes

- Root-cause of CLI-02/03/05 lives in shared `renderer/js` code, so the same defects affect GUI export; they are reported here because they break the documented CLI contract.
- During the review another agent's `asar extract-file` runs dropped `cli.mjs`, `exporter.js`, `store.js`, `timeline.js` into the project root (mtime 11:19:28) and briefly removed `main.js`/`package.json`/`preload.js`. Sizes/hashes of the originals were verified intact; this review wrote only `review/cli.md` and `review/artifacts/cli/**`.
- No git repo and no test suite: every claim labelled "execution" above has a captured stdout/stderr/exit record under `review/artifacts/cli/results/`.

```json
{"findings":[
{"id":"CLI-01","severity":"Critical","title":"delete on locked track reports success while clip survives","file":"cli/cli.mjs","line":"442-450","verified":true},
{"id":"CLI-02","severity":"Critical","title":"all transition types render as fade; --type never validated","file":"renderer/js/exporter.js","line":"304-307","verified":true},
{"id":"CLI-03","severity":"High","title":"speed 0/negative accepted then export fails with Invalid array length","file":"cli/cli.mjs","line":"402","verified":true},
{"id":"CLI-04","severity":"High","title":"transition on last clip silently cleared but ok:true","file":"cli/cli.mjs","line":"427-440","verified":true},
{"id":"CLI-05","severity":"High","title":"transition --duration 0.1 silently removes the transition","file":"cli/cli.mjs","line":"434-436","verified":true},
{"id":"CLI-06","severity":"High","title":"documented JSON keys absent (validate.valid, import.imported, split two ids, status clips/subtitles, props read)","file":"docs/CLI.md","line":"94-118","verified":true},
{"id":"CLI-07","severity":"High","title":"exit-code contract violated for invalid fps/width, missing import file, probe failure, out-of-range frame","file":"cli/cli.mjs","line":"315-342,491-545","verified":true},
{"id":"CLI-08","severity":"High","title":"dev-mode electron . --cli resolves cli.mjs under electron dist and fails with no JSON","file":"main.js","line":"25-39","verified":true},
{"id":"CLI-09","severity":"High","title":"concurrent imports lose an update while both report ok:true","file":"cli/cli.mjs","line":"315-341","verified":true},
{"id":"CLI-10","severity":"High","title":"non-atomic project write leaves 0-byte .ncproj when process is killed","file":"cli/cli.mjs","line":"126-128","verified":true},
{"id":"CLI-11","severity":"Medium","title":"move --track invalid/incompatible/locked silently ignored with ok:true","file":"cli/cli.mjs","line":"385-395","verified":true},
{"id":"CLI-12","severity":"Medium","title":"add ignores track lock and allows image media on audio track","file":"cli/cli.mjs","line":"344-359","verified":true},
{"id":"CLI-13","severity":"Medium","title":"negative times silently clamped; --at 1e9 accepted","file":"cli/cli.mjs","line":"347,374,388","verified":true},
{"id":"CLI-14","severity":"Medium","title":"import accepts any extension, misclassifies media, swallows ffprobe failure as exit 0","file":"cli/cli.mjs","line":"315-341","verified":true},
{"id":"CLI-15","severity":"Medium","title":"--no-save ignored by new and inverted by value forms","file":"cli/cli.mjs","line":"126-128,61-76","verified":true},
{"id":"CLI-16","severity":"Medium","title":"format/out extension mismatch unvalidated, corrupt partial file on failure","file":"cli/cli.mjs","line":"491-515","verified":true},
{"id":"CLI-17","severity":"Medium","title":"odd --width silently changed (101 -> 100)","file":"cli/cli.mjs","line":"500-501","verified":true},
{"id":"CLI-18","severity":"Medium","title":"frame output extension not enforced; out-of-range at -> exit 3","file":"cli/cli.mjs","line":"517-545","verified":true},
{"id":"CLI-19","severity":"Medium","title":"stderr carries Node module-type warnings on 251/255 runs, breaking progress-only contract","file":"package.json","line":"1","verified":true},
{"id":"CLI-20","severity":"Medium","title":"inverted subtitle cues silently repaired; subtitle-add accepts negative start","file":"cli/cli.mjs","line":"452-483","verified":true},
{"id":"CLI-21","severity":"Medium","title":"docs overclaim GUI parity","file":"docs/CLI.md","line":"146-148","verified":false},
{"id":"CLI-22","severity":"Medium","title":".ncproj differs from GUI output (duration/fps rounding, width/height omitted)","file":"cli/cli.mjs","line":"165-182","verified":true},
{"id":"CLI-23","severity":"Low","title":"comma filenames unimportable; duplicate basenames ambiguous","file":"cli/cli.mjs","line":"318,348","verified":true},
{"id":"CLI-24","severity":"Low","title":"--key=value unsupported; unknown flags silently ignored","file":"cli/cli.mjs","line":"61-76","verified":true},
{"id":"CLI-25","severity":"Low","title":"values starting with -- impossible for --text/--title","file":"cli/cli.mjs","line":"68","verified":true},
{"id":"CLI-26","severity":"Low","title":"corrupt projects leak raw JS error messages","file":"cli/cli.mjs","line":"113-124","verified":true},
{"id":"CLI-27","severity":"Low","title":"new overwrites existing file silently; directory target yields raw EISDIR","file":"cli/cli.mjs","line":"255-261","verified":true},
{"id":"CLI-28","severity":"Low","title":"progress sparse and never reaches 100","file":"cli/cli.mjs","line":"188-220","verified":true},
{"id":"CLI-29","severity":"Low","title":"numeric parser accepts hex values","file":"cli/cli.mjs","line":"86-90","verified":true},
{"id":"CLI-30","severity":"Low","title":"packaged-mode stdout begins with stray CRLF","file":"main.js","line":"37-44","verified":true}
]}
```
