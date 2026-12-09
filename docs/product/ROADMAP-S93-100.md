# NovaCut Studio — Phase 12 Roadmap (Sprints 93–100 → v2.10.0)

**Theme: Extensibility.** Phase 12 opens NovaCut to the ecosystem: its buyers automate (MCP-connected AI agents, spreadsheet-driven batch, shared preset libraries across editors). NovaCut ALREADY ships: `tools/mcp-server.mjs` (stdio JSON-RPC MCP server, 17 tools — help/new/status/validate/import/add/preset/marker/brand/mix/silence/autocut/scenes/montage/shorts/export/recipe — hermetic-tested with an inline JSON-RPC client), `renderer/js/macro.js` (macro recorder + op registry), the P7 batch surface (batch.js/batchRender.js/chain.js/projectTemplate.js — batch-from-data, chains, templates), NINE library engines each with all-or-nothing serialization (looks, grade-recipes, text-templates, text-presets, chains, luts, templates, presets, recipes), and the headless CLI (`cli/cli.mjs`, JSON `{ok,command,data}` contract). Phase 12 deepens the MCP server, adds a local scripting/macro API for batch, and ships preset import/export. Discipline carries: **engines pure-ESM + hermetic, tool-side changes keep the existing 17-tool contract byte-stable (additive tools only), GUIs sequential on app.js, library round-trips all-or-nothing, legacy byte-stability everywhere**. Lane: features/UI/flow only; business/GTM parked.

## 1. Research round 12 (2026-12-10) — signals

| # | Signal | Evidence | Phase-12 response |
|---|---|---|---|
| N53 | **MCP is the integration standard — discoverable capabilities, safe invocation** — the 2025-06-18 spec + best-practice guide define consistent tool discovery/schemas/error handling instead of bespoke per-app integrations | [MCP Specification 2025-06-18](https://modelcontextprotocol.io/specification/2025-06-18), [MCP Best Practice](https://mcp-best-practice.github.io/mcp-best-practice/best-practice/) | S93: tool deepening with spec-conformant schemas/annotations + an additive-only contract (the 17 legacy tools byte-stable) |
| N54 | **Editor MCP wrappers are a real category** — Resolve MCP servers expose render/timeline/LUT/metadata actions callable by AI agents | [MCP Automation for DaVinci Resolve, Premiere Pro & Ableton (2026)](https://viasocket.com/blog/davinci-resolve-premiere-pro-ableton-mcp) | S93: the missing action classes — preset apply, macro play, queue/batch ops, report reads (health/scale/memory/startup) |
| N55 | **Scripting depth is the editor-power signal** — Resolve has the most capable scripting API; AE automation stacks (scripting/Templater/nexrender) are compared honestly by power users | [After Effects automation: every method compared (2026)](https://www.nubu.app/blog/after-effects-automation-guide), [viasocket scripting comparison](https://viasocket.com/blog/davinci-resolve-premiere-pro-ableton-mcp) | S95/S96: a local declarative scripting API over the macro op registry + batch data loops — the app's own "scripting layer" |
| N56 | **Template+data batch is how creators scale** — hundreds of short-form videos from a reusable template + CSV/spreadsheet | [Creatomate: How to batch video editing](https://creatomate.com/how-to/batch-video-editing) | S95: scripted macros compose with batch-from-data (rows × template steps) — the P7 surface gets a scriptable spine |
| N57 | **Preset/LUT interchange across editors is table-stakes** — .cube export/import guides, Lumetri grade export, multi-editor LUT sharing | [Guide: Import & Use LUTs in Premiere, FCPX, Resolve & more](https://www.cinema-luts.com/lut-import/), [Export LUTs from Premiere Lumetri](https://www.youtube.com/watch?v=5rUliQ50lV8) | S97/S98: unified preset interchange bundles + cross-editor .cube export, per-engine import validation |

**Internal signals (this repo):** the MCP server's 17 tools are the FFmpeg-free pure subset (hermetic test pins EXPECTED_TOOLS — additive extension must keep that list a SUPERSET with the legacy entries intact); macro.js records ops into a registry-driven session; the nine library engines each own serialize/deserialize (all-or-nothing, BOM-tolerant reads — the S78-B/S82-B precedents); the CLI's JSON contract is the headless automation surface the MCP server wraps.

## 2. Sprint specs (engine-first split; GUIs sequential on app.js)

### Sprint 93 — MCP Server Deepening
- **Engine (S93-A):** extend `tools/mcp-server.mjs` (Node-side, NOT a renderer engine): NEW tool classes per N54 — **preset apply** (library-aware: looks/grade-recipes/text-templates/text-presets/chains via the existing CLI mutateProject path), **macro** (record start/stop/play/list — rides macro.js semantics through the CLI/store boundary as the existing tools do), **queue/batch ops** (enqueue/status from the P7 surface), **report reads** (health/scale/memory/startup sessions — the phase-11 surfaces exposed headlessly), **project resources** (a read-only resource surface: current project summary + library listings, per the MCP spec's resources primitive if the server already supports it — read the server first). Spec-conformant tool schemas + annotations (N53: readOnlyHint/destructiveHint where the spec defines them), a consistent error taxonomy, and the ADDITIVE-ONLY contract: the legacy 17 tools keep their exact names/schemas/behaviors (tests/mcp.test.mjs's EXPECTED_TOOLS stays a pinned superset check). Hermetic: the new tools ride the same FFmpeg-free CLI commands the server already exercises (new/status/validate/help class) or the pure library paths — NO ffmpeg execution in the test surface.
- **GUI (S94-B):** an MCP control surface (Studio media cluster or a settings-style panel — decide by reading the app's settings conventions): server status + the tool catalog grouped by class, an invocation LOG (the server's recent calls — needs a logging seam in tools/mcp-server.mjs owned by S93-A's scope... cross-sprint: the GUI reads what the server exposes; if no log seam exists, the panel shows status+catalog only and the log is a documented deferral), safety notes (destructive-tool hints surfaced), help row, dev hooks.
- **Acceptance:** legacy 17-tool contract byte-stable (pinned); new tools hermetic-tested over stdio; catalog/annotations spec-conformant; GUI panel honest about what the server exposes.

### Sprint 94 — (GUI half of 93; see above — numbered as a sprint for the wave bookkeeping)
- Merged into S93's GUI half; the status board tracks S93 as engine+GUI.

### Sprint 95 — Local Scripting / Macro API
- **Engine (S95-A):** NEW `renderer/js/scriptapi.js` (pure): a declarative SCRIPT model over the macro op registry (macro.js OP_NAMES — READ-ONLY import or mirror, decide by reading) + batch data loops (N56): a script = { name, version, steps: [op descriptors with typed params], dataLoop?: { source: rows, perRow: steps } }; validation/normalization (junk-tolerant, warnings channel, typed param checks per op), script library serialization (all-or-nothing, the library precedent), composition helpers (loop-unrolling a dataLoop into flat steps for the recorder/runner, bounded by a documented cap), and a SAFE-subset policy (scripts describe ops; they never carry raw code — the security stance documented in the header). Pure, deterministic.
- **GUI (S96-B):** a scripting surface: run a saved script (rides the macro runner/store path), author from recording + scripted step edits (the existing macro editor/recorder UI composes — read it), save scripts to a library (`<userData>/scripts.json` precedent), batch-from-data integration (a script's dataLoop feeds the P7 batch surface's rows — document the seam; execution stays in the existing batch machinery).
- **Acceptance:** script model hermetic + deterministic; legacy macro recorder untouched; script library all-or-nothing; dataLoop composition bounded; GUI runs scripts through existing paths only.

### Sprint 96 — (GUI half of 95; see above — merged into the S95 wave bookkeeping)

### Sprint 97 — Preset Import / Export
- **Engine (S97-A):** NEW `renderer/js/presetio.js` (pure): a unified INTERCHANGE model — (1) a bundle format (versioned JSON, all-or-nothing serialize/deserialize, BOM-tolerant) covering the library engines' entries (looks/grade-recipes/text-templates/text-presets/chains/templates/presets/recipes — each entry validated through ITS OWN engine's normalizer on import, the S78-B/S82-B stance), (2) cross-editor **.cube export** (the luts engine's validateCubeLut shape — export a library look as a .cube text document; .cube is the interchange N57 names), (3) import validation reports (per-entry accept/reject+reason, never half-loaded), (4) a share-manifest shape (bundle metadata: creator/version/engine coverage — honest, no telemetry). Composes with the nine engines READ-ONLY. Pure.
- **GUI (S98-B):** export/import UI per library (a 💾 Export / 📥 Import action on each library surface that exists — read which of the nine have GUIs today; cover those + the bundle manager: export a multi-library bundle to a file, import a bundle with a preview of what will land (accept/reject counts), file dialogs through the house IPC conventions).
- **Acceptance:** bundle round-trips all-or-nothing; per-entry validation rides each engine's normalizer; .cube export byte-stable vs the luts engine's parser; GUI never half-imports.

### Sprint 98 — (GUI half of 97; see above — merged into the S97 wave bookkeeping)

### Sprint 99 — Phase-12 Polish + Audit (round 9)
- i18n completeness + a11y round 9 for ALL phase-12 surfaces (MCP panel, scripting surface, import/export actions, bundle manager): keyboard/SR/contrast/reduced-motion audit, zh-CN naturalness, coverageReport ≥ 100%. Friction re-measure (audit-table method — deliver `docs/product/AUDIT-S99.md`).
- **Acceptance:** coverage held; new surfaces pass the a11y audit; audit-table delivered.

### Sprint 100 — v2.10.0 Release Gate
- Full QA sweep (all suites + export-smoke + perf-probe + staged live CDP smoke over phase-12 surfaces), CHANGELOG v2.10.0, version bump, tag.

## 3. Dependencies & ordering
- **Wave 1 (parallel, disjoint):** S93-A (tools/mcp-server.mjs + tests/mcp.test.mjs) ∥ S95-A (scriptapi.js + tests) ∥ S97-A (presetio.js + tests).
- **Wave 2 GUIs (sequential on app.js):** S93-B (MCP panel) → S95-B (scripting surface) → S97-B (import/export UI).
- S99 polish after the GUI wave; S100 gate.
- Cross-sprint note: the MCP invocation log needs a server-side seam — S93-A owns tools/mcp-server.mjs; if the log seam lands there, S93-B reads it; if not, the log is a documented deferral (the panel ships status+catalog only).

## 4. Status board

| Sprint | Theme | Status |
|---|---|---|
| 93 | MCP server deepening (+ control panel) | 🟡 engine ✅ (task-155: S93-A landed 0bfbb84 — metadata plane: title+annotations on all 20 catalog tools, two-plane error taxonomy, byte-stable catalogue pin, legacy contract untouched; five tool classes DEFERRED with CLI evidence — no CLI library/macro/queue commands exist) + action plane ✅ (task-158: S93-C landed 423c64c — CLI library list/apply (9-engine support matrix, templates refused with reasons, --library-dir flag/env or loud exit-2) + bundle export/import riding presetio (report default, all-or-nothing --apply, re-import dedupe) + 4 MCP tools (24 catalogue, legacy 20 schema bytes pinned identical); macro/queue/reports deferrals kept accurate; 199/199) + GUI ✅ (task-159: S93-B landed 1f72308 — 🔌 MCP automation card: 24-row static catalogue mirror with a mirror-vs-server contract pin, honest no-live-seam documentation stance, annotation chips + deferral blocks; 386/386) |
| 95 | Local scripting / macro API (+ scripting surface) | 🟡 engine ✅ (task-156: scriptapi.js — mirrored op registry + typing table with drift pins, { \$row } data binding, bounded P7-parity unrolling, all-or-nothing library, safe-subset policy; 44 tests; commit 73e049d) + GUI ✅ (task-160: S95-B landed fab8ffb — 📜 Scripting card: run via the existing macro machinery, record→author step editor on SCRIPT_OP_SPECS, scripts.json library, dataLoop unroll preview + batch seam note, copy-on-write fix for frozen engine outputs caught in smoke; 100 i18n keys; 441/441) |
| 97 | Preset import / export (+ import/export UI) | 🟡 engine ✅ (task-157: presetio.js — 9-library interchange bundle (order-independent bytes, honest manifest both ends), per-entry engine-normalizer validation, .cube export byte-identical to the LUT pack generator, symmetric no-local-paths rule; 51 tests; commit 8a0e3d4); GUI queued (S97-B) |
| 99 | Phase-12 polish + audit (round 9) | ⚪ planned |
| 100 | v2.10.0 release gate | ⚪ planned |

(Sprints 94/96/98 are the GUI halves of 93/95/97 — tracked in their rows; the wave numbering keeps the 93–100 span.)

**Release plan:** v2.10.0 after S100. Phase-11 baseline: v2.9.0 tagged (ad9dba9), gate 2477/2477 tests (66 suites). Parked business items: PHASE4-KICKOFF.md §5 D1–D10. Master arc: PHASE6-15-PLAN.md.