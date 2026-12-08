# Data model, undo/redo and mutation invariants — review

Scope: `renderer/js/store.js` (523 lines) and `renderer/js/util.js`, plus their UI call sites (`props.js`, `timeline.js`).
Method: pure-Node ES-module harnesses (no DOM needed) — `review/artifacts/model/model-fuzz.mjs` (43 assertions),
`model-fuzz2.mjs` (targeted follow-ups + fuzz replay), `dump-run.mjs` (graph dump + ffmpeg run).
Raw output: `review/artifacts/model/model-results.json`, `fuzz-violation.json`.

Environment: node v24.22.3. Run: `node review/artifacts/model/model-fuzz.mjs`.

## Invariant table (post-operation, 300 random-walk trials × 25 ops)

| Invariant | Result |
|---|---|
| clips sorted by start | holds (read path sorts defensively) |
| overlap ≥ MIN_TRANSITION ⇒ earlier clip has transition with duration ≤ overlap | **violated** (see M9) |
| 0 < overlap < MIN_TRANSITION ⇒ later clip pushed to end of earlier | holds in `reconcileTrack`, **violated** via `setClipProp('start')` (M2) |
| last clip has no outgoing transition | holds |
| clip.start ≥ 0, duration > 0, all finite | **violated** via speed 0/NaN (M3) |
| split preserves total duration and contiguous source range | holds (incl. speed 2 / inPoint 2) |
| undo/redo round-trips exactly, redo cleared on new edit, 60-entry cap | holds |
| serialize → deserialize → serialize stable; unknown fields preserved | holds |
| malformed project rejected or repaired | **violated** (M6) |

## Findings

### M1 — High — `mergeSelected()` silently replaces footage when clips differ in inPoint or speed
`store.js:422-443`. Merge only checks *same media* and *adjacency (≤0.05 s)*, then `first.duration = clipEnd(second) - first.start`, keeping `first.inPoint`/`first.speed`.
Executed: A (inPoint 0, 5 s) + B (same media, inPoint 10, 5 s) adjacent → `merged=true dur=10 inPoint=0`. The merged clip plays source 0–10 s: B's original 10–15 s content is destroyed, and no warning is shown. Same with A(1×,5 s)+B(0.5×,2 s) → `merged=true dur=7 speed=1`.
Impact: destructive, silent timeline corruption from the "Merge with Next" context-menu action (timeline.js:958-967 always selects the pair and merges).

### M2 — High — `setClipProp(id,'start',v)` skips reconciliation and media clamping (the Properties "Start" field)
`store.js:258-280` only reconciles for `key === 'speed'`; `props.js:15` binds `prop-start` to this path.
Executed in the live app: A(0–5 s), B(5–10 s); setting B.start=2 produced `[{A,0,5,tr:null},{B,2,5,tr:null}]` → 3 s overlap with no transition, i.e. the track invariant is broken from a normal UI action. Export then emits a bare `concat` for the overlapping pair (content jumps), and `validate` reports the project as invalid only afterwards.
Also no clamp against media length (a clip can be dragged past its source via this field).

### M3 — High — speed is never validated; 0/NaN/negative corrupt the project and break export
`store.js:269-278` (`maxDur = (media.duration - inPoint) / clip.speed`).
Executed: `setClipProp('A','speed',0)` → speed 0 kept (duration stays finite because maxDur = Infinity), `setClipProp('A','speed',NaN)` → `speed=NaN duration=NaN`; after `serialize()` the duration becomes JSON `null` (JSON.stringify(NaN) → null) → project silently corrupt on reload.
Downstream: exporter computes `srcDur = duration*speed = 0` → `-t 0.000` input and `setpts=(PTS-STARTPTS)/0` → export failure (exit 3); preview freezes the frame (`srcT = inPoint + (t-start)*0`).
UI clamps speed to 0.1–10 (`props.js:17`), but the CLI (`props --speed 0`) and any project file can set it.

### M4 — Medium — empty tracks can never be deleted, and the UI prints the inverted reason
`store.js:460-467`: `removeTrack` returns false when `!track.clips.length`. `timeline.js:946` then shows "Track is not empty - clear it first" for an *empty* track.
Executed in the live app: add video track → header context menu → click "Delete Track" → `status="Track is not empty - clear it first"`, tracks still `["vt1","Video 2"]`. The only way to remove a track is to fill it with a clip first, delete the track, then undo/redo gymnastics.

### M5 — Medium — `deleteSelection()` reports success while deleting nothing on locked tracks
`store.js:323-347` skips locked tracks but still clears selection and returns `true`.
Executed: lock track → select clip → `deleteSelection()` → `returned=true clipStillThere=true`. The CLI `delete` command (cli.mjs:442-450) prints `{deleted:<id>}` and exits 0.

### M6 — Medium — `deserialize()` accepts corrupt project files; failures surface as TypeErrors / silent black video
`store.js:509-523` only checks `data.project` truthiness, then repairs only `tracks[].clips`, `subtitles`, `subtitleStyle`.
Executed (CLI export of crafted `.ncproj`):
| input | result |
|---|---|
| `tracks:null` / not array | rejected: "state.project.tracks is not iterable" (exit 2) |
| clip missing `transform` | accepted by load; export throws `Cannot read properties of undefined (reading 'scale')` (exit 2); GUI preview `drawClip` throws in the rAF loop every frame |
| `duration:"2"` (string) | accepted; exports "successfully" with mixed string/number arithmetic |
| duplicate clip ids | accepted; `getClip` returns the first, `setClipProp` edits only the first (ambiguous selection/undo) |
| `duration:1e308` | accepted; timeline length 1e308 |
| clip referencing a missing `mediaId` | accepted; **export succeeds with an all-black video** and exit 0 (exporter skips the clip, `cli.mjs` never fails) |
| project saved with a UTF-8 BOM (common from Windows editors) | rejected with raw parser error `Unexpected token '\uFEFF'` (exit 2) |
| `__proto__` key | no prototype pollution (JSON.parse creates an own property) |
Impact: a hand-edited or partially written project crashes the preview loop or silently renders black instead of failing loudly.

### M7 — Medium — Undo is a no-op for the opacity and volume sliders
`props.js:18,23` commit ranges with `commit=false` on `input`; the blur/`change` handler (`props.js:54-68`) calls `setClipProp(c.id,'volume', c.volume, true)` — always the key `volume`, and it pushes the history snapshot *after* the value has already been mutated, so the snapshot already contains the new value.
Executed in the live app: drag opacity 1→0.4 → click Undo → opacity still 0.4; drag volume 1→0.3 → Undo → still 0.3. (The handler also writes `volume` when the user was editing opacity.)
Impact: every opacity/volume adjustment is unrecoverable and pollutes history with no-op entries.

### M8 — Low — Track rename is not undoable
`timeline.js:937-940`: `track.name = name.trim(); pushHistory();` — snapshot taken after the mutation. Undo restores a state that already contains the new name (verified in the fuzz harness: name after undo = "Renamed").

### M9 — Low — `reconcileTrack()` mutates `b.start` while iterating a stale sorted snapshot → tie-start clips and transition duration ≠ overlap
`store.js:161-181` sorts once, then inside the loop may set `b.start = clipEnd(a)` for tiny overlaps; later pairs are compared against the *updated* `b`, but the array order (and any re-sort by a caller) can differ once two clips share the same start.
Random-walk fuzz (300 trials) minimal failure: `moveClip(B,1.820)` after splits left `B.start = ngr71ezp.start = 1.833`, `B.transition.duration = 0.716` while the actual overlap computed by a fresh sort was 0.694, and `ngr71ezp` (earlier in array order) had no transition. Full dump: `review/artifacts/model/fuzz-violation.json`.
Impact: rare, but the model can hold two same-track clips starting at the same instant, which no UI/export path is designed for.

### M10 — Low — `fmtTC()` produces garbage for non-integer / zero / NaN fps
`util.js:8-16` uses `f % fps` and pads with `padStart(2,'0')`.
Executed: `fmtTC(1.5, 29.97) = "00:00:01:15.030000000000001"`, `fmtTC(10, 23.976) = "00:00:10:0.2400000000000091"`, `fmtTC(1, 0) = "NaN:NaN:NaN:NaN"`. The ruler, status bar, tooltips and time display all use it, so a project with a 23.976/29.97 fps header shows broken timecodes. `clamp(NaN,0,1)` returns NaN (`util.js:6`).

### M11 — Low — `removeMedia()` ignores track locks (inconsistent with `deleteSelection`)
`store.js:408-420` strips the media's clips from every track, including locked ones (verified: locked track → clipsLeft=0). `deleteSelection` refuses locked tracks.

### M12 — Low — History/undo bookkeeping has no dirty tracking of its own
`pushHistory()` is called from `pointerdown` before any movement (`timeline.js:566,578`), so a plain click on a clip creates a history entry (and marks the project dirty) with no change. `setClipProp(commit=false)` never sets `state.dirty`, so unsaved-change prompts depend on the slider's `change` event firing.

## What works well
- `splitClipAt` is correct for speed/inPoint combinations and boundary margins (verified: 0..10@1× → 4 s + 6 s with inPoint 4; speed 2/inPoint 2 → inPoint 8).
- `setClipDuration`/`setClipInPoint` clamp against the media length correctly.
- Undo/redo snapshots are lossless and the 60-entry cap is enforced exactly (verified by 100 edits → 60 undos).
- `serialize → deserialize → serialize` is stable and preserves unknown fields (forward-compatible for plugin data).
- `uid()` produced 0 collisions in 200,000 calls (112 ms) and is filename/HTML safe (`[a-z0-9]+`).
- `addTrack` never produces duplicate names, and `setTransition({duration})` correctly re-spaces the next clip.

```json
{"findings":[
 {"id":"M1","severity":"High","title":"mergeSelected silently replaces footage when inPoint/speed differ","file":"renderer/js/store.js","line":422,"verified":true},
 {"id":"M2","severity":"High","title":"setClipProp(start) bypasses reconcileTrack and media clamp (Properties Start field)","file":"renderer/js/store.js","line":258,"verified":true},
 {"id":"M3","severity":"High","title":"speed 0/NaN accepted -> NaN duration, null on save, broken export","file":"renderer/js/store.js","line":269,"verified":true},
 {"id":"M4","severity":"Medium","title":"removeTrack refuses empty tracks; UI message inverted","file":"renderer/js/store.js","line":460,"verified":true},
 {"id":"M5","severity":"Medium","title":"deleteSelection returns true while deleting nothing on locked tracks","file":"renderer/js/store.js","line":323,"verified":true},
 {"id":"M6","severity":"Medium","title":"deserialize accepts corrupt projects; TypeError or silent black export","file":"renderer/js/store.js","line":509,"verified":true},
 {"id":"M7","severity":"Medium","title":"Undo is a no-op for opacity/volume sliders (snapshot after mutation, wrong key)","file":"renderer/js/props.js","line":54,"verified":true},
 {"id":"M8","severity":"Low","title":"Track rename is not undoable (pushHistory after mutation)","file":"renderer/js/timeline.js","line":937,"verified":true},
 {"id":"M9","severity":"Low","title":"reconcileTrack uses stale sorted snapshot; tie-start clips / transition!=overlap","file":"renderer/js/store.js","line":161,"verified":true},
 {"id":"M10","severity":"Low","title":"fmtTC breaks for 23.976/29.97/0/NaN fps","file":"renderer/js/util.js","line":8,"verified":true},
 {"id":"M11","severity":"Low","title":"removeMedia ignores track locks","file":"renderer/js/store.js","line":408,"verified":true},
 {"id":"M12","severity":"Low","title":"history pollution on click; dirty flag not set by commit=false edits","file":"renderer/js/timeline.js","line":566,"verified":false}
]}
```
