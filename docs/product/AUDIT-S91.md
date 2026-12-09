# AUDIT-S91 — phase-11 polish + a11y/i18n audit round 8 (task-154)

Sprint 91 (phase 11 "Performance & Scale", pre-v2.9.0 gate). Round-8 audit of
the six phase-11 GUI surfaces — 📈 health-dialog SCALE section (S85-B,
49a2ab8), ⚡ Preview cache card (S86-B, 447944f), 🧠 MEMORY section (S87-B,
21fbe56), 🚀 STARTUP section (S88-B, b701288), 💧 Proxy policy card (S89-B,
49d0594), 🧭 mini-map + lane virtualization (S90-B, ca9a10e) — using the
S35/S45 audit-table method: **item → before → fixed/deferred (+why) → after**.

Method note: the S83 house pattern. Every claim below is machine-checkable:
the 4 new S91 pins appended to `tests/ui-wiring.test.mjs` (all two-arg
`test(name, fn)`) carry the focus-hand-back pins, the aria/list/img semantics
bundle, the zh terminology unification + coverage re-assert and the census +
hook-adjacency re-run. No pre-existing pin was edited (the S75 lesson).
`renderer/js/timeline.js` stayed READ-ONLY all sprint — its a11y gaps are
documented deferrals below.

---

## Dimension 1 — Keyboard operability

| Surface | Item | Before | Disposition | After |
|---|---|---|---|---|
| scale | controls | zero interactive controls — the section is read-only rows (verdict chip, counts/tier, budget, boundary predictions) | PASS (nothing to operate) | unchanged |
| pvc | toggle / budget / clear | native `<input type="checkbox">`, `<input type="number">`, `<button>` — all Tab-reachable in DOM order, Enter/Space native | PASS (document) | unchanged |
| pvc | budget junk path | non-finite/≤0 input snaps back to the last good value + `pvc.budget.bad` status line (never a junk write) | PASS | unchanged |
| ppx | auto / target / generate | native checkbox + `<select>` (engine ladder rungs, locale-neutral) + native button; labeled via the house `label.chk`/`label.fld` wrappers; Tab order = DOM order | PASS (document) | unchanged |
| ppx | target snap-back | a non-ladder value snaps back without a prefs write (no junk persistence) | PASS | unchanged |
| mem | trim button → confirm | the trim opens `mem-trim-confirm-modal` (runtime-built house modal, S47 skeleton): built BEFORE `wireModalFocus()` in boot (S19-B adoption pin stands), cancel takes `data-autofocus` (safe default), root Escape handler stopPropagations (the health dialog behind stays open) + the wireKeys sweep is belt-and-braces | PASS (document) | unchanged |
| mem | **focus after CONFIRM trim** | **GAP:** `memTrimConfirmApply` → `memRefreshSection` REPLACED the section block — the trim button the S19-B stack recorded as `restoreTo` was detached, so the close-sweep fell through to the health dialog's first control, not the action's own trigger | **FIXED** | one-frame rAF hand-back to the NEW `#mem-trim-btn` (the observer restore runs before rAF; the S83 tt/tp row-apply hand-back stance) |
| mem | **focus across store-change refresh** | **GAP (same shape):** a store `'change'` landing while focus sat on the trim button (autosave etc.) destroyed the button under focus | **FIXED** | `renderMemSection` remembers `hadTrimFocus` and hands focus to the new button after `replaceChild` |
| mem | pvc/ppx re-renders | the rebuilt containers (stats/plan rows) carry NO focusable elements — the static controls sit outside them, so focus survives every repaint | PASS (document) | unchanged |
| stu | controls | read-only section (verdict, 22-row phase table, baseline/regression, decision list) — no focusable elements | PASS | unchanged |
| lane | `[` / `]` nav | fixed keys in the wireKeys fallback switch, OUTSIDE the remappable roster (the map can never own them); `isTyping` guard above; each hop selects + scrolls via the engine targets; documented in the help row + README bullet | PASS (document) | unchanged |
| lane | mini-map gestures | pointer-driven by design (drag=direct scroll, click=seek, pointercancel path) | **DEFERRED** (see the timeline.js deferrals section) — the SR/keyboard route to the same information is `[` / `]` + the scroll host | unchanged |
| all | keyboard traps | the only new modal is the trim confirm; it rides the S19-B Tab trap + Escape + focus stack; no surface adds an ad-hoc trap | PASS | unchanged |

Pins: `S91: the trim action hands focus back across the section refresh…`.

## Dimension 2 — Screen-reader semantics

| Surface | Item | Before | Disposition | After |
|---|---|---|---|---|
| scale | rows | `role="list"` block + `role="listitem"` rows (the dialog convention) | PASS | unchanged |
| pvc | stats readout cadence | 1s tick repaint — NO aria-live on the block (it would spam AT at 1 Hz); the discrete action feedback rides the aria-live `#pvc-status` line; the warm-up note likewise stays silent | PASS (document) — the deliberate csc/tp status-line stance, stated in the code + markup comments | unchanged |
| pvc | toggle state | native checkbox — checked state announced natively (aria-pressed not applicable) | PASS | unchanged |
| pvc | stats rows | plain divs inside `#pvc-stats` | **FIXED** | `role="list"` host + `role="listitem"` rows (the S83 tt/tp pattern) |
| ppx | plan rows | plain divs inside `#ppx-plan` | **FIXED** | `role="list"` host + `role="listitem"` rows |
| ppx | status line | `aria-live="polite"` in the markup; passive library-traffic re-renders pass `announce=false` (the live line is for explicit actions only — never spammed by unrelated edits) | PASS (document) | unchanged |
| mem | budget bar | a decorative div bar duplicating the budget row's used/cap/pct text — SR users heard the numbers twice (once as the row, once as empty divs) | **FIXED** | `aria-hidden="true"` on the bar — the row's text is the single carrier |
| mem | signal rows + warnings | listitem rows; engine warnings verbatim under a localized head (no live region — they render with the scan, an explicit action) | PASS | unchanged |
| stu | phase table (22 rows) | div-grid rows (`.stu-tr`/`.stu-td`) inside the `role="list"` block — the un-roled divs dropped out of the list walk | **FIXED** | head row + every phase row carry `role="listitem"` (one list item per phase) |
| lane | mini-map canvas | `data-i18n-aria="lane.minimap.aria"` + static en aria-label, but NO role — a bare canvas may not surface its label to AT | **FIXED** | `role="img"` added (the kt-card canvas precedent) — the translated label now reaches AT |
| lane | `[`/`]` boundary notes | `lane.nav.nonext/noprev` ride `setStatus` → `#status-msg`, which is NOT a live region (the app-wide house stance: the status bar never announces; important feedback rides toasts) | **DEFERRED** — making the global status bar live would announce EVERY app status line (spam); a boundary toast would be a UX change beyond polish scope. The hop itself still lands (selection + scroll); the boundary note stays visual | documented deferral |
| all | accessible names | every input/select/button rides a `label.chk`/`label.fld` wrapper or `data-i18n-title`; the trim close button carries `mem.trim.close.aria`; the trim root carries `aria-label` + `role="dialog"` + `aria-modal` | PASS | unchanged |

Pins: `S91: the phase-11 readout semantics ride the house list/img stance…`.

## Dimension 3 — Contrast

| Surface | Item | Before | Disposition | After |
|---|---|---|---|---|
| all six | CSS color declarations | every `.dks-*/.pvc-*/.mem-*/.stu-*/.ppx-*/.lane-*` rule rides `var(--nc-*)` tokens (`--nc-text`, `--nc-text-soft`, `--nc-text-muted`, `--nc-border`, `--nc-surface`, `--nc-panel`, `--nc-status-ok/warn`, `--blush-50` rows); zero ad-hoc hex in the six blocks (machine-verified — the six pre-existing "namespaced at EOF + no new motion" tests stay green) | PASS | unchanged |
| mem | bar fill ink | set inline from `memChipInk(severity).color` — a `var(--nc-status-*)` token, never a literal | PASS | unchanged |
| all three health sections | chip inks | `HEALTH_CHIP_STYLE` (the S51-AA-audited mint/butter/red language) reused verbatim by scale/stu rows; mem maps its four-band enum onto the same three inks (`memChipInk` — watch+warn share butter, the LABELS distinguish them; documented in the function comment) | PASS (document) | unchanged |
| pre-existing | `HEALTH_CHIP_STYLE.fail` background `#FFE3E3` | the ONE hardcoded hex in the chip language — pre-existing (S51 era, pre-phase-11); the phase-11 sections REUSE it, they did not add it | **DEFERRED (documented)** — it rides an already-AA-audited surface; re-tuning a pre-release-gate chip is not polish scope | unchanged |

## Dimension 4 — Reduced motion

| Surface | Item | Before | Disposition | After |
|---|---|---|---|---|
| all six | CSS animation/transition | none added — every block header documents the S43/S67 stance ("the motion lives in the re-renders/paint, never in CSS"); the six "no transitions / no animations / no keyframes" block tests stay green; the universal `@media (prefers-reduced-motion: reduce)` collapse covers any inherited chrome | PASS | unchanged |
| lane | mini-map paint | the strip paints on timeline.js's paint cadence (the END of paintTimeline — event-driven, "never its own rAF" per the S90-B pin); no continuous animation loop exists in phase 11 | PASS (document) | unchanged |
| pvc | stats tick | the 1s tick is TEXT repaint, not motion; no CSS/animation surface | PASS (document) | unchanged |

## Dimension 5 — zh-CN naturalness (~190 family keys + 6 help-row pairs reviewed)

House checks run (machine): no ASCII straight quotes anywhere in the six
families or the six help-row pairs; no sprint/task tokens
(`\bS\d{1,2}[A-C]?\b`, `task-\d+`, 冲刺) in any family value; 「」（）——
punctuation throughout; the help rows ride the fragment style (no terminal 。).
Every family value was read in full (scale 23, pvc 17, mem 39, startup 59,
ppx 41, lane 3 keys per catalog).

Fixes made (values in place; S75/S83 discipline — re-worded, never re-keyed):

| Key | Before (smell) | After |
|---|---|---|
| `help.row.cache` | （Studio 面板） — the English term left untranslated, a THIRD panel spelling app-wide | （工作室面板） — the house term (the 10+ phase-10 help rows) |
| `help.row.cache.keys` | Studio 面板 · ⚡ 预览缓存 | 工作室面板 → ⚡ 预览缓存 (house term + the house card-`.keys` → shape) |
| `help.row.proxy-policy` | （工作区面板） — a second stray panel spelling | （工作室面板） |
| `help.row.proxy-policy.keys` | 工作区面板 · 💧 代理策略 | 工作室面板 → 💧 代理策略 |
| `mem.signal.words.heavy` | 最重的 {n} 条**线索** — 线索 ("clue") is the machine-translation smell for "cue"; the house cue term is 字幕 (scale.value.counts '{cues} 条字幕', help.row.texttemplates 字幕条) | 最重的 {n} 条**字幕** |
| `mem.value.depthloss` | 字节上限已侵蚀其中 {n} 步 —— **正是上调上限所回应的转录密集型项目形态** (noun pile-up; the en reads "the transcript-heavy shape the cap was raised for") | …… —— **转录密集型项目正是上调上限所回应的形态** (the en's structure, natural zh) |
| `ppx.hint` | 推荐的**形状**作为**每作业契约**随每个排队作业携带 — 形状/每作业 are literal calques of "shape"/"per-job contract" | 推荐**规格**随每个排队作业携带、作为该作业自身的契约 |

Unfixed, documented:
- **`pvc.off` 字节稳定** ("byte-stable") — a literal calque, BUT
  `tests/ui-wiring.test.mjs` (S86-B) PINS the substring 字节稳定. The S75
  lesson: never fight a pin. DEFERRED (pin-locked). The term mirrors the
  codebase's own byte-stable/byte-identical vocabulary, so it is defensible.
- **`startup.section` 启动阶段 vs `help.row.startup` 启动报告** — the section
  head names the phases, the help row names the report; the EN catalog carries
  the SAME pair (Startup phases / Startup report). Consistent across catalogs
  = deliberate, not a drift. Documented, not fixed.
- **`startup.phase.card-wiring` 工作区卡片接线** — 工作区 here labels the CARD
  CLUSTER phase inside the ledger (a phase label, not a panel-location help
  line); the help-row terminology fix above does not reach phase labels. Left
  as shipped (reads naturally in context).
- **`ppx.auto.title` ⚡ 播放代理通道** — verified against the S8A card's own zh
  head (⚡ 播放代理): the pass reference is correct house terminology. PASS.
- Technical tokens ride raw in BOTH catalogs by design (`ppx.shape`'s
  `{encoder}`/`{quality}`, `startup.value.baseline`'s `{at}` ISO stamp, the
  `ms`/`MB`/`MiB` unit words) — the hex-colour stance; en identical.

## Dimension 6 — i18n coverage

- `coverageReport()`: **3430 keys, 3430 translated, 100%, 0 missing** — re-run
  after every edit; the per-family `pct === 100` pins (S85-B…S90-B) and the
  S83/S91 coverage bars all stand. The audit added NO keys and deleted none —
  the seven fixes are value-only in place (the trailing-comma pattern intact).
- Every literal `t('...')` key in the six sections resolves in BOTH catalogs —
  the six pre-existing section-scoped extraction tests (S85-B/S86-B/S87-B/
  S88-B/S89-B/S90-B) all pass; `tests/i18n.test.mjs` untouched (the coverage
  machinery needed no adjustment).

## Dimension 7 — Consistency sweeps

| Item | Before | Disposition | After |
|---|---|---|---|
| Verdict-chip styling | all three health-dialog sections (scale/memory/startup) ride the SAME geometry: `.dks-row` + `.dk-chip` + the `HEALTH_CHIP_STYLE` inks + `health.status.*`/`mem.sev.*` labels; the row builders (`healthScaleRow`/`memRow`/`stRow`) are deliberate clones of one convention | PASS | unchanged |
| Severity labels | the mem section's four-band enum (良好/留意/注意/需处理) maps onto the dialog's three chip inks — documented in `memChipInk` (watch+warn share butter; the labels distinguish); scale/stu ride the three-band `health.status.*` | PASS (document) | unchanged |
| Card vs dialog placement | each surface's placement decision was deliberate and documented in its section header (cache + proxy policy = Studio cards next to ⚡ Playback proxies; scale/memory/startup = health-dialog sections — diagnostics first) | PASS — execution consistent: the two cards share the `.card`/`.card-head`/`.chk`/`.row-split`/`.panel-hint`/`.mini pill` house blocks + an aria-live status line; the three sections share the row convention | unchanged |
| Dev-hook naming | reads ride `get*Session`/`get*Report`/`get*Ledger` (getScaleReport, getCacheSession, getMemorySession, getStartupLedger, getProxyPolicySession, getLaneSession); actions ride `*Now` (memTrimNow, cacheClearNow, proxyGenerateNow, laneScrollToNow); the ONE outlier — `laneMiniMapNow` is a READ with a `*Now` suffix | **DEFERRED** — the hook block is pin-adjacent (the S90-B adjacency pins name the lines literally); renaming is churn against pins with zero user-facing effect | documented |
| Hook adjacency chain | getLaneSession → getProxyPolicySession/proxyPlanNow/proxyGenerateNow → getStartupLedger → getMemorySession/memTrimNow → cache hooks → getScaleReport → … → ingestLoudnessMeasure last | PASS — the S91 edits ride the section render paths (ABOVE the hook block), so every inter-hook span is unchanged; the S91 census pin re-asserts the budgets | unchanged |
| Help rows | all six surfaces carry `help.row.*` + `.keys` pairs registered in the help modal; the two card pairs + the panel term were the inconsistency (dimension 5) | **FIXED** (dimension 5) | unified |
| README bullets | all six phase-11 bullets exist, newest-on-top, each matching what shipped (cards/sections, engines, hooks, gestures verified against the code); the six README-pin tests stay green | PASS | unchanged |
| CSS namespaces | each block's collision-census comment + the six token-riding/no-motion tests stand; style.css ended UNTOUCHED this round (the audit found no CSS defect) | PASS | unchanged |

## Dimension 8 — Friction re-measure (primary flow walk: open → read → act → feedback)

| Surface | Walk | Notes |
|---|---|---|
| scale | 🩺 scan → read verdict → counts/tier → budgets → boundary predictions | frictionless; every prediction labeled model-data; unreachable crossings skipped rather than lied about; no action to take |
| pvc | open card → toggle / budget / clear → status line announces | frictionless; budget junk snaps back with a message; clear no-op says so; idle reads zeros (the hint says so); **fixed:** SR list semantics on the stats rows |
| mem | 🩺 scan → read budget bar + depth guidance + signals → 🧹 trim → confirm modal → ok → toast with the MEASURED freed bytes + section refresh | frictionless; **fixed:** keyboard focus hand-back on BOTH refresh paths; empty/noop shapes toast instead of a dead confirm; the confirm states exactly what is lost |
| stu | 🩺 scan → read ledger/verdict/baseline/regression/decisions | frictionless; pending state never shows a verdict the ledger cannot back; absent baseline says so honestly; savings carry the engine's own measured-vs-estimate labels |
| ppx | open card → change target (plan recomputes + announces) → 💧 generate → queue toast + dock rows → executor status line | frictionless; skipped sources stay listed with their 1:1 engine reasons; warnings capped in toasts + all in the card area; auto-proxy is strict opt-in (off = silent by design); **fixed:** SR list semantics on the plan rows |
| lane | `[` / `]` hop (select + scroll, engine targets) → mini-map drag/click | frictionless for pointer + keyboard; boundary notes are visual-only (dimension 2 deferral); **fixed:** the mini-map canvas label now reaches AT |

Error paths verified surfaced on every surface: budget junk / empty plan /
generate-none / trim empty / trim noop / proxy failure (original stays the
preview fallback) / missing registry id / junk lane layout — all toast or
inline-status, none silent, none half-acting.

---

## timeline.js READ-ONLY deferrals (S90-B surface)

1. **Mini-map keyboard operability:** the strip is a pointer surface
   (pointerdown/move/up/cancel → `miniMapDragTarget`; click → seek). A
   keyboard/SR user cannot drive the strip itself — making it a focusable,
   arrow-key-operable widget requires timeline.js gesture work. Documented
   deferral. The compensating route exists and is documented: `[` / `]` clip
   stepping (engine targets, selection + scroll) + the timeline scroll host;
   the canvas now carries `role="img"` + the translated label so AT users at
   least MEET the strip's purpose.
2. **Mini-map paint semantics:** the canvas content (viewport window +
   playhead tick) has no DOM text alternative beyond the aria-label. A richer
   alternative (e.g. a live viewport-position text line) would ride the paint
   path in timeline.js. Documented deferral.
3. **Lane virtualization SR exposure:** the windowed lane draw (the 2000-clip
   gate) is a paint-level optimization with no DOM counterpart — there is
   nothing to rove over; clip-level SR access on the timeline canvas itself is
   a pre-existing, timeline.js-owned gap, unchanged by phase 11.

## Summary

- **Fixed: 11** — mem trim focus hand-back ×2 (post-confirm rAF path +
  store-change refresh path); mem budget bar `aria-hidden`; startup phase-table
  rows `role="listitem"` (head + 22 phase rows); ppx plan rows + host list
  semantics; pvc stats rows + host list semantics; mini-map canvas `role="img"`;
  **7 zh-CN value rewrites** (dimension 5: 4 help-row panel-term/shape
  unifications + 线索→字幕 + the depthloss re-word + the ppx.hint calque fix).
- **Deferred: 8** — mini-map keyboard operability (timeline.js); mini-map
  paint text alternative (timeline.js); `[`/`]` boundary SR announcement
  (global status bar is deliberately non-live; toast-at-boundary is a UX
  change); timeline canvas clip-level SR access (pre-existing, timeline.js);
  `HEALTH_CHIP_STYLE.fail` `#FFE3E3` background (pre-existing, already-audited
  surface); `laneMiniMapNow` hook naming (pin-adjacent, zero user effect);
  `pvc.off` 字节稳定 (pin-locked by S86-B); `startup.section` vs
  `help.row.startup` naming (consistent across catalogs, deliberate).
- **Coverage:** 3430/3430 = 100%, 0 missing (re-run post-fix).
- **Tests:** 380 pass / 0 fail for `tests/ui-wiring.test.mjs` +
  `tests/i18n.test.mjs` (baseline 376 = 354 ui-wiring + 22 i18n after S90-B;
  + 4 new S91 pins). Phase-11 engine suites: 235 pass / 0 fail across
  lanemodel + scalemodel + startuptrace + memoryguard + proxypolicy +
  previewcache. `node tests/check-syntax.mjs`: all files parse.
- **Census re-run (unchanged, comment-stripped counts):** S82B→S81B = 1
  setClipProp, S81B→S80B = 1, S80B→S78B = 1, S78B→S77B = 1, S77B→S69B = 2,
  S71B→EOF = 2. The S90B→S82B span (the five S86B…S90B sections) carries ZERO
  setClipProp AND ZERO pushHistory. All decorated markers unique. Hook
  adjacency spans within their S89-B/S90-B budgets (tlySetLayoutNow→
  getLaneSession ≤3000, getLaneSession→getProxyPolicySession ≤1500,
  getProxyPolicySession→getStartupLedger ≤2000, getStartupLedger→
  getMemorySession ≤1000, proxyGenerateNow→ingestLoudnessMeasure ≤9000;
  ingestLoudnessMeasure stays the last key). The S91 census pin re-asserts
  all of it in-suite.

## Reviewer double-checks

1. `node --test tests/ui-wiring.test.mjs tests/i18n.test.mjs`
   → 380 pass, 0 fail, zero "not ok".
2. `node --test tests/lanemodel.test.mjs tests/scalemodel.test.mjs
   tests/startuptrace.test.mjs tests/memoryguard.test.mjs
   tests/proxypolicy.test.mjs tests/previewcache.test.mjs`
   → 235 pass, 0 fail.
3. `node tests/check-syntax.mjs` → all files parse.
4. `git status --short` + `git diff --numstat` → ONLY the scoped files:
   renderer/js/app.js (+37/−0 — every edit append-shaped), renderer/index.html
   (+5/−2), renderer/js/i18n.js (+7/−7, values in place),
   tests/ui-wiring.test.mjs (+118/−0 — pure appends), docs/product/AUDIT-S91.md
   (new). style.css ended UNTOUCHED (the audit found no CSS defect — the S83
   precedent).
5. Coverage re-run → 100% (3430 keys); the S91 pin re-asserts it in-suite.
6. Census + hook-adjacency re-run → every band/span unchanged (summary above);
   the S91 pin re-asserts it in-suite.
7. Confirm no pre-existing pin was edited: the S91 additions are append-only
   at the tail of tests/ui-wiring.test.mjs; `git diff` on the test file shows
   pure appends (118 insertions, 0 deletions).
8. Confirm the S75 lesson held: no fix required a pin revert — the two
   pin-locked residuals (pvc.off 字节稳定, laneMiniMapNow naming) were
   documented as deferrals instead of fighting the pins. The one near-miss:
   the semantics pin's row count first matched app-WIDE (33 pre-existing
   listitem lines) — it was scoped to the phase-11 slice rather than editing
   any pre-existing test.