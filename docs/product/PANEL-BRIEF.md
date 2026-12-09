# Phase 4 Kickoff — Expert Panel Brief (input for panelists)

## Product state (v2.1.0, 2026-12-09)
NovaCut Studio — local-first Electron + FFmpeg desktop video editor. No subscription, no cloud, no telemetry by default; scriptable CLI (31 commands) + stdio MCP server (20 tools) so AI agents can drive edits.

### Feature inventory (phases 1–3)
- **Editing core:** timeline NLE (tracks/clips/trim/split/ripple/transition), keyframe motion studio (X/Y/Scale/Rotation + Ken Burns presets), chroma key, color studio (eq/temperature/LUT + auto-color), proxy workflow, background export queue.
- **Creator toolkit:** Auto Cut (silence removal), scene detection + jump cuts + B-roll suggestions, Caption Pro (emphasis markup, punchy styles, SRT/VTT export, karaoke word-timing ASS), word-timing engine (whisper-JSON import + envelope estimation), SFX synth library, TTS voice kit (Windows SAPI), templates + brand kit, Shorts Factory (highlight scoring + materialize), **transcript editing** (virtualized word chips, selection-delete with ripple, en/zh filler cleanup), **repurposing 2.0** (one-action 9:16 shorts + batch export), **multicam** (waveform sync + live-cut plans), **cover studio** (5 templates, safe zones, A/B variants, platform context previews), **review & feedback** (comment pins, annotated frames, contact sheets), **media management** (tags/ratings/keywords, smart albums, disk report, project snapshots/restore, batch relink), **project health report**.
- **Platform:** i18n en + zh-CN (96.3% extraction), a11y (keyboard-only, AAA high-contrast), opt-in local crash reporting, updater scaffold, per-user installer config, perf budgets met (startup <1s, 1160-clip timeline p95 6.4ms).
- **Positioning:** "CapCut speed, Descript-grade cleanup, Opus-style repurposing — all on your machine, no subscription, scriptable."
- **Quality:** 908 tests, export-smoke 10/10, perf-probe pass, live CDP smokes at every release.

### Documented backlog (post-2.1)
i18n residuals (43 strings), Overdub-style TTS word replacement in transcript, S16-C recipe recorder GUI, health deep-links, AMF/libaom dialog exposure done, voice isolation out of scope (no ML models — STANCE.md policy).

### Research signals (phases 2–3, cited in ROADMAP files)
- N14/N15: text-based editing + filler removal = category-defining (Descript 8.4/10, $16-24/mo plans lock AI features behind subscription).
- N16: thumbnail A/B testing is a paid-extension workflow (TubeBuddy).
- N17: repurposing competes on speed + reframing + caption quality (Opus/Klap/Vizard).
- N18: agentic AI table stakes (CapCut EditPilot, MCP plugins); N21: bulk project automation exists.
- N19: voice isolation is the AI-audio bar but cloud/AI-dependent (our stance: local-first, no models).
- N20: 1h+ file performance is the top power-user complaint.

## Panel ask
Each panelist produces their section (separate file) covering:
1. **Grounding:** 1–2 live web searches on current (late-2026) creator/media realities to anchor claims — cite what you find.
2. **Workflow/strategic critique** of the v2.1.0 inventory above: what would actually move their needle, what's missing, what's table stakes we've correctly covered, what's noise.
3. **Top pain points ranked** (frequency × severity for their segment).
4. **Phase-4 feature proposals** with rough effort/impact and which persona they serve.
5. **Open questions** the product owner (lead) should resolve before committing phase 4.