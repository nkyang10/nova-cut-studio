# Lead verification log — independent findings (executed)

Environment: Windows, node v24.22.3, ffmpeg 6.1.1-essentials (ffmpeg-static), Electron 45 from node_modules.
GUI launched with: `Remove-Item Env:ELECTRON_RUN_AS_NODE; $env:NC_DEBUG_PORT=9336; electron.exe . --user-data-dir=review\artifacts\lead\udata3 --no-sandbox --disable-gpu --disable-gpu-sandbox --in-process-gpu --enable-unsafe-swiftshader --disable-background-timer-throttling --disable-backgrounding-occluded-windows --disable-renderer-backgrounding`
Harness: `review/artifacts/lead/gui-e2e.mjs`, `gui-e2e2.mjs`, `args-dump.mjs`; results in `gui-e2e-results.json`, `gui-e2e2-results.json`.

## L1 (High) Transition type is ignored by the export engine — every transition exports as a plain cross-dissolve
`renderer/js/exporter.js:159-164` + `prevClipFor()` at `:304-307`.
`prevClipFor(labels, label)` is called with the *string* label, but reads `label.label` (undefined), so
`labels.findIndex(l => l.label === undefined)` returns -1, `idx > 0` is false, `prev` is always `null`
→ `type` always falls back to `'fade'`.
Evidence (executed): project with `c1.transition = {type:'fadeblack',duration:1}`, c1 0–10s, c2 9–17s.
- app state dump before export: `[{id:"c1",tr:{type:"fadeblack",duration:1}},{id:"c2",tr:null}]`
- exported frame series (mean RGB, 64×36): 9.0→(123,130,125), 9.25→(114,120,118), 9.5→(107,110,113), 9.75→(97,100,106), 10.0→(92,92,103) = linear A→B blend.
- standalone ffmpeg 6.1.1 xfade `fadeblack` reference: 2.25s→(0,0,0), 2.5s→(0,0,72) → dips to black.
So a fade-to-black is exported as a cross-dissolve. Same for wipe/slide/circle/radial/pixelize/zoom.

## L2 (High) `track.visible = false` is ignored by the export engine
`renderer/js/exporter.js:44` only filters `t.clips.length > 0`; `track.visible` is never read.
Evidence: project with a single video track `visible:false` holding clip2 (8s).
- preview at t=2 → mean (0,0,0), nonBlack 0% (preview respects visibility, `preview.js:113`)
- export 1280×720 low → frame at t=2 → mean (91.9,91.9,103), i.e. the hidden clip is in the final render.

## L3 (High) `clip.muted` and `track.muted` are ignored by the export engine
`renderer/js/exporter.js:99-119` uses only `clip.volume`; `clip.muted` and `track.muted` never read (preview mutes them at `preview.js:234-235`).
Evidence: mp3 export of music.mp3 0–5s (a) clip.muted=true (b) clip.muted=false → both `mean_volume: -24.5 dB / max_volume: -21.5 dB` (identical).
Track-level `muted:true` on the audio track → also `-24.5 dB`. A muted clip is audible in the exported file.

## L4 (High) `transform.x` / `transform.y` are ignored by the export engine
`renderer/js/exporter.js:72-81` applies only `transform.scale` and `transform.rotation`.
Evidence: two 1280×720 low exports of the same 3s clip, x=0,y=0 vs x=600,y=300 → **byte-identical files** (739462 bytes both), `psnr` = `inf`. Preview does move the picture (canvas mean changes), so the UI position controls are export no-ops.

## L5 (High) `state.masterVolume` is preview-only
`renderer/js/exporter.js` never reads `state.masterVolume`; `preview.js:234` does.
Evidence: `masterVolume=0` + mp3 export of a music clip → `mean_volume: -24.5 dB` (unchanged).

## L6 (Medium) Preview never renders the outgoing half of a transition (dead `'out'` branch)
`renderer/js/preview.js:114-122`: actives are filtered with `t >= c.start`, then `role = t >= clip.start ? 'in' : 'out'` can only ever be `'in'`; `transitionProgress()` also returns `null` for the first clip in a track (`idx <= 0`), and `alphaFor` is only applied to the incoming clip.
Evidence: fadeblack project above, preview at t=9.5 → mean (125,129,126) = outgoing clip at full opacity, whereas a real fade-to-black midpoint is black. The outgoing clip also never wipes/slides out, so wipe/slide previews are wrong in both halves.

## L7 (Medium) Cancelling (or failing) an export leaves a corrupt file at the destination and destroys any previous file there
`main.js:297-334` spawns ffmpeg with `-y` straight to the user-chosen path; on cancel `SIGKILL` leaves a truncated container.
Evidence: cancel 700ms into a 1080p60 export → `{ok:false,canceled:true}`, file exists, 524,336 bytes, `ffprobe`: "moov atom not found / Invalid data found when processing input". Earlier run left a 48-byte stub. Same happens for any ffmpeg failure mid-encode.

## L8 (Low) Export progress shows negative time/percentage at start
`main.js:304-317` parses `out_time_ms`; ffmpeg emits `-1` before the first frame, and `exporter.js:330-337` formats it without clamping.
Evidence: progress text samples: `Encoding… -0%  (-1:-1 / 0:10)` then `48%`, `100%`. `Math.floor(-1e-6) === -1` → `-1:-1`.

## L9 (Low) `onExportProgress` is destructive: it removes every other progress listener
`preload.js:20-23` calls `ipcRenderer.removeAllListeners('export:progress')` before adding. Evidence: a listener registered before `runExport()` receives 0 events (measured `events:0`) because `runExport` re-registers and wipes it. (Conversely `onMenu` never removes listeners → duplicates if wired twice.)

## L10 (Low/Medium, environment-dependent) GUI has no GPU-unavailable fallback
`main.js:18` disables hardware acceleration only in `--cli` mode. On this GPU-less VM the GUI aborts at startup: `GPU process launch failed: error_code=18 … FATAL: GPU process isn't usable. Goodbye.` Only adding `--disable-gpu --in-process-gpu …` makes it run. README lists no GPU requirement.

## L11 (Low) `buildExportArgs(project, …)` is not pure — media lookup uses global store state
`renderer/js/exporter.js:51` calls `getMedia(clip.mediaId)` which reads `state.project.media` (`store.js:83`) instead of the `project` argument. Reproduced by calling `buildExportArgs()` from Node with a project argument while no project is loaded → `TypeError: Cannot read properties of null (reading 'media')`. Works in the app/CLI only because the global state happens to be loaded.
