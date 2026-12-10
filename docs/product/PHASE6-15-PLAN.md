# NovaCut Studio — Master Plan, Phases 6–15 (sprints 45–124)

**Standing owner directive (carried from phase 4, never rescinded): features, UI design, and flow only.** Business/GTM decisions (PHASE4-KICKOFF.md §5 D1–D10) stay parked until the owner rules. Everything built in these phases is deterministic/local — no ML models bundled (STANCE.md), no cloud, no subscriptions.

## Release & sprint numbering

| Phase | Sprints | Release | Theme (sketch — refined by that phase's research round) |
|---|---|---|---|
| 6 | 45–52 | **v2.4.0** | Foundations & deferred debt — pay down the cross-phase backlog (canvas-ink AA, muted-token sprint, destructive Overdub store surface, coverPlans UX) + research quick wins |
| 7 | 53–60 | **v2.5.0** | Batch & automation — multi-project batch ops, render-queue v2 (priority/dependencies), macro recorder (deterministic action replay), project template library |
| 8 | 61–68 | **v2.6.0** | Deep audio — ducking editor, sidechain routing UI, per-platform loudness targets, audio repair presets |
| 9 | 69–76 | **v2.7.0** | Deep color — scopes (signalstats-based), LUT library manager, input color-tag handling, per-scene auto-color v2 |
| 10 | 77–84 | **v2.8.0** | Text & layout — rich-text engine expansion, text-style library, caption/title auto-layout, local font manager |
| 11 | 85–92 | **v2.9.0** | Performance & scale — large-project mode hardening, incremental preview rendering, memory hygiene, startup time |
| 12 | 93–100 | **v2.10.0** | Extensibility — MCP server deepening, local scripting/macro API for batch, preset import/export |
| 13 | 101–108 | **v2.11.0** | Global & accessible — locale expansion (research-driven), a11y round 4 (full WCAG audit), high-contrast support |
| 14 | 109–116 | **v2.12.0** | Review & delivery — frame-accurate local review flow, per-platform delivery-spec presets, archive bundles |
| 15 | 117–124 | **v3.0.0** | Maturity milestone — onboarding overhaul, sample gallery, docs, stability hardening, the 3.0.0 tag |

Each phase's themes are a **sketch, not a commitment**: every phase opens with a fresh research round, and the ROADMAP-Sxx-yy.md written from it is authoritative. The arc above exists so the product has a coherent direction across ten phases, not so any single sprint is pre-destined.

## Known backlog pool (carried forward; each phase may absorb what fits)
- timeline.js canvas inks AA darkening (S43 deferral #1)
- `--nc-text-muted` global token sprint (S43 deferral #3)
- Destructive Overdub replacement — needs new store surface (S42 deferral)
- coverPlans id-cap UX (S41 note)
- loadSampleProject sequential-reload confirm() ergonomics (S41 note — concurrent re-entry fixed; sequential dirty-project reload still prompts, by design)
- Phase-4 parked technical items: profiled VTT ✓ (done S41), motion-aware cropX ✓ (done S41), plan-cover registry ✓ (done S41), JPEG covers ✓ (done S41)

## Discipline (unchanged from phases 2–5)
- Engine-first agent waves with disjoint write scopes; GUI sprints sequential on `app.js`.
- Every agent report independently re-verified by the lead (hermetic suites + check-syntax) before commit.
- House patterns: pure-ESM engines, legacy byte-stability, one-history-step bulk APIs, i18n both catalogs, S19-B focus manager, LOD-gated timeline paint, `?dev=1` hooks, hermetic tests, agents never commit.
- Release gate per phase: full `npm test` + `tools/export-smoke.mjs` + `tools/perf-probe.mjs` + staged live CDP smoke + CHANGELOG + version bump + tag.
- Path-collision failures → wait 30s, retry once. No full `npm test` inside agent contracts.

## Status
- Phase 6 (S45–52 → v2.4.0): ✅ **SHIPPED v2.4.0** (tag 870d5eb, gate 1347/1347) — foundations & deferred debt.
- Phase 7 (S53–60 → v2.5.0): ✅ **SHIPPED v2.5.0** (tag 7b426af, gate 1579/1579) — batch & automation.
- Phase 8 (S61–68 → v2.6.0): ✅ **SHIPPED v2.6.0** (tag 2c9539f, gate 1733/1733) — deep audio.
- Phase 9 (S69–76 → v2.7.0): ✅ **SHIPPED v2.7.0** (tag a054bd4, gate 1948/1948) — deep color: scopes, LUT management, color/shot matching, advanced grading, grading looks, group grading.
- Phase 10 (S77–84 → v2.8.0): ✅ **SHIPPED v2.8.0** (tag a9a299a, gate 2178/2178, 60 suites) — text & layout: kinetic text, text templates, subtitle styling, auto-layout, text effects, text presets.
- Phase 11 (S85–92 → v2.9.0): ✅ **SHIPPED v2.9.0** (tag ad9dba9, gate 2477/2477, 66 suites) — performance & scale: large-project hardening, preview cache, memory hygiene, startup ledger, proxy automation, virtual lanes.
- Phase 12 (S93–100 → v2.10.0): ✅ **SHIPPED v2.10.0** (tag aa8f7c7, gate 2633/2633, 68 suites) — extensibility: MCP deepening, scripting API, preset interchange.
- Phase 13 (S101–108 → v2.11.0): ✅ **SHIPPED v2.11.0** (tag 72b4114, gate 2763/2763, 71 suites) — global & accessible, owner-scoped lean: major-5 locales (en, zh-CN, es, pt-BR, hi @ 100% coverage), locale menu picker, localedata/accessibility/hctokens engines shipped (S105-B theme picker CANCELLED per owner, S106-B/S103-B deferred).
- Phase 14 (S109–116 → v2.12.0): ✅ **SHIPPED v2.12.0** (tag on the phase-14 branch head, gate 2885/2885, 73 suites) — review & delivery: frame-accurate review walkthrough (statuses + cyclic walk + frame anchoring), per-platform delivery specs + conformance check, archive bundles (create/list/restore round-trip proven live); two gate fixes (honest media:thumb ok, unicode extract stem).
- Phase 15 (S117–124 → v3.0.0): ✅ **SHIPPED v3.0.0** (tag at the phase-15 branch head — this commit, gate 2961/2961, 75 suites) — maturity milestone: onboarding overhaul (the goal-spine checklist dock + the v3 tour refresh), sample gallery (5 curated starters, welcome section + toolbar picker on the S41/S48 zero-friction flow), docs overhaul (GETTING-STARTED + README-INDEX + the CLI/MCP accuracy audit + AUDIT-S123 round 12 with the ledger-closure table), stability hardening (the S115 deferral ledger closed: the house-wide delete-focus-hand-back class over 14 sites, the five canvas inks disposed, the archive-delete handler end-to-end). Perf anchor refreshed (599/923) with the paint tail re-proved environmental via the v2.12.0-tagged same-host comparison; staged CDP smoke 8/8, zero dialogs/page errors. **The master arc (phases 6–15, sprints 45–124) is COMPLETE.**