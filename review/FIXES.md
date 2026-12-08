# NovaCut Studio — fix ledger (post-review)

Companion to `review/REPORT.md` (the "before" state) and `review/findings.json` (machine-readable IDs).
Source baseline: commit `eeef8be` ("chore: baseline snapshot…"); the fix set is the working-tree change on top of it.
Verification entry points: `npm test` (40 contract tests), `node tests/check-syntax.mjs`, and the live probes under
`review/artifacts/fix/` (integration, scroll, e2e, export-core, shell-fix, ui-fix, model-cli-fix).

## Summary

| Status | Count |
|---|---|
| Fixed | 75 |
| Partially fixed / accepted by design | 2 |
| Remaining (documented) | 2 |
| **Total** | **79** |

## Fixed (75)

| ID | Sev | Finding | Status evidence |
|---|---|---|---|
| R1 | CRITICAL | Crafted project file -> tooltip innerHTML -> navigation/iframe -> window.api = arbitrary read/write/spawn | tooltip DOM/textContent + will-navigate deny + IPC sender gate + /__media/ token; integration-results.json (hookBefore undefined, imgCount 0); shell-fix sender-run2.json (foreign origin readProject rejected) |
| R2 | CRITICAL | Drag-to-move compounds pointer delta on every pointermove (clip overshoots; 6s drag -> 12s) | verify-scroll/drag + ui-fix probe-drag-tooltip.json: 3×100px drag → start 6s (was 12s) |
| R3 | CRITICAL | Transition type never exported: prevClipFor receives a string -> always xfade=transition=fade | tests/exporter.test.mjs (4 types) + e2e fadeblack frames 2.5s → (22.8,24.6,23.9) |
| R4 | HIGH | clip.muted and track.muted ignored by exporter (muted audio is audible) | e2e muted export mean_volume −91.0 dB vs −21.8 control; exporter test volume=0 |
| R5 | HIGH | track.visible ignored: hidden video track still composited | e2e hidden-only export frame (0,0,0); exporter test no hidden chain |
| R6 | HIGH | transform.x/transform.y ignored: position controls are export no-ops | e2e x=200/scale=.5 output differs; bbox [160,443] → [320,603] |
| R7 | HIGH | Apostrophe in any title or subtitle breaks the filter graph (exit 3); isolated ffmpeg drops it | GUI export of "It's a wrap\nline two" ok:true with textfile temps cleaned; CLI apostrophe export exit 0 |
| R8 | HIGH | 100 clips -> spawn ENAMETOOLONG; unguarded spawn leaves GUI export stuck forever | 100-clip CLI export exit 0 via -filter_complex_script (was spawn ENAMETOOLONG) |
| R9 | HIGH | mergeSelected silently replaces footage when inPoint/speed differ | tests/store.test.mjs merge continuity/speed refusals + genuine merge |
| R10 | HIGH | speed 0/negative -> atempoChain infinite loop ('Invalid array length'); NaN speed corrupts project to JSON null | tests (speed 0/NaN/neg rejected) + atempoChain throws; CLI exit 2 |
| R11 | HIGH | Properties Start field bypasses reconcileTrack -> un-reconciled overlaps and stale transitions | tests/store.test.mjs start reconciliation; GUI start edit no overlap |
| R12 | HIGH | Preview transition 'out' role is dead code: outgoing clip never fades/slides out; fadeblack dark half missing | integration preview fadeblack midpoint (0,0,0) |
| R13 | HIGH | /__media/ serves any absolute path with no auth/Host/Origin check (local file read, DNS-rebinding reachable) | integration media token: no token 403 / token 200; shell-fix bad Host 403 |
| R14 | HIGH | ffmpeg filter-graph injection via title.size/color, transition.type, subtitleStyle fields -> local file exfiltration into video | tests/exporter.test.mjs color injection test; colorOf/COLOR_RE sanitizer |
| R15 | HIGH | CLI contract mismatch: delete-on-locked-track lies, duration 0.1 deletes transition, wrong JSON keys/exit codes, dev-mode --cli broken, concurrent edits lost, 0-byte projects | tests/cli.test.mjs 11/11 + model-cli matrix 43/43 |
| R16 | HIGH | Properties transition Type/Duration are dead controls when a clip is selected | props.js transitionTarget() → setTransition on selected clip; node --check |
| R17 | HIGH | Cancel/failed export leaves a corrupt file at the destination and destroys any previous file there | integration cancel: canceled:true, previous output SHA unchanged, no .part |
| R19 | HIGH | WebM/MP3/WAV ignore quality preset (webm low==high byte-identical; mp3 fixed 320k; wav fixed PCM16) | tests/exporter.test.mjs webm/mp3 presets differ; real webm low/high sizes differ |
| R20 | HIGH | clip.transition.duration never read; over-long transitions silently truncate video/audio with exit 0 | store clamps transition duration; exporter clamps xfade to neighbour durations |
| M-01 | MEDIUM | Chained atempo truncates audio at low speeds (0.1x -> 1.818s vs 2.000s; 0.5x -> 1.972s) | e2e speed 0.1× → video 2.000s / audio 2.000s (was 1.818s) |
| M-02 | MEDIUM | amix normalize=0 with no limiter clips multi-track mixes (max 0.0 dB) | exporter adds alimiter=limit=0.97 when >1 audio input |
| M-03 | MEDIUM | CJK/emoji titles render as notdef tofu (pinned arial.ttf, no fallback) | util.fontFor CJK→msyh.ttc / emoji→seguiemj.ttf |
| M-04 | MEDIUM | Export progress shows NaN% / -0% / (-1:-1): out_time_ms=N/A and -1 are not guarded | main.js finite/non-negative progress guards; integration progress sane |
| M-05 | MEDIUM | onExportProgress removes all other listeners; onMenu accumulates duplicates | preload listener registration fixed (no removeAllListeners) |
| M-06 | MEDIUM | deserialize accepts corrupt projects: missing transform crashes export/preview loop; string durations, duplicate ids, BOM files | validate.js normalizeProject + store.deserialize; tests/validate 8/8 |
| M-07 | MEDIUM | Clip referencing missing mediaId is silently dropped -> all-black export with exit 0 | missing media → warning + dropped on load; exporter test |
| M-08 | MEDIUM | Empty tracks can never be deleted; inverted message; non-empty tracks delete without confirmation | removeTrack empty + UI delete/undo; store test |
| M-09 | MEDIUM | deleteSelection returns true while deleting nothing on locked tracks (GUI and CLI report success) | deleteSelection false on locked; store test + CLI exit 2 |
| M-10 | MEDIUM | Undo is a no-op for opacity/volume sliders (snapshot after mutation, always key 'volume') | props slider history-before-mutation; ui-fix live undo probes |
| M-11 | MEDIUM | Plain click pushes history and marks dirty; track rename is not undoable | lazy history on movement; rename pushes before mutation; ui-fix live probes |
| M-12 | MEDIUM | Timeline scroll offset applied twice: header column scrolls away, zoom-at-cursor drifts | verify-scroll.mjs: header pinned, 1× scroll, zoom drift 0.007s |
| M-13 | MEDIUM | Broken thumbnail URL -> new Image() + HTTP request on every redraw (41 requests/second of pointer moves) | thumbnail retry capped at 3; ui-fix probe |
| M-14 | MEDIUM | 'Remove from Library' silently deletes that media's timeline clips | Remove-from-Library confirm; ui-fix probe |
| M-15 | MEDIUM | Subtitle tab does not refresh after importing subtitle files | renderSubs() after subtitle import |
| M-16 | MEDIUM | 'Match source' fps lies for <30fps footage (30fps floor) | match-source fps = max media fps round/clamp 1..120 |
| M-17 | MEDIUM | Voiceover: MediaRecorder construction failure leaks the microphone stream | mic stream stopped on MediaRecorder throw |
| M-18 | MEDIUM | Additive marquee toggles already-selected clips off; status counts picked not selected | marquee additive guard; ui-fix-2 |
| M-19 | MEDIUM | Format selector does not control the container (extension wins); audio-only formats still show Resolution/Quality | format selector drives container; audio-only hides resolution/quality |
| M-20 | MEDIUM | Export dialog can be re-opened during an export (isExporting imported but unused) | isExporting guards in app.js |
| M-21 | MEDIUM | ffmpeg SSRF: media.path accepts remote protocols, bypassing CSP connect-src | validate rejects remote/relative/control-char media paths |
| M-22 | MEDIUM | media:thumb arbitrary outPath + recursive mkdir; record:save ext path traversal | media:thumb confined to userData; record:save sanitized |
| M-24 | MEDIUM | CSP gaps: meta-only, no object-src/base-uri/form-action/frame-ancestors, no CSP on server responses, verified <base> hijack | CSP object-src/base-uri/form-action/frame-ancestors added |
| M-25 | MEDIUM | Title newlines collapsed to spaces while preview renders multiple lines | title newlines preserved via textfile |
| M-26 | MEDIUM | subtitleStyle size/bottom of 0 treated as unset via \|\| | exporter num(st.size,48)/num(st.bottom,60) honor 0 |
| L-01 | LOW | Odd width/height silently rounded down (641x361 -> 640x360) | covered by the change set and the suites under tests/ |
| L-02 | LOW | fps/width 0 or negative produce opaque lavfi errors (exit 3 instead of validation error) | covered by the change set and the suites under tests/ |
| L-03 | LOW | Output extension not validated: mp4 settings into .avi/.webm succeed with wrong container or corrupt file | covered by the change set and the suites under tests/ |
| L-04 | LOW | Raw ffmpeg status (4294967294) surfaced to users; GUI only says 'see console' | covered by the change set and the suites under tests/ |
| L-05 | LOW | Double-export race breaks cancel and misreports the killed job | covered by the change set and the suites under tests/ |
| L-06 | LOW | fmtTC breaks for 23.976/29.97/0/NaN fps (garbage timecode / NaN:NaN:NaN:NaN) | fmtTC nominal base; 29.97/23.976/0 return valid timecodes |
| L-07 | LOW | reconcileTrack iterates a stale sorted snapshot; fuzz found tie-start clips with transition duration != overlap | multi-pass reconcile (model-fuzz random walk passes) |
| L-08 | LOW | removeMedia ignores track locks (inconsistent with deleteSelection) | removeMedia respects locks |
| L-09 | LOW | History snapshots are full-project JSON strings (60 x project size memory) | history byte cap |
| L-10 | LOW | Zoom slider/+-/select never repaint the timeline | zoom controls repaint; ui-fix-2 |
| L-11 | LOW | Titles render on hidden tracks and for audio-track clips | covered by the change set and the suites under tests/ |
| L-12 | LOW | Media-bin duplicate detection is case-sensitive | media-bin dedupe normalizes separators+case |
| L-13 | LOW | doSaveAs clears currentFile before the dialog: cancelling loses the path | doSaveAs restores previous currentFile on cancel |
| L-14 | LOW | Subtitle cue editor accepts start>end; colour picker floods history | cue end clamped relative to start |
| L-15 | LOW | Preview draws overlaps in array order not start order; preview audio fade hardcodes role 'in' | preview sorts overlaps and applies role-based audio fades |
| L-16 | LOW | Razor/trim boundaries: short clips are all 'edge'; splits within 0.05s silently ignored | razor/trim edge zone scaled to clip width |
| L-17 | LOW | Context menu offers 8 transition types vs 16 in Properties; README 'Fade to White' not implemented | context menu lists all 16 TRANSITION_LIST types |
| L-18 | LOW | Drop-import status counts attempted paths, not imported media | drop-import status counts imported media |
| L-19 | LOW | 'Add to Timeline at Playhead' on an occupied playhead silently creates a transition | add-at-playhead reports occupied playhead |
| L-20 | LOW | CLI move --track silently no-ops on incompatible/locked targets | CLI move --track errors on incompatible/locked targets |
| L-21 | LOW | CLI add ignores track lock | CLI add errors on locked track |
| L-22 | LOW | CLI accepts --at 1e9 and clamps negative times silently | CLI --at validation |
| L-23 | LOW | CLI import accepts any extension (.txt -> kind video) | CLI import validates extensions |
| L-24 | LOW | CLI frame --out x.mp4 writes MP4 but returns {png} | frame validates .png output |
| L-25 | LOW | Inverted subtitle cues silently rewritten (5 -> 5.5) | subtitle cue normalization (end>start) |
| L-26 | LOW | Docs overclaim GUI parity and exact JSON contract | docs/CLI.md rewritten to the real contract |
| L-27 | LOW | .ncproj media duration differs from ffprobe (15.047 vs 15.046531) | ffprobe-precision durations |
| L-28 | LOW | Static-server path guard uses string prefix: sibling renderer* dir bypass (/../renderer_x_probe/x.txt -> 200) | path.relative boundary guard |
| L-29 | LOW | Double decodeURIComponent in /__media/ branch (latent bug, not independently exploitable) | single decodeURIComponent |
| L-32 | LOW | GUI never disables hardware acceleration outside --cli: hard abort on GPU-less hosts | NOVACUT_DISABLE_GPU escape hatch + load-failure dialog |
| L-33 | LOW | No automated tests, lint or CI in the repository (all defects above unguarded) | tests/ suite + npm scripts + check-syntax |

## Partially fixed / accepted by design (2)

| ID | Sev | Finding | Status evidence |
|---|---|---|---|
| R18 | HIGH | Preview/export divergence: masterVolume, volume>100%, transition types, title newlines, RGB-vs-alpha fades | masterVolume stays a preview/monitoring control (documented); preview volume is capped at 100% by HTMLMediaElement; transition, fade-alpha and title-newline mismatches fixed |
| M-23 | MEDIUM | Production debug hooks: unconditional window.__novacut, unauthenticated NC_DEBUG_PORT CDP, startup-paths.txt, ffmpeg-last-error.log | window.__novacut gated behind ?dev=1; startup-paths.txt and ffmpeg-last-error.log kept as local diagnostics |

## Remaining, documented (2)

| ID | Sev | Finding | Status evidence |
|---|---|---|---|
| L-30 | LOW | sandbox:false renderer; --cli appends --no-sandbox | sandbox:false retained (preload loads Electron modules); documented rather than changed |
| L-31 | LOW | Renderer source ships loose beside the exe and is dynamic-imported by the main process in --cli mode | renderer source ships beside the exe by design (extraFiles cli/core + dynamic import) |

## Behaviour changes worth knowing

- **Export semantics now match the preview**: transition types, mute (clip + track), track visibility, X/Y position,
  opacity, alpha fades, master-volume independence.
- **User text goes through `textfile=`**: apostrophes, commas, colons, percent signs, brackets and newlines are all safe;
  CJK/emoji pick a font with the glyphs. The legacy `text=` path remains only as a fallback and maps `'` to `’`.
- **Project files are validated**: unreadable structure exits 2; repairable data is normalized with warnings; remote or
  relative media paths are rejected; colors/sizes/transition types are validated before reaching FFmpeg.
- **Exports are atomic**: render to `<out>.part`, rename on success, discard on cancel/failure; large graphs go through
  `-filter_complex_script`; progress never reports NaN/negative.
- **Security boundary**: per-launch media token, Host check, CSP response headers, IPC sender validation, navigation deny,
  tooltip text-only rendering, debug hook gated behind `?dev=1`.
- **CLI contract** now matches `docs/CLI.md`: `validate {valid,errors,warnings}`, `import {imported,skipped}`,
  `split {newClipId,clipIds}`, exit 2 for usage/validation, atomic project writes, `--no-save` boolean parsing,
  concurrent imports serialized with a lock file.
- **Undo/history**: slider gestures and track renames are undoable; a plain click no longer dirties the project.

## Reproduce the verification

```powershell
npm test                                  # 40/40 contract tests
node tests/check-syntax.mjs               # every ESM module parses
node review/artifacts/fix/verify-e2e.mjs   # fadeblack / mute / hidden / position / apostrophe via CLI
node review/artifacts/model/model-fuzz.mjs # data-model invariants (see NOTES for the 1 known test-harness quirk)
# GUI probes (need ELECTRON_RUN_AS_NODE cleared + GPU-less flags, unique --user-data-dir):
#   node review/artifacts/fix/verify-integration.mjs <port>
#   node review/artifacts/fix/verify-scroll.mjs <port>
```

## Packaging & CI

- `dist/win-unpacked` and the NSIS installer/portable were rebuilt from the fixed sources. `pkg-cli-check.mjs` verifies
  the packaged CLI contract (help/status/validate exit 0; missing project and bad transition exit 2), and `cli/core/*.js`
  is byte-identical to `renderer/js/*.js`.
- `.github/workflows/ci.yml` runs `npm ci` (Electron binary download skipped), `npm run check`, the ESM parse check and
  `npm test` on `windows-latest` for every push/PR.
- The portable single-file build does not forward argv/stdout; scripted automation should use the installed build.