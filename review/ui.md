# NovaCut Studio — renderer UI review (timeline / app / props / preview / subtitles / index.html / CSS)

**Scope:** renderer UI layer only; `store.js`/`exporter.js` are other reviewers' scope and are cited only where the UI misuses them (UI-06 is a cross-scope root cause that makes a UI control a no-op).
**Method:** live Electron GUI over CDP (port 9333, unique `--user-data-dir`), canvas `getImageData` pixel probes, `Page.captureScreenshot` decoded with bundled ffmpeg, plus `node cli/cli.mjs validate|frame` cross-checks. `getUserMedia`/`MediaRecorder` and `window.Image` were mocked in-page; `window.api` is frozen by `contextBridge` so native dialogs could not be stubbed. No project source or `tools/` file was modified; harness + evidence live in `review/artifacts/ui/`.
**Env note (not product bugs):** the shell inherits `ELECTRON_RUN_AS_NODE=1` (cleared before launch); the GPU-less VM needs `--no-sandbox --disable-gpu --disable-gpu-sandbox --in-process-gpu --enable-unsafe-swiftshader`; the page starts `visibilityState=hidden`, which freezes `requestAnimationFrame` (the preview compositor) until `Page.setWebLifecycleState("active")`.

## Findings

| # | Sev | Title | file:line | Verified |
|---|---|---|---|---|
| UI-01 | Critical | Drag-to-move compounds the pointer delta on every pointermove | `renderer/js/timeline.js:676-709` | execution |
| UI-02 | High | Scroll offset applied twice; track-header column scrolls away; zoom-at-cursor drifts | `renderer/js/timeline.js:81-89,211-216,369-431` | execution |
| UI-03 | High | Preview transition "out" role is dead code → fadeblack dark half / slide-out never happen | `renderer/js/preview.js:114-123,91-99` | execution |
| UI-04 | High | Properties transition Type/Duration are dead controls when a clip is selected | `renderer/js/props.js:35-40,113-120` | execution |
| UI-05 | High | Editing Start skips `reconcileTrack` → overlaps, stale transitions, unsorted clips | `renderer/js/props.js:15` | execution |
| UI-06 | High | Export ignores the chosen transition type (always `fade`) — cross-scope root cause | `renderer/js/exporter.js:139-166,304-307` | execution |
| UI-07 | Medium | Empty tracks never deletable; inverted message; non-empty track deleted unconfirmed | `renderer/js/timeline.js:946` | execution |
| UI-08 | Medium | Opacity/Volume sliders not undoable; history pushed after mutation, always as `volume` | `renderer/js/props.js:18,23,54-67` | execution |
| UI-09 | Medium | Plain clip click pushes history and marks the project dirty | `renderer/js/timeline.js:566-579` | execution |
| UI-10 | Medium | Broken thumb URL → new `Image()`+request per redraw; `_thumbImg` serialized | `renderer/js/timeline.js:229-237` | execution |
| UI-11 | Medium | "Remove from Library" silently deletes the media's timeline clips | `renderer/js/app.js:92-101` | execution |
| UI-12 | Medium | Subtitles tab does not refresh when cues are imported | `renderer/js/app.js:136-146,162-194` | execution |
| UI-13 | Medium | "Match source" fps floors at 30 (24 fps footage exports at 30) | `renderer/js/app.js:356-363` | execution |
| UI-14 | Medium | masterVolume preview-only; preview caps clip volume at 100 % while export amplifies | `renderer/js/preview.js:234,242`, `app.js:409` | execution |
| UI-15 | Medium | Voiceover: MediaRecorder construction failure leaks the mic stream | `renderer/js/app.js:219-232` | execution (mocked) |
| UI-16 | Medium | Additive marquee toggles already-selected clips off; status counts picked | `renderer/js/timeline.js:727-746` | execution |
| UI-17 | Medium | Format selector does not control the container; audio-only rows still shown | `renderer/js/app.js:332-364`, `index.html:223-253` | execution |
| UI-18 | Medium | Export dialog re-opens during an export (`isExporting` unused) | `renderer/js/app.js:46,320-370` | execution |
| UI-19 | Low | Zoom slider/±/select never repaint the timeline | `renderer/js/app.js:412-415` | execution |
| UI-20 | Low | Titles render on hidden tracks (and for audio-track clips) | `renderer/js/preview.js:266-287` | execution |
| UI-21 | Critical | Hover tooltip `innerHTML` sink (media name / transition type) — cross-ref security reviewer | `renderer/js/timeline.js:34-40,618,627-633` | execution |
| UI-22 | Low | Media-bin duplicate detection is case-sensitive | `renderer/js/app.js:30` | execution |
| UI-23 | Low | Save As clears `currentFile` before the dialog → cancelling loses the path | `renderer/js/app.js:284-287` | static |
| UI-24 | Low | Subtitle cue editor accepts start>end; colour picker floods history | `renderer/js/app.js:179-180,206` | execution |
| UI-25 | Low | Overlaps composited in array order; audio fade hardcodes `in`; most transition types approximated | `renderer/js/preview.js:114-131,239` | static |
| UI-26 | Low | Razor/trim boundary: short clips are all "edge"; split near edge silently ignored | `renderer/js/timeline.js:477-480` | static |
| UI-27 | Low | GUI never disables hardware acceleration outside `--cli` → crash on GPU-less machines | `main.js:52-65` | execution (env) |
| UI-28 | Low | Context-menu transition list (8) vs Properties (16); README "Fade to White" missing | `renderer/js/timeline.js:905-908`, `index.html:154-171` | static |
| UI-29 | Low | Drop-import status counts attempted paths, not imported media | `renderer/js/app.js:424-435` | static |
| UI-30 | Low | "Add to Timeline at Playhead" on occupied time silently creates a transition | `renderer/js/app.js:106-113` | static |

## Details

**UI-01 · Critical · Drag compounds delta per pointermove** (`timeline.js:676-709`) — `pointermove` rebuilds `byTrack` with `orig: c.start` (current start, line 685) while `dt` stays relative to the original `drag.startX` (678), then sets `clip.start = orig + dt`; every event re-applies the cumulative delta, so the result depends on the number of mousemove events. Moving clips — the core gesture — is unusable. **Repro:** clip at 0 (4 s, 50 px/s); pointerdown at t=1 (x=226); ten 10 px moves; release → expected 2.0 s, observed **11.0 s** (`0→0.2→0.6→1.2→…→11`). A single 100 px move gives the correct 2.0 s, proving per-event compounding. **Verified by execution** (`t5b-debug.mjs`).

**UI-02 · High · Scroll offset applied twice, headers unpinned** (`timeline.js:81-89,211-216,369-431`; `style.css:205`) — `resize()` makes the canvas content-sized and `#timeline-scroll` is `overflow:auto`, so the container already scrolls the canvas; drawing *also* subtracts `scrollLeft/scrollTop`, moving content 2× per scroll step, while `drawHeaders()` paints at canvas x=0 with no offset and scrolls off-screen. **Repro/evidence:** selected clip border at screen x=476 (sl=0) → **276** at sl=100 (pinned would be 376); at sl=200 the viewport-left pixel is `#1b1c22` (track bg) not `#22232b` (header bg), and the header hit zone would need `clientX=-90` (off-window); Ctrl+wheel at sl=100 drifts the cursor time 0.268 s in hit-test space (~1.6 s visually), contradicting README "zoom centered on the cursor". **Verified by execution** (`t11`, `t12`, `t10`; `t10-header-gone.png`).

**UI-03 · High · Preview "out" transition role is dead code** (`preview.js:114-123`) — actives are filtered with `t >= c.start`, so line 119 `role = t >= clip.start ? 'in' : 'out'` is always `'in'`; the earlier clip never fades/slides out (`alphaFor` out branch, slide-out wipe line 122) and `syncAudio` hardcodes `role='in'` (239). **Repro/evidence:** 1 s `fadeblack` overlap, midpoint → preview centre luminance **127.6**, identical to clip A alone at t=1; exported frame at the same time 131.8 (blend) and an ffmpeg `xfade=fadeblack` control midpoint = **5.8** (near black). Preview never darkens (5.25/5.5 s unchanged; B only appears after the midpoint). **Verified by execution** (`t3-h1h2.mjs`, `t4-timing.mjs`, `exp-export.mjs`).

**UI-04 · High · Transition Type/Duration dead for selected clip** (`props.js:35-40,113-120`) — `renderProps()` shows `#sec-transition` whenever `clip.transition` exists, but both change handlers only act when `state.selectedTransition` is set. **Repro:** clip A with `{fade,0.5}` selected; set type `wipeleft`, duration `0.3` → state stays `fade/0.5` while the select displays `wipeleft`; clicking the yellow diamond (transition selected) makes the same edit work. **Verified by execution** (`t5.json`, D_* keys).

**UI-05 · High · Start edit skips reconciliation** (`props.js:15`; `store.js:258-280`) — `setClipProp(id,'start',v)` does not call `reconcileTrack` (only `speed` does), so overlaps/gaps are never turned into transitions and the clip array is not re-sorted. **Repro A:** A 0-4 s, B 4-14 s, set A Start=3 → 3 s overlap, `A.transition=null`; `cli validate` → *"overlap by 3.00s without a transition"*. **Repro B:** after a 0.5 s transition, set A Start=6 → array `[6,3.5]`, A still carries `{fade,0.5}` (Properties still shows the section), validate warns 7.5 s overlap. Preview then hard-cuts while export crossfades. ("No clamp to media duration" is a red herring: `start` is a timeline position.) **Verified by execution** (`h2-overlap.ncproj`, `h2-stale.ncproj`, `t3-h1h2.json`).

**UI-06 · High · Export always uses `fade`** (`exporter.js:139-166,304-307`, cross-scope) — `prevClipFor(labels, label)` is called with the destructured **string** `label`, but compares `l.label === label.label` → always null → `type` falls back to `'fade'`. **Repro/evidence:** project with `transition.type='fadeblack'` builds `xfade=transition=fade:duration=1.000:offset=5.000`; exported MP4 luminance curve 128.9→94.7 is a linear crossfade, while ffmpeg `fadeblack` midpoint is 5.8. Makes the 16-type picker and the right-click type menu cosmetic for the render. **Verified by execution** (`exp-export.mjs`); flagged so the exporter owner can dedupe.

**UI-07 · Medium · Empty tracks undeletable; non-empty delete unconfirmed** (`timeline.js:946`) — guard is `if (track.clips.length) removeTrackSafe(...) else setStatus('Track is not empty - clear it first')` (inverted condition and message; `store.removeTrack` also refuses empty tracks). **Repro:** empty "Video 2" → Delete Track → status *"Track is not empty - clear it first"*, 3 tracks remain; a track with 1 clip → Delete Track → track and clip vanish immediately (`["Video 2:0","Audio 1:0"]`), no confirm. **Verified by execution** (`t5.json` C_*, `t5c-ctx.mjs`).

**UI-08 · Medium · Opacity/Volume not undoable** (`props.js:18,23,54-67`) — `input` mutates with `commit=false` (no history, no `emit('change')`); `change` then pushes history **after** the mutation and always with key `'volume'` even for opacity, so undo restores a snapshot that already contains the new value. **Repro:** open project, select clip, set opacity 0.25 → Undo → still 0.25; volume 0.4 → Undo → still 0.4. **Verified by execution** (`t8.json` H3_*).

**UI-09 · Medium · Plain click pollutes history/dirty** (`timeline.js:566-579`) — `pushHistory()` runs on clip pointerdown (and trim handle) before any movement; `pushHistory` also sets `dirty=true`. **Repro:** open project (clean title, `dirty=false`) → click a clip → `dirty=true`, title `"• Untitled Project"`; after a real drag plus a plain click, Undo #1 changes nothing, Undo #2 restores start 0. **Verified by execution** (`t5.json` A_*).

**UI-10 · Medium · Thumbnail request storm; `_thumbImg` serialized** (`timeline.js:229-237`) — `onerror` sets `_thumbImg=null`, but the guard is `!clip._thumbImg`, so every `draw()` (every pointermove/scroll) builds a new `Image` and issues a request; `_thumbPending` is never read. `_thumbImg`/`_thumbPending` are serialized (`HTMLImageElement`→`{}`), so after undo/redo or reopen `_thumbImg` is a truthy `{}` and thumbnails never reload. **Repro:** break `media.thumbUrl`, wrap `window.Image` with a counter, 20 pointermoves → **20** constructions, `_thumbImg=null`, `_thumbPending=true`. **Verified by execution** (`t6.json` H5_*).

**UI-11 · Medium · "Remove from Library" deletes clips** (`app.js:92-101`) — calls `removeMedia`, which drops every clip using the media; no confirmation, status only says `Removed "…" from library`. **Repro:** clip on timeline + media item → Remove from Library → track clips 0, media 1. **Verified by execution** (`t8.json` MEDIA_remove_from_library).

**UI-12 · Medium · Subtitles tab stale after import** (`app.js:136-146,162-194`) — `importSubtitleCues` emits only `change`; `renderSubs()` is called on tab switch/add/delete only. **Repro:** on Subtitles tab (0 rows), import 1 cue → rows 0 while `state.subtitles.length=1`; "+ Cue" then renders both. **Verified by execution** (`t8.json` SUB_*).

**UI-13 · Medium · "Match source" floors at 30 fps** (`app.js:356-363`) — `fps=30; fps=max(fps, m.fps); min(60, round)`. **Repro:** media `fps=24` (what `probeMedia` stores), Match source → ffprobe `avg_frame_rate=30/1` (`exp-fps-source.mp4`). **Verified by execution** (`t7.json`).

**UI-14 · Medium · masterVolume preview-only; volume cap** (`app.js:409`; `preview.js:234,242`; `exporter.js:113`) — `masterVolume` is not in the project (absent from `serialize`) and the exporter never reads it; the Volume slider allows 0–2 (`index.html:137`) but preview clamps `el.volume` to 1 while export applies `volume=clip.volume`. **Repro:** masterVolume 0 → no `masterVolume` in serialized project; clip volume 2 → preview element `volume===1`. **Verified by execution** (`t7.json`, `t13.json`).

**UI-15 · Medium · Mic stream leaked on MediaRecorder failure** (`app.js:219-232`) — after `getUserMedia` succeeds, a throwing `new MediaRecorder` is caught and returns without stopping `recStream` tracks. **Repro (mocked):** fake stream with a `stop()` counter + throwing `MediaRecorder` → status *"Recording not supported: …"*, `tracksStopped=0` (mic stays open). **Verified by execution** (`t7.json` H7).

**UI-16 · Medium · Additive marquee deselects** (`timeline.js:727-746`) — additive marquee calls `selectClip(id,true)`, which toggles, so already-selected clips are removed; status reports `picked.length`. **Repro:** A(2-4 s) selected, Shift+marquee t=1→8.2 covering A+B → selection `{B}` only, status `"2 clip(s) selected"`. **Verified by execution** (`t8.json` MARQUEE_additive).

**UI-17 · Medium · Format selector doesn't control container** (`app.js:332-364`; `index.html:223-253`) — `FMT_EXT` only seeds the save-dialog name when "Choose output file…" is clicked; changing Format later leaves the old extension and ffmpeg muxes by extension; audio-only formats still show Resolution/Frame Rate/Quality rows that are ignored. **Repro:** choose `exp-wrong-ext.mp4`, switch Format to WebM, export → ffprobe `vcodec=vp9, acodec=opus` inside a file named `.mp4` (MP4 container). **Verified by execution** (`t7.json`).

**UI-18 · Medium · No export-in-progress guard** (`app.js:46,320-370`) — `isExporting` imported but never used; `openExportModal()` works during export, and a second start makes `main.js:298` kill the running ffmpeg. **Repro:** start a 9 s export → `isExporting()=true` and `#export-modal` opens on Export click. **Verified by execution** (`t8.json` EX_*).

**UI-19 · Low · Zoom controls don't repaint** (`app.js:412-415`) — slider/±/select only set `state.zoom`; no `draw()`. **Repro:** selected clip border at canvas x=476 (zoom 1) → set zoom 2 → still 476 → force redraw → 776. **Verified by execution** (`t13.json` A_*).

**UI-20 · Low · Titles on hidden tracks** (`preview.js:266-287`) — `drawTitles` ignores `track.visible` (and includes audio-track clips, which export never titles). **Repro:** title overlay centre luminance 147.4 visible → 46.7 with `track.visible=false` → 0.0 with title off. **Verified by execution** (`t9c.json`).

**UI-21 · Critical · Tooltip `innerHTML` sink (cross-ref security reviewer)** (`timeline.js:34-40,618,627-633`) — `media.name`/`transition.type` come from the project file (unvalidated) and are assigned via `innerHTML`. The security reviewer rates this sink Critical; the UI-side impact I verified in this build is arbitrary HTML/CSS injection while hovering — CSP `script-src 'self'` blocked the inline handler (no script execution), but a crafted `.ncproj` can spoof the UI and the sink becomes XSS if the CSP is ever relaxed. **Repro/evidence:** payload with `position:fixed;inset:0;z-index:99999` → injected overlay measured **1584×877** (full window) on hover; `window.__pwned` stayed undefined; injected `<img src=x>` blocked by `img-src`. Windows filenames cannot contain `<>`, so the media-name vector requires a crafted project file. **Verified by execution** (`t6.json`, `t6-tooltip-injection.png`); severity taken from security review.

**UI-22 · Low · Case-sensitive duplicate detection** (`app.js:30`) — `m.path === p`. **Repro:** import `…\testmedia\clip1.mp4`, then `…\TESTMEDIA\CLIP1.MP4` → 2 bin items for the same file. **Verified by execution** (`t8.json`).

**UI-23 · Low · Save As cancels into a lost path** (`app.js:284-287`) — `doSaveAs()` nulls `state.currentFile` before `doSave()` shows the dialog; cancel leaves it null (previous path lost, Ctrl+S prompts again). Native dialog not drivable headlessly and `window.api` is frozen (`Object.isFrozen===true`, non-writable), so this is **static reasoning only**; the code path is unambiguous.

**UI-24 · Low · Cue range/style** (`app.js:179-180,206`) — start/end only `Math.max(0,…)`, so start>end is accepted (cue never renders; CLI warns "inverted range"): start 9 / end 2 → `{s:9,e:2}`. Subtitle colour uses `input` → `setSubtitleStyle` → `pushHistory` per event, flooding the 60-entry history. **Verified by execution** (`t8.json` SUB_inverted_range).

**UI-25 · Low · Compositor order / audio fade / type coverage** (`preview.js:114-131,239,91-99,194-215`) — `track.clips.filter` is not sorted, so overlaps composite in array order (which UI-05 can make non-chronological); `syncAudio` hardcodes `role='in'`, so outgoing audio never fades (loudness differs from export's `acrossfade`); only `fade/fadeblack/wipe*/slide*` are approximated — `circleopen/radial/pixelize/zoomin/...` degrade to a plain alpha dissolve. **Static reasoning only.**

**UI-26 · Low · Razor/trim boundaries** (`timeline.js:477-480`; `store.js:282-287`) — a fixed 8 px edge zone means clips narrower than 16 px at the current zoom are entirely "edge" and can never be moved; `splitClipAt` silently ignores splits within 0.05 s of either edge (no feedback). **Static reasoning only.**

**UI-27 · Low · GUI never disables hardware acceleration** (`main.js:52-65`) — `disableHardwareAcceleration()`/`--disable-gpu*` are applied only in `--cli` mode (or when `NC_DEBUG_PORT` is set); without the extra switches the GUI aborts at startup with `GPU process launch failed: error_code=18 … FATAL: GPU process isn't usable. Goodbye.` **Verified by execution (environment-dependent)** — first launch attempt, `review/artifacts/ui/e-err.txt`.

**UI-28 · Low · Transition list/README drift** (`timeline.js:905-908`; `index.html:154-171`; README:39,60) — quick picker offers 8 types, Properties 16; README advertises "Fade to White" (nonexistent) and "Custom bitrate" quality (UI only Low/Medium/High). **Static reasoning only.**

**UI-29 · Low · Drop-import status lies** (`app.js:424-435`) — reports `Imported ${paths.length}` (attempted paths), counting duplicates (UI-22), probe failures and subtitle paths as imported media; `importMedia` also emits `media` twice (`store.addMediaInfo` + `app.js:40`). **Static reasoning only.**

**UI-30 · Low · Add-at-playhead overlap** (`app.js:106-113`) — always inserts at `state.playhead`; if a clip already covers that time, `reconcileTrack` silently creates a transition instead of "adding at playhead". **Static reasoning only.**

## Refuted / checked, no finding
- **Marquee dangling on release outside the canvas:** refuted — `setPointerCapture` is called for every hit (`timeline.js:528`), so `pointerup` is still delivered; release over the preview ended the marquee (`marquee=null`, status "0 clip(s) selected").
- **"Start is not clamped to media duration":** not applicable — `start` is a timeline position; the real defect is UI-05. `setClipDuration`/`setClipInPoint` do clamp.
- **Space/Delete typing conflict via Electron menu accelerators:** not confirmed — OS-level `SendKeys` never reached the window in this session and CDP-injected keys bypass menu accelerators (Space inserted into a textarea, `playing=false`). Worth re-testing interactively: `main.js:180,188` register bare `Delete`/`Space` accelerators, which in Electron normally intercept those keys before the page.
- **Export cancel:** `#exp-stop → api.cancelExport` kills ffmpeg and reports "Export canceled" (verified via `export:cancel`).

## Evidence index (`review/artifacts/ui/`)
`cdp.mjs` (CDP harness incl. forced page visibility), `t0..t13*.mjs` + matching `*.json` raw observations, `exp-export.mjs` (filter graph + frame curve), screenshots `t5b-scroll0/200.png`, `t10-header-gone.png`, `t12-sel-0/100/200.png`, `t6-tooltip-injection.png`, `h1-preview-*.png`, `h1-frame-*.png`, `exp-frame-*.png`; CLI cross-check projects `h2-overlap.ncproj`, `h2-stale.ncproj`, `h1-*.ncproj`, `t4-fadeblack.ncproj`; launch logs `e-out.txt`, `e-err.txt`, `pid.txt`.

```json
{"findings":[
{"id":"UI-01","severity":"Critical","title":"Drag-to-move compounds pointer delta on every pointermove","file":"renderer/js/timeline.js","line":676,"verified":true},
{"id":"UI-02","severity":"High","title":"Timeline scroll offset applied twice; header column scrolls off; zoom-at-cursor drifts","file":"renderer/js/timeline.js","line":211,"verified":true},
{"id":"UI-03","severity":"High","title":"Preview transition 'out' role is dead code (fadeblack dark half / slide-out never happen)","file":"renderer/js/preview.js","line":119,"verified":true},
{"id":"UI-04","severity":"High","title":"Properties transition Type/Duration are dead controls for a selected clip","file":"renderer/js/props.js","line":35,"verified":true},
{"id":"UI-05","severity":"High","title":"Editing Start skips reconcileTrack (overlaps, stale transitions, unsorted clips)","file":"renderer/js/props.js","line":15,"verified":true},
{"id":"UI-06","severity":"High","title":"Export always uses transition type 'fade' (prevClipFor called with a string)","file":"renderer/js/exporter.js","line":161,"verified":true},
{"id":"UI-07","severity":"Medium","title":"Empty tracks cannot be deleted; inverted message; non-empty track delete unconfirmed","file":"renderer/js/timeline.js","line":946,"verified":true},
{"id":"UI-08","severity":"Medium","title":"Opacity/Volume sliders are not undoable; history pushed after mutation, always as volume","file":"renderer/js/props.js","line":54,"verified":true},
{"id":"UI-09","severity":"Medium","title":"Plain clip click pushes history and marks project dirty","file":"renderer/js/timeline.js","line":578,"verified":true},
{"id":"UI-10","severity":"Medium","title":"Broken thumbnail URL causes new Image()+request on every redraw; _thumbImg serialized","file":"renderer/js/timeline.js","line":231,"verified":true},
{"id":"UI-11","severity":"Medium","title":"Remove from Library silently deletes timeline clips","file":"renderer/js/app.js","line":98,"verified":true},
{"id":"UI-12","severity":"Medium","title":"Subtitles tab does not refresh when cues are imported","file":"renderer/js/app.js","line":141,"verified":true},
{"id":"UI-13","severity":"Medium","title":"Match source fps floors at 30 (24fps footage exports at 30)","file":"renderer/js/app.js","line":357,"verified":true},
{"id":"UI-14","severity":"Medium","title":"masterVolume preview-only; preview caps clip volume at 100% while export amplifies","file":"renderer/js/preview.js","line":242,"verified":true},
{"id":"UI-15","severity":"Medium","title":"MediaRecorder construction failure leaks the microphone stream","file":"renderer/js/app.js","line":228,"verified":true},
{"id":"UI-16","severity":"Medium","title":"Additive marquee toggles already-selected clips off; status counts picked","file":"renderer/js/timeline.js","line":744,"verified":true},
{"id":"UI-17","severity":"Medium","title":"Format selector does not control output container; audio-only rows shown","file":"renderer/js/app.js","line":332,"verified":true},
{"id":"UI-18","severity":"Medium","title":"Export dialog re-opens during export (isExporting unused)","file":"renderer/js/app.js","line":46,"verified":true},
{"id":"UI-19","severity":"Low","title":"Zoom slider/buttons never repaint the timeline","file":"renderer/js/app.js","line":412,"verified":true},
{"id":"UI-20","severity":"Low","title":"Titles render on hidden tracks and for audio-track clips","file":"renderer/js/preview.js","line":266,"verified":true},
{"id":"UI-21","severity":"Critical","title":"Tooltip innerHTML sink via media name / transition type (cross-ref security reviewer)","file":"renderer/js/timeline.js","line":35,"verified":true},
{"id":"UI-22","severity":"Low","title":"Media duplicate detection is case-sensitive","file":"renderer/js/app.js","line":30,"verified":true},
{"id":"UI-23","severity":"Low","title":"Save As clears currentFile before dialog; cancel loses previous path","file":"renderer/js/app.js","line":285,"verified":false},
{"id":"UI-24","severity":"Low","title":"Subtitle cue editor accepts start>end; colour picker floods history","file":"renderer/js/app.js","line":179,"verified":true},
{"id":"UI-25","severity":"Low","title":"Preview composites overlaps in array order; audio fade hardcodes 'in'; most transition types approximate","file":"renderer/js/preview.js","line":114,"verified":false},
{"id":"UI-26","severity":"Low","title":"Razor/trim boundary: short clips all edge; split near edge silently ignored","file":"renderer/js/timeline.js","line":477,"verified":false},
{"id":"UI-27","severity":"Low","title":"GUI never disables hardware acceleration outside --cli (GPU-less crash)","file":"main.js","line":52,"verified":true},
{"id":"UI-28","severity":"Low","title":"Context-menu transition list (8) vs Properties (16); README 'Fade to White' missing","file":"renderer/js/timeline.js","line":905,"verified":false},
{"id":"UI-29","severity":"Low","title":"Drop-import status counts attempted paths, not imported media","file":"renderer/js/app.js","line":430,"verified":false},
{"id":"UI-30","severity":"Low","title":"Add to Timeline at Playhead silently creates a transition on occupied time","file":"renderer/js/app.js","line":106,"verified":false}
]}
```
