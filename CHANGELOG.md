# Changelog

## Unreleased — README readability pass (screenshots + feature list)

The README's hero (`docs/screenshot.png`) and start-screen image (`docs/welcome.png`) still showed the v1.1.0 UI. Both were recaptured from the v3.0.0 tree through the shipped CDP tooling — the new `tools/shot-readme.mjs` (the 16:9 demo project, English UI, first-run state settled through the real UI paths: tour skipped, checklist dismissed, session-only chrome like the autosave chip hidden): the hero now shows the v3 toolbar (Gallery / Auto Cut / Scene cuts / Shorts / Montage), the caption-profile rows and the v3.0.0 footer; the start screen shows the five curated gallery starters beside the format tiles.

The Features section was restructured in the same pass: the 66 engineering-dense bullets (median ~1,200 characters each, 178 sprint-token / engine-contract jargon hits) became **eight benefit-first category groups** (Create / Edit / Audio / Captions / Export & delivery / Organize & manage / Automate / Built on trust), one to two lines per bullet, every shortcut and platform name kept, every internal token dropped — the deep detail stays where it already lives (`docs/product/ROADMAP-*.md`, the CHANGELOG's sprint entries, git history). The two intro paragraphs were tightened to match.

A read-through review then closed the rest of the document to the same standard:

- **Installation is honest.** It promised a download that did not exist (no releases are published yet) — it now gives the run-from-source commands, the `npm run dist` path for a local installer, and the Releases link for future builds.
- **The last 33 sprint tokens are gone** from Keyboard Shortcuts, Accessibility, Troubleshooting, CLI and Quality (the only remaining dev hook, `?dev=1`, sits in the developer/testing section where it belongs). The 2,512-character Accessibility bullet became six scannable bullets that keep the measured proof (17.8:1 AAA body text, ≥9:1 secondary, AA text inks, 100% six-locale coverage).
- **The transition count is consistent.** The table said 16 while listing 8: the full 16 styles now live with *How Transitions Work* under 8 families, and the Features line and right-click picker no longer imply a different number.
- **The two friction-audit lab notes moved** to `docs/PERF.md` (engineering record) and the README keeps a four-line "measured, not assumed" summary.
- **Getting Started step 1** went from 855 characters to three sentences; the tour note no longer re-explains the gallery.
- **Details the grouping pass had dropped came back as one-liners**: `Shift`+wheel scrolls / middle-drag pans, microphone permission, the ⚡ Playback proxies toggle, the newest-10 versions cap, the cover-plan registry + context-pack export, multicam drift correction, and smart albums living outside the project file.
- **Navigation aids added**: a CHANGELOG link in the intro and Installation, and the transition table moved off the bullet list so the Edit group reads as a list.

## Unreleased — the preview keeps the project's aspect ratio (no stretching)

The preview canvas trusted CSS `max-width`/`max-height` alone for its display size. A canvas is a replaced element, so when BOTH constraints are violated Chromium clamps each axis INDEPENDENTLY (CSS 2.1 replaced-element sizing) and the frame takes the STAGE's ratio instead of the project's — and the stage is far wider than every project ratio once the timeline panel takes its share of the window. Measured in the real renderer: a 16:9 project painted at ~4.5:1, and 9:16 / 1:1 / 4:5 stretched the same way (every preset format).

- `fitCanvasBox()` now writes an explicit style width/height at the project ratio, computed by the new pure `util.js` `fitCanvasDisplay()` (shrink-only, ratio-exact). It refits on bitmap change (project format switches: preset + custom), before the first paint at boot, and on stage resize (ResizeObserver on `#preview-wrap`, window resize as the no-RO fallback; the wrap's size never depends on the canvas box, so no feedback loop). The `max-width`/`max-height` rules stay as the defensive fallback.
- `#preview-stage` and the safe-zone overlay follow the canvas box, while frame grabs (`scopesGrabFrame` / `saveFrame` / covers) and the exporter keep reading the BITMAP — the fit is a preview-only concern.
- Verified in headless Chromium driving the real renderer through the format modal: 16:9, 9:16, 1:1 and 4:5 all keep their exact ratio, and the box refits correctly across viewport resizes. `tests/ui-wiring` pins the shipped math and the wiring (boot, bitmap change, stage resize, CSS fallback).

## Unreleased — dual traditional Chinese catalogs (zh-TW + zh-HK)

Owner directive (follow-up to the traditional-script pass): the app’s traditional Chinese ships in TWO regional catalogs — `zh-TW` (Taiwan) and `zh-HK` (Hong Kong) — each with its own switcher label; the default still follows the system language (English fallback), and no simplified catalog ships anywhere.

- A second traditional catalog `zh-HK` was appended after `zh-TW` in `renderer/js/i18n.js` (an OpenCC `cn→hk` pass over the same original simplified source). The two traditional catalogs differ in **239 of 3874** values — TW-vs-HK regional wording (e.g. 鉤子/鈎子 hook, 平臺/平台 platform, 審閱/審閲 review); all **six catalogs** (en, zh-TW, zh-HK, es, pt-BR, hi) stand at 3874 keys × 100% coverage in one identical key order.
- Environment detection now routes an HK/MO region tag (`zh-HK` / `zh-MO` / `zh-Hant-HK` …) to `zh-HK` and every other `zh*` tag to `zh-TW`; `LOCALE_LABELS` distinguishes the two toolbar buttons (zh-TW `中文（臺）`, zh-HK `中文（港）`) since the button shows only the short label. A persisted `zh-TW` preference is unaffected (the legacy `zh-CN` → `zh-TW` migration stands).
- `localedata.js` grew an 8-entry registry (zh-HK inserted after zh-TW — `shipped`, other-only plural shape, `fallbackChain('zh-HK') = ['zh-HK', 'en']`); the zh-TW registry label now mirrors the switcher (`中文（臺）`).
- Docs + store listing updated for the six locales (README / GETTING-STARTED / STORE-LISTING: traditional-Chinese wording throughout, no simplified anywhere).
- The first-run tour's locale step said "Five languages" / 五種語言 while six locale buttons ship, so `tour.locale.title` + `tour.locale.text` were corrected to the six-locale count in all six catalogs (value-level only — every key order untouched, the TWELFTH documented i18n re-baseline: the three pinned CONTENT hashes moved, the key-order hashes stand).
- Tests re-pinned across `i18n` (the zh-HK content-hash pin + the ELEVENTH and TWELFTH documented re-baselines), `localedata` (the 8-entry registry, 72/64 Intl-agreement pins, zh-HK switch/plural/format shapes) and `ui-wiring` (the archive delete-stance marker map rides zh-HK); `npm test` **2982/2982**, `npm run check` + `npm run smoke` green.

## Unreleased — traditional-script Chinese locale (zh-TW)

Owner directive: the app's Chinese is traditional script, never simplified, and the default language follows the system language (English fallback).

- The zh catalog was renamed `zh-CN` → `zh-TW` and every value converted Simplified → Traditional (OpenCC s2tw); 3874 keys × 5 catalogs stand at 100% coverage. The `tests/i18n.test.mjs` content hashes were re-baselined (the TENTH documented re-baseline — values only, every key order untouched).
- Environment detection keeps the "default English, follow the system language" stance: any `zh*` navigator.language (zh-CN / zh-TW / zh-HK / bare zh) resolves to the single traditional catalog; a pre-rename persisted `zh-CN` preference migrates to `zh-TW` through `initLocale()`'s legacy map (new regression test).
- The simplified sample copy riding the en / es / pt-BR / hi catalogs (the locale-switch title, the transcript filler placeholder, the two preview samples) converted with it. The built-in zh filler list rides BOTH scripts on purpose — filler matching is content matching (the same script-agnostic stance as `hasCjk` / the CJK caption font stack); the UI language itself ships traditional only.
- Tests re-pinned across `i18n` / `localedata` / `ui-wiring` / `covers` / `transcript` (locale ids, traditional values, the Intl zh-TW relative-time pin `2 小時前`); `npm test` **2982/2982**, `npm run check` green.

## Unreleased — post-v3.0.0 audit round (review → fix)

A fresh independent review of the v3.0.0 tree (report: [review/REPORT-V3.md](review/REPORT-V3.md)) found and fixed 27 defects across the GUI, data model, export engine, CLI/MCP contract and Electron shell. Verification: `npm run check` green; `npm test` **2981/2981** (baseline 2964, +17 regression tests); `electron-builder --dir` now packages successfully.

### GUI

- **Scene cuts works again:** the dialog no longer shares the shortcut editor's `sc-*` element ids (`sct-*` now); the detected-scene list, status line and Done/Close buttons bind to the right nodes. All static ids are now pinned unique.
- **Karaoke preview restored:** the preview wrapper no longer collides with the karaoke checkbox, so the timing preview renders and unchecking never hides the checkbox.
- **Batch button split:** the toolbar "Batch from data" button opens the batch dialog only; the Studio "Multi-size export" tile has its own `btn-promo-batch` and opens the export dialog.
- **No duplicate wiring:** template / auto-cut / scene handlers are registered once (they were double-registered, running each analysis twice per open).

### Data model

- Loading a sped-up clip now clamps by source ÷ speed (a 10 s source at 2× is 5 timeline seconds), matching the store; project templates apply the same rule at extract, validate and apply.
- Splitting a clip keeps the user's outgoing transition on the right half (the new cut is a hard cut); locked tracks now refuse split, clear and auto-cut plans like every other mutator.
- Uppercase 3-digit chroma colours (`#F0A`) normalize instead of resetting to default green.

### Export / preview

- Hardware-encoder fallback at a custom size re-renders the **scaled** clone with the same `pixelScale` (previously half-sized, mis-anchored text).
- Non-native exports now scale clip pan (`transform.x/y`), keyframe pan values and text-effect pixel dressing (shadow/stroke/rounded-bg) along with title/caption text.
- Preview honours explicit `brand.margin = 0` / `opacity = 0` (no more `||` fallback) and mirrors the exporter's transition clamp (neighbour − 1 ms, sub-50 ms hard cut).
- Archive bundles cap generated assets **per kind**, so a large card set cannot silently drop every thumbnail/proxy.

### CLI / MCP

- `library --apply --engine recipes|chains --no-save` now replays against a throwaway copy and reports `saved:false`; it previously wrote the project.
- `frame --quality` validates `high|medium|low` (exit 2 on junk) like `export`.
- MCP: `silence`/`autocut` schemas expose the shipped `presets` flags (and `autocut.list`); `scenes` documents the real `0.35` default; `bundle-export` is annotated destructive because it writes its `--out` file (7 read-only tools, not 8).
- Docs corrected: README's read-only count, `library --no-save` semantics, and the duplicate-only-import exit-code wording.

### Shell / packaging / CI

- HTTP Range suffix requests (`bytes=-500`) now serve the **last** N bytes with a truthful `Content-Range`; open/closed/clamped/malformed vectors are unit-tested.
- All `runProcess` children have a 10-minute budget (a wedged ffprobe/ffmpeg no longer hangs import/thumb/analysis IPC forever); same-millisecond recordings, cards and export staging dirs are collision-free; a failed unzip removes its half-extracted destination.
- `npm run dist` is fixed: the invalid `artifactName` inside `win.target[]` moved to `build.portable.artifactName` (electron-builder schema). Verified with a successful `--dir` package run.
- CI drops the duplicated ESM parse step (`npm run check` already runs it).

## v3.0.0 — the maturity release (sprints 117–124, phase 15)

NovaCut Studio v3.0.0 is the master arc's capstone: a brand-new creator now goes from install to a shipped video inside one guided session — five curated **sample-gallery starters** load a complete, real project in one consented click, a persistent **onboarding checklist** tracks the first-export spine (import → trim/split → captions → export) against live project state with a refreshed v3 tour, and the stability ledger from audit round 11 is fully closed: the house-wide **delete-focus-hand-back class**, the last five **canvas inks**, and the **archive delete** that S114 deliberately deferred. The docs grew a user-facing **Getting Started** and an accuracy-audited CLI/MCP map; audit round 12 (`docs/product/AUDIT-S123.md`) closes or re-defers every S115 item with evidence. The i18n base grew from 3756 to **3874 keys × 5 languages** through the phase, staying at 100% coverage throughout.

### 🎨 Sprint 117 — Sample-Gallery Engine
- `renderer/js/gallery.js` (pure ESM, ZERO dependencies — the deliveryspecs precedent): five curated use-case starters (podcast-intro, reels-promo, tutorial-intro, shorts-montage, product-showcase) as frozen declarative step-plans in the loadSampleProject primitive vocabulary (preset → card → caption → marker → name; cards contiguous, fades ≤ durations). The beat kind was DROPPED per the mission rule (beat grids need analysed imported audio; the gallery is generated-content-only) — `GALLERY_KIND_PRIMITIVES` is frozen DATA pinning KINDS ↔ primitives so no dead kind ships. `buildGalleryPlan(recipeId)` → {recipe, steps, expected} + the validate gate (catalog-shaped keys, aspect vocabulary per presets.js, card dims mirroring cardDims()). Every recipe proven through the REAL store primitives → normalizeProject zero warnings + validateProject valid:true. 20 tests.

### 🧭 Sprint 118 — Onboarding Engine
- `renderer/js/onboarding.js` (pure, zero dependencies): the first-export goal spine (import → trim-split → caption → export) + side goals (multicam, covers, archive); `checklistProgress`/`nextSuggestedStep` over the frozen `STEP_TARGETS` selector map; the trim-split predicate follows store.js semantics (inPoint > 0 OR duration×speed < media.duration − inPoint − ε); warnings-never-throws hardened parsing. 26 tests.

### 🎨 Sprint 119 — Sample-Gallery GUI
- The welcome "1 · What are you making?" section IS the gallery: recipe cards iterate `GALLERY_RECIPES` (no hard-coded list) above the format cards; a toolbar 🎁 Gallery button opens the in-app picker popover (S49 recentSwitcher precedent) sharing the SAME card builder + loader — one flow, two doors. `loadGalleryProject(recipeId)` mirrors the S41/S48 flow: consent guard first, SHARED `sampleLoadInFlight` coalescing, step execution through the existing primitives, per-card status-line progress, honest failure toast, junk id → warn. The legacy single-sample path stays byte-identical.

### 🧭 Sprint 120 — Onboarding GUI
- The dismissible first-run checklist dock: its own `#app` flex-column row between `#middle` and `#timeline-panel` (the timeline keeps its shipped geometry) — engine-driven done states, the "what's next" hint, progress pct, dismiss + never-show-again (ui-prefs absent-stays-absent). `TOUR_STEPS` refreshed to the v3 surface set (archive = new visible step per the S20A precedent; delivery specs + review walkthrough FOLDED into the export/review copy — modal surfaces can't anchor a spotlight step); rotating welcome tips on the static slot.

### 🧹 Sprint 121 — Stability Hardening I (the focus class + the drift ledger)
- The house-wide **delete-focus-hand-back class** (the S99/S115 ledger), fixed ONCE: capture the focused control's `data-fb` identity + peer position BEFORE the removal write, exact re-find + refocus AFTER the synchronous re-render (the S112-B status hand-back precedent) — applied to all 14 audited library-row sites (review ✕, macro/template/chain/script delete+rename with rekey, smart-album, text-preset/title-template/LUT/grade-recipe/look deletes); the non-library surfaces enumerated with the documented stance. The pt-BR tu→você drift fixed value-level (the `disk.selectorphans` ticket + the queue-restore sweep; es/hi sweeps clean). The `#rv-playhead` live-region CALL made + pinned: deliberately silent (the label repaints on every list re-render; the house keeps high-frequency repaint surfaces silent per the S83 precedent; the SR path stays covered by role=status + named buttons + toasts).

### 🎨 Sprint 122 — Stability Hardening II (the ink sprint + archive delete)
- The five residual canvas inks disposed (S46/S115 rulerText method — hue-locked LIGHTNESS-ONLY, alpha EXACT, measured on the real grounds, S43/S45/S46 recompute-pins): clip badges 3.65→5.03, kfDim 2.59→3.23 (1.4.11), sceneTick 2.21→3.48 (1.4.11), marker label chip 3.94→4.73; the marker flag keeps the S8 brand sky as a DOCUMENTED design decision (position carrier; content rides the now-compliant chip). The **archive delete** (the S114 deferral, closed): main-side `archive:delete` (absolute-path gate → isInsideDir → dirname flat-listing stance → lstat symlink rejection → the S8-A atomic rename-to-temp + remove-then-verify), the preload API, and the GUI row 🗑 behind the runtime-built in-app confirm modal (never native) with the S121 async-family focus bracket. 22/22 headless confinement vectors (traversal/nesting/symlink/missing/home-itself indestructible).

### 📚 Sprint 123 — Docs Overhaul + Audit Round 12
- `docs/GETTING-STARTED.md` (NEW): the user-facing first 30 minutes with the gallery starters as the fast path. `docs/README-INDEX.md` (NEW): the docs map. README v3 pass (the archive bullet states the shipped delete; MCP 17→24 tools). `docs/CLI.md` + `docs/AGENT-MCP.md` accuracy-audited against the LIVE sources (39 commands / 24 tools; 12 drift findings fixed at doc level; zero code-vs-doc claims wrong about behavior). The help roster + `archive.intro` coherence pass (values only ×5). `docs/product/AUDIT-S123.md`: round 12 + THE LEDGER-CLOSURE TABLE — every S115 item closed (5) or intentionally re-deferred (3) with evidence.

### Quality gate
- `npm test`: **2961/2961** across **75 suites** (gallery + onboarding registered at the gate).
- `tools/export-smoke.mjs`: all scenarios rendered (zero warnings).
- `tools/perf-probe.mjs`: startup **599 ms** real path vs the 2500 ms budget (anchor pins refreshed per the documented rule — series 553→599 / 860→923, inside the documented single-run variance band). The paint tail's p95 divergence (16.9 vs the 12 ms LOD budget, 4/21 samples) re-proved ENVIRONMENTAL at this gate by the same-host tagged-code comparison: the v2.12.0 tag measured WORSE on this host (startup 670/990, loadRepaint 427.6 ms, p95 16.5/max 21.3) while the current tree measures startup 599/923 + loadRepaint 296.6 ms — same band, startup + load strictly better. Hermetic LOD 12/12, guard sim penalty 0. Recorded as data, not failure (the S85-B/v2.11.0/v2.12.0 precedent).
- Live-app staged CDP smoke over the phase-15 surfaces: **8/8 stages** — dev-hook families, the 5-recipe gallery + toolbar picker + welcome cards, a REAL gallery load (podcast-intro end-to-end: clips + caption cue + project name + welcome closed), the checklist progress + dismissal persistence, the focus-class live spot check (review-row ✕ delete hands focus back inside the rebuilt list), a REAL archive round-trip (save → create → 🗑 → in-app confirm → list empty), **zero native dialogs, zero page errors**. Two smoke-stage false alarms (the `#tl-canvas` selector, and an ab-create button+poll race that let a pre-existing row satisfy the wait before the new bundle appeared) were root-caused to the SCRIPT, not the app — the app was unmodified; the corrected script is the 8/8 run above.

## v2.12.0 — the review & delivery release (sprints 109–116, phase 14)

NovaCut Studio v2.12.0 closes the loop between "the edit is done" and "the video is shipped": a frame-accurate local review flow walks the piece pin-by-pin with resolution states, per-platform delivery specs check the project against the platform BEFORE render time burns, and archive bundles pack the project + its referenced media into one deterministic local file for backup, machine moves, and hand-offs. The five-catalog i18n base grew from 3625 to **3756 keys × 5 languages** through the phase, staying at 100% coverage throughout.

### 🎯 Sprint 109 — Delivery-Spec Engine
- `renderer/js/deliveryspecs.js` (pure, ZERO dependencies — the strictest house precedent): the frozen 8-platform registry (youtube, youtube_shorts, instagram_reels, instagram_stories, instagram_feed, tiktok, twitter_x, facebook_feed) grounded in the fetched 2026 research refs, the 6-dimension conformance checker (resolution/aspect/fps/quality/container/audio — worst-dimension verdict, every detail an i18n key + params, never English UI text), the export-vocabulary-mapped suggestion bridge (quality high/medium/low = CRF 18/21/26; fps clamped into range), and the additive publish-pack bridge (ambiguous/legacy targets map to null — honesty over guessing). The legacy 7-target pack plan stays pinned byte-stable. 33 tests.

### 🔍 Sprint 110 — Review-Flow Engine (+ the persistence follow-up)
- `feedback.js` append (the v1 external contract stands): COMMENT_STATUSES open/resolved/approved with the default omitted from serializations (v1 exports byte-identical to pre-append goldens), the frame grid (snapToFrame/frameIndexOf/framesBetween — nearest grid, half-up, UNROUNDED snap so 29.97 fps survives), the cyclic walkthrough model, reviewSummary, and the opt-in contact-sheet status-chip mode (legacy geometry pinned). 47 tests.
- **S110-F (lead-dispatched follow-up):** the engine finding turned fix — validate.js/store.js/cli.mjs rebuilt comments from a fixed field list and silently STRIPPED status; pass-through wired in all three (status LAST, absent for default; a status-less project's serialization stays byte-identical; the CLI data shape pinned unchanged). validate 34, store 83, cli 175.

### 📦 Sprint 111 — Archive-Bundle Engine + IPC
- `renderer/js/archivebundle.js` (pure): the manifest shape, the pack plan (referenced media + optional assets, orphans excluded with the count, disk-row size precedence), the restore-validation report (missing/extra/size-mismatch + the newer-appVersion warn stance + the relink vocabulary), hardened parsing.
- main.js handlers on the host-proven bsdtar facts (this host's bsdtar corrupts non-ASCII argv and crashes on non-ASCII traversal — tar args + staged entry names stay ASCII, wide paths route through Node fs + spawn cwd, the zip lands outside the traversed tree): create (M-22 confinement, atomic .part+rename, userData staging), list, extract (collision-suffixed dest dirs). preload APIs in the established shape. 36 tests incl. the main.js mirror pin.

### 🚶 Sprint 112 — Review Walkthrough GUI
- The review modal becomes a pass: per-pin segmented status controls (aria-pressed; walking NEVER auto-marks), cyclic prev/next with a restart toast instead of silent guessing, the live progress pill (mint at 100%), frame-accurate anchoring everywhere (frame index beside the timecode, every seek snapped, pins added at birth snapped), and the opt-in status-chip sheet mode (default = the classic sheet). The new store `setCommentStatus` rides the one-history-step discipline. S51-token chip inks — zero new colors.

### 🎯 Sprint 113 — Delivery-Spec GUI
- Export modal: the platform picker (options iterate the LIVE registry) + the conformance badge strip (S93-B chip language) + an EXPLICIT "Apply suggestion" button (nothing changes until you click). Publish-pack card: per-target spec selects where the bridge maps one (null-mapped targets show no affordance) + the pack-wide "N conform · M warn · K fail" report line. The legacy queue path stays pinned byte-stable.

### 📦 Sprint 114 — Archive GUI
- The 📦 media-org action (between Disk and Versions — the archive packs exactly what the disk report measures): contents preview riding `planArchiveBundle` directly over the disk-report rows, create (userData/archives default — no directory picker ships, documented), the bundle list, and restore → the validation-report modal with per-row relink buttons riding the engine's relinkKey vocabulary + the batch-wizard hand-off. Delete is documented-deferred (no main-side handler — no fake button).

### ✨ Sprint 115 — Polish + Audit (round 11)
- `docs/product/AUDIT-S115.md`: 22 fixed / 17 already-ok / 8 deferred-with-evidence. The one real defect: the review playhead label went stale on walkthrough/jump (neither path rebuilds the list) — fixed with an in-place refresh. 20 i18n VALUE rewrites across es/pt-BR/hi (tú/você imperative pairs, house tier terms, danda mirror) — coverage re-verified 3756/3756 ×5, zero key changes. Backlog pool, evidence-based: the canvas-ink candidate PARTIALLY absorbed (rulerText → the exact S46 house pair #74667C, 3.94→5.34/4.94) after the named S43 items proved ALREADY SHIPPED in S45; the --nc-text-muted sprint proved ALREADY SHIPPED in S46 (a re-sprint would have been a regression).

### 🔧 Gate fixes (found by the live smoke, fixed at the gate)
- `media:thumb` returned the bare ffmpeg exit code — ffmpeg EXITS 0 WITHOUT WRITING when a still image is seeked past its only frame, so image media got a thumbUrl for a file that never existed (media-bin 404s for every image import). Now: retry once from frame 0, then require the written file.
- Archive extract's dest-dir sanitize emptied CJK bundle stems ("示例项目-<stamp>.zip" → "-<stamp>"); the Node-fs dest dir doesn't need the tar-argv ASCII discipline — unicode stems ride now.

### Quality gate
- `npm test`: **2885/2885** across **73 suites** (deliveryspecs + archivebundle registered at the gate).
- `tools/export-smoke.mjs`: all scenarios rendered (zero warnings).
- `tools/perf-probe.mjs`: startup **553 ms** real path vs the 2500 ms budget (anchor pins refreshed per the documented rule — series 561→553 / 882→860). The paint tail's p95 divergence from the v2.10.0-era series is the SAME host-state pattern proven environmental at the v2.11.0 gate (that gate's same-host comparison run: tagged code measured worse); hermetic LOD 12/12, guard sim penalty 0. Recorded as data, not failure.
- Live-app staged CDP smoke over the phase-14 surfaces: **8/8 stages** — sample load + save, the review walkthrough drive (2 pins at different times, frame anchors, cyclic walk, status resolve, progress pill), the delivery conformance strip (8-platform picker, 6 chips, explicit apply snapping tiktok to 1080×1920), a REAL archive round-trip (create → list → extract → "一切正常" validation report), **zero native dialogs, zero page errors** (after the two gate fixes above).

## v2.11.0 — the global release (sprints 101–108, phase 13)

NovaCut Studio v2.11.0 goes global: the UI now ships in **five languages** — English, 简体中文, Español, Português (BR) and हिन्दी — each a 3625-key catalog at 100% coverage, riding the new locale-foundation engine (CLDR-48 plural rules, direction model, fallback chains) and the new accessibility engines (WCAG contrast math + a high-contrast token palette). An owner-scoped release: *"no need extra theme and only 5 major translate is good enough"* — the theme-picker GUI was cancelled and the RTL-readiness / full-WCAG-audit passes deferred; the engines ship as pinned infrastructure for the phases ahead.

### 🌏 Sprint 101 — Locale Foundation + the Switcher
- `renderer/js/localedata.js`: the 7-locale registry with CLDR-48 plural tables (119/119 Intl-agreement pins across the locale × number matrix), the direction model (ar is the rtl case), fallback chains mirroring the app's exact stance, the catalog-shape validator (the headless twin of `coverageReport`) and the frozen locale-switch event contract. 46 tests.
- The locale menu picker (S101-B-lite): the binary EN/中文 toggle becomes a five-locale menu on the recentSwitcher popover precedent — items iterate the LIVE registry (no hard-coded list), `menu`/`menuitemradio` + `aria-checked` a11y, viewport clamp, Esc-sweep + outside-click close, focus lands inside; the button shows the CURRENT locale, `html lang` rides the real locale id and `html dir` rides the engine's direction contract.

### 🗣️ Sprint 102 — the Major-5 Catalogs
- es / pt-BR / hi: 3625 keys each at **100% coverage**, produced by the research-driven translation pipeline (per-language briefs + glossaries, chunked validation: exact key order, `{param}` placeholder sets equal to en, HTML/emoji passthrough, house punctuation rules — every chunk validator-PASS, including a full re-validation of the preserved hi chunks).
- Registry promotion: `SUPPORTED_LOCALES` to the five-set, short switcher labels (EN / 中文 / ES / PT / हिं), env detection (es* / pt*→pt-BR / hi*), and the engine registry statuses flipped candidate→shipped (DATA-only, the documented promotion path) so the exact-equality registry↔i18n drift pin STANDS. The en/zh-CN catalogs stayed byte-identical through assembly (sha256 anti-regression pins).
- The tour copy pass: "Two languages" → "Five languages" across all five catalogs (the hash pin re-baselined once, documented).

### ♿ Sprints 103–104 — the Accessibility Engines (shipped as infrastructure)
- `renderer/js/accessibility.js`: WCAG contrast math reproducing all nine house measurements ±0.01, the honest 27-pair token census (22 pass / 5 fail adjudication seeds), the 55-criterion WCAG 2.2 checklist spine and the palette-targets + 2.5.8 target-size model. 41 tests.
- `renderer/js/hctokens.js`: the census-derived 15-token high-contrast palette, the `verifyTheme` gate (HC 27/27 AAA; the default theme honestly 22/5), the S19-B reconciliation and the S105 contract with the media-block edge flagged. 33 tests.
- Owner scope decision: S105-B (theme picker GUI) CANCELLED — *"no need extra theme"*; the engines ship with no GUI this phase. S103-B (full audit pass) and S106-B (RTL readiness) DEFERRED — *"only 5 major translate is good enough"*; no RTL locale ships under the major-5 lock, and the direction model stays rule-ready.

### Quality gate
- `npm test`: **2763/2763** across **71 suites** (the three engine suites registered at the gate: localedata / accessibility / hctokens).
- `tools/export-smoke.mjs`: all scenarios rendered (zero warnings).
- `tools/perf-probe.mjs`: startup **561 ms** real path vs the 2500 ms budget (anchor pins refreshed per the documented rule — series 600→561 real path, 918→882 dev harness). The paint tail diverged from the v2.10.0 gate series under current host state (p95 15.2 ms vs the 12 ms LOD budget) — **proven environmental**: the v2.10.0 tag itself measured p95 15 ms / max 24.9 ms / startup 720 ms on the same host minutes later, while this tree's startup measured BETTER (561 vs 720); hermetic LOD checks 12/12 and the guard simulation penalty 0. Recorded as data, not failure (the S85-B ladder precedent).
- Live-app staged CDP smoke over the locale surfaces: **9/9 stages** — boot health, dev hooks, the current-label button, the 5-item major-5 menu (registry order + a11y contract), an es selection re-rendering the walker-translated title, Esc + outside-click closes, boot-locale restore — **zero native dialogs fired, zero page errors**.

## v2.10.0 — the extensibility release (sprints 93–100, phase 12)

NovaCut Studio v2.10.0 opens the editor to the ecosystem: MCP-connected automation, a local scripting layer, and preset interchange across editors. The MCP server's catalogue is deepened (metadata plane + action plane, additive-only with the legacy contract pinned byte-stable), a declarative scripting API rides the macro machinery, and the nine library engines gain a unified interchange bundle with cross-editor `.cube` export — every surface honest about what the headless CLI can and cannot reach.

### 🔌 Sprint 93 — MCP Server Deepening
- The stdio MCP server (`tools/mcp-server.mjs`) gains full N53 spec conformance — `title` + `readOnlyHint`/`destructiveHint`/`openWorldHint` annotations on all 20 catalogue tools (worst-mode rule), a two-plane error taxonomy (JSON-RPC protocol + tool-plane CLI-contract classes), and a byte-stable catalogue pin proving the legacy schemas are untouched. The ACTION plane lands as a CLI library surface: `library list/apply` (a 9-engine support matrix through the mutateProject discipline — templates refused with precise reasons, `--library-dir` flag/env or a loud exit-2, never guesses), `bundle export/import` riding the interchange engine (report-by-default import, all-or-nothing `--apply`, re-import dedupe), and four new MCP tools (24-tool catalogue). Macro/queue/reports tool classes stay deferred with CLI evidence — the headless CLI cannot reach renderer session state, and nothing is faked. The GUI ships a 🔌 MCP automation card: the catalogue as pinned documentation (a mirror-vs-server contract pin prevents drift), annotation chips, safety + deferral blocks — with an honest "no live connection" stance (the renderer has no MCP IPC seam).

### 📜 Sprint 95 — Local Scripting / Macro API
- A declarative scripting engine (`renderer/js/scriptapi.js`): scripts DESCRIBE editor operations (the safe-subset policy — never code), with a typing table mirrored from the macro op registry (source-regex drift pins), `{ $row }` declarative data binding, bounded data-loop unrolling (P7-parity caps, whole row groups only), and an all-or-nothing script library (clean-entry rule, byte-identical re-serialization). The 📜 Scripting card runs saved scripts through the EXISTING macro machinery (`normalizeScript → unrollLoop → defineMacro → replay`), authors from recording via a step editor whose vocabulary IS the engine's export, persists `scripts.json` on the house IPC precedent, and previews data-loop unrolls with the batch-from-data seam documented — execution stays in the existing machinery.

### 💼 Sprint 97 — Preset Import / Export
- A pure interchange engine (`renderer/js/presetio.js`): a versioned bundle over nine libraries (input-order-independent identical bytes, honest manifest enforced at both ends, per-entry validation through each engine's own normalizer, a symmetric no-local-paths rule) plus cross-editor `.cube` export byte-identical to the LUT pack generator with validated pass-through for foreign files. The 💼 bundle manager ships export (engine picker + creator label, strict per-entry validation on the way out) and import with the honesty core: a preview-before-landing modal showing the engine's accepted/rejected report verbatim, per-library duplicate policies followed from each GUI's precedent (skip vs overwrite), and the dirty-bundle path refusing the WHOLE bundle — never a half-import. `.cube` export lands on the LUT and looks surfaces.

### 🧹 Sprint 99 — Polish + Audit (round 9)
- Five a11y fixes (step-editor row-rebuild + byKey focus hand-back, the bundle manager's Land-button focus hand-back, MCP catalogue list semantics, previously-unnamed step-editor params labelled) and 21 zh-CN de-machine-translation rewrites (house-term unifications + calque fixes). Coverage 100% (3625 keys); census bands and hook span budgets unchanged; the audit table ships as `docs/product/AUDIT-S99.md` (26 fixed / 7 deferred).

### Quality gate
- `npm test`: **2633/2633** across 68 suites; `tools/export-smoke.mjs` all scenarios rendered (zero warnings); `tools/perf-probe.mjs` pass (startup 600 ms vs the 2500 ms budget — the anchor pins refreshed per the documented measured-data rule).
- Live-app staged CDP smoke over the phase-12 surfaces: DOM presence (🔌/📜/💼 cards + both `.cube` affordances), all session getters, the 24/8/16 catalogue counts with the documentation stance, an honest unknown-script refusal, a graceful junk-bundle preview refusal — **zero native dialogs fired, zero page errors**.

## v2.9.0 — the performance & scale release (sprints 85–92, phase 11)

NovaCut Studio v2.9.0 hardens the editor for the projects its buyers actually run: hundreds of clips, 4K sources, and long sessions. Six engines (scale model, preview-cache policy, memory hygiene, startup ledger, proxy policy, virtual-lane math) and six surfaces ship on top — every performance claim MEASURED on the real machine (the perf-probe scale ladder, live paint samples, real-render proxy batches), every optimization additive with the legacy path byte-stable below its pinned threshold. The scale story is now a coherent flow: 🩺 diagnose (scale/memory/startup sections) → ⚡ cache → 💧 proxy → lane virtualization at 10k clips.

### 📈 Sprint 85 — Large-Project Hardening & Scale Benchmarks
- The health dialog grows a scale section: the live project's clip/track/cue counts, the LOD tier, budget predicates (paint/frame always; startup/save opt-in), and tier-boundary predictions — all composed through the new scale model and labeled model predictions, never measurements. The scale model itself is calibrated to `docs/PERF.md` anchors (paint crossings at 850/2040/5100 visible clips, IEEE-exact) with a 495-combination LOD parity matrix against the live timeline helper, and a deterministic xorshift32 synthetic-project generator proven through the real validate.js pipeline. `tools/perf-probe.mjs --ladder` measures 100/500/1000/2000/5000-clip rungs into `docs/PERF.md` (tier parity 100/100; divergence recorded as data, not failure).

### ⚡ Sprint 86 — Incremental Preview Rendering
- A preview-cache surface (⚡ Studio card: strict toggle, MiB budget, live hit-rate stats, clear) on the new zero-import LRU policy engine: source-time frame quanta, per-edit-kind invalidation planning (composite/clip/media/project-format scopes; audio and overlay edits documented no-ops), deterministic reducer eviction, and a strict disabled pass-through. The executor wiring in preview.js is additive: a gate-before-decode hit blit over an offscreen un-alpha'd layer (time-varying alpha stays per-frame math), keyframed/blur-fill clips excluded, and the cache-off path pinned byte-stable. Smoke: 93.4% hit rate on real paint traffic, usedBytes exactly matching the engine's RGBA calibration.

### 🧠 Sprint 87 — Memory Hygiene
- The health dialog grows a memory section: measured undo-stack bytes vs the 288 MB cap (the S51 incident's projection calibrated to its real 4.753 MB/entry fixture), undo-depth guidance (safe depth at the current project size), four pressure signals (autosave payload, libraries, word-timings volume, artifacts) with honest estimated-vs-measured labels — and trim actions only behind an explicit in-app confirm, verified through real undos. Two additive store APIs (`getHistoryStats`/`trimHistoryTo`) keep the mutation/history discipline intact.

### 🚀 Sprint 88 — Startup Time
- Five boot deferrals applied (library restore with per-load re-render, card wiring split with the welcome path staying eager, queue restore, tour setup, version status) and two skipped with documented reasons (the dialog-build adoption chain, dev-hooks' zero production cost). A 21-phase startup ledger (derived from the real boot sequence with line refs) feeds a health-dialog startup section — phases, budgets, three-band verdict, baseline regression — plus `?dev=1` hooks. Startup measured 607→597 ms against the 553–696 variance band; the `docs/PERF.md` anchor literals were refreshed with the full measured series documented (data refresh, not pin weakening).

### 💧 Sprint 89 — Proxy Automation
- A 💧 Proxy policy card (sibling to the S8A ⚡ proxies card, whose eager path stays byte-intact): per-source recommendations from the policy engine (N51 resolution-match tiers riding the encoders registry), skip reasons never silent, a target-resolution ladder snapped to the project's edit resolution, thresholds as visible data, and a strict opt-in auto-proxy riding the import hook (coexisting with the S35 eager path through the shared dedupe). 💧 Generate feeds the plan's queue-compatible descriptors to the existing queue, with the pump routing proxy heads to the S8A execution path under S53-B pool semantics. Smoke: a real 601 s/108 MB qualifying import auto-enqueued, rendered, and re-planned as already-proxied.

### 🗺️ Sprint 90 — Extreme-Scale Timeline Virtualization
- Lane virtualization in the timeline draw path: at ≥2000 clips (the pinned threshold) the engine's windowed culling replaces the full iterate — proven equal to a linear reference scan on a 10k-clip track — while below the threshold the legacy path stays byte-identical. A mini-map strip (drag = direct scroll, click = seek) and `[` / `]` keyboard navigation (outside the remappable roster) make extreme-N editing usable. Smoke on a generated 5000-clip project: paint p50 3.6→2.1 ms, max 8.3→2.5 ms.

### 🧹 Sprint 91 — Polish + Audit (round 8)
- Trim-confirm focus hand-back on both refresh paths, screen-reader semantics (list roles on the startup/plan/stats rows, `role="img"` on the mini-map canvas), 7 zh-CN de-machine-translation rewrites, help-row terminology unified. Coverage 100% (3430 keys); census bands and hook adjacencies unchanged; the audit table ships as `docs/product/AUDIT-S91.md` (11 fixed / 8 deferred, timeline.js read-only deferrals documented).

### Quality gate
- `npm test`: **2477/2477** across 66 suites; `tools/export-smoke.mjs` all scenarios rendered (zero warnings); `tools/perf-probe.mjs` pass (startup 604 ms vs the 2500 ms budget; hermetic LOD 12/12) and `--ladder` all five rungs measured into `docs/PERF.md` (post-deferral numbers; virtualization visible at the 2000/5000 rungs).
- Live-app staged CDP smoke over the six phase-11 surfaces: DOM presence, all session hooks, a cache round-trip (enable/budget/clear), the honest trim refusal, the startup ledger verdict, an empty-library proxy plan, graceful lane degradation, health-dialog section rendering — **zero native dialogs fired, zero page errors**.

## v2.8.0 — the kinetic-text release (sprints 77–84, phase 10)

NovaCut Studio v2.8.0 makes text a first-class surface. Six engines (kinetic typography, text templates, subtitle styling, text layout, text effects, text presets) and six Studio/Captions-tab cards ship on top of them — every filter shape empirically verified against the bundled FFmpeg 6.1.1 with libass 0.17.0-63 (real renders, pixel measurements, zero-warning libass probes), and the one exporter-touching sprint (S81-B) landed additive-only with legacy byte-identity pinned against a pre-edit snapshot. The text cluster is now a coherent flow: ✨ animate → 🔤 template → 📐 place → ✦ style → 🎨 caption → 🎴 preset.

### ✨ Sprint 77 — Kinetic Typography
- The ✨ Text animation card: the full 20-animation kinetic set (4 legacy ids + 16 kinetic — slides, hard-edge wipes, scale bounces & zoom-ins, pulse/flicker oscillations, exit-only fade, typewriter/word-stagger/line-stagger families) grouped seven ways, with a live canvas preview looping the pick through the engine's own state function. Kinetic picks ride the additive `title.kinetic` carrier key (validate.js whitelists `title.animation`, so the carrier passes through untouched) and render through additive exporter drawtext cases — legacy picks stay byte-for-byte identical.

### 🔤 Sprint 78 — Text Templates / Lower Thirds
- The 🔤 Text templates card: eleven built-in lower-third/title-card/quote/social-overlay templates grouped by category plus a custom library (`text-templates.json`, all-or-nothing, cap 64), a WYSIWYG frame-scaled patch preview, and apply-to-clip in one undo step. The kinetic caveat is wired per S77-B: a template that mentions animation clears the carrier so its own animation renders; 💾 Save toasts the caveat instead of silently losing kinetic motion.

### 🎨 Sprint 79 — Subtitle Styling & Burn-in
- The 🎨 Caption style & burn-in card in the Captions tab: the legacy CAPTION_STYLES chips stay (the legacy contract) while the S79-A knobs — font family, size, text/highlight/outline colours, outline width (0 = auto), background box, margins (auto = 6% of width), the 3×3 `\an1..9` position grid, bold/italic/uppercase, animation and the karaoke switch — write through `normalizeSubtitleStyle` as the single path (one undo step, warnings surfaced). Karaoke previews honestly ride word-timings (no timings → the UI says so). Burn-in vs soft-track persists on the additive `project.subtitleBurn` key, and the soft ASS-into-MP4 refusal is surfaced with a one-click "Use SRT instead" fix — never silent.

### 📐 Sprint 80 — Text Layout & Positioning
- The 📐 Title layout card: a 3×3 position grid (title.x/y is the alignment reference point), margins, the SMPTE-style safe-zone guide (action 90% / title 80%) painted as a view-only overlay canvas that never contaminates frame grabs or export, line/letter/word spacing and greedy wrap preview. Everything writes the additive `clip.title.layout` carrier through `normalizeTextLayout` — frame-relative by construction, so it survives any project format without rescaling.

### ✦ Sprint 81 — Text Effects (the additive exporter sprint)
- The ✦ Text effects card (shadow / gradient fill / stroke / rounded background) AND the phase's only exporter surgery, additive-only: effect drawtext parts append later-wins over the legacy baseline, the rounded background rides a dedicated `\p1` vector-drawing ASS pass (path outside the braces — the pinned libass 0.17.0-63 quirk), and gradient fill lands as the honest `gradients`+`alphamerge`+`overlay` composite (drawtext takes one colour; libass has no gradient tag). Twelve empirical renders measured the pixels; legacy and kinetic titles stay byte-identical (pre-edit snapshot pinned); gradient titles get idx-suffixed labels so two in one project cannot collide.

### 🎴 Sprint 82 — Text Presets / Workflow
- The 🎴 Text presets browser composes all five engines: eight built-in presets (social caption, cinematic title, bold lower third, elegant quote, neon pop, typewriter intro, karaoke caption, clean minimal) grouped by target family with surface chips, a custom library (`text-presets.json`, strict write / lenient read / cap 64), SELECTION/TRACK/SEQUENCE targets with a per-built-in title/cue split (caption-ish presets target cues only), and apply in ONE undo step via the batch engine. A per-cue `cue.stylePatch` additive key carries cue-level style (validate carry-proven; the consumer seam is documented, never a silent drop), and kinetic picks map to the legacy knob or the carrier per the S77-B contract.

### 🧹 Sprint 83 — Polish + Audit (round 7)
- Row-apply focus hand-back on the two browser cards, `aria-live` on the four dynamic caveat lines (the 60 Hz karaoke warning deliberately stays silent), 13 zh-CN de-machine-translation rewrites, help-key unification. i18n coverage 100% (3236 keys); the setClipProp census bands are unchanged; the audit table ships as `docs/product/AUDIT-S83.md` (8 fixed / 5 deferred).

### Quality gate
- `npm test`: **2178/2178** across 60 suites; `tools/export-smoke.mjs` all scenarios rendered (zero warnings); `tools/perf-probe.mjs` pass (hermetic LOD 12/12, startup/paint/frame budgets held; `docs/PERF.md` refreshed).
- Live-app staged CDP smoke over the six phase-10 surfaces: cards in DOM, all session hooks, a live caption-style write round-trip, the burn-refusal warning channel, graceful clip-level degradation — **zero native dialogs fired, zero page errors**.

## v2.7.0 — the deep-color release (sprints 69–75, phase 9)

NovaCut Studio v2.7.0 gives color the depth the audio side got in v2.6.0. Every engine was empirically verified against the real bundled FFmpeg 6.1.1 (filter shapes probe-tested, renders measured, blends proven bit-exact), and every GUI keeps the exporter untouched via documented carrier-key seams. The color surface is now a coherent cluster: scopes → LUT → match → advanced → looks → group grading.

### 📊 Sprint 69 — Color Scopes
- A scopes panel with a histogram (Rec.601 luma + per-channel), a waveform monitor (per-column luma min/max/mean), and a vectorscope (BT.601 full-range Cb/Cr scatter), fed by a bounded canvas-preview sampling feed. The engine is pure and zero-import; its always-shaped-empty fallback means the GUI never null-checks when drawing.

### 🎨 Sprint 70 — LUT Management
- A LUT browser (pack looks + library entries + session `.cube` imports) with apply-to-clip in one undo step, an intensity blend, and validation that refuses a malformed `.cube` with the engine's errors verbatim. The intensity blend is bit-exact (split → lut3d → mix=weights); partial blends ride app-side carrier keys because the blend's filter_complex label can't be comma-joined — exporter untouched.

### 🎯 Sprint 71 — Color / Shot Matching
- A match-to-reference flow: pick a reference and a target clip, sample both frames (riding the bounded scopes grab), and derive a correction (exposure/contrast/saturation/temperature) that aligns them — previewed as a measured pair, applied in one undo step. A B-roll pass matches a selection to an A-roll reference. The correction's eq shape is byte-identical to the color engine's, and its colorbalance drives around the midtone-mask quirk the matching engine discovered.

### 🎛 Sprint 72 — Advanced Grading
- Curves (point-list editor), color balance (9 sliders grouped shadows/mids/highlights), and a channel mixer (9 gains, no alpha — the opacity stage owns it), appended to the color engine as additive, absent-stays-absent keys. The advanced stages are export-only this wave (the LUT precedent), with a live "export filter (the reference)" line.

### 🎭 Sprint 73 — Grading Looks
- A category-grouped looks browser (cinematic / conversion / creative — nine built-in looks) plus a custom look library, each applied to a clip in one undo step (the merge keeps or overlays the LUT per the patch, `on:true` forced), with save-from-clip.

### 🧩 Sprint 74 — Color Workflow / Group Grading
- Group grading at the sequence/track/selection level: choose a grade (a knob patch or a look), preview the dry run, and apply to the whole group as ONE undo step (one `pushHistory`). A B-roll match action adopts the workflow engine's `autoMatchBRoll`, and group-grade intents save/load as recipes.

### 🌏 Sprint 75 — Polish + Audit
- Scopes-canvas contrast fixed to WCAG (same-hue strokes, 1:1 vectorscope), LUT/looks rows given a keyboard path, match/advanced focus rings restored, 10 zh-CN de-machine-translations. Coverage 100% (2878 keys). Startup/memory unaffected by the six new engine modules (~4.3ms eval). A store.js `colorCopy` fix ensures split/duplicate never share the new nested grading keys.

### Quality gate
- `npm test`: **1948/1948** across 47 suites; `tools/export-smoke.mjs` all scenarios; `tools/perf-probe.mjs` pass.
- Live-app staged CDP smoke: the six color cards, all session hooks, and a live scopes sample — **zero native dialogs fired, zero page errors**.

## v2.6.0 — the deep-audio release (sprints 61–67, phase 8)

NovaCut Studio v2.6.0 gives the audio side the depth the video side already has. Every engine was empirically verified against the real bundled FFmpeg 6.1.1 — filter shapes probe-tested, presets live-rendered to their LUFS targets — and every GUI sprint keeps the exporter untouched, flowing through documented carrier-key seams.

### 🔊 Sprint 61 — Per-Platform Loudness Targets
- Platform loudness presets (YouTube/Spotify/TikTok −14, Apple Music/Podcast −16, broadcast −23 EBU R128, custom) with each platform's normalization stance; **master-to-target** one-click; a measured-loudness readout with a metering cross-check. The loudnorm arg shape is byte-parity-pinned with the existing audio-chain stage.

### 🎚 Sprint 62 — Ducking Editor & Sidechain Routing
- A real ducking editor (threshold/ratio/attack/release) + a sidechain-source picker + a live `sidechaincompress` filter preview. The engine disproved the common "sidechain + acompressor" recipe (acompressor has no sidechain input) and probe-verified the 2-input shape; the shipped default behavior is preserved byte-for-byte.

### 🩹 Sprint 63 — Audio-Repair Presets
- De-ess / de-click / de-hum / denoise presets with per-preset param controls. Empirically mapped on real FFmpeg: the deesser's inverse `m` param shipped as an intuitive `maxReductionDb`, de-hum uses high-Q EQ with harmonics (6.1.1 has no native notch), and repairs compose in a reasoned canonical order in front of the audio chain.

### 🎛 Sprint 64 — Mastering Chain Presets
- Podcast/music/voice/broadcast mastering chains (EQ → compressor → alimiter → loudness target), live-rendered to their exact LUFS targets. The limiter pins `level=false` + `latency=true` after probe-confirming the native defaults erase the ceiling and drift A/V sync.

### 📊 Sprint 65 — Audio Metering
- LUFS + peak + RMS meters over the ebur128/astats/volumedetect parse contract. Metering discipline: null never means zero, and the LUFS row is ebur128-only — never a fake LUFS from raw-dBFS kinds.

### 🧹 Sprint 66 — Guided Audio Cleanup
- A measure → suggest → apply flow: pull a measurement (meter/paste/dev-ingest), get repair suggestions with per-preset reasons quoting the measured value, override via a checklist, and apply as one undo step. The cleanup plan rides the existing repair model — no new carrier keys.

### 🌏 Sprint 67 — Polish + Audit
- Loudness-chip / repair-off-label / meter-bar contrast failures fixed to WCAG AA (hue-locked tokens), 12 zh-CN naturalness fixes, cleanup aria-live. Coverage 100% (2583 keys). Startup/memory unaffected by the six new engine modules.

### Quality gate
- `npm test`: **1733/1733** across 42 suites; `tools/export-smoke.mjs` all scenarios; `tools/perf-probe.mjs` pass (the 6 new engine modules add ~5ms first-import eval, zero import-time side effects).
- Live-app staged CDP smoke: the five audio cards, all session hooks, and a live meter feed — **zero native dialogs fired, zero page errors**.

## v2.5.0 — the batch & automation release (sprints 53–58, phase 7)

NovaCut Studio v2.5.0 turns single-project editing into fleet operations: a render queue that understands priorities and dependencies, a macro recorder for Photoshop-Actions-style replay, CSV-driven batch generation, a reusable project-template library, unattended batch rendering that never stops on a failure, and multi-step automation chains — all deterministic and local, no ML, no cloud.

### 📦 Sprint 53 — Render Queue v2: Priorities & Dependencies
- Queue jobs carry a **priority** (high/normal/low) and **depends-on** edges; an app-side scheduler runs `resolveDependencies` (Kahn topological, priority-aware) into the serial gate so execution order == resolver order; a dependency **cycle refuses the whole queue** with a clear banner. Restart-persistence carries the meta (old snapshots migrate with defaults).

### 🎬 Sprint 54 — Macro Recorder
- Record a sequence of editing actions (wrapper-routed through 10 store-op call sites) into a named macro; **literal replay** or **batch-apply over a selection** (anchor retargeted, time params shifted). The engine never half-applies (pre-pass refusal + mid-replay rollback); the library persists in ui-prefs (cap 64).

### 📊 Sprint 55 — Batch from Data
- A template/recipe + a CSV → one variation per row: quote-aware parsing, auto column-mapping over detected headers, a live preview of the coerced params, per-row project snapshots feeding the appliers, queued through the v2 funnel. A missing mapped column is a refusal, not a silent skip.

### 📋 Sprint 56 — Project Template Library
- Save a project's reusable structure (tracks, presets, intro, bin organization — media as relink placeholders) as a named template; start a fresh project from one, with the batch-relink wizard wired to the placeholders. The install path navigates validate.js's absolute-path rule via newProject + state swap; merge-into-existing is a documented boundary.

### 🤖 Sprint 57 — Unattended Batch Render
- Render a list of queue jobs or recent projects unattended: the run **captures failures and continues**, summarizes (succeeded/failed/skipped), and **resumes** the remainder. A test-pinned guarantee: zero native dialogs during a run; progress is data, and an interrupted run restores through the queue persistence.

### 🔗 Sprint 58 — Automation Chains
- Chain ordered recipe/preset steps into one deterministic patch, preview the composed ops, and apply as **ONE undo step** through the recipe execution path. The ABORT policy is all-or-nothing (a failing step refuses the whole chain, with exact rollback); chains persist in a library (cap 64).

### 🌏 Sprint 59 — Polish + Audit
- Template-save-modal Esc-sweep gap fixed (a stuck dialog); chain param key-input aria-label collision fixed; `--nc-danger` retokenized + new `--nc-accent-ink` so every phase-7 priority/status/plan/chain ink holds WCAG AA (hue-locked, recomputed pins); 13 zh-CN strings normalized to the house 「」 style. Coverage 100% (2363 keys).

### Quality gate
- `npm test`: **1579/1579** across 36 suites; `tools/export-smoke.mjs` all scenarios; `tools/perf-probe.mjs` pass (the 6 new engine modules add ~16.5ms first-import eval, zero browser-API at load).
- Live-app staged CDP smoke: macro/template/chain cards, batch + batch-render dialogs, cycle-error banner, all phase-7 dev hooks — **zero native dialogs fired, zero page errors**.

## v2.4.0 — the foundations release (sprints 45–51, phase 6)

NovaCut Studio v2.4.0 pays down the cross-phase backlog and hardens the foundations: every deferred contrast item is now WCAG AA, the destructive voice-replace pair is complete, project/media management catches up with everyday NLE practice, and a post-phase-5 friction audit fixed a real queue data-loss path and restored the undo-depth promise phase 5 had eroded.

### 🎨 Sprint 45 — Timeline Canvas Ink AA
- Beat ticks and all four suggestion-diamond families darkened to WCAG against their *real painted* backgrounds (alpha-modeled ratios, not raw-hex approximations); the diamond inks are now the S43 badge inks by identity, with a ratio-recomputing test.

### 🌫 Sprint 46 — Muted-Token Contrast Sprint
- `--muted` darkened lightness-only (hue locked), lifting `--nc-text-muted` from 3.57–3.94 (all failing) to 4.84–5.34 (all AA) across the four real surfaces it rides; recomputing contrast pins + hue/tier stance locks.

### 🔊 Sprint 47 — Destructive Overdub Replacement
- The other half of the voice-replace pair: **🔊 Replace (destructive)** swaps a selected speech window *in place* — trim-mode (audio tracks, speed-aware source cut + ripple reconcile) or mute-mode (video tracks, picture stays, voice lands on the Overdub track) — behind an in-app confirm modal, as ONE undo step. New store `replaceSegmentWithAudio` + `wordRangeBounds`.

### 🗂 Sprint 48 — Cover-Plans Cap UX + Sample-Reload Ergonomics
- The cover-plans 64-cap is now visible (live count chip + disable/explain, with an overwrite escape so the cap never blocks a replace); the sample-project reload on a dirty project uses an in-app dialog instead of the native `confirm()` (which blocks under automation).

### 🕘 Sprint 49 — Recent Projects + Switcher
- A persisted recent-projects list (ui-prefs, cap 12) with quick-open on the welcome screen and a toolbar popover; switching off a dirty project prompts an in-app save/discard/cancel guard — zero native confirm on the path.

### 🎨 Sprint 50 — Media-Bin Organization Polish
- Color-coded collapsible groups over the media bin (by kind or tag, curated palette, count badges, collapse toggles), persisted in ui-prefs. Watch-folder auto-import considered and deferred (a different risk class — main-process `fs.watch` IPC).

### 🔍 Sprint 51 — Friction Audit #2 (post-phase-5)
- Status-chip inks tokenized + darkened to AA (ok/warn/fail ≥ 4.75, hue-locked) plus an in-family sweep.
- **Queue-restart data-loss fixed**: an unacked *Interrupted* list now survives a clean app close instead of being overwritten with the empty live queue (pre-existing since S35; two-launch live proof).
- Startup (614–635 ms, 4× under budget), memory (+5.4 MB / 5000 clips, no gap), autosave, and relink-from-recent re-verified live.
- **Undo-depth regression resolved**: phase-5 word-timings inflated snapshots ~5×, so the 96 MB byte cap bound at ~20 of the promised 60 steps — the cap was raised to **288 MB**, restoring the full 60-step depth on the post-phase-5 reference fixture.

### Quality gate
- `npm test`: **1347/1347** across 33 suites; `tools/export-smoke.mjs` all scenarios; `tools/perf-probe.mjs` pass.
- Live-app staged CDP smoke: media-bin grouping (8 kind-groups), recent-projects switcher, cover-plans cap verdict, destructive-overdub hooks, canvas/pacing surfaces — **zero native dialogs fired, zero page errors**.

## v2.3.0 — the find-it-fast release (sprints 37–43, phase 5)

NovaCut Studio v2.3.0 makes the editing day faster at the moments that cost the most: find any spoken moment across all your footage, cut to the beat, see your pacing like an editor, build a real audio chain per track, estimate word timings in bulk, and replace a spoken word with your own voice — all local, deterministic, no subscription.

### 🔍 Sprint 37 — Spoken-Word Footage Search (flagship)
- "🔍 Find moment": search every imported transcript (whisper-timed verbatim or envelope-estimated) across all media; ranked hits with `*marked*` context snippets, jump-to-moment, add-at-playhead, b-roll tag suggestions, per-media index status with the ASR hand-off hint.
- CLI twin: `transcript-search --project P --query Q`. Performance: index build 20–26ms, warm queries 5–16ms on a 71,200-word synthetic.

### 🥁 Sprint 38 — Beat-Synced Cutting
- Beat-grid lane on music clips (LOD-gated ticks + bpm/confidence badge), onset peak-picking verified ±20ms at 90–140bpm (9.2ms on a 60s synthetic).
- "Snap cuts to beats" with a delta preview before applying (one history step); "⚡ Auto-montage to beat" materializing through the existing montage applier with live beat-coverage preview.

### 📈 Sprint 39 — Retention & Pacing Toolkit
- Pacing panel: cut-density histogram, hold shading, verdict badge (fast/slow/mixed per the 10–15s/≤40s craft bands).
- Pattern-interrupt suggestion diamonds on the timeline — every type applies through existing mechanisms (hold-localised punch-in, split+scale, Find moment for B-roll, Templates for graphics).

### 🎛 Sprint 40 — Audio Chain Builder
- Per-track audio chains (gate/noise-remove/EQ/compressor/loudnorm/volume) with schema-driven params, presets, bypass-skip semantics, and a live filter-string preview.
- Contained exporter splice: denoise → CHAIN → ducking (hears the processed voice) → loudnorm; legacy byte-identity proven for chain-less projects.

### 🧹 Sprint 41 — Phase-4 Backlog Bundle (all five fixed)
- The v2.2.0 double-sample-load hang root-caused (synchronous confirm() under automation) and guarded; real <2MB JPEG cover exports via the budget walk; Cover Studio named-plan registry (Shorts 'plan' source resolves); profiled VTT wired to Captions + publish pack; FULL motion-aware cropX pipeline (column-energy centroid → bias hint, user choice always wins).

### ⏱ Sprint 42 — Transcript Round 2
- Bulk "estimate all timings" (PCM-envelope path, one-history-step batch, cancelable, failure-isolated).
- Overdub-style word replacement SHIPPED (non-destructive): TTS-synthesized replacement aligned on a dedicated voice-role track.
- Cue-scoped transcript search reusing the S37 index (mint highlight, Find-moment cross-ref).

### 🌏 Sprint 43 — i18n + A11y Round 3
- Coverage held at 100% (2007/2007 keys); 7 WCAG-AA contrast fixes measured against real backgrounds; 16 zh-CN naturalness fixes + two new global pins (no ASCII straight quotes in zh, no internal sprint tokens); screen-reader labels on chain-builder params; keyboard entry for pacing popovers; reduced-motion roster pin.

### Quality gate
- `npm test`: **1300/1300** across 33 suites; `tools/export-smoke.mjs` all scenarios; `tools/perf-probe.mjs` pass.
- Live-app staged CDP smoke: sample load + double-load idempotence (no hang), find-moment end-to-end (zh query → hit at 2.56s with marked context), pacing analysis (verdict 'fast'), transcript search, all phase-5 modals/panels, zero page errors.

## v2.2.0 — the friction-kill release (sprints 29–35, phase 4)

NovaCut Studio v2.2.0 removes the workflow taxes a real editing day accumulates: reviewable auto-cuts with protected pauses, one-action bilingual subtitle deliverables, transparent Shorts scoring with cover/title baked in, podcast angle-switching that proposes itself, whole-week bundles in one click, sponsor blocks and upload metadata on tap — plus a table-stakes audit that made the basics simply work. Features, UI and flow only: no subscriptions were sold to build any of it.

### ✂ Sprint 29 — Auto Cut Review Flow
- The Auto Cut dialog is now a two-pane review flow: every detected cut is a list item you accept or reject (select all/none, click-to-jump), with the applied plan re-derived from accepted silences — rejecting is fully reversible.
- 🛡 Protect this pause: mark a ±0.5s region at the playhead; protected zones paint on the timeline (teal stripes) and no plan ever cuts them (precedence over max-cut).
- Sensitivity presets (talking-head / vlog / podcast) with correct slider precedence; CLI twin: `autocut --presets/--list`.

### 📐 Sprint 30 — CJK/Bilingual Subtitle Pipeline
- Kinsoku-aware line-breaking (no mid-word breaks; closing punctuation never starts a line, opening never ends one) with cited platform calibration: YouTube SRT 42/20, Reels burned 32/16, generic fallback.
- Profile picker + live line-break preview (preview == export), profiled SRT wiring with warning toasts, SRT/VTT round-trip validation, system CJK font fallback (nothing bundled).

### 📦 Sprint 31 — Publish Pack
- One dialog → the whole weekly bundle: 4K/1080p masters, 9:16/1:1 blur-fit verticals, SRT/VTT/burned subs — ordered, collision-safe names, `weeklyBundle`/`socialPack` presets plus your own (persisted, cap 8).
- Video jobs queue through the existing export queue; subs deliver as instant downloads; burned subs ship as a queue render — zero exporter changes.

### ⚡ Sprint 32 — Shorts Factory v2
- "🔍 Why this score": every short shows its 7-component breakdown ledger (markers, scene density, beats, penalties) with proportional bars — the black box is open.
- Reframe bias chips (left/center/right) with a live crop-window schematic; per-short cover picker (frame-at-time / card / plan) exporting a `.cover.png` sidecar, and on-screen titles baked through the frozen exporter path.

### 🎙 Sprint 33 — Podcast Multicam Auto-Switch
- "⚡ Auto-switch plan": audio-energy analysis with a hysteresis state machine (no flutter) proposes the angle plan into the existing ruler-tick overlay — a proposal you edit, never auto-applied.
- "🎯 Correct drift": correlation-based offset refinement per angle with confidence display and a one-step bulk apply.

### 🤝 Sprint 34 — Sponsor Kit + Upload Metadata + ASR Helper
- One-click sponsor block at the playhead: disclaimer card + brand-safe lower-third + loudness/voice preset, recorded with a 🤝 marker.
- Chapters & description skeleton export from markers + transcript (CLI `chapters` + GUI download, markdown/text).
- 🎙 Prepare audio for ASR: 48k mono wav (CLI `audio-for-asr` + GUI button) with next-step guidance — the honest local answer to caption acquisition without bundling a model.

### 🧹 Sprint 35 — Table-Stakes Audit (measure → fix → document)
- Import absorbs mixed frame rates/VFR/10-bit (fps snapped to nominal + one warning toast per batch); undo depth raised (48→96 MB cap, 60/60 on 1h+ fixtures) with a visible autosave indicator and failure feedback.
- Remappable shortcuts (record-by-press editor, conflict detection, reset); export queue survives restart (jobs restored as "Interrupted", never auto-resumed); auto-proxies for big projects (≥24 clips or any 4K, toggleable).
- Thumbnail A/B pack helpers (1280×720 spec, 2 MB budget walk, phone-scale legibility preview); `normalizeColor` made pass-1-idempotent.

### Quality gate
- `npm test`: **1098/1098** across 31 suites; `tools/export-smoke.mjs` 10/10, 0 warnings; `tools/perf-probe.mjs` pass.
- Live-app CDP smoke: all phase-4 surfaces open (incl. the publish-pack timeline guard verified on a real project), the Shorts frame-grab mechanism empirically verified (hidden-media token URL → canvas → PNG, video + image), zero page errors.

## v2.1.0 — the text-based editing release (sprints 21–27, phase 3)

NovaCut Studio v2.1.0 makes talking-head and podcast editing a writing exercise: edit the transcript, the video follows. One-click filler cleanup in English and Chinese, one-action Shorts repurposing with batch export, platform-context cover previews, a deeper agent channel, 96% localized UI, batch relinking and a project health report — all local, all scriptable, no subscription.

### ✍️ Sprints 21 & 22 — Transcript Editing (the headline)
- Transcript model from cues + word timings (whisper-JSON import or envelope-estimated), rendered as a virtualized word-chip panel (10k-word transcripts scroll at ~2.5% chips rendered).
- Select words by drag or shift-click → delete ripples the timeline in ONE undo step (min-fragment merge, speed-aware, whole-clip removal for fully-consumed clips).
- 🧹 One-click filler cleanup: English (um/uh/like/you know…) and Chinese (嗯/那个/就是/然后…) detection from transcript text plus pause-gap fallback, language picker, highlight toggle, plan-apply in one history step.
- CLI twin: `transcript-clean --fillers/--min-pause/--pad/--dry-run`.

### 📦 Sprint 24 — Repurposing Pipeline 2.0
- Per-short "⚡ Make it a Short": 9:16 reframe preview (blur-pillarbox default when aspect differs, cover opt-in) + punchy caption style, materialized as a track in one undo step.
- "📦 Export all shorts": score-ordered batch through the export queue via per-job project snapshots — cues remapped with word timings, collision-safe filenames, live timeline never mutated.
- CLI: `shorts --materialize/--export-queue/--fit`.

### 🖼 Sprint 23 — Thumbnail context previews
- The cover studio renders your design inside real platform mockups: YouTube feed/sidebar/search rows, IG 3×3 grid, Reels 2×2 grid — with crop rules and a 0.25–8× scale slider.
- "Export context pack": every A/B variant × every context (or one), full-resolution crops, slug-safe filenames aligned with YouTube Test & Compare / TubeBuddy workflows.

### 🤖 Sprint 25 — Agent surface deepening
- MCP server grows to 20 tools: transcript-clean, feedback-import, a project-free covers command, and shorts materialize/export-queue flags.
- Recipe ops join the party: filler-clean, shorts-materialize, cover-generate, broll-suggest — plus the `shorts-repurpose-pack` built-in and the copy-pasteable `talking-head-cleanup-pack`.
- docs/AGENT-MCP.md: worked agent sessions and the batch-project recipe pattern.

### 🌏 Sprint 26 — Backlog bundle
- i18n extraction completed: 64.9% → **96.3%** of visible strings (1416 keys per locale), data-driven labels resolved at render time so data modules stay CLI-pure.
- Encoder catalog completes: AMD AMF HEVC/AV1 (empirically verified — including the inverted AV1 quality scale) and libaom-av1; export dialog mirrors stay in sync.
- 🔗 Batch relink wizard: relink many missing media in one pass with kind-matched suggestions, probe validation and a single undo step.

### 🩺 Sprint 27 — Project health & performance stance
- "🩺 Project health" report: media footprint, proxy coverage, transcript scale, timeline LOD load and save size — five sections with documented thresholds, rendering in ~5 ms on a 1000-clip project.
- Large-project guards verified with measurements (1h+ synthetic project saves in 5.3 ms; transcript virtualization holds at 10k+ words).
- docs/STANCE.md: the voice-isolation policy — local-first, no ML models without dependencies, and the three-part gate any future model must pass.

### Quality gate
- `npm test`: **908/908** across 28 suites; `tools/export-smoke.mjs` 10/10 real exports, 0 warnings; `tools/perf-probe.mjs` pass (startup and 1160-clip timeline budgets).
- Live-app CDP smoke: every phase-3 surface opens (transcript, covers+contexts, shorts, relink, health, and the v2.0 set) with zero page errors.

## v2.0.0 — the launch release (sprints 13–20, phase 2 complete)

NovaCut Studio v2.0.0 completes phase 2. The multicam sync and cover studio that landed in v1.4.0 are now joined by the full encoder catalog, a serverless review loop, real media & project management, a fully localized UI (English + 中文) and launch hardening — the whole phase-2 arc, still local, still private, still no subscription.

### 🎥 Sprints 13 & 14 — Multicam & Cover Studio (the v1.4.0 pillars, now battle-tested)
- 🎥 Multicam: waveform-correlation angle sync (~8 ms per 60 s pair, low-confidence angles flagged never silently applied), angle groups, live-cut switch plans applied in one undo step, tape-pause flatten that honors clip speed; timeline angle badges + group-colored edges.
- 🖼 Covers: 4 platform sizes, 5 templates with declared safe zones, 📸 use-current-frame layer, A/B variant sets and batch export as named PNGs.

### ⚡ Sprint 15 — Encoder catalog & timeline LOD (new since v1.4.0)
- Export-dialog encoder chooser grows into a full catalog: libx265/HEVC, svt-av1/AV1 and the hardware HEVC/AV1 variants (NVENC/QSV) join the frozen H.264 block, with an alias table, honest speed notes and the session-cached probe mirror.
- 3-tier timeline decoration ladder with density escalation + hysteresis paint guard: 1000+ clip projects stay smooth while zoomed out.

### 💬 Sprint 17 — Review & Feedback Lite
- Time-stamped 💬 comments with dedupe on re-import, a review modal, LOD-gated ruler pins (click-to-seek + hover tooltip), annotated frame export (blur + pixelated fallback) and contact-sheet PNG — the client-collab loop without servers.
- `feedback-import` attaches full-fidelity comments alongside markers.

### 🗂 Sprint 18 — Media & Project Management
- Tags, star ratings and keyword tokens on every media item, a bulk organize bar, and 🗂 smart albums (tag/rating/name filters persisted in ui-prefs — projects stay shareable).
- 📦 Disk report (what your media costs, orphans, relink rows), 🕘 project versions (timestamped snapshots, retention 10, pre-restore safety copy) and B-roll gap suggestions.

### 🌏 Sprint 19 — i18n + A11y round 2
- i18n infrastructure: 600+ key en/zh-CN catalogs, t() with a loud fallback chain, the EN/中文 switcher, a data-i18n walker and CJK caption fonts — the whole UI runs in natural product Chinese.
- A11y round 2: modal focus manager across every dialog, keyboard-operable context menus, aria-live toasts, a 15-token theme with `prefers-contrast` (measured AAA 17.76:1 body text).
- Fix: the dead `window.prompt()` rename menu items are now a keyboard-complete house modal.

### 🚀 Sprint 20 — Launch hardening
- **Opt-in local crash reporting — no telemetry, no network, ever**: when you switch it on (default OFF, in the help modal), unexpected failures are written to rotated, capped log files under `userData/crash-logs/` (stack + version + locale + timestamp; your media is never read), and 📂 View crash logs opens the folder.
- **Auto-update scaffold**: config-gated feed/channel settings with graceful absence — the app runs perfectly with no updater installed (setup guide in `docs/LAUNCH.md`).
- **Installer polish**: per-user NSIS install, desktop + start-menu shortcuts, `NovaCut-Studio-<version>` artifact naming.
- **First-run experience 2.0**: the guided tour grows to 10 steps covering every phase-2 surface (multicam, covers, review, albums/disk/versions, language switcher) — skip + never-show-again intact — plus a 🎁 Load sample project action that builds a finished edit entirely from generated content (title cards + preset + caption cue, zero imported files).

### Quality gate
- Every sprint gate green per the roadmap status board (S15: 38/38; S17: 32/32 + 66/66; S18: 29/29 + 45/45; S19: 20/20 + 16/16; task-45: 24/24).
- S20-A verification: `tests/ui-wiring.test.mjs` + `tests/i18n.test.mjs` green, `tests/check-syntax.mjs` all files parse, package.json installer config sanity-checked (no `npm run dist` this sprint).

## v1.4.0 — the creator-automation release (sprints 9–16, phase 2 wave 1)

NovaCut Studio v1.4.0 adds the phase-2 feature pillars: multicam sync, a thumbnail/cover studio, hardware-encoder export, automation recipes and an agent-facing MCP server — on top of the v1.3.0 keyframes/color/transcript/voice foundations.

### 🎥 Sprint 13 — Multicam & Sync
- Waveform-based angle sync: normalized cross-correlation of RMS energy envelopes with an unambiguous-peak discriminator (~8 ms per 60 s pair, cross-rate safe); low-confidence angles are flagged, never silently applied.
- Multicam groups (a clip belongs to at most one group) with live-cut switch planning (fixed interval or scene-boundary snap), timeline preview ticks, and tape-pause flatten that honors clip speed and leaves non-group clips untouched.
- 🎥 Multicam modal: group cards, 🔄 Sync angles (reuses the beat-analysis PCM decode path), per-angle confidence chips, ✂ Apply cut plan in one undo step; timeline angle badges + group-colored edges.

### 🖼 Sprint 14 — Thumbnail & Cover Studio
- Cover engine: 4 platform sizes (YouTube 16:9, Shorts/Reels 9:16, IG square, IG portrait), 5 templates (bold-banner, face-circle, arrow-callout, split-compare, big-number) with declared safe zones per platform-UI research, deterministic junk-repairing plans.
- A/B variant sets (Test & Compare parity): palette rotation + case/mirror alternation, batch export as named PNGs.
- 🖼 Covers modal: live mini previews per template, safe-zone guide overlay, 📸 use-current-frame layer (circular face fill or full-frame backdrop), field visibility per template.

### ⚡ Sprint 15 — GPU & Performance (encoder selection)
- Export-dialog encoder chooser (probe `ffmpeg -encoders`, session-cached `media:encoders` IPC): NVENC/AMF/QSV/VAAPI/VideoToolbox ranked ahead of software, per-encoder preset ladders, quality-parity note vs x264.
- Hardware runtime fallback: a failed HW encode rebuilds once with libx264 and retries — software fallback never breaks the export; no-flag CLI exports stay byte-identical to v1.3.x.
- CLI: `export --encoder/--encoder-preset/--benchmark` (wall-time + fps + estimated speedup in the JSON contract).

### 🤖 Sprint 16 — Automation Recipes + MCP Server
- Declarative `.ncrecipe` (JSON): 16 ops mirroring the mutator commands, hardened schema validation, `recipe --list/--check/--run` with dry-run and identical-replay determinism; 3 ffmpeg-free built-in starter recipes.
- Dependency-free stdio MCP server (`tools/mcp-server.mjs`): hand-rolled JSON-RPC 2.0, 17 typed tools exposing the CLI surface, progress notifications — agents (Claude/ChatGPT/Codex-style clients) can drive a full edit unattended. See `docs/AGENT-MCP.md`.

### 🔧 Fixes & foundations
- Keyframe split remap: splitting a clip now shifts right-half keyframe times by −splitLocal (boundary key lands at t=0 on the right half), so keys keep their original timeline positions; duplicate/merge aliasing audited.
- 30 CLI commands (added `recipe`, `tts`, `transcript-import` since v1.2.0), `docs/AGENT-MCP.md` agent guide.

### Quality gate
- `npm test`: **543/543** across 22 suites; `tools/export-smoke.mjs` 10/10 real exports, 0 warnings.
- Live-app CDP smoke: every modal surface opens (incl. Multicam + Covers), zero page errors.

## v1.3.0 — the voice & motion release (sprints 9–12)

### 🎬 Sprint 9 — Keyframes & Motion Studio
- Per-clip keyframe animation (X/Y/Scale/Rotation, linear/ease) exported as FFmpeg time expressions — byte-identical args for un-animated clips; Motion inspector, ◆ add-key-at-playhead, Ken Burns/Drift/Spin-in presets, timeline diamonds with click-to-seek, `Ctrl+Shift+K`.

### 🎨 Sprint 10 — Color Studio
- Per-clip exposure/contrast/saturation/temperature + 5 procedural LUT looks (teal-orange, vintage-fade, BW, warm-golden, cool-movie) + custom `.cube` files; ✨ Auto color via `signalstats` frame analysis; Compare toggle; ctx.filter live preview.

### ⏱ Sprint 11 — Transcript-Era Captions
- Word-level timing: energy-envelope segmentation (auto-time words per cue/bulk from decoded audio), whisper-style JSON import + global alignment, karaoke `\kf` ASS burn-in, WYSIWYG word highlight in preview; CLI `transcript-import`.

### 🗣 Sprint 12 — Voice Kit (TTS)
- Offline Windows SAPI narration: 🗣 Narrate modal (voice picker, rate/pitch), FFmpeg pitch-shift post-pass (SAPI has no pitch property), generated WAV auto-placed on the voice track; CLI `tts`; sync-pinned PS builders shared between main.js and the CLI pipeline.

### Quality gate
- `npm test`: 455/455; export-smoke 10/10; live CDP smoke: 6 modals, 0 page errors.

## v1.2.0 — the creator-workflow release (8 agile sprints)

NovaCut Studio v1.2.0 turns the promo editor into a **daily driver for YouTubers and IG producers**: talking-head cleanup, pro captions, scene intelligence, green screen, sound polish, templates, auto-Shorts, proxies and a background export queue — all local, all scriptable, no subscriptions.

### ✂ Sprint 1 + 1.5 — Talking-Head Turbo (Auto Cut)
- Silence/dead-air detection via FFmpeg `silencedetect` with tunable threshold (−60…−20 dB) and min-silence length.
- Detected silences preview as stripes on timeline clips; one click ripple-trims them (fragments stay contiguous, outgoing transitions preserved on the last fragment, single-step undo).
- Trailing end-of-video dead air now trims too (S1.5 refinement).
- Headless twins: CLI `silence` and `autocut --dry-run|--pad|--max-cut|--track` produce identical results.

### 💬 Sprint 2 — Caption Pro
- `*keyword*` emphasis markup in cues: live per-word highlight in the preview (measureText layout, emoji/ZWJ-safe) and burn-in via a generated ASS document (libass color overrides + fade envelopes) travelling through the existing textfile IPC — user text never touches a filter string.
- New "punchy" caption style (7 styles total) + per-style highlight colors.
- ✂ Punchy auto-split: breaks cues into ≤5-word/≤32-char phrases at punctuation/conjunction boundaries, never splitting emphasis pairs.
- Caption export: download cues as `.srt` or `.vtt` with markup preserved.

### 🎞 Sprint 3 — Scene & Shot Intelligence
- Scene-change detection (`select='gt(scene,T)',showinfo`) — engine module, `media:scenes` IPC, CLI `scenes` command.
- "Scene cuts…" dialog (`Ctrl+Shift+D`): per-clip scene lists in timeline time, 📍 add markers at scenes, ✂ jump-cut at scene changes (each split individually undoable), B-roll candidates for long static shots with one-click drop onto a dedicated track.
- Purple scene ticks on clips + ruler.

### 🟢 Sprint 4 — Chroma Key Studio
- Per-clip green screen: `chromakey` with color/similarity/blend tuning and background replacement (solid color or image, fitted; video backgrounds planned later).
- Multi-keyed-clip export compositing with collision-free input indexing; injection-safe color validation.
- Live preview keying at 480p downsample (0.35 ms/frame benchmark, perf-guarded); inspector section in the clip props; CLI `props --chroma-*` flags.

### 🔊 Sprint 5 — Audio Polish Kit
- Noise removal (`afftdn`, per audio track, before ducking) and one-click voice presets: Podcast / Punchy / ASMR (fixed, validated chains applied before the sidechain).
- 🗿 SFX library: whoosh, pop, ding, rise, click, swipe — synthesized locally with FFmpeg lavfi (seeded, deterministic), generated into userData and auto-placed on an SFX track.
- CLI: `mix --noise-remove/--voice-preset`, `sfx --list|--generate`.

### ✨ Sprint 6 — Template & Brand Kit
- Template catalog: intro, outro/subscribe (with @handle chip), hook card, lower-third (two-phase overlay plan) — pure, deterministic plans with clamping and warnings.
- ✨ Templates browser (`Ctrl+Shift+B`): live card preview, 6 brand palettes, insert at playhead or timeline end; lower-third splits the underlying clip and paints title phases — one undo step.

### ⚡ Sprint 7 — Shorts Factory
- Highlight scorer (`highlights.js`): marker weights (hook/gold/funny…), scene-change density, beat alignment, silence penalties → non-overlapping Short plans with speed-aware clip sub-ranges and suggested titles.
- GUI "⚡ Shorts" dialog (`Ctrl+Shift+H`): score, review reasons, materialize one track per Short in a single history step.
- CLI `shorts --count/--target-sec/--scenes/--silences/--out plan.json` — read-only, ffmpeg-free by default (uses caches), strict validation.

### 🚀 Sprint 8 — Pro Performance & Polish
- **Proxy workflow**: lazy 480p H.264 proxies (FNV-1a cache on src|size|mtime, atomic writes, render locks) drive preview + thumbnails; exports always use originals; registry is session-only so machine-local paths never leak into shared `.ncproj` files.
- **Background export queue**: keep editing while renders run — per-job progress, cancel one/all, show-in-folder, one job per batch target; renderer-side serialization (main process untouched); fixes a progress-listener leak.
- **First-run tour**: 5 spotlight steps, restartable from help, persisted in `userData/ui-prefs.json`.
- **A11y pass**: aria-labels on every icon button, `role="dialog"` modals, focus-visible rings, `prefers-reduced-motion` support.
- Cheat-sheet refresh; `project:read` ENOENT now returns empty (no first-run handler-error noise).

### CLI surface (v1.2.0)
27 commands: `help new status validate import add split trim move props transition delete subtitle-import subtitle-add subtitle-list export frame preset marker brand mix beats montage silence autocut scenes sfx shorts` — same JSON contract, exit codes and atomic saves as before; `NOVACUT_CORE/FFMPEG/FFPROBE/FONTS` overrides.

### Quality gate
- `npm test`: **275/275** across 12 suites (store, validate, exporter, chroma, cli, autocut, scenes, templates, highlights, sfx, creator, ui-wiring incl. a11y asserts).
- `npm run check` + `tools/export-smoke.mjs`: all parse; 10/10 real exports render with 0 warnings.
- Live-app CDP evidence: `tools/ui-flow.mjs` all flows passed (montage, title card, round-trip, real export); release smoke confirmed every new surface (modals, dock, tour, buttons) with zero page errors.