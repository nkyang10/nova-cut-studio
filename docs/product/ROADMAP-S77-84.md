# NovaCut Studio — Phase 10 Roadmap (Sprints 77–84 → v2.8.0)

**Theme: Text & Layout.** Phase 10 gives on-screen text the depth the color side got in v2.7.0. NovaCut ALREADY ships: `clip.title={on,text,x,y,size,color,animation(none/fade/pop/slideup),bg,bgColor,bgOpacity,uppercase,font}` + a subtitle engine (subtitles.js — SRT/VTT/ASS parse, SUBTITLE_PROFILES, emphasis runs, word-timings, CJK line-breaking) + presets.js caption styles + exporter.js `animationExprs` (drawtext alpha/x/y) mirrored in preview.js + keyframes.js (clip motion). Phase 10 builds kinetic typography, templates, styling, layout, effects, and presets ON TOP. Phase 8/9 discipline carries: **engines empirically verified against the real bundled FFmpeg 6.1.1** (drawtext/ass shapes probe-tested), **GUIs keep the exporter untouched via documented seams** (additive exporter extension only where a new animation/effect must actually render — flagged per sprint), **engine-first waves + sequential GUIs on app.js**. Lane: features/UI/flow only; business/GTM parked.

## 1. Research round 10 (2026-12-10) — signals

| # | Signal | Evidence | Phase-10 response |
|---|---|---|---|
| N45 | **Kinetic typography is a 2026 category** — animated/kinetic text (not just entrance fades) drives comprehension + completion | [flowi kinetic typography 2026](https://www.flowi.video/blog/how-to-animate-text-kinetic-typography-ai-in-2026/), [motionvid kinetic typography](https://motionvid.ai/blog/kinetic-typography-ai) | S77: kinetic title/text animations (typewriter/wipe/scale/per-word reveal) beyond none/fade/pop/slideup |
| N46 | **Subtitle styling + burn-in is a workflow** — styling (font/size/color/outline/bg/position) + karaoke word-highlight + burn-in prevent clutter, lift completion | [syllaby subtitle styling guide](https://syllaby.io/blog/subtitle-styling-burn-in-caption-timing-guide/), [BurnSub 2026 guide](https://www.burnsub.com/blog/burn-subtitles-into-video-complete-guide/) | S79: subtitle styling extension + burn-in + word-highlight (rides the existing word-timings) |
| N47 | **Lower-thirds / text templates are table-stakes** — reusable text layouts (lower third, title card, quote) | [adobe lower thirds](https://www.adobe.com/creativecloud/video/discover/lower-third-graphics.html), [swarmify lower-third templates](https://swarmify.com/blog/free-lower-thirds-templates/) | S78: text-template / lower-third library |
| N48 | **FFmpeg drawtext/ass is the text render substrate** — drawtext for titles/lower-thirds (font/position/timing), ass/subtitles for burn-in | [ffmpeglab drawtext/subtitles](http://www.ffmpeglab.com/articles/ffmpeg-add-text-subtitles-video.html) | S77/S81: empirically-verified drawtext expression shapes; S79: ass/subtitles burn-in |

## 2. Sprint specs (engine-first split; GUIs sequential on app.js)

### Sprint 77 — Kinetic Typography (Title/Text Animation)
- **Engine (S77-A):** NEW `renderer/js/kinetictext.js` (pure): an extended title/text animation model beyond none/fade/pop/slideup — kinetic entrance/exit animations (e.g. typewriter/reveal, wipe, scale-bounce, slide variants, per-word/per-line stagger) as a pure animation-spec → drawtext-expression generator (alpha/x/y/`text` shaper expressions — the exporter's `animationExprs` substrate) + a canvas-preview-parameter mirror. VERIFY each expression shape EMPIRICALLY against the bundled 6.1.1 drawtext (probe `-h filter=drawtext` + real renders like S63/S64/S70 did). Pure, deterministic, frozen-input purity, junk-tolerant. **Exporter integration note:** rendering a NEW animation needs an additive `animationExprs` case in exporter.js — flagged; the engine generates the expression so the additive wiring is mechanical (S77-B or a small follow-up).
- **GUI (S77-B):** a title/text animation picker (the extended set) in the Color/Text Studio + a live preview (canvas mirror) + the additive exporter wiring for the new animations.
- **Acceptance:** animation-spec → expression generator hermetic + empirically verified; picker + preview; additive exporter extension renders the new animations; legacy byte-stability (existing none/fade/pop/slideup unchanged).

### Sprint 78 — Text Templates / Lower Thirds
- **Engine (S78-A):** NEW `renderer/js/texttemplates.js` (pure): a text-template library — named lower-third / title-card / quote / social-overlay templates, each a clip.title/subtitle-style patch (text layout + animation + style); template serialize/deserialize (all-or-nothing library, like S56/S58/S70/S73); template application composes with the existing title/caption render (no exporter surgery — templates are DATA feeding existing paths). Pure.
- **GUI (S78-B):** a text-template browser (Studio card — document placement): browse templates by category, preview, apply to a title/clip as ONE undo step, save custom templates (library persistence).
- **Acceptance:** template library hermetic; apply-one-undo-step; composes with title/subtitle; legacy byte-stability.

### Sprint 79 — Subtitle Styling & Burn-In
- **Engine (S79-A):** extend subtitle styling — NEW `renderer/js/subtitlestyle.js` (pure) OR an additive append to subtitles.js (decide; prefer the new module to avoid touching the shared 817-line engine): a subtitle style model (font family/size/color/outline/border/background/position/margin) + a karaoke word-highlight model (rides the existing word-timings) + a burn-in config (burn vs soft-track, ass/subtitles filter shape — VERIFY empirically). Compose with subtitles.js profiles + presets.js captionStyle. Pure.
- **GUI (S79-B):** a subtitle styling panel (font/size/color/outline/bg/position controls + a word-highlight toggle + a burn-in vs soft-track choice) + live preview.
- **Acceptance:** style model + burn-in filter shape hermetic + empirical; word-highlight rides word-timings; composes with profiles; legacy byte-stability.

### Sprint 80 — Text Layout & Positioning
- **Engine (S80-A):** NEW `renderer/js/textlayout.js` (pure): a text layout model — alignment (horizontal/vertical), margins, safe-zone guides, line spacing, letter/word spacing, multi-line box layout; maps onto the existing drawtext x/y + subtitle positioning. Pure.
- **GUI (S80-B):** text layout controls (alignment/margins/line-spacing/word-spacing) in the Text/Color Studio + live preview.
- **Acceptance:** layout model hermetic; maps onto drawtext positioning; composes with title/subtitle; legacy byte-stability.

### Sprint 81 — Text Effects
- **Engine (S81-A):** NEW `renderer/js/texteffects.js` (pure): text effects — shadow (drawtext shadowx/shadowy/shadowcolor — VERIFY empirically), gradient fill (the drawtext gradient/`boxblur`-ass approach or an ass override — VERIFY), stroke/outline enhancement, background shape (box/rounded). Compose with the existing title/subtitle style. **Exporter note:** shadow/gradient need additive drawtext/ass cases — flagged; the engine generates the shape.
- **GUI (S81-B):** text effects controls (shadow/gradient/stroke/bg-shape) + live preview + the additive exporter wiring.
- **Acceptance:** effect shapes hermetic + empirical; additive exporter extension renders; composes with title/subtitle; legacy byte-stability.

### Sprint 82 — Text Presets / Workflow
- **Engine (S82-A):** NEW `renderer/js/textpresets.js` (pure): a text preset library (named style+layout+effect+animation combinations) + batch text application (apply a preset across cues/titles as ONE undo step — like the S74 group grading). Compose with S77/S78/S79/S80/S81. Pure.
- **GUI (S82-B):** a text preset browser + batch-apply (selection/track/sequence) + saved presets.
- **Acceptance:** preset library hermetic; batch-apply one undo step; composes with the text engines; legacy byte-stability.

### Sprint 83 — Phase-10 Polish + Audit
- i18n completeness + a11y round 7 for ALL phase-10 surfaces (animation picker, template browser, subtitle styling, layout controls, effects controls, preset browser): keyboard/SR/contrast/reduced-motion audit, zh-CN naturalness, coverageReport ≥ 100%. Friction re-measure (audit-table).
- **Acceptance:** coverage held; new surfaces pass the a11y audit; audit-table delivered.

### Sprint 84 — v2.8.0 Release Gate
- Full QA sweep (all suites + export-smoke + perf-probe + staged live CDP smoke over phase-10 surfaces), CHANGELOG v2.8.0, version bump, tag.

## 3. Dependencies & ordering
- **Wave 1 (parallel, disjoint new-module engines):** S77-A (kinetictext.js) ∥ S78-A (texttemplates.js) ∥ S79-A (subtitlestyle.js) ∥ S82-A (textpresets.js). S80-A (textlayout.js) + S81-A (texteffects.js) join in wave 2 (S81 is exporter-touching).
- **Wave 2 GUIs (sequential on app.js):** S77-B → S78-B → S79-B → S80-B → S81-B → S82-B (order by engine readiness; S82-B composes the others).
- S82 (presets) composes S77/S78/S79/S80/S81 — build it last.
- S83 polish after the GUI wave; S84 gate.

## 4. Status board

| Sprint | Theme | Status |
|---|---|---|
| 77 | Kinetic typography (title/text animation) | ✅ done — engine ✅ (task-129: 6ec7d84, 20-id registry + per-frame-verified drawtext + canvas mirror 1e-9, 28 tests) + GUI ✅ (task-132: Studio text-animation card (20 ids grouped 7 ways) + live canvas preview + title.kinetic carrier key (validate whitelists title.animation so kinetic rides a passthrough key) + additive exporter/preview rendering wiring (legacy byte-identical, golden pins green); 46 i18n keys; 381/381; commit ab6bb85) |
| 78 | Text templates / lower thirds | 🟡 engine ✅ (task-130: texttemplates.js NEW — 11 lower-third/title-card/quote/social templates as clip.title patches (on:true forced) + frame scaling + all-or-nothing library + group apply, composes S6 overlay contract (zero exporter surgery); 26 tests; commit 8ddfd24) + GUI ✅ (task-136: Studio 🔤 templates card — category-grouped browser (11 built-ins + custom file library, 64-cap, readProject/writeProject IPC precedent), WYSIWYG frame-scaled patch preview, one-undo-step apply with kinetic-carrier re-ride on animation mention; section above S77B marker, 1 setClipProp site pinned; 58 i18n keys; 306/306; commit 5037b57) |
| 79 | Subtitle styling & burn-in | 🟡 engine ✅ (task-131: subtitlestyle.js NEW — style model mirroring exporter DEFAULT_CAPTION + karaoke word-highlight (\kf rides word-timings) + burn-in config (ass/subtitles force_style + soft muxes, ass→mp4 refused), empirically verified zero-libass-warning renders + ffprobe muxes; 31 tests; commit 551a173) + GUI ✅ (task-137: Captions-tab style card — legacy chips preserved + S79-A knobs, project.subtitleBurn {mode,format} additive key, honest ass→mp4 soft refusal with one-click SRT fix, live styled + karaoke preview, single normalizeSubtitleStyle write path; 319/319; commit e37ce0b) |
| 80 | Text layout & positioning | 🟡 engine ✅ (task-134: textlayout.js NEW — alignment/margins/safe-zone ratios + line-height/wrap, layoutToDrawtext anchor+clamp baked widths, layoutToSubtitlePosition \an grid, 32 tests; commit 4795396) + GUI ✅ (task-138: Studio 📐 Title layout card — 3×3 position grid, margins, view-only safe-zone overlay canvas, spacing + wrap preview; additive clip.title.layout carrier through normalizeTextLayout, single setClipProp above S78B marker (pinned), exporter untouched; 56 i18n keys; 319/319; commit 9956bc7) |
| 81 | Text effects (shadow/gradient/stroke) | 🟡 engine ✅ (task-133: texteffects.js NEW — shadow/stroke/gradient/rounded-bg slots, effectToDrawtext, gradientTextGraph gradients+alphamerge+overlay, effectToAssOverrides \p1 with 3 pinned libass quirks; 33 tests; commit 7189435) + GUI ✅ (task-139: Studio ✦ Text effects card (shadow/stroke/gradient/rounded-bg, additive clip.title.effects carrier) + ALL FOUR slots wired additively into exporter.js (later-wins drawtext parts, tbg rounded-bg ass pass, gradient composite with idx-suffixed labels); legacy byte-identity pinned pre-edit, 12 empirical renders exit 0; 57 i18n keys; 359/359 + cli 154/154; commit b54788f) |
| 82 | Text presets / workflow | 🟡 engine ✅ (task-135: textpresets.js NEW — 8 built-in presets composing all five text engines, legacy-animation mirror rule in presetToPatches, all-or-nothing library, batch applyTextPresetsToGroup for one undo step; 34 tests; commit 2189040) + GUI ✅ (task-140: 🎴 Text Presets browser — target-family groups + surface chips, text-presets.json library (strict write/lenient read/cap 64), presetToPatches WYSIWYG preview, SELECTION/TRACK/SEQUENCE targets with per-built-in title/cue split (captionKaraoke cue-only), ONE-undo-step bulk apply, additive cue.stylePatch key (validate carry-proven, consumer seam documented), kinetic legacy-knob-vs-carrier mapping per S77-B; 82 i18n keys; 348/348; commit 43b5a4d) — GUI WAVE COMPLETE |
| 83 | Phase-10 polish + audit | ✅ done (task-141: round-7 a11y/i18n audit — row-apply focus hand-back, aria-live caveat lines, 13 zh rewrites, coverage 3236 keys 100%, census unchanged; 8 fixed / 5 deferred; AUDIT-S83.md; 485/485; commit 45ff4f2) |
| 84 | v2.8.0 release gate | ✅ done — full npm test 2178/2178 (60 suites, 0 fail, 0 skipped); export-smoke all scenarios (0 warnings); perf-probe pass (hermetic LOD 12/12, budgets held, docs/PERF.md refreshed); staged live CDP smoke 8/8 stages over the six phase-10 surfaces (zero dialogs, zero page errors); CHANGELOG v2.8.0; version 2.8.0; tag v2.8.0 |

**Release plan:** v2.8.0 TAGGED (S84 gate: 2178/2178 tests, export-smoke clean, perf-probe pass, CDP smoke 8/8). Phase-10 complete. Phase-9 baseline was v2.7.0 (a054bd4, 1948/1948). Parked business items: PHASE4-KICKOFF.md §5 D1–D10. Master arc: PHASE6-15-PLAN.md.