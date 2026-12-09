# NovaCut Studio — Phase 9 Roadmap (Sprints 69–76 → v2.7.0)

**Theme: Deep Color.** Phase 9 gives color the depth the audio side just got. NovaCut ALREADY ships a per-clip color engine (Sprint 10 `color.js`: `clip.color={on,exposure,contrast,saturation,temperature,lut}`, empirically mapped to FFmpeg `eq`/`colortemperature`/`lut3d` with .cube extension validation + CSS-filter preview). Phase 8's discipline carries over: **every engine empirically verified against the real bundled FFmpeg 6.1.1** (filter shapes probe-tested, renders measured), **every GUI keeps the exporter untouched** via documented carrier-key seams, **engine-first waves + sequential GUIs on app.js**. Lane: features/UI/flow only; business/GTM parked.

## 1. Research round 9 (2026-12-10) — signals

| # | Signal | Evidence | Phase-9 response |
|---|---|---|---|
| N41 | **Video scopes are the grading measurement currency** — histogram, waveform, vectorscope, false color are how colorists read exposure/color | [dualview scopes guide](https://www.dualview.ai/blog/guides/video-scopes-guide.html) | S69: scopes engine (histogram/waveform/vectorscope from frame data) + scope panel |
| N42 | **3D LUT management is a category** — .cube/.3dl application, free-LUT libraries, conversion looks, creative presets, intensity | [filmora 3D LUT](https://filmora.wondershare.com/video-editing-tips/add-3d-lut-to-videos.html), [swarmify free LUTs](https://swarmify.com/blog/free-video-luts-color-grading/) | S70: LUT management (library/validation/intensity/blend) on the existing lut3d base |
| N43 | **Shot/color matching is a workflow** — Premiere Color Mode (sequence/group/clip levels), match-to-reference, B-roll matching | [FilmRiot shot matching](https://www.youtube.com/watch?v=10eyJAju2Hc), [Leumos AI shot matching](https://leumos.ai/blog/shot-matching-ai-color-grading) | S71: color/shot matching engine (reference→correction) + match flow |
| N44 | **FFmpeg color-grading filters are deep** — curves, colorbalance, colorchannelmixer, eq beyond the basic knobs | [zencopa FFmpeg color grading](https://zencopa.com/learn/ffmpeg-video-color-grading-and-filters-tutorial), [ffmpeg filters](https://ffmpeg.org/ffmpeg-filters.html) | S72: advanced grading controls (curves/colorbalance/looks) extending color.js |

## 2. Sprint specs (engine-first split; GUIs sequential on app.js)

### Sprint 69 — Color Scopes
- **Engine (S69-A):** NEW `renderer/js/scopes.js` (pure): scope computation from frame RGB/luma data — `histogramFromFrame(pixels)` (per-R/G/B + luma distribution, 256 bins or downsampled), `waveformFromFrames(frames)` (luma-vs-horizontal-position rows), `vectorscopeFromFrame(pixels)` (R→G/B chroma scatter, or YCbCrCbCr). Deterministic sampling contract (the GUI samples frames via the existing motion-analysis gray-frame path or a new RGB sample; the engine shapes the scope data). Pure, deterministic, frozen-input purity, junk-tolerant.
- **GUI (S69-B):** a SCOPE panel (house placement — a Studio card or an overlay on the preview, document): histogram + waveform + vectorscope renderings (canvas or CSS) from the engine's scope data, fed by a deterministic frame sample of the current clip/playhead; the scopes update on clip/playhead change.
- **Acceptance:** scope computations hermetic (sample pixel arrays); renderings draw; no playback regression; determinism.

### Sprint 70 — LUT Management
- **Engine (S70-A):** NEW `renderer/js/lutmanager.js` (pure): LUT library model — validate a .cube/.3dl/.dat file shape (LUT_SIZE header, grid-point count, value range — the color.js lut3d extension rules), a LUT library entry shape (id/name/path/kind/intensity), `lutIntensityArgs(lut, intensity)` (blend a LUT at partial strength — the FFmpeg lut3d + mix/blend pattern, VERIFY empirically), library serialize/deserialize. Compose with color.js's lut field. Pure.
- **GUI (S70-B):** a LUT BROWSER/management surface (house placement — extend the Color Studio or a LUT card, document): list/browse available LUTs (the LUT_PACK + custom .cube files), select/apply to a clip, an INTENSITY/blend control, validation feedback (a malformed .cube is refused with a reason). Wire into the existing clip.color.lut field.
- **Acceptance:** LUT validation + library hermetic; intensity blend empirically verified; apply/preview; legacy byte-stability.

### Sprint 71 — Color / Shot Matching
- **Engine (S71-A):** NEW `renderer/js/colormatch.js` (pure): match a clip's color to a REFERENCE — compute per-channel mean/std of the source vs reference frame stats, derive a correction (the exposure/contrast/saturation/temperature delta, or a colorbalance/eq correction) that aligns them; `matchCorrection(sourceStats, refStats)` → a color-model correction; deterministic. Compose with color.js's knobs. Pure.
- **GUI (S71-B):** a MATCH-TO-REFERENCE flow (house placement — a Color Studio action, document): pick a reference clip/frame, compute the match correction, preview it, apply to the target clip as ONE undo step (rides the clip.color model). B-roll matching (match a B-roll clip to the A-roll reference).
- **Acceptance:** match-correction computation hermetic; apply-one-undo-step; composes with color.js; determinism.

### Sprint 72 — Advanced Grading Controls
- **Engine (S72-A):** extend `renderer/js/color.js` (APPEND — additive, do not modify existing exports) with advanced grading: `curves` (the FFmpeg curves filter — master/RGB per-channel control points, VERIFY empirically), `colorbalance` (shadows/mids/highlights R/G/B balance, VERIFY empirically), `colorchannelmixer` (channel mixing); each maps onto the clip.color model (new optional keys, absent-stays-absent byte-stability). Pure.
- **GUI (S72-B):** advanced grading controls in the Color Studio (curves editor / colorbalance sliders / channel mixer), composing with the existing exposure/contrast/saturation/temperature knobs; live preview where CSS can approximate, export is the reference.
- **Acceptance:** advanced filter shapes empirically verified + appended to color.js; new clip.color keys byte-stable; controls compose.

### Sprint 73 — Grading Presets / Looks
- **Engine (S73-A):** NEW `renderer/js/looks.js` (pure): grading LOOK presets — named combinations of LUT + color.js knobs (cinematic looks, conversion looks, creative presets); `lookToColorModel(lookId)` → a clip.color patch; a look library shape (serialize/deserialize). Compose with color.js + lutmanager. Pure.
- **GUI (S73-B):** a LOOKS browser (house placement — a Color Studio card, document): browse named looks, apply one to a clip as ONE undo step (rides clip.color), the look's LUT + knobs composed.
- **Acceptance:** look→color-model hermetic; apply-one-undo-step; look library; composes with color.js + LUT.

### Sprint 74 — Color Workflow / Group Grading
- **Engine (S74-A):** NEW `renderer/js/colorworkflow.js` (pure): group/sequence-level grading — apply a grade (color model or look) to a GROUP of clips (selected clips, a track, or the whole sequence) as ONE undo step; a group-grade model; B-roll auto-match (match B-roll clips to an A-roll reference via S71). Pure (the engine shapes the group patch; the GUI applies it).
- **GUI (S74-B):** a group-grading surface (house placement — a Color Studio workflow section, document): select a group (selection/track/sequence), apply a grade or look to the group as ONE undo step, B-roll match action.
- **Acceptance:** group-grade model hermetic; apply-one-undo-step across a group; B-roll match composes with S71; determinism.

### Sprint 75 — Phase-9 Polish + Audit
- i18n completeness + a11y round 6 for ALL phase-9 surfaces (scopes panel, LUT browser, match flow, advanced controls, looks browser, group grading): keyboard/SR/contrast/reduced-motion audit, zh-CN naturalness, coverageReport ≥ 100%. Friction re-measure (audit-table).
- **Acceptance:** coverage held; new surfaces pass the a11y audit; audit-table delivered.

### Sprint 76 — v2.7.0 Release Gate
- Full QA sweep (all suites + export-smoke + perf-probe + staged live CDP smoke over phase-9 surfaces), CHANGELOG v2.7.0, version bump, tag.

## 3. Dependencies & ordering
- **Wave 1 (parallel, disjoint engines):** S69-A (scopes.js) ∥ S70-A (lutmanager.js) ∥ S71-A (colormatch.js). S72-A (color.js append) joins if a slot frees (it appends color.js — no other wave-1 agent touches it).
- **Wave 2 GUIs (sequential on app.js):** S69-B → S70-B → S71-B → S72-B → S73-B → S74-B.
- S73 (looks) composes with S70 (LUT) + color.js; S74 (workflow) composes with S71 (match) — order accordingly.
- S75 polish after the GUI wave; S76 gate.

## 4. Status board

| Sprint | Theme | Status |
|---|---|---|
| 69 | Color scopes (histogram/waveform/vectorscope) | ✅ done — engine ✅ (task-116: 8e1e6ce, 17 tests) + GUI ✅ (task-119: Studio-card histogram + waveform + vectorscope (canvas), bounded canvas-preview sampling feed (≤192px/120ms/6-frame ring/stride 2), visibility-aware clip mirror, role=img a11y; 12 i18n keys; 235/235; commit 7c15fdf) |
| 70 | LUT management (library/validation/intensity) | ✅ done — engine ✅ (task-117: 92d3348, empirically-mirrored validation + bit-exact blend, 32 tests) + GUI ✅ (task-123: Studio LUT card (pack+library+session imports), apply via composeClipColor one undo step, app-side intensity carrier, .cube validation refusal, luts.json library (strict write/lenient read), partial-blend filter_complex seam (exporter untouched); 50 i18n keys; 1910/1910; commit 31f9636) |
| 71 | Color / shot matching | ✅ done — engine ✅ (task-118: 722a672, empirically-designed colorbalance shape, 32 tests) + GUI ✅ (task-124: Studio match card (reference/target pickers + Go/Sample riding the S69-B bounded grab), deterministic clip guard + settle wait, measured-pair correction preview, apply one undo step, B-roll pass (one undo step, corrections mirror for S74-B); 53 i18n keys; 266/266; commit 0ba2634) |
| 72 | Advanced grading controls (curves/colorbalance) | ✅ done — engine ✅ (task-120: f981fff, color.js append +355/−0, empirical shapes, 55 tests) + GUI ✅ (task-125: Studio advanced card (point-list curves editor + 9 colorbalance + 9 channel-mixer sliders, no alpha), export-only preview w/ live reference filter line, apply one undo step (absent-stays-absent via undefined), section rides above the S71-B marker; 56 i18n keys; 297/297; commit 225cb77) |
| 73 | Grading presets / looks | ✅ done — engine ✅ (task-121: 275daf3, 9 looks + library + group apply, 28 tests) + GUI ✅ (task-126: Studio looks card (category-grouped browser + custom library looks.json strict-write/lenient-read cap 64), resolved-patch preview, apply one undo step (merge keeps/overlays LUT, on:true), save-from-clip, section rides above the S72-B marker; 53 i18n keys; 277/277; commit 220da34) |
| 74 | Color workflow / group grading | ✅ done — engine ✅ (task-122: 122abce, groupGrade + autoMatchBRoll + recipe, 39 tests) + GUI ✅ (task-127: Studio group-grading card (selection/track/sequence via resolveGroup, patch-or-LOOK grade, dry-run preview), apply ONE undo step (one pushHistory proof), B-roll adopts engine autoMatchBRoll, saved-grade recipes (grade-recipes.json), section rides above the S73-B marker; 74 i18n keys; 1941/1941; commit 726a573) — FULL SUITE 1941/1941 |
| 75 | Phase-9 polish + audit | ✅ done (task-128: AUDIT TABLE — scopes canvas WCAG 1.4.11 fixes (same-hue strokes R3.81/G3.25/B3.70, baseline/graticule .65, scatter hue-locked, vec 148→176 1:1), LUT/looks row keyboard path (tabIndex+Enter/Space+focus retention) + accent-deep selection borders, match/advanced :focus-visible ring restoration, 10 zh de-machine-translations + 5 punctuation normalizations, zero motion/hardcoded-hex in phase-9 CSS, coverage 100% (2878 keys), startup/memory unaffected (6 modules 4.31ms eval ~732 KiB); 3 documented deferrals; 263/263; commit see below) |
| 76 | v2.7.0 release gate | ✅ SHIPPED v2.7.0 — gate: 1948/1948 tests (47 suites), export-smoke all scenarios, perf-probe pass, staged CDP smoke (six color cards + all session hooks + live scopes sample, zero native dialogs, zero page errors); CHANGELOG v2.7.0 + version bump; tagged |

**Release plan:** ✅ **v2.7.0 SHIPPED** (tag on the S76 completion commit, 2026-12-10) — deep-color phase: scopes, LUT management, color/shot matching, advanced grading, grading looks, group grading + polish/audit. Gate: 1948/1948 tests, export-smoke clean, perf budgets passed, staged CDP smoke (zero native dialogs/page errors). **Phase 9 (sprints 69–76) COMPLETE.** Next: phase 10 (S77–84 → v2.8.0, text & layout). Parked business items: PHASE4-KICKOFF.md §5 D1–D10. Master arc: PHASE6-15-PLAN.md.