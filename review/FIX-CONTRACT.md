# NovaCut fix contract (binding for all fix workstreams)

Goal: implement the P0/P1 fixes from `review/REPORT.md` without changing the architecture or the packaged layout.
Every agent owns an exclusive file set; do not edit files outside it. Do not touch `dist/`, `review/` (except your own
`review/artifacts/fix/<name>/`), `tools/`, or `testmedia/`. Node 24, Windows. Verify with `node --check` on CJS files and
`node --input-type=module -e "import(...)"` / small .mjs probes for ESM. Never leave processes running.

## Fixed interfaces (do not deviate)

### 1. Text rendering (owner: export-core)
`renderer/js/util.js`:
- `export function escapeFilterPath(p)` → absolute path with `/` separators and `:` escaped as `\:` (for `fontfile=`/`textfile=`).
- `export function fontFor(text)` → escaped fontfile path: CJK (`[\u2E80-\u9FFF\uF900-\uFAFF\u3040-\u30FF\uAC00-\uD7AF]`) → `C\:/Windows/Fonts/msyh.ttc`; emoji (`\p{Extended_Pictographic}`) → `C\:/Windows/Fonts/seguiemj.ttf`; else `C\:/Windows/Fonts/arial.ttf`.
- `export function escapeDrawtext(t)` → fallback only: escape `\ : , ; [ ] % =` with backslash, replace `'` with `\u2019` (U+2019), keep real newlines.
`renderer/js/exporter.js`:
- `export function collectTexts(project)` → `[{ id, text }]` with `id = "t:"+clip.id` for visible title texts and `"s:"+cue.id` for non-empty subtitle cues (respect `subtitleStyle.on !== false` for subtitles, `title.on && title.text` for titles).
- `export function buildExportArgs(project, settings, outPath, opts = {})`
  - `opts.textFiles`: plain object `{ [textId]: absolutePath }`. If a text id has a path → `textfile='<escapeFilterPath(path)>'`; else fall back to `text='<escapeDrawtext(text)>'`.
  - `opts.videoOnly`: boolean (replaces `settings.videoOnly`).
  - `opts.warnings`: array; push human-readable strings for degraded cases (missing textfile, unknown media, clamped values).
  - Must remain synchronous and import-safe in Node.
- `export async function runExport(settings, outPath)` (GUI only): collect texts → `const prep = await window.api.prepareTexts(texts)` → build with `{ textFiles: prep.files }` → `try { ... } finally { window.api.cleanupTexts(prep.dir); exporting = false; }`.
`main.js` IPC (owner: shell):
- `export:prepareTexts` `(texts: [{id,text}])` → `{ dir, files: {id: path} }`; writes UTF-8 without BOM into `app.getPath('userData')/temp/export-<Date.now()>/`; file name = sanitized id + `.txt`; creates dir recursively.
- `export:cleanupTexts` `(dir)` → `true`; only deletes when the resolved dir is inside `userData/temp`.
`cli/cli.mjs` (owner: cli): writes its own temp dir under `os.tmpdir()`, passes `textFiles`, deletes it in `finally`.

### 2. Export robustness (owners: export-core + shell)
- Export renders to `<out>.part` then `fs.renameSync` over `<out>` on success; on failure/cancel delete the part file and leave any pre-existing `<out>` untouched.
- `spawn` is wrapped in try/catch inside `export:start`; the handler always resolves `{code, canceled, stderr, error}`.
- Progress parsing ignores non-finite/negative `out_time_ms`; percentage clamped to 0..100.
- Large filter graphs: `buildExportArgs` also returns `filterScript` (the filtergraph string). `export:start` receives `{ args, filterScript, totalDuration }`; if `args` joined length > 30000 or `filterScript` is present, write the graph to a temp file and use `-filter_complex_script <file>` instead of `-filter_complex`. CLI does the same (its own temp file).
- Cancel must delete the `.part` file.

### 3. Security boundary (owners: shell + ui)
- `preload.js`: add `mediaToken: () => ipcRenderer.invoke('media:token')`.
- `main.js`: per-launch random token (crypto.randomBytes(16).hex). Server requires `?t=<token>` on `/__media/`; otherwise 403. Responses for `/__media/` add `X-Content-Type-Options: nosniff` and `Content-Security-Policy: default-src 'none'`. Reject requests whose `Host` is not `127.0.0.1:<port>`/`localhost:<port>`.
- Every IPC handler validates `event.senderFrame.url` starts with the app origin (captured at window creation) and rejects otherwise.
- `mainWindow.webContents.on('will-navigate', ...)` and `setWindowOpenHandler` deny navigation away from the app origin.
- `renderer/index.html` CSP: add `object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`.
- `renderer/js/timeline.js`: build tooltip content with DOM nodes + `textContent` (no `innerHTML` with project/media data).
- Media URLs everywhere append `?t=${await window.api.mediaToken()}` (cache the token once in a module-level promise). Owners: preview/app for URLs, shell for the server.

### 4. Semantics (owners: export-core + ui + model)
- Exporter honours `track.visible === false` (skip whole track), `track.muted` and `clip.muted` (`volume=0`), and `transform.x/y` (position). Position algorithm (validated by probes):
  - fit = min(W/media.width, H/media.height); dw = round2(media.width*fit*scale); dh = round2(media.height*fit*scale); pw = max(W,dw); ph = max(H,dh);
  - chain: `scale=dw:dh,setsar=1,pad=pw:ph:X:Y:color=0x00000000,crop=W:H:(pw-W)/2:(ph-H)/2` with `X = clamp(round((pw-dw)/2 + tx), 0, pw-dw)`, same for Y. Fall back to `scale=W:H:force_original_aspect_ratio=decrease` when media dims are unknown.
  - Video fades use `fade=...:alpha=1` (verified: without it the fade paints opaque black).
  - `atempoChain(speed)` throws for `speed <= 0` or non-finite; exporter skips the clip with a warning.
  - Multi-track audio mix adds `alimiter=limit=0.97` after `amix` when >1 input.
  - Quality: mp4/mov crf map unchanged; webm `{high:28,medium:32,low:38}`; mp3 `{high:320k,medium:192k,low:128k}`; wav unchanged.
  - xfade/acrossfade duration = `clamp(overlap, 0, min(prev.duration, clip.duration) - 0.001)`; if < 0.05 → concat.
  - `prevClipFor` must resolve the transition type correctly and validate it against `TRANSITION_LIST`.
- `store.js`: reject non-finite/≤0 speed; `setClipProp('start')` clamps ≥0, ≤ media duration, and calls `reconcileTrack`; `mergeSelected` refuses unless same media, same speed, and `|end(first) - start(second)| <= 0.05` AND `|(second.inPoint) - (first.inPoint + first.duration*first.speed)| <= 0.05`; `removeTrack` allows empty tracks; `deleteSelection` returns `false` if nothing was deleted; `setTransition` clamps duration to `min(overlap, neighbour durations)`; `deserialize` runs `normalizeProject`.
- `preview.js`: correct transition role detection (outgoing clip gets `role='out'` with progress across the overlap; incoming gets `'in'`); skip hidden tracks in `syncAudio`; titles only on video tracks.
- `timeline.js`: capture `origStart` per clip once at `pointerdown` and use `orig + dt` on every move (no compounding); push history lazily on first movement; rename pushes history before mutation; empty-track delete message correct; thumbnail load failure retried at most 3 times then permanently marked failed (`_thumbFailed = true`, excluded from serialization).
- `props.js`: sliders push history **before** mutation and pass the correct key (opacity vs volume); `prop-start` uses the store path (already reconciled).

### 5. Validation layer (owner: model)
New `renderer/js/validate.js`:
- `export function normalizeProject(data)` → validates and returns a normalized deep-cloned project or throws `Error` with a clear message. Rules: require `tracks` array (≤64) and `media` array (≤5000); each track `{id:string, kind:'video'|'audio', clips:[]}`; each clip requires finite `start>=0`, `duration>0`, `speed>0`, `inPoint>=0`; fill defaults for transform/title/fade/volume/opacity/muted; clamp `duration` to `media.duration - inPoint` when media exists (warn by pushing to `data.warnings` array); drop clips with unknown `mediaId` and push a warning; de-duplicate ids by regenerating; ensure `subtitles` array with finite `start/end`, `end>start`; ensure `subtitleStyle` defaults; reject `__proto__`/`constructor`/`prototype` keys; limit total clips to 5000.
- `export function validateProject(project)` → `{ valid, errors:[], warnings:[] }` (no throw).
- CLI `validate` returns `{valid, warnings}` (add `errors`), matching docs.

### 6. CLI contract (owner: cli)
- `validate` → `{valid, warnings}`; `import` → `{imported:[{id,name,kind,duration,width,height}], skipped:[...]}`; `split` → `{newClipId, clipIds:[a,b]}`; keep old keys where cheap for compatibility.
- Exit 2 for all argument/validation problems including `fps<=0`, `width<=0`, `height<=0`, unknown transition type, `speed<=0`, `--at` beyond timeline for `frame`; exit 3 only for ffmpeg/ffprobe failures.
- `delete` on a locked track → exit 2 with a clear error; `--no-save` parsed as boolean (`--no-save`, `--no-save true/false`); `new` honours `--no-save` (does not write).
- Atomic project writes: write `<file>.tmp` then rename.
- Dev-mode `--cli`: use `app.isPackaged` (not `process.resourcesPath`) to choose packaged vs source paths.
- Add `renderer/js/package.json` `{"type":"module"}` to silence Node's module-type warning (keeps stdout/stderr contract clean).
- Docs (`docs/CLI.md`, README automation section) updated to the real keys/exit codes.

### 7. Tests (owner: tests, after A-D)
`tests/` with `node:test`: store invariants, validate, exporter graph snapshots (transition type, mute/visible/pos, quality), CLI contract matrix (spawn), and an end-to-end export smoke (ffprobe asserts). `package.json` scripts: `test`, `test:fast`, `check` (`node --check` for main/preload).

## Reporting
Each agent: write `review/artifacts/fix/<name>/NOTES.md` with changed files + verification commands/results, then reply with ≤20 lines.
