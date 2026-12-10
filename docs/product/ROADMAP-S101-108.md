# NovaCut Studio — Phase 13 Roadmap (Sprints 101–108 → v2.11.0)

**Theme: Global & Accessible.** Phase 13 makes NovaCut work for the world's creators and every kind of eyes. NovaCut ALREADY ships: i18n with TWO catalogs (en + zh-CN, ~3625 keys, the coverageReport machinery, the data-i18n walker + the single-quoted t() static scanner), the S19-B focus manager, the escape-sweep conventions, the token-riding CSS discipline (every phase's audit verified zero ad-hoc hex), and nine accumulated a11y audit rounds (AUDIT-S83/S91/S99). Phase 13 expands locales (research-driven), runs the FULL WCAG 2.2 audit, ships high-contrast support, and lays the RTL groundwork. Discipline carries: **engines pure-ESM + hermetic, locale content rides the existing catalog machinery (no framework change), audits fix-within-scope and never edit golden pins, legacy byte-stability everywhere**. Lane: features/UI/flow only; business/GTM parked.

## 1. Research round 13 (2026-12-10) — signals

| # | Signal | Evidence | Phase-13 response |
|---|---|---|---|
| N58 | **Creator audiences are global — localization is the growth lever** — 80%+ of YouTube views come from outside the creator's home country; localized content outperforms on engagement/watch-time; the top localization languages shift yearly | [Top languages to localize YouTube content in 2025](https://air.io/en/audience-growth/top-languages-to-localize-your-youtube-content-in-2025), [Why localizing social videos matters](https://www.aistudios.com/best/best-social-media-video-localization-tools) | S101/S102: locale infrastructure (plural rules, fallback chains, direction model) + research-driven catalog expansion beyond en/zh-CN |
| N59 | **WCAG 2.2 is the audit standard** — 86 success criteria (31 A / 24 AA / 31 AAA), nine new in 2.2; checklists track per-criterion pass/fail | [WCAG 2.2 interactive checklist](https://accessibility.build/checklists/wcag-2-2), [WCAG 2.2 2026 checklist — most common failures](https://web-accessibility-checker.com/en/blog/wcag-2-2-checklist-2026) | S103: the FULL WCAG 2.2 AA audit with a pure contrast/math engine + a machine-checkable token-pair harness |
| N60 | **High contrast is a documented accessibility need** — 4.5:1 minimum for text (WCAG), AAA 7:1 target; dark-mode best practices warn against pure black/white pairs | [Dark mode design best practices](https://jamesdowen.com/blog/dark-mode-design-best-practices-for-accessibility-and-aesthetics/) | S104/S105: a high-contrast token palette verified by the engine's contrast math + a theme picker |
| N61 | **RTL is a first-class layout concern** — platform guidance (Microsoft/Apple) treats RTL flow + layout mirroring as core globalization, with system-driven flipping as the ideal | [Windows app RTL guidance](https://learn.microsoft.com/en-us/windows/apps/design/globalizing/adjust-layout-and-fonts--and-support-rtl), [Apple HIG: Right to left](https://developer.apple.com/design/human-interface-guidelines/right-to-left) | S106: the RTL direction MODEL + a logical-property audit of the CSS; an actual RTL locale (ar) is scoped by what the audit finds (honest scoping, documented) |

**Internal signals (this repo):** the i18n machinery is catalog-shaped (flat key→string maps, en + zh-CN); coverage is 100% at 3625 keys; every phase audit verified token-only CSS; the S19-B focus manager + escape sweeps are established; timeline/canvas surfaces are pointer-driven with documented SR deferrals (the S91/S99 audit tables list them).

## 2. Sprint specs (engine-first split; GUIs sequential on app.js)

### Sprint 101 — Locale Foundation
- **Engine (S101-A):** NEW `renderer/js/localedata.js` (pure): the locale foundation — a locale registry (currently en + zh-CN; the expansion candidates decided by S102's research, the registry shape ready for them), PLURALIZATION rules (CLDR-style cardinal plural categories per locale — en: one/other; zh-CN: other-only; es/pt-BR/hi/ru/ar per CLDR — the rule tables are DATA, frozen), number/date formatting helpers (Intl-wrapped but pure-tested with fixed inputs), the DIRECTION model (dir per locale: ltr/rtl — the RTL groundwork N61), the fallback-chain resolver (locale → fallback → en; the chain is pure data), and a catalog-shape contract (the engine validates a catalog's KEY SET against the reference locale — missing/extra keys reported, the coverage machinery's headless twin). Pure, deterministic.
- **GUI (S101-B):** the locale surface: the language picker grows beyond en/zh-CN per S102's catalogs, the fallback stance is honest (a key missing in the active locale falls back per the engine's chain — labeled), and the direction model plumbs `dir` onto the root when an RTL locale is active (S106 decides whether an RTL locale ships this phase).
- **Acceptance:** plural rules hermetic + CLDR-faithful; fallback chain pure; catalog-shape validation runs over the real catalogs (0 missing); the language picker works for every shipped locale.

### Sprint 102 — Locale Content (research-driven)
- **Content:** **OWNER DECISION (2026-12-10): the scope is LOCKED at the major 5 languages — en + zh-CN (shipped) + es, pt-BR, hi (this sprint).** Research backing (N58, air.io 2025): Spanish = 600M+ speakers with loyal creator communities; Brazil = "its own universe" (147M+ YouTube users, thin competition); India = 610M+ YouTube users with unmatched short-form appetite (NovaCut's buyer). No other locales ship (id/ar/vi/de/fr/ja/ko remain engine-registry candidates only). Translation stays efficient per the owner — features/UI/flow first. Mechanics: the full key set through the existing catalog machinery (pure appends to i18n.js's catalog structure — NO framework change), the coverage machinery validates every new catalog at 100%. Native-quality stance: the S83/S91/S99 de-machine-translation discipline applies to the NEW catalogs (no calques, house punctuation per locale, no sprint tokens); a reviewer pass per locale.
- **Acceptance:** every new catalog 100% coverage; plural forms ride the engine's rules; the picker switches live; zh/en byte-stable (their catalogs untouched).

### Sprint 103 — Full WCAG 2.2 Audit (+ contrast engine)
- **Engine (S103-A):** NEW `renderer/js/accessibility.js` (pure): the audit math — WCAG contrast-ratio computation (relative luminance + the 4.5/3.0/7.0 thresholds), a token-pair audit harness (given the CSS token table + the usage pairs the codebase actually renders, machine-check every pair's ratio — the harness's token table is fed from the style.css census, source-regex-extracted like the drift pins), focus-order/landmark checklist DATA (the WCAG 2.2 AA criteria as auditable items with the app's current stance per item — the audit's spine), and the AAA-target model for the S104 palette. Pure, deterministic.
- **Audit (S103-B):** the FULL WCAG 2.2 AA pass over ALL surfaces (the app's whole UI, not just recent phases — the checklist-driven sweep: 1.4.3 contrast, 1.4.11 non-text contrast, 2.1.1 keyboard, 2.4.3 focus order, 2.4.7 focus visible, 2.5.8 target size (2.2's new criterion), 3.3.1 error identification, 4.1.2 name/role/value, ...), fixes within scope (the nine-audit-rounds discipline: never edit golden pins), and the audit table `docs/product/AUDIT-WCAG.md` (criterion → surfaces → status → fixed/deferred+why).
- **Acceptance:** the harness runs clean at AA over the token pairs; the audit table covers the 2.2 AA criteria with honest per-item stances; fixes pin-tested.

### Sprint 104 — High-Contrast Theme Engine
- **Engine (S104-A):** NEW `renderer/js/hctokens.js` (pure): the high-contrast palette model — the token layer definition (the --nc-* names the CSS rides, re-mapped for high contrast: text/background pairs at the AAA 7:1 target where achievable, the accessibility.js thresholds as the verifier), the theme definition shape (default / high-contrast — the token sets are frozen DATA), per-theme contrast VERIFICATION (every rendered pair checked through the S103 engine — the harness is the gate: a palette that fails its own thresholds is rejected), and the prefers-contrast media-query stance model. Pure, deterministic.
- **GUI (S105-B):** the theme picker (Studio settings-style surface or the prefs row — decide by reading conventions): default / high-contrast, persisted in ui-prefs (absent stays absent), applied via a root class (the CSS token layer re-maps under the class), honoring prefers-contrast on first run (the user's explicit choice wins), help row, dev hooks.
- **Acceptance:** the high-contrast palette passes its own verification gate; the theme switch is instant + persistent; contrast re-verified post-switch (the harness reads the active theme's pairs).

### Sprint 106 — RTL Readiness
- **GUI/audit (S106-B, engine support from S101-A):** the RTL groundwork made honest: the direction model plumbs (root dir), a LOGICAL-PROPERTY audit of the CSS (physical left/right properties enumerated — the source-regex census; each physical pair either converted to a logical property where cheap/safe or documented as an RTL deferral with the surface named), the timeline/canvas surfaces' RTL stance documented (canvas drawing is direction-agnostic by nature — the audit says so per surface), **OWNER DECISION (2026-12-10): no RTL locale ships (the major-5 lock excludes ar) — S106 is the RTL READINESS sprint only:** direction plumbing + the logical-property census + per-surface stances documented, so a future ar locale is a data-only addition. The engine's dir model + Arabic plural tables stay ready (S101-A shipped them).
- **Acceptance:** the logical-property census exists with per-surface stances; dir plumbing works for any RTL locale the registry carries; the ar decision is evidence-based and documented.

### Sprint 107 — Phase-13 Polish + Audit (round 10)
- i18n completeness + a11y round 10 for ALL phase-13 surfaces (locale picker, theme picker, RTL stance rows): keyboard/SR/contrast/reduced-motion audit, per-locale naturalness review, coverageReport ≥ 100% for EVERY catalog. Friction re-measure (audit-table method — deliver `docs/product/AUDIT-S107.md`).
- **Acceptance:** coverage held across all catalogs; new surfaces pass; audit-table delivered.

### Sprint 108 — v2.11.0 Release Gate
- Full QA sweep (all suites + export-smoke + perf-probe + staged live CDP smoke over phase-13 surfaces, including a locale-switch + theme-switch drive), CHANGELOG v2.11.0, version bump, tag.

## 3. Dependencies & ordering
- **Wave 1 (parallel, disjoint new-module engines):** S101-A (localedata.js) ∥ S103-A (accessibility.js) ∥ S104-A (hctokens.js — composes S103's thresholds; S104-A lands AFTER or parallel-with a stub contract — decide by dependency reading: if hctokens imports accessibility.js, sequence them; the roadmap prefers parallel with a documented interface contract if the import direction allows).
- **S102 (locale content)** follows S101-A (the registry shape) — a content wave, not an engine wave.
- **Wave 2 GUIs (sequential on app.js):** S101-B (locale surface) → S105-B (theme picker) → S106-B (RTL readiness).
- S103-B (the WCAG audit pass) runs AFTER the GUI wave's surfaces exist (it audits the whole app — latest state first), then S107 polish, S108 gate.
- Cross-sprint note: the S103 harness's token table extraction reads style.css — S105-B's theme layer adds tokens; the harness re-runs at the S108 gate over the final table.

## 4. Status board

| Sprint | Theme | Status |
|---|---|---|
| 101 | Locale foundation | 🟡 engine ✅ (task-163: localedata.js — CLDR 48 plural tables (7 locales, 119/119 Intl-agreement pins), direction model, fallback chains mirroring the app's exact stance, catalog-shape validator over the real 3625-key catalogs; 46 tests; commit 58400ad); GUI queued (S101-B, after S102 lands — i18n.js contention) |
| 102 | Locale content (research-driven) | ⏸️ PAUSED — **OWNER DECISION (2026-12-10): translation work stops for now; phase 13 continues with FEATURE work (S105-B/S106-B/S103-B) on en+zh-CN; the locale-completion pass resumes later.** Scope stays LOCKED at the major 5 (en, zh-CN, es, pt-BR, hi; no further locales). State preserved in %TEMP%\s102: es COMPLETE (3625/3625 validated), pt-BR 3/4, hi 0/4; the pipeline (brief/glossaries/manifest/validator/assembler/tests) is intact. S101-B (locale picker GUI) deferred with it |
| 103 | Full WCAG 2.2 audit (+ contrast engine) | 🟡 engine ✅ (task-164: accessibility.js — WCAG contrast math reproducing all nine house measurements ±0.01, 27-pair honest census (22 pass / 5 fail adjudication seeds), 55-criterion checklist spine seeded 15/10/30, paletteTargets + 2.5.8 model; 41 tests; commit ea8a821); audit pass queued (S103-B, after the GUI wave) |
| 104 | High-contrast theme engine | ✅ done (task-165: hctokens.js — census-derived 15-token HC palette, verifyTheme gate HC 27/27 AAA / default honest 22/5, S19-B reconciliation 6 agree + 1 documented divergence, S105_CONTRACT with the media-block edge flagged; 33 tests; commit b9cec68) |
| 105 | Theme picker GUI | ⚪ planned (wave 2) |
| 106 | RTL readiness | ⚪ planned (wave 2) |
| 107 | Phase-13 polish + audit (round 10) | ⚪ planned |
| 108 | v2.11.0 release gate | ⚪ planned |

**Release plan:** v2.11.0 after S108. Phase-12 baseline: v2.10.0 tagged (aa8f7c7), gate 2633/2633 tests (68 suites). Parked business items: PHASE4-KICKOFF.md §5 D1–D10. Master arc: PHASE6-15-PLAN.md.