# NovaCut Studio v3.0.0 — independent review + fix round (worktree)

**Reviewed:** `main` @ `8dc7b0a` (v3.0.0 + the v1.1 port) in worktree branch
`dsh-18fbbbc2-7956`.
**Date:** 2026-12-10. **Environment:** Windows, Node 24.22.3, bundled FFmpeg
6.1.1, Electron 45. **Baseline:** `npm run check` green; `npm test`
**2964/2964** pass. **After this round:** `npm run check` green; `npm test`
**2981/2981** pass.

## Method

Five read-only workstreams reviewed the current tree in parallel (export/preview,
store/validation/persistence, CLI/MCP, GUI wiring/a11y, shell/IPC/packaging) and
returned only reproducible findings with file/line evidence. The lead
re-verified each candidate with Node probes against the real modules, then fixed
the confirmed defects with regression tests. No architectural rewrite; every fix
is scoped and additive to the shipped contracts.

## Findings fixed (27)

| # | Sev | Area | Defect | Fix |
|---|---|---|---|---|
| F1 | **Critical** | GUI | Scene-cuts dialog reused the shortcut editor's `sc-close`/`sc-list`/`sc-status`/`sc-done` ids. `getElementById` always returned the shortcut editor's nodes, so the scene list was written into the wrong dialog, status was invisible and the scene Close/Done buttons had no listener. | Scene dialog ids renamed to `sct-*` (`index.html`, `app.js`); 8 bindings repointed. A new UI test asserts **all static ids are unique**. |
| F2 | High | GUI | `#cs-karaoke` was both the karaoke checkbox and the preview wrapper. The preview block stayed `hidden` forever and unchecking the box hid the checkbox itself (no way back in the session). | Wrapper renamed `cs-karaoke-preview`; checkbox keeps `cs-karaoke`. |
| F3 | High | Validation | `normalizeProject` clamped a clip by `media.duration - inPoint` but ignored `speed`; a loaded 10 s source at 2× could carry a 10 s timeline duration (20 s source use), diverging from the store's own 5 s write path. | Clamp is `(media.duration - inPoint) / speed` with the existing warning (test). |
| F4 | High | Templates | The three template timing gates (`extractTemplate`, `validateTemplate`, `applyTemplate`) had the same speed-blind clamp, so a template could encode and restore an over-long source range. | All three divide by speed and warn; regression test covers extract + apply. |
| F5 | High | Export | The GUI hardware-encoder retry rebuilt the graph from the **unscaled** project and omitted `pixelScale`; a GPU/QSV/AMF fallback at a custom size half-sized and mis-anchored every title/caption (the exact D0 failure). | Retry now builds from `exportProject` with `pixelScale: metrics.textScale`; source pin in `tests/exporter.test.mjs`. |
| F6 | High | CLI | `library --apply --engine recipes|chains` silently ignored `--no-save`; the steps replayed through `mutateProject` with save enabled, so an explicit no-write request wrote the project. | `runOpReplay` gained a `noWrite` preview mode and returns `saved:false`; both engines replay against a throwaway copy. Test covers recipes + chains with hash equality. |
| F7 | High | Packaging | `npm run dist` failed at config validation: `artifactName` was nested inside a `win.target` entry, but electron-builder's `TargetConfiguration` allows only `target`/`arch`. No NSIS/portable artifact could be built from v3.0.0. | Removed the target-level key and moved the name to `build.portable.artifactName` (the schema-valid home); config test added. |
| F8 | Medium | GUI | `#btn-batch` existed twice (toolbar and Studio promo). Both listeners attached to the toolbar button, so one click opened the export dialog **and** the batch dialog, while the promo tile was dead. | Promo tile renamed `btn-promo-batch` and wired to `openExportModal(true)`; toolbar keeps `openBatch`. |
| F9 | Medium | GUI | `wireToolbar` re-registered the template/auto-cut/scene handlers already owned by `wireTemplates`/`wireAutoCut`/`wireSceneCuts`; every open ran the analysis twice. | Duplicate registrations removed; UI test pins the ownership. |
| F10 | Medium | Store | `splitClipAt` nulled the clip's outgoing transition on **both** halves; splitting a clip with a wipe/slide lost the user's transition type (reconcile then re-created a generic fade). | The right half now owns a detached copy of the original transition; the new a→b boundary stays a hard cut. Test covers type + overlap clamp. |
| F11 | Medium | Store | Locked tracks were bypassed by `clearTrack`, `splitClipAt`/`splitAtPlayhead` and `applyAutoCutPlan`, while every other mutator honoured the lock. | All three paths refuse/skip locked tracks; tests cover split, clear and auto-cut. |
| F12 | Medium | Validation | A valid uppercase 3-digit chroma colour (`#F0A`) was rejected and reset to default green; the regex only matched lowercase 6-digit hex after expansion. | The normalized hex is lowercased before the regex; test asserts `#F0A → #ff00aa` with no warning. |
| F13 | Medium | Export | `scaleTextForExport` scaled title/caption text only. At non-native sizes clip pan (`transform.x/y`) and every keyframe pan value stayed in project pixels, so the export crop/position diverged from the preview. | The clone now scales clip transform pan and keyframe x/y; tests assert both plus live-project immutability. |
| F14 | Medium | Export | Text-effect pixel values (shadow offsets, stroke width, rounded-bg radius) were not scaled with the font, so 4K exports under-shadowed/under-rounded vs the project preview. | The clone scales the three effect pixel fields (clamped to the engine ranges); D0 test extended. |
| F15 | Medium | Archive | The generated-asset cap compared the **global** asset count to `assetsPerKind`; a 5000-card set silently dropped every thumbnail/proxy. | Per-kind counter; test seeds 5005 cards + 1 thumb + 1 proxy and asserts both survive. |
| F16 | Medium | Shell | HTTP Range suffix requests were mis-served: `bytes=-500` returned bytes `0-500` instead of the last 500; the suffix branch was unreachable after the end-first assignment. | New marked `parseRangeHeader` block handles suffix/closed/open/clamped/malformed ranges; unit-tested. |
| F17 | Medium | Shell | `runProcess` had no timeout; a wedged ffprobe/ffmpeg child on the import/thumb/silence/scene/color IPC paths blocked the handler forever. | A 10-minute process budget kills the child and resolves `timedOut`; source pin added. |
| F18 | Medium | MCP | `bundle-export` was annotated `readOnlyHint:true` although it writes the `--out` bundle file; clients that auto-approve read-only tools would approve a write. | `bundle-export` moved to the destructive set (7 read-only tools); mirror, docs and tests updated. |
| F19 | Medium | MCP | `silence` and `autocut` schemas omitted the CLI's shipped `presets` (and `autocut --list`) flags while the docs said schemas mirror the command flags. | Added `presets` to both and `list` to autocut; docs table updated. |
| F20 | Low | MCP | `scenes` description advertised default threshold `0.4`; the engine default is `0.35`. | Description corrected; schema pin updated. |
| F21 | Low | Preview | Brand margin/opacity `0` were treated as "unset" in the preview (`||`), while the exporter honoured `0`; a margin-0 logo jumped and an opacity-0 logo showed at 90% in preview but vanished in the file. | Preview uses finite-value fallbacks; source pin added. |
| F22 | Low | Preview | Transition preview used the raw overlap while the exporter clamped to `min(durations) - 1 ms` and hard-cut below 50 ms, so short/overflowing overlaps looked different in preview vs file. | Preview mirrors `exportedDur` (clamp + 0.05 threshold); source pin added. |
| F23 | Low | CLI | `frame --quality junk` was accepted and silently ignored (export rejects it). | `cmdFrame` validates against `QUALITIES` and exits 2; CLI test. |
| F24 | Low | Shell | A failed unzip left the half-extracted destination directory behind, colliding with retries. | The handler removes `destDir` before throwing on tar failure. |
| F25 | Low | Shell | `record:save` and `media:saveCard` used `Date.now()` alone; two same-millisecond writes overwrote each other. | Random suffix appended; source pin added. |
| F26 | Low | Shell | Concurrent exports shared `userData/temp/export-<ms>`; one export's cleanup could delete the other's text/LUT files mid-render. | Random suffix appended; source pin added. |
| F27 | Low | CI/docs | CI ran the ESM parse check twice (`npm run check` already does it); docs drift: README still said "eight" read-only tools, and `docs/CLI.md` still claimed a duplicate-only import exits 2. | Duplicate CI step removed; README + CLI docs corrected; `library --no-save` semantics documented. |

## Verification

- `npm run check` — every CJS/ESM file parses.
- `npm test` — **2981/2981** across 76 suites (baseline 2964; +17 regression tests).
- Targeted probes used during the round:
  - duplicate-id census over `renderer/index.html` (now 0 duplicates);
  - `normalizeProject` speed/chroma probes;
  - store split/locked-track probes;
  - exporter filter-graph probes for 1920×1080 vs 640×360 geometry and effects;
  - CLI `library --no-save` hash checks (recipes + chains);
  - CLI `frame --quality junk` exit code;
  - HTTP range parser vectors (`bytes=-500`, `bytes=-1`, open/closed/clamped/malformed);
  - project-template speed clamp extract/apply;
  - archive per-kind cap probe.
- Packaging config: the invalid `win.target[].artifactName` key is gone and a
  test enforces the schema shape. **Executed:** `electron-builder --dir` loaded
  the fixed `package.json`, packaged Electron 45.6.1 into a temp tree, unpacked
  `ffmpeg-static`/`ffprobe-static` and exited 0 (previously the same run failed
  at config validation).

## Remaining / deliberately not changed

These were found by the review but are not defects worth a risky change in this
round; they are recorded instead of half-fixed:

1. **Archive extract does not pre-scan entry types.** A crafted bundle can leave
   symbolic links *inside* the extraction directory (tar refuses `..`/absolute
   escapes and refuses writing through a symlink). A pre-scan (`tar -tf` +
   reject non-regular entries) would close this; the extraction root is already
   confined and the links cannot escape extraction path handling.
2. **`frame` has no MCP tool.** The 24-tool catalogue and its pins are a shipped
   contract; adding a tool is a catalogue change, not a bug fix. `docs/CLI.md`
   documents the CLI frame loop.
3. **`props` edits clips on locked tracks** in both the GUI store and CLI while
   movement/deletion honour the lock. This is the existing store policy (lock =
   timeline-move/delete protection, not a read-only clip), documented here; the
   CLI reviewer treated it as a consistency question, not a defect.
4. **Rounded-bg / word-stagger geometry** remains the documented DOM-free
   approximation; preview is the WYSIWYG authority. No change.
5. **`validateTemplate` does not run `reconcileClips`.** A hand-edited template
   with overlapping clips can instantiate an overlap that the project validator
   would flag. Applying a template is a GUI action that re-renders through the
   store; a full invariant pass there is a separate product decision.

## What was checked and found correct

- Native-size exports stay byte-identical: `scaleTextForExport` early-returns
  the same object; the direct `buildExportArgs` contract is untouched.
- Text wrapping, ASS PlayRes/margins, caption anchor math, kinetic offsets and
  subtitles match between the scaled clone and the export graph.
- Store undo/redo caps, history byte trimming, reconcile multi-pass, optional
  legacy sections (absent-stays-absent), preset bundle round-trips, memoryguard,
  preview cache LRU and scale-model boundaries.
- CLI help/status/validate/import/add/split/trim/move/delete/export/frame/
  montage/autocut/silence/bundle paths not listed above; exit codes 0/2/3;
  atomic writes; stdout purity; MCP handshake, 24 tools, error taxonomy.
- IPC sender gate, Host allow-list, static-file confinement, media token,
  `isInsideDir` traversal/UNC/case vectors, CSP, navigation denial, export
  `.part` atomicity, archive delete confinement.
- GUI import graph, `window.api` surface, label/`for` pairs, i18n coverage
  (3874 keys × 5 catalogs, 100%), shortcut map.

## Artifacts

- This report: `review/REPORT-V3.md`.
- Regression tests live in the existing suites (no new suite file):
  `tests/{validate,store,projectTemplate,creator,archivebundle,exporter,cli,mcp,audit,ui-wiring}.test.mjs`.
- Working-tree diff is the fix set; no generated media was added.
