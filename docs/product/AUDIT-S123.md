# AUDIT-S123 — Docs overhaul + audit round 12 (task-184)

Sprint 123 (phase 15 "Maturity", the docs sprint of the S117–S124 arc). Round-12 audit
of the phase-15 surfaces — 🎁 Sample gallery (S117-A engine `renderer/js/gallery.js`,
122d814; S119-B GUI, 0aca6c4), ✨ Onboarding model (S118-A engine `renderer/js/onboarding.js`,
6b27899; S120-B GUI + tour refresh, bc41013), the S121 stability-hardening wave
(4186442: the house-wide delete-focus-hand-back class + the pt-BR drift + the
#rv-playhead final call) and the S122 wave (a99a389: the five canvas inks + the
archive-delete handler) — through the round-12 lenses: keyboard reachability,
screen-reader labels, focus management, contrast of the S122 inks, prefers-reduced-motion,
error identification (3.3.1) + the docs-accuracy audit (docs/CLI.md + docs/AGENT-MCP.md +
README against `cli/cli.mjs` + `tools/mcp-server.mjs`) + **THE LEDGER-CLOSURE TABLE**:
every S115 deferral item closed or re-deferred WITH EVIDENCE.
House method: the S83/S91/S99/S115 audit-table pattern — **item → before →
fixed/already-ok/deferred (+why) → after**.

Method note: every claim below is machine-checkable. The 3 new S123 pins appended to
`tests/ui-wiring.test.mjs` (all two-arg `test(name, fn)`) carry the CLI-doc table
completeness (every `cli.mjs` COMMANDS entry has a docs/CLI.md row and every row is a
real command — 39/39, zero ghosts), the MCP-doc table completeness + the README tool
count (every one of the 24 `mcp-server.mjs` TOOLS entries has a docs/AGENT-MCP.md row;
the README states 24, never 17), and the archive-delete stance coherence (the delete
family rides the catalog tail; `help.row.archive` + `archive.intro` state the shipped
stance in all five locales; the README bullet says 🗑 Delete and the pre-delete stance
is gone; the phase-15 stack order stands). The i18n refresh: the S123 help-roster
coherence pass moved VALUES ONLY (2 keys × 5 catalogs = 10 values — `archive.intro` +
`help.row.archive`, no keys added or dropped, 3874 stands, every key order untouched),
so `tests/i18n.test.mjs` took its **EIGHTH documented re-baseline** (the en + zh-CN
content hashes per the BASELINE NOTE protocol; the key-order hashes are unchanged) and
every count literal in `tests/i18n.test.mjs` + `tests/localedata.test.mjs` stands
UNREFRESHED (the S121 value-only precedent). `renderer/js/app.js` ended UNTOUCHED this
round (the roster already registers the phase-15 surfaces — gallery at S119-B,
onboarding at S120-B; the archive stance closes at the VALUE level in i18n.js + the
README bullet). Engines (gallery.js, onboarding.js), main.js, preload.js, timeline.js,
store.js, cli/, tools/mcp-server.mjs: READ-ONLY all sprint — the audit found ZERO
doc-claim-wrong-about-behavior cases, so no code fix was needed (the drift was entirely
doc-level; the reporting rule held).

---

## Dimension 1 — Keyboard operability

| Surface | Item | Before | Disposition | After |
|---|---|---|---|---|
| gallery | welcome recipe cards | native `<button type="button">`s (`buildGalleryCardButton` — the label + aspect chip + blurb ride as the button's text content, `title` carries the card tooltip); Tab-reachable by construction, Enter/Space native | PASS (already-ok) | unchanged |
| gallery | the toolbar 🎁 picker popover | runtime-built on the S49 recentSwitcher precedent: `role="dialog"` + `aria-label`, viewport-clamped placement, outside-click + the wireKeys Esc sweep close it, **focus lands on the close button** so Tab starts INSIDE the popover | PASS (already-ok — the keyboard flow is the shipped design) | unchanged |
| gallery | the dirty-project consent | the S41/S48 in-app consent modal (the `.modal` root — the S19-B focus manager adopts it: focus in / Tab trap / Esc close / restore); a cancel leaves the project untouched; ZERO native dialogs in the section (the S119-B census pin re-asserts: no confirm()/prompt() call sites) | PASS | unchanged |
| onboarding | the checklist strip | the strip is NOT a `.modal` root (the documented placement decision): no focus trap, the wireKeys Esc sweep leaves it alone, **focus is never moved** (the re-render cadence is every project change — a focus-stealing strip would trap the user mid-edit); the ✕ dismiss is a plain native button (the `.mini` family) | PASS (already-ok — the documented stance) | unchanged |
| onboarding | the step chips | the chips are spans carrying the done state as an `aria-label` (done/todo) + a `✓`/`○` mark (`aria-hidden`) + the word — the state is never colour-only and never paint-only; the chips are read-outs, not controls (the surfaces they name are the toolbar buttons, which keep their own keyboard flow) | PASS (already-ok) | unchanged |
| archive | the 🗑 row delete button | native `<button>` (the restore button's twin geometry — `restore.type = 'button'` precedent) + the S121 `data-fb` focus key (`arc-del\|name`, pinned at S122) | PASS | unchanged |
| archive | the delete confirm dialog | the runtime-built house modal (the S47/S87-B skeleton — `role="dialog"` + `aria-modal` + the `.modal-box` chrome); **cancel takes the safe-default focus** (`data-autofocus`), Esc closes THIS dialog only (the sweep never sees it), the ok button rides the destructive-confirm shape; the S19-B adoption rides the boot-time builder (the pinned adjacency) | PASS | unchanged |
| all | native dialogs | the phase-15 span carries ZERO confirm()/prompt()/alert() sites (the S119-B/S120-B/S121/S122 census pins re-assert — every destructive path rides an in-app modal) | PASS | unchanged |

## Dimension 2 — Screen-reader semantics

| Surface | Item | Before | Disposition | After |
|---|---|---|---|---|
| gallery | the cards + picker | the card button's accessible name IS the label text (the blurb rides as readable text inside the button); the picker carries `role="dialog"` + `aria-label` + the close button's `aria-label` (`gallery.picker.close.aria`, ×5) | PASS (already-ok) | unchanged |
| gallery | load progress | the status line + the honest failure toast (`gallery.failed` / `gallery.unknown`) — never a silent build (the S41 sample-flow stance mirrored) | PASS | unchanged |
| onboarding | the strip | **no live region rides the strip** (the documented decision: the re-render cadence is every project change — announcements would churn); the step aria-labels carry the done state instead (`onboarding.step.done.aria` / `.todo.aria`, ×5), the progress pill + the what's-next row ride as text, the visit-note clicks ride the target buttons' own listeners | PASS (already-ok — the documented stance, pinned) | unchanged |
| onboarding | dismissal | the ✕ carries `onboarding.dismiss.aria` (×5); the never-show-again flag rides ui-prefs (absent stays absent — the engine never reads or writes prefs) | PASS | unchanged |
| archive | the delete path | the row button title (`archive.delete.title`, ×5); the confirm head/body/ok/cancel keys (×5); the done/failed toasts name the surface + carry `{message}`/`{name}` (the throw-channel shape, pinned at S122); the list re-fetch leaves the removed bundle (the re-render announces through the polite status lines) | PASS | unchanged |
| all | error identification (3.3.1) | the gallery failure toast names the engine's reason; the onboarding strip degrades to hidden on a junk prefs read (the checklist never blocks boot); the archive delete failure rides `archive.delete.failed` with the main-side message; the CLI/MCP doc audit found every command/tool failure shape documented (exit 2/3 contracts stand in docs/CLI.md) | PASS | unchanged |

## Dimension 3 — Focus management (the S121/S122 wave — the round's centre of gravity)

| Item | Before (the S115 ledger) | Disposition | After |
|---|---|---|---|
| the house-wide delete-focus-hand-back class | DEFERRED at S115 (the S99 class: review-row ✕, macro delete/rename, every library surface — one fix per site was inconsistent, a house-wide fix was out of S115's scope) | **CLOSED (S121, 4186442)** | ONE shared pattern — `fbPeers`/`fbAnchor`/`fbCapture`/`fbHandback`/`focusHandback` (each defined exactly once, pinned) — capture the focused control's `data-fb` identity BEFORE the removal write, re-find + refocus with `preventScroll` AFTER the synchronous re-render (the S112-B status hand-back generalized; a refused write never moves focus). The 14-site census: rv-del / macro-del / macro-ren / tpl-del / chain-del / chain-ren / script-del / script-ren / sa-del / tp-del / tt-del / lut-del / gg-del / lk-del — each control stamped at its row builder (pinned); the sync family rides `focusHandback`, the async-persist family (tp / gg) brackets the settle with `fbCapture`/`fbHandback` |
| the archive delete (S122) | the S114 deferral (no handler existed — no focus story either) | **CLOSED (S122, a99a389)** | the row 🗑 rides the same class: `arc-del` focus key + the async bracket (`fbCapture('ab-list')` before the IPC write → `refreshArchiveList()` → `fbHandback`) — the delete lands focus sanely like every other library surface |
| the #rv-playhead live-region call | DEFERRED at S115 (announcement-noise risk on every list re-render) | **CLOSED (S121) — the documented-stance disposition** | the FINAL call: the label tag stays SILENT in index.html (no aria-live — the high-frequency-repaint surfaces stay silent, the S83 karaoke precedent); the SR path stays covered by the role=status progress pill + the toast announcer (the walk restart toast) — the stance comments ride BOTH label-write sites; pinned with the three evidence lines |
| the onboarding strip | new surface (S120-B) | PASS (already-ok) | focus is NEVER moved by the strip (the documented decision — Dimension 1); the highlight is a token-only outline class cleared on every re-render; the dismiss write is a plain flag |
| the gallery flows | new surfaces (S119-B) | PASS (already-ok) | the picker lands focus on its close button; the consent modal rides the S19-B stack; the loader moves no focus (the status line + toast carry the feedback) |

## Dimension 4 — Contrast (the S122 ink sprint — recomputed for this record)

The round-12 measurement re-ran the S122 pin's own math (the S103 accessibility engine's
WCAG 2.x relative-luminance formula, source-over canvas compositing, UNROUNDED) over the
shipped `timeline.js` constants — the numbers below are the S123 re-measure (the S122 pin
re-asserts them in-suite with the ±3° hue-lock + the alpha-preservation checks):

| Surface | Ink (shipped) | S115 measured | S123 re-measure | Disposition |
|---|---|---|---|---|
| marker label chip | #386EA5 on the rgba(111,179,242,.16)-over-white ground | 3.94 FAIL | **4.73** | PASS (≥4.5 text tier; hue-locked lightness-only from #3E7BB8, 210.0°) |
| clip badge ink | rgba(19,15,21,.72) — every clip ground (raw + wash) | 3.65 FAIL | **5.03** | PASS (≥4.5; the alpha stays .72 EXACTLY — the S115 visual-weight concern answered: the weight rides, only the lightness moves) |
| kfDim | rgba(19,15,21,.5) — lane family + clip tops | 2.59 (1.4.11) | **3.23** | PASS (≥3.0 non-text; alpha .5 exact; ONE derived base with clipSub) |
| sceneTick | rgba(31,15,56,.6) — white ruler band + clip stops | 2.21 (1.4.11) | **3.48** | PASS (≥3.0; alpha .6 exact; the S45 beat-tick precedent — same violet family darkened) |
| marker flag | #6FB3F2 on white | 2.23 (1.4.11) | 2.23 (unchanged) | **DOCUMENTED BRAND DECISION** — the S8 brand sky token stays (the roadmap §2 Sprint 122 sanctions the design call); the measured decision rides the code comment at the paint site; the state rides redundantly (selection/border) + the LOD gates |
| rulerText (the S115 fix) | #74667C on white | 5.34 (fixed at S115) | **5.34** | PASS (stands — the canvas twin of --nc-text-muted) |

Token discipline: the five S122 disposition comments ride the paint sites (pinned at 5);
the old residual values (#3E7BB8 / rgba(74,59,82,.72) / rgba(74,59,82,.5) /
rgba(142,102,214,.6)) are GONE from the code (comments stripped — pinned); the S45 beat
ink (#3107a3) + the suggestion-diamond inks are untouched (the S45 ratio pins stand);
the `.gal-*` + `.ob-*` CSS blocks ride ZERO ad-hoc hex (the token-only pins) — the
onboarding chips ride the S115-audited ink pairs (ok-on-mint-100 / muted-on-white /
soft-on-blush-100) with no new ink.

## Dimension 5 — Reduced motion

| Surface | Item | Before | Disposition | After |
|---|---|---|---|---|
| gallery | the .gal-* CSS block | zero transition/animation/@keyframes in the stripped block (the S119-B pin machine-enforces it); the picker popover appears in place (the recentSwitcher precedent — no enter animation) | PASS | unchanged |
| onboarding | the .ob-* CSS block | zero transition/animation/@keyframes (the S120-B pin); the tip rotation is PROGRESSIVE (each welcome open advances deterministically — NO timer carousel: a carousel would be new motion + a11y churn); the .ob-target highlight is a static outline | PASS | unchanged |
| archive | the delete path | rides the status line + toasts (text), never a progress animation; the confirm dialog is static chrome | PASS | unchanged |
| universal | the S8 collapse | the `@media (prefers-reduced-motion: reduce)` collapse covers the inherited modal chrome (the S115 record stands) | PASS | unchanged |

## Dimension 6 — i18n naturalness + coverage (the round-12 pass)

- `coverageReport()`: **3874 keys, 3874 translated, 100%, 0 missing — for EVERY one of
  the five catalogs** (en, zh-CN, es, pt-BR, hi) — re-run before AND after the S123
  value pass (the scratch import; the in-suite pins re-assert it: i18n 31/31,
  localedata 46/46, the S114-B/S119-B/S120-B/S122-B family pins green).
- The S123 pass moved **VALUES ONLY**: `archive.intro` + `help.row.archive` ×5 (the
  S122 delete stance rides the roster + the dialog intro — the pre-delete era strings
  were the S122 handoff). No keys added or dropped (3874 stands; the key-order hashes
  are unchanged — `fde3fba8…`), the placeholder sets ride en exactly (neither key
  carries params; re-verified), and the en/zh content hashes took the EIGHTH documented
  re-baseline (the BASELINE NOTE protocol in tests/i18n.test.mjs). The es/pt-BR/hi
  additions ride the family's OWN S122 vocabulary per locale (es `Eliminar` — the tú
  register; pt-BR `Excluir` — the você form; hi `हटाएँ` — the everyday imperative), the
  glossary discipline intact; the zh values ride the house （）/—— stance with zero
  straight/curly quotes and zero sprint tokens (the S114-B scan pattern re-asserts).
- Every literal `t('...')` key on the phase-15 surfaces resolves in all five catalogs
  (the S119-B 67-key + S120-B 41-key + S122-B 10-key family pins + the S102 shape
  validation re-assert: 0 missing, 0 extra, identical key order, ×5).

## Dimension 7 — Docs + consistency sweeps (the round-12 accuracy audit)

The spec's audit scope: docs/CLI.md + docs/AGENT-MCP.md against the REAL
`cli/cli.mjs` + `tools/mcp-server.mjs`, the README v3 pass (feature stack vs shipped
reality), the help-roster coherence, and the docs index. Method: the command/tool
enumerations came from the LIVE sources (`node cli/cli.mjs help` → the 39-command
registry; the TOOLS catalogue slice → 24 tools; `recipe --list` → the 4 built-in packs),
never from the docs themselves. Every drift below was fixed AT DOC LEVEL; **no doc
claim was found wrong about behavior** (the reporting rule held — zero code fixes).

### docs/CLI.md findings (all FIXED)

| # | Finding | Evidence | Fix |
|---|---|---|---|
| 1 | the command table stood at 29 rows — TEN shipped commands had no row: transcript-import, transcript-clean, transcript-search, feedback-import, tts, covers, chapters, audio-for-asr, library, bundle | the COMMANDS registry (cli.mjs L240-247) = 39 entries; the live `help` run confirms the same 39 | 10 rows added (the flag shapes + data shapes quoted from the CLI's own `cmdHelp` notes — e.g. transcript-clean's `{words, cutCount, removedSec, fillers, warnings}`, the library apply matrix incl. the templates refusal, the bundle report/apply stances); the new S123 pin locks 39/39 rows + zero ghosts |
| 2 | the `props` row lacked the chroma-key flags (S4) | the cmdHelp notes (the `--chroma-*` family) + the props example | row updated (the six flags + the merge stance) |
| 3 | the `export` row lacked the encoder family (S15-D/S26-A) | the cmdHelp notes (`--encoder`/`--encoder-preset`/`--benchmark` + the fallback contract) | row updated (the encoder catalog + the benchmark data shape + the never-fails stance) |
| 4 | the `silence` row lacked `--presets` (S29-A) | the cmdHelp notes ("The `silence` command honours --presets too") | row updated (the preset trio + the flag>preset>default order) |
| 5 | the `autocut` row lacked `--presets` + `--list` (S29-A) | the cmdHelp notes (the review-list shape + protectedPauses) | row updated |
| 6 | the `shorts` row lacked `--materialize`/`--export-queue`/`--fit` (S24-A) | the cmdHelp notes + the live help example (`shorts … --materialize --export-queue`) | row updated (the materialize/exportQueue stances + the data shape) |
| 7 | the `recipe` row listed THREE built-in packs — four ship | the LIVE `recipe --list`: caption-punchy-pack, clean-audio-pack, shorts-repurpose-pack, vertical-reframe-pack | row updated (the 4th pack + the any-project stance) |

Claims verified CORRECT (no drift): the 16-transition count (util.js TRANSITION_LIST =
16, re-counted this round); the output contract + exit codes (0/2/3) + the lock/atomicity
section (cli.mjs: LOCK_TIMEOUT_MS 30 s / LOCK_STALE_MS 60 s — the doc's "60 s stale" +
"waits up to 30 s" stand); the `--no-save` boolean-flag semantics; the fonts/NOVACUT_FONTS
note; the voice-recording GUI-only stance.

### docs/AGENT-MCP.md findings (all FIXED)

| # | Finding | Evidence | Fix |
|---|---|---|---|
| 1 | the tool table stood at 20 rows — FOUR shipped tools had no row: library-list, library-apply, bundle-export, bundle-import (S93-C) | the TOOLS catalogue = 24 entries (the source's own comment: "the legacy 20 entries above stay byte-stable; these four ride the new CLI library/bundle commands"); the live slice confirms 24 names | 4 rows added (the schema-verified parameters: the nine-engine enum, the targets/dryRun/noSave flags, the read-only annotations); the fixedFlags note added (library-list/apply ride `library`, bundle-export/import ride `bundle`); the new S123 pin locks 24/24 rows |
| 2 | the worked example said "...20 tools..." | the tools/list count is 24 | corrected to 24 |
| 3 | the serverInfo example carried `"version":"1.2.0"` | mcp-server.mjs reads PKG_VERSION from package.json (2.12.0) | corrected to 2.12.0 |
| 4 | the Tests section said recipes.test.mjs was "not yet in package.json test" | package.json's test script lists tests/recipes.test.mjs | corrected ("registered in package.json test") |
| 5 | the mediaorg "Known gap" paragraph pre-dated the library surface | S93-C shipped the library/bundle commands + tools | the paragraph keeps its (still-true) mediaorg stance + gains the cross-reference (the nine library engines' headless gap is closed; the mediaorg gap stands) |

Claims verified CORRECT (no drift): the protocol versions (2025-06-18 + 2024-11-05,
DEFAULT 2025-06-18), the wire format (line-delimited JSON-RPC, the -32601/-32700/-32602
error stances), the timeouts (120 s / 30 min + the env overrides), SERVER_NAME
('novacut-studio'), and the spot-checked tool schemas (transcript-clean / scenes /
covers / shorts / export — every documented parameter exists in the shipped
inputSchema with the documented ranges).

### README v3 pass findings (all FIXED; the order pins respected)

| # | Finding | Fix |
|---|---|---|
| 1 | the archive bullet still carried the PRE-DELETE stance ("delete is deferred — no main-side handler exists yet, documented") — the S122 handoff item | the bullet now states the shipped delete (🗑 behind the in-app confirm; the confinement + atomic-remove contract); the bullet HEAD is byte-stable (the S114-B order pin re-asserts) |
| 2 | the agent-channel line said "17 typed tools" (a pre-S93-C count) | corrected to 24 (the pin locks the real count against the server catalogue) |
| 3 | Getting Started step 1 described only the single sample button | the gallery starters ride as the fast path (five starters, generated content only) + the legacy sample keeps its slot + the GETTING-STARTED.md pointer |
| 4 | the first-launch note described the PRE-v3 tour (no archive step) + knew nothing of the checklist strip | refreshed: the tour's v3 surface set (the archive step visible; delivery specs + review walkthrough folded into the export/review copy — the shipped TOUR_STEPS order, app.js L3749-3810) + the dismissible checklist strip + the gallery |
| 5 | no docs-index pointer | the CLI section now links docs/README-INDEX.md (the map) |

The README feature stack vs shipped reality otherwise PASSES: every phase-15 bullet
(S120-B checklist / S119-B gallery / S114-B archive / S112-B review / S113-B delivery)
exists and describes what shipped (re-read against the section headers + pins this
round); the order pins stand (checklist > gallery > archive bullets, the S119-B/S120-B/
S114-B pins re-assert green — the new S123 pin re-checks the chain); the historical
sprint-audit paragraphs (S51/S67 friction records) are RECORDS and were deliberately
left byte-stable (their counts — e.g. 2583 keys at S67 — describe their own sprint).

### The docs index (the spec's choice, documented)

The spec offers `docs/README-INDEX.md` OR a README docs section. **The standalone
`docs/README-INDEX.md` variant ships** (new): the README keeps its own short pointers
(GETTING-STARTED at step 1, README-INDEX at the CLI section) instead of carrying the
full map — the README's feature stack is already 550 lines of dense copy, and the map
serves the docs/ tree better from inside docs/. The index covers: user guide (README +
GETTING-STARTED) / automation (CLI + AGENT-MCP) / launch (LAUNCH + STORE-LISTING) /
promises (STANCE + PERF) / product records (ROADMAP + the AUDIT trail).

### GETTING-STARTED.md (new — the machine-checkable claims)

The guide's claims were verified against the shipped surfaces before writing: the five
starters (the GALLERY_RECIPES ids — podcast-intro, reels-promo, tutorial-intro,
shorts-montage, product-showcase — + their aspects/contents), the tour order
(TOUR_STEPS, 11 steps), the checklist spine (the onboarding GOALS first-export steps:
import → trim-split → caption → export + the three side goals), the shortcuts
(Ctrl+I / Ctrl+K / Ctrl+Shift+X / Ctrl+E / F1 — the README table), the archive flow
(preview → create → list+🗑 delete → restore+report, S114-B + S122), the delivery-spec
flow (the eight platforms + the six-dimension badge strip, S113-B). No sprint tokens
ride the user-facing guide (the house rule — the refs live in this record); the tone
follows the existing docs (natural, precise, no marketing-speak).

## Dimension 8 — Friction re-measure (primary flow walks in code)

| Surface | Walk | Notes |
|---|---|---|
| gallery | pick a starter → consent → build → edit | frictionless; the consent guard fires FIRST on a dirty project (cancel leaves it untouched), the coalescing slot is SHARED with the legacy sample flow (one generated load at a time — a second call joins the first promise), the step execution rides the status line (never silent), a failure toasts the engine's reason; the legacy single-sample path stays byte-identical (the acceptance floor); the toolbar picker and the welcome cards ride ONE loader (two doors, one flow) |
| onboarding | open → work → dismiss | frictionless; every done state is the engine's PURE predicate over the live project + the session facts (the GUI never re-implements them; the strip converges with the state on every change); the what's-next hint + the token-only highlight point at the next surface; the ✕ dismiss is never-show-again (one ui-prefs write; absent stays absent); the export completion rides the queue's settle/done branch (the ONE completion point — the S53-B funnel) |
| tour | first launch → v3 steps | the archive step rides the manage step (the media-org adjacency); the delivery-spec + review-walkthrough copy folds into the export/review steps (the modal-internal surfaces cannot be spotlighted while their dialogs are closed); the S20 pins stay green (the tour key census only grows) |
| archive | create → list → delete → restore | the delete rides the in-app confirm (cancel = the safe-default focus; Esc closes only the confirm), the throw-channel IPC (confinement + the atomic rename-then-remove), the list re-fetch, the focus hand-back (the S121 async bracket), the failure toast carries the message; the restore report + relink hand-off ride the S114-B path untouched |
| CLI/MCP | the agent loop | the doc audit re-ran the loop the docs describe: `help` → 39 commands (the doc table now complete); the MCP catalogue → 24 tools (the doc table now complete); the recipe built-ins → 4 (the doc row corrected); every exit-code/lock/atomicity claim re-verified against the source |

## THE LEDGER-CLOSURE TABLE (the S115 deferral list — every item, with evidence)

The S115 audit deferred 8 items (its Summary's "Deferred: 8"). The hardening sprints
(S121/S122) + this docs round close or re-defer every one:

| # | S115 deferral item | Disposition | Evidence |
|---|---|---|---|
| 1 | the review-row delete focus hand-back (the S99 house-wide class: ✕ + macro delete/rename + EVERY library surface) | **CLOSED (S121, 4186442)** | ONE shared pattern (`focusHandback` + the fb* helpers, each defined once — pinned) over the 14-site `data-fb` census (rv-del / macro-del / macro-ren / tpl-del / chain-del / chain-ren / script-del / script-ren / sa-del / tp-del / tt-del / lut-del / gg-del / lk-del — pinned); representative sites re-verified (the review ✕, the macro delete/rename, the tp async bracket); the S122 archive delete rides the same class (arc-del) |
| 2 | the #rv-playhead live-region design call (announcement-noise risk on every re-render) | **CLOSED (S121) — the documented-stance disposition** | the FINAL call made + pinned: the label tag stays SILENT (no aria-live — the high-frequency-repaint stance), the SR path rides the role=status progress pill + the toast announcer (the walk-restart toast); the stance comments ride both label-write sites; the S121 pin carries the three evidence lines |
| 3 | the archive-report list semantics (the compact-report stance) | **RE-DEFERRED (intentional)** | no change shipped: S121/S122 touched neither the report modal nor its render path (the S122 delete adds a row action to the LIST, not the report); the S91/S97-B stance still holds (the report renders BEFORE the modal opens, the heads carry the counts, the rows are few — a list walk adds ceremony, not information). The deferral stands with the S115 reasons; a future round may revisit only with new evidence |
| 4 | the five residual canvas inks (marker label 3.94 / clip badges 3.65 / kfDim 2.59 / sceneTick 2.21 / marker flag 2.23) | **CLOSED (S122, a99a389)** — four cleared + one documented brand decision | the S123 re-measure (Dimension 4): chip 4.73 / badges 5.03 / kfDim 3.23 / sceneTick 3.48 — all past their class thresholds (≥4.5 text / ≥3.0 non-text) on their REAL grounds, hue-locked ±3° + alphas preserved (.72/.5/.6 exact); the marker flag keeps the S8 brand sky (#6FB3F2) as the DOCUMENTED measured decision the roadmap §2 Sprint 122 sanctions; the S122 pins recompute all five + lock the old values' absence + the S45 inks' integrity |
| 5 | the archive-delete handler (the S114 deferral) | **CLOSED (S122, a99a389)** — handler + GUI + stance strings | main.js 'archive:delete' (the absolute gate + the archives-home confinement + the direct-in rule + the lstat type check + the atomic rename-then-remove; pinned), preload `archiveDelete`, the GUI row 🗑 behind the runtime in-app confirm (the S47/S87-B skeleton; cancel = safe-default focus; zero native dialogs — pinned) + the S121 focus bracket; **this round closes the last staleness**: the README bullet + help.row.archive + archive.intro ×5 now state the shipped delete (the S122 handoff item; the S123 coherence pin locks the stance in all five locales) |
| 6 | the pt disk.selectorphans.title tu-form drift (the S18-era family, S115's out-of-scope note) | **CLOSED (S121, 4186442)** | the string now rides the você imperative ("Selecione…") — pinned; the sweep found the same class in the queue-restore family (Coloque/Remova — pinned); values only, en untouched, no keys moved (the S115 value-only precedent) |
| 7 | the help-roster phase-14 registration order (pinned; reordering = zero user-facing gain) | **RE-DEFERRED (intentional — the order stands)** | the roster order is the registration sequence (the S112-B/S114-B pins); S123 registered the phase-15 surfaces WITHOUT reordering (the gallery + onboarding rows ride their S119-B/S120-B slots — both already registered; the archive stance closes at the value level). The new S123 pin locks the phase-15 trio's presence ×5 + the README stack order |
| 8 | the es/pt "orientación"/"apuntar" coinages + the hi coinages (consistent, standard, documented at S115) | **RE-DEFERRED (intentional)** | no coinage moved this round: the S123 additions ride each locale's family vocabulary (es `Eliminar`, pt-BR `Excluir`, hi `हटाएँ` — the S122 family terms) + the glossary forms (es tú / pt-BR você / hi everyday Hindi + the danda); a cross-locale coinage rework would be churn (the S115 judgment stands) |

**The S122 handoff items (the lead's ticket list) map onto the table:** the
delete-deferral stance strings → #5 (closed THIS round); the focus class → #1 (closed
S121); the inks → #4 (closed S122, re-measured this round); the pt drift → #6 (closed
S121). The ledger is fully accounted for: **5 closed, 3 re-deferred with reasons** —
no item left unaddressed.

## Summary

- **Fixed/closed this round: 17** — 7 docs/CLI.md drift findings (the 10 missing command
  rows + the props/export/silence/autocut/shorts flag drift + the recipe built-in count);
  5 docs/AGENT-MCP.md drift findings (the 4 missing tool rows + the tool count + the
  serverInfo version + the recipes.test registration + the known-gap cross-reference);
  5 README v3 findings (the archive bullet stance, the 17→24 tool count, the gallery
  fast path, the tour/checklist note, the index pointer). Plus the two new user-facing
  docs (GETTING-STARTED.md — the first-30-minutes guide; README-INDEX.md — the map) and
  the help-roster coherence value pass (2 keys × 5 catalogs = 10 values — the archive
  delete stance, closing the S122 handoff).
- **Already-ok: the phase-15 a11y surfaces** — the gallery cards/picker/consent + the
  onboarding strip/tour/tips + the archive delete confirm all ship keyboard-reachable,
  SR-labelled, focus-safe, motion-free (Dimensions 1/2/3/5 — read against the shipped
  section headers + the S119-B/S120-B/S121/S122 pins; zero defects found).
- **Deferred: 3** (the ledger table rows 3/7/8 — all RE-DEFERRED with reasons, zero new
  deferrals opened this round).
- **Code-vs-doc claims needing a code fix: NONE** — every drift was doc-level (the
  reporting rule held). The one borderline case, the README "Most useful commands" list,
  is explicitly a curated subset (its claims all verify; the complete reference is
  docs/CLI.md, now complete at 39/39).
- **Coverage:** 3874/3874 = 100% for EVERY catalog (re-run pre/post the value pass).
  No keys added/deleted; the en/zh hash baseline took its EIGHTH documented re-baseline
  (the value-only pass); no count refresh needed (3874 stands in both test files).
- **Tests:** 447 pass / 0 fail `tests/ui-wiring.test.mjs` (baseline 444 = the S122-B
  state; + 3 new S123 pins, pure tail appends). 31/31 `tests/i18n.test.mjs` (the
  EIGHTH re-baseline stands). 46/46 `tests/localedata.test.mjs` (unrefreshed — the
  counts stand). `node tests/check-syntax.mjs`: all files parse. `node --check` green on
  app.js (untouched) + i18n.js (CRLF preserved exactly: 20784 CRLF / 0 bare LF).
- **Census re-run:** every hook-adjacency/span-budget pin re-runs green in-suite (the
  S123 edits touch NO app.js span — the round's only renderer edit is i18n.js VALUES);
  the S119-B/S120-B section census pins (zero setClipProp/pushHistory/confirm/prompt)
  re-assert; the S122 disposition-comment count (5) re-asserts.

## Reviewer double-checks

1. `node --test tests/ui-wiring.test.mjs` → 447 pass, 0 fail, zero "not ok" (the 3 S123
   pins are pure tail appends; every older pin re-runs green — the 444 baseline stands).
2. `node --test tests/i18n.test.mjs` → 31 pass / 0 fail (the EIGHTH re-baseline: the
   en + zh-CN content hashes updated per the BASELINE NOTE protocol; the key-order
   hashes unchanged — verified against a fresh module instance: `fde3fba8…` stands).
3. `node --test tests/localedata.test.mjs` → 46 pass / 0 fail (no refresh needed —
   value-only pass, 3874 stands).
4. `node tests/check-syntax.mjs` → all files parse.
5. `node --check renderer/js/i18n.js` → green; i18n.js line endings re-counted AFTER
   the edits: 20784 CRLF / 0 bare LF (the exact pre-edit shape).
6. `git status --short` + `git diff --numstat` → ONLY the scoped files: README.md
   (+5/−5 — the five v3 findings), docs/CLI.md (+16/−6 — the 10 rows + the 6 row
   updates), docs/AGENT-MCP.md (+20/−3 — the 4 rows + the fixes), renderer/js/i18n.js
   (+10/−10 — the 2 keys × 5 locales, values in place), tests/i18n.test.mjs (+11/−5 —
   the EIGHTH re-baseline), tests/ui-wiring.test.mjs (+86/−0 — pure appends). New:
   docs/GETTING-STARTED.md, docs/README-INDEX.md, docs/product/AUDIT-S123.md.
   app.js / index.html / style.css / the engines / cli/ / tools/ / main.js / preload.js
   ended UNTOUCHED (the audit found no code defect).
7. Coverage re-run → 100% ×5 (3874 keys; the scratch import + the in-suite pins).
8. The machine-checkable claims: the 39-command enumeration (the live `help` run +
   the registry slice), the 24-tool enumeration (the TOOLS slice), the 4 recipe
   built-ins (the live `recipe --list`), the 16 transitions (util.js TRANSITION_LIST),
   the five ink ratios (the S122 pin's math re-run over the shipped constants —
   Dimension 4), the 2.12.0 version (package.json). All cited above with their method.
9. Confirm no pre-existing pin was edited: the S123 ui-wiring additions are append-only
   at the tail (git diff shows +86/−0); the i18n.test.mjs change rides the DOCUMENTED
   re-baseline protocol (the EIGHTH — the BASELINE NOTE comment + the two content
   hashes + the assert messages; no other literal moved); the README bullet heads +
   the order pins are byte-stable (the S114-B/S119-B/S120-B pins re-assert green).