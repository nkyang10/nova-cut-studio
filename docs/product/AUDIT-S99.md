# AUDIT-S99 — phase-12 polish + a11y/i18n audit round 9 (task-162)

Sprint 99 (phase 12 "Extensibility", pre-v2.10.0 release gate). Round-9 audit of
the five phase-12 GUI surfaces — 🔌 MCP automation card (S93-B, 1f72308), 📜
Scripting card + step-editor modal (S95-B, fab8ffb), 💼 Preset interchange card
+ import-preview modal (S97-B, 0c78af0), the six library surfaces' per-surface
export/import rows + the #lut-export-cube / #lk-export-cube .cube buttons, and
the cross-surface CLI/MCP documentation stance — using the S35/S45
audit-table method: **item → before → fixed/deferred (+why) → after**.

Method note: the S83/S91 house pattern. Every claim below is machine-checkable:
the 4 new S99 pins appended to `tests/ui-wiring.test.mjs` (all two-arg
`test(name, fn)`) carry the modal focus-hand-back + step-editor SR-naming
bundle, the MCP list-semantics + chips-ride-TEXT bundle, the zh terminology
unification + coverage re-assert, and the census + hook-adjacency re-run. No
pre-existing pin was edited (the S75 lesson). `renderer/index.html`,
`renderer/css/style.css` and `tests/i18n.test.mjs` ended UNTOUCHED this round
(the audit found no markup/CSS defect and the coverage machinery needed no
adjustment — the S83/S91 precedents). Engine files (scriptapi.js, presetio.js),
main.js, preload.js, store.js, tools/, cli/: READ-ONLY all sprint.

---

## Dimension 1 — Keyboard operability

| Surface | Item | Before | Disposition | After |
|---|---|---|---|---|
| mcp | controls | zero interactive controls — the card is static documentation (catalogue rows + safety/deferral notes + docs pointers) | PASS (nothing to operate) | unchanged |
| scr | card buttons | ● Record for script / ■ Script it / ＋ New script… — native `<button>`s in DOM order; #scr-state is an aria-live span (no focusable) | PASS | unchanged |
| scr | library rows | ▶ / 🔍 / ✎ / 🗑 — native buttons via `scrMiniBtn` (title + aria-label); ▶ disables + explains mid-recording (the engine's replay guard) | PASS | unchanged |
| scr-modal | op select + param controls | native `<select>` / `<input type=number\|text>` / `<input type=checkbox>` / `<textarea>` — all Tab-reachable in DOM order, Enter/Space native; the op select already carried `script.step.op.aria` | PASS (structure) | unchanged |
| scr-modal | **focus across the row rebuild** | **GAP:** the op change / ▲ / ▼ / 🗑 paths ALL call `scrRenderSteps()`, which wipes `#scr-steps` — the focused control (the op select or the pressed button) was DESTROYED and focus fell to `<body>`; a keyboard user authoring steps had to Tab back in after every op swap or reorder | **FIXED** | stable `data-scr-key` on every row control (`<i>\|op`, `<i>\|up/down/remove`, `<i>\|param\|<name>`); `scrRenderSteps(focusKey)` captures the focused control's key BEFORE the rebuild and hands focus back after it (the S91 mem-trim hand-back precedent); `scrMoveStep` rides the role to the step's NEW position (`j\|role`); `scrRemoveStep` clamps to the new length (or hands to ＋ Add step when the list empties) |
| scr-modal | **focus across the byKey rebind** | **GAP (same shape):** the byKey key select's change rides `rerender()` → `scrRenderStepParams` wiped the param controls — the focused key select was destroyed | **FIXED** | `scrRenderStepParams` captures the focused control's key before the rebuild and hands focus back after (the key select rebinds in place) |
| scr-modal | modal skeleton | `role="dialog"` + `aria-modal` + `data-i18n-aria`; #scr-name carries `data-autofocus` (the authoring-input pattern — the S37-B find-modal query precedent; the cancel-autofocus safe default belongs to destructive/preview confirms, and this dialog's close/cancel are explicit); the Esc sweep line rides the house sweep (S95-B); the S19-B MutationObserver adopts the root generically (`.modal` selector) — focus returns to the trigger on close (the trigger row survives: no list rebuild on close) | PASS (document) | unchanged |
| pxio | engine-checkbox rows | native `<input type="checkbox">` inside `label.chk` wrappers with text spans; the host carries `aria-labelledby` (#lbl-pxio-engines); Tab order = DOM order; the picks survive the re-render (locale + post-landing refresh) | PASS | unchanged |
| pxio | .cube export buttons | #lut-export-cube / #lk-export-cube — native buttons, `data-i18n` + `data-i18n-title` + title; the no-selection path toasts (`pxio.lut.cube.noselect` / `pxio.lk.cube.noselect`) instead of a dead click | PASS | unchanged |
| pxio-modal | modal skeleton + **focus after LAND** | skeleton PASS (role=dialog + aria-modal, #pxio-cancel takes `data-autofocus` — the safe default for a preview/confirm; the Esc sweep line rides S97-B's). **GAP:** ✅ Land accepted entries HID itself under the final report (`apply.classList.add('hidden')`) while holding focus — focus fell to `<body>` (the Tab trap still recovered on the next Tab, but the landing dropped focus) | **FIXED** | `renderPxioFinal` remembers whether the apply button held focus and hands focus to #pxio-cancel (the modal's remaining safe action) when it did |
| pxio | file-pick route | the hidden `#pxio-file-input` rides `tabindex="-1"` + an aria-label; the visible 📥 buttons drive it (the S70-B .cube-import precedent — the input is never a Tab stop) | PASS | unchanged |
| all | keyboard traps | the two new modals ride the S19-B Tab trap + Escape + focus stack; no surface adds an ad-hoc trap; no native confirm()/prompt() anywhere in the phase-12 span (the S99 census pin re-asserts zero sites) | PASS | unchanged |

Pins: `S99: the phase-12 modals hand focus back across their rebuilds (the S91 mem-trim precedent) + the step editor SR-names every param control`.

## Dimension 2 — Screen-reader semantics

| Surface | Item | Before | Disposition | After |
|---|---|---|---|---|
| mcp | **catalogue rows (24)** | plain divs (`.mcp-group` / `.mcp-row`) — no list semantics; the S91 house stance (pvc/ppx/stu) put read-only row blocks inside a list walk | **FIXED** | each class group carries `role="list"`; the group head + every tool row carry `role="listitem"` (the S91 stu phase-table precedent: one list item per row, the head first — the class name leads the walk) |
| mcp | annotation chips | the chips ride TEXT (`mcp.chip.readonly/destructive/local` → 只读 / 破坏性 / 仅本地) — the annotation state is announced, never colour alone; the destructive chip + row tint ride the status-fail token as a SECONDARY cue | PASS (document) | unchanged |
| mcp | titles/descriptions | the server's titles + descriptions render VERBATIM as engine data (`textContent`, the S93-B stance) — an SR user in the zh locale hears the EN contract text inside a zh catalogue | PASS (document) — the verbatim stance is CORRECT (the contract an MCP client sees); the surrounding labels are catalog keys; the card hint + docs hint say so | unchanged |
| mcp | library-apply refusal note | `mcp.row.note.library` rides the row as text (the S93-C matrix refusal) | PASS | unchanged |
| scr | library + step lists | #scr-list `role="list"` + rows `role="listitem"`; #scr-steps `role="list"` + `aria-labelledby="#lbl-scr-steps"` + rows `role="listitem"`; #scr-state aria-live; #scr-verdict aria-live; #scr-verdict-error `role="alert"`; #scr-warnings aria-live | PASS | unchanged |
| scr-modal | **param controls** | **GAP:** every param control (number/string/enum/boolean/array/object/patch) was an UNNAMED `<input>`/`<select>` — the label span (`<name>: <type>`) is a SIBLING, not a wrapper, and no aria attribute connected them; an SR user heard bare controls | **FIXED** | each param control carries the label's text as its `aria-label` (the engine-data token verbatim — `name: type`); patch slot controls carry their OWN `aria-label` (`<slot>: <type>`) |
| scr-modal | destructive-op chip | `script.row.chip.destructive` rides TEXT on the editor row + library rows (never colour alone) | PASS | unchanged |
| pxio | surface rows | #pxio-surfaces `role="list"` + `data-i18n-aria` + rows `role="listitem"`; the per-row 💾/📥 buttons carry aria-label + title (the library name interpolated) | PASS | unchanged |
| pxio-modal | **the import report** | #pxio-report is `aria-live="polite"`; the structural-error rows carry `role="alert"`; the accepted counts + rejected list + warnings ride as text — the report is reachable by AT (read by navigation on open; announced on the preview→final swap while open). The preview renders BEFORE the modal un-hides, so the initial report rides the focus move into the modal (the S19-B stack lands on Cancel) rather than a live announcement of hidden content — documented, correct | PASS (document) | unchanged |
| pxio-modal | engine ids + reasons | ride VERBATIM via `textContent` (the S93-B stance) — engine data, never reworded | PASS | unchanged |
| scr | unroll preview | #scr-unroll-out is a flat text block (head row + `{op} ×{n}` projection rows) — no list semantics | **DEFERRED (documented)** — a compact transient projection that recomputes on every CSV input (the S91 pvc high-frequency-repaint stance: no live region, no list walk for a 5–10-row projection); the head row carries the totals (#scr-preview rides the card flow, read in order) | unchanged |
| all | accessible names | every button rides `data-i18n-title`/title or an aria-label; the .cube buttons carry `pxio.lut.cube` / `pxio.lk.cube` (+titles); #pxio-file-input carries `pxio.fileinput.aria`; #scr-csv rides a `label.fld` + `data-i18n-aria`; #pxio-creator rides a `label.fld` | PASS | unchanged |
| all | dev hooks | the ?dev=1 hook block (getBundleSession / bundleExportNow / bundleImportPreviewNow / bundleImportApplyNow / getScriptSession / scriptRunNow / scriptSaveNow / getMcpCatalogSession) is UNTOUCHED — the S99 census pin re-asserts the adjacency chain + the zero-setClipProp hook lines | PASS | unchanged |

Pins: `S99: the MCP catalogue announces as lists (the S91 phase-table stance) and the annotation chips ride TEXT` + the SR-naming half of the focus pin.

## Dimension 3 — Contrast

| Surface | Item | Before | Disposition | After |
|---|---|---|---|---|
| all three | CSS color declarations | every `.mcp-*` / `.scr-*` / `.pxio-*` rule rides `var(--nc-*)` tokens (`--nc-text`, `--nc-text-soft`, `--nc-text-muted`, `--nc-border`, `--nc-border-strong`, `--nc-surface`, `--nc-panel`, `--nc-status-ok/warn/fail`, `--nc-accent`); ZERO ad-hoc hex in the three blocks (machine-verified this round — the hex scan over S93B..EOF returned `[]`; the three "namespaced at EOF + no new motion" tests stay green) | PASS | unchanged |
| mcp / scr | chip inks | the chip language (`.mcp-chip` / `.scr-chip`) rides the status-ok / status-fail border+color tokens — the S93-B caution shape; the S91 precedent's HEALTH_CHIP_STYLE AA audit covers the chip language the phase-12 chips reuse; no background hex was added | PASS (document) | unchanged |
| pxio | report inks | the error/rejected rows ride status-fail, the warning rows status-warn, the accepted rows status-ok, the ref-only rows text-muted — the S93-B/S95-B token stance; small type (10–10.5px) rides the house's existing small-type tokens (the same sizes the S85-B..S90-B blocks use) | PASS | unchanged |
| scr | recording tint | the authoring-session tint is a STATIC border color (status-fail) — no gradient, no pulse (the macro card's pulse is its own) | PASS | unchanged |

## Dimension 4 — Reduced motion

| Surface | Item | Before | Disposition | After |
|---|---|---|---|---|
| all three | CSS animation/transition | none added — every block header documents the S43/S67 stance ("the card repaints from actions, never in CSS"); the machine scan over S93B..EOF confirms zero `transition` / `animation` / `@keyframes` in the stripped blocks; the universal `@media (prefers-reduced-motion: reduce)` collapse covers any inherited chrome | PASS | unchanged |
| scr | recording state | the state rides a STATIC border tint + the aria-live state line — no animation loop; the macro card's pulse is the macro card's own (untouched) | PASS (document) | unchanged |
| all three | repaint cadence | every surface repaints on action/locale events only (the store 'change' listener refreshes the scr STATE LINE during recording — text, not motion); no continuous rAF loop exists in phase 12 | PASS | unchanged |

## Dimension 5 — zh-CN naturalness (195 keys: mcp 22, script 96, pxio 77 — incl. the 6 help-row pairs)

House checks run (machine): no ASCII straight quotes or curly “” quotes anywhere
in the three families or the help rows; no sprint/task tokens
(`\bS\d{1,2}[A-C]?\b`, `task-\d+`, 冲刺) in any family value (BOTH catalogs —
the S93/95/97-B pin pattern re-asserted by the S99 pin); 「」（）—— punctuation
throughout; the help rows ride the fragment style (no terminal 。) and the
.keys rows ride the house `工作室面板 → X` shape (the S91 unification). The
catalogue's tool titles/descriptions + the op/param names are EN ENGINE DATA
rendered verbatim — that stance is CORRECT (audit confirms it; the surrounding
labels are what was reviewed). Every family value was read in full.

Fixes made (21 values, fixed in place; S75/S83/S91 discipline — re-worded,
never re-keyed; the pinned 宏/队列/报告 class words in the deferral notes ride
through):

| Key | Before (smell) | After |
|---|---|---|
| `mcp.status.doc` | 本**图形界面**与它没有实时连接 — 图形界面 (4×, all phase-12) is a second spelling; the house rides the raw token GUI (batch.recipe.opsskipped, chain.preview.unsupported/plan/apply) | 本 **GUI** 与它没有实时连接 |
| `mcp.deferred.macro` | 录制器保持在**图形界面侧** | 录制器保持在 **GUI 侧** |
| `mcp.deferred.queue` | 导出队列在**图形界面侧**；…由**图形界面**执行 | 导出队列在 **GUI 侧**；…由 **GUI** 执行 |
| `mcp.row.note.library` | （引擎自有的放置方案引用 —— **没有无头项目应用语义**）；每次拒绝都**携带**理由 — noun pile-up + 携带 calque | （**模板是**引擎自有的放置方案引用 —— **无法无头应用到项目**）；每次拒绝**都会给出**理由 |
| `script.policy.note` | 被标记的步骤**在清理之前会拒绝保存** — subject inversion (the steps "refuse") | 被标记的步骤**须清理干净后才能保存** |
| `script.save.unclean` | 条目必须保持库级**洁净** — 洁净 is a literary coinage with zero house precedent | 条目必须保持库级**干净** |
| `script.safety.dest` | 步骤**佩戴**警示标注 — 佩戴 (wear, as an ornament) is a literal "wear" calque; 携带 duplicates the sentence head | 步骤**会显示**警示标注 (head re-worded 携带→带有) |
| `script.author.live` | 进行中的录制……会话保持**进行中** — 进行 ×2 in one line | ……会话**仍在进行** |
| `script.preview.csv.label` | **从数据批量**的接缝 — 从数据批量 is a literal "batch-from-data" calque; the surface's own name is 数据批量 (batch.title/batch.aria) | **数据批量**的接缝 |
| `script.seam.note` | 留在现有的「**从数据批量**」机制中 | 留在现有的「**数据批量**」机制中 |
| `pxio.hint` | 捆绑包绝不**携带**机器本地路径 — 携带 calque of "carry" | 捆绑包绝不**包含**机器本地路径 |
| `pxio.bundle.hint` | 勾选捆绑包**携带**的库 ……（垃圾标签会被引擎丢弃，**但绝不因此拒绝**）— dangling subject on the refusal | 勾选捆绑包**要包含**的库 ……（垃圾标签会被引擎丢弃，**绝不会因此拒绝捆绑包**） |
| `pxio.export.bundle.title` | 绝不**携带**机器本地路径 | 绝不**包含**机器本地路径 |
| `pxio.report.note.scoped` | 捆绑包还**携带** {others} | 捆绑包还**包含** {others} |
| `pxio.import.fail.version` | 「{found}」文件**携带版本** {got} — "carries version" calque | 「{found}」文件**的版本是** {got} |
| `pxio.import.fail.shape` | 「{found}」文件**不携带**预期的库结构 | 「{found}」文件**不符合**预期的库结构 |
| `pxio.land.dup` | 「{lib}」库**已携带该标识**（重复**标识**会被拒绝……） | 「{lib}」库**已有相同标识**（重复会被拒绝……） |
| `pxio.lut.cube.title` | **打包外观**与**打包生成器**逐字节一致 — 外观 for "look" is a drift (the house term is 风格, 63 uses; lut.kinds.pack = 内置风格) + 打包 for "pack" | **内置风格**与生成器逐字节一致 |
| `pxio.lk.cube.title` | 引用**打包 LUT** 的风格**导出生成器字节** — 打包 drift + noun pile-up | 引用**内置 LUT** 的风格**导出生成器的字节** |
| `pxio.report.kind.bundle` | 预览**即将要**落地的内容 — 即将/要 redundancy | 预览**即将**落地的内容 |
| `pxio.report.kind.library` | （same 即将要 redundancy） | 预览**即将**落地的内容 |

Unfixed, documented (judgment calls):

- **无头 (headless) ×3** — a phase-12 coinage (zero house precedent — the
  concept is new with the MCP/CLI surfaces); the standard zh rendering,
  consistent across the three uses (status.doc / deferred.head /
  row.note.library). Kept for consistency.
- **捆绑包 (bundle) ×26** — zero house precedent (the CLI/MCP bundle strings
  are EN engine data); 捆绑包 is the standard translation, consistent across
  the whole pxio family. Kept for consistency (a family-wide re-term would be
  churn, not polish).
- **落地 (land) ×16 in-family + ×3 outside** — the house ALREADY rides 落地
  for "land" (shorts.hint 以素材形式落地, transcript.hint 撤销落地); the pxio
  family is consistent with it. PASS.
- **本应用 (pxio.import.fail.version)** — the house more often drops "this
  app" (publishpack.preset.customnotes); 本应用 reads naturally and the
  携带版本 calque beside it WAS fixed. Kept (minimal-touch).
- **数据循环 (dataLoop)** — the engine token stays raw in the EN catalog AND
  the EN prose; zh rides 数据循环 consistently (6×, all phase-12) — a new
  concept with no prior zh term. Kept.
- **接缝 (seam)** — house precedent exists (tp.cue.seam 文档化接缝,
  help.row.textpresets). PASS.
- **生成器 (generator)** — house precedent exists (标题卡生成器, 配音生成器).
  PASS (the .cube titles' pile-ups were fixed above).
- **阶段 11 (mcp.deferred.reports)** — the EN catalog carries "phase-11
  diagnostics" verbatim; 阶段 has 17 house uses; zh mirrors EN. Consistent
  across catalogs = deliberate. Documented, not fixed.
- **help.row.mcp 只读、破坏性与仅本地标注** — the EN says "chips"; the house
  chip translations are mixed (筹码/芯片/样式芯片) and the mcp family never
  uses the word chip in zh — the three annotation LABELS carry the meaning.
  Kept (fragment style).

## Dimension 6 — i18n coverage

- `coverageReport()`: **3625 keys, 3625 translated, 100%, 0 missing** — re-run
  after every edit; the per-family pins (S93-B/S95-B/S97-B) and the S83/S91
  coverage bars all stand, and the S99 pin re-asserts 100% + `total >= 3625`.
  The audit added NO keys and deleted none — the 21 fixes are value-only in
  place (the trailing-comma pattern intact).
- Every literal `t('...')` key in the three sections + every `data-i18n*` key
  in the phase-12 markup (232 keys extracted this round across the three
  app.js sections + the seven markup slices) resolves in BOTH catalogs —
  machine-verified (zero missing); the three pre-existing family-extraction
  pins (S93-B/S95-B/S97-B) all pass. `tests/i18n.test.mjs` UNTOUCHED (the
  coverage machinery needed no adjustment).

## Dimension 7 — Consistency sweeps

| Item | Before | Disposition | After |
|---|---|---|---|
| Card stack | ⚡ pvc → 🔌 mcp → 💗 brand … 🎬 macro → 📜 scr → 💼 pxio → 📋 template → 🔗 chain → ✨ promo — the three placement pins (S93-B: mcp after pvc; S95-B: scr between macro and template; S97-B: pxio between scr and template) all stand; the stack READS sensibly: the recorder first, then the declarative layer built on it (📜), then the interchange home for the libraries (💼), then the library cards — the extensibility family stays adjacent (MCP → scripting → interchange, the documented S97-B reading) | PASS — execution consistent | unchanged |
| Modal conventions | both new modals ride the house skeleton: `role="dialog"` + `aria-modal="true"` + `data-i18n-aria` + `.modal-box` (+`.wide` for the two-pane scr editor — the S58-B .cb-body precedent) + `.modal-title` with the ✕ close + `.modal-actions` (tbtn / tbtn accent big); the safe-default autofocus split is correct (scr: the authoring input — the S37-B find-modal pattern; pxio: Cancel — the destructive/preview confirm pattern); both ride the Esc sweep + the S19-B stack | PASS | unchanged |
| Help rows | the three pairs ride the roster as a trio directly after the lane row (the registration pins: mcp under lane, scripting under mcp, presetio under scripting); the roster is chronological (the phase-11 trio above, the creator-era sprints below) — the trio follows the same ascending pattern; the .keys rows ride the house `工作室面板 → X` shape | PASS (the S93-B section-head comment's "creator group" phrasing is loose vs the actual chronological roster — a comment in a PINNED line (the registration pin matches the comment prefix), minor drift, left as-is) | unchanged |
| README bullets | all three phase-12 bullets exist, newest-on-top (💼 over 📜 over 🔌 — the two order pins stand), each verified against what shipped (the consolidated-card density reading, the strict serialize, the preview-before-landing report, the per-library duplicate policies, the all-or-nothing bundle load, the .cube byte-stability, the file-dialog constraint, the hooks) | PASS | unchanged (README.md is outside this sprint's write scope — audit only) |
| Documentation stance | the 🔌 card's status line (mcp.status.doc), the docs hint (mcp.docs.hint), the help row (help.row.mcp "as documentation") and the README bullet all state the SAME stance: catalogue documentation, no live seam, the server runs headless via tools/mcp-server.mjs — consistent across surfaces + the zh/en catalogs | PASS | unchanged |
| Dev-hook naming + adjacency | getBundleSession/bundleExportNow/bundleImportPreviewNow/bundleImportApplyNow above the S95B block above the S93B block above the S80B block (the newest-on-top measured slots — all three adjacency pins stand; the S99 census pin re-asserts the chain); the hook lines carry zero setClipProp | PASS | unchanged |
| CSS namespaces | each block's collision-census comment stands; style.css ended UNTOUCHED this round (the audit found no CSS defect — the S83/S91 precedent); the three block pins stay green | PASS | unchanged |

## Dimension 8 — Friction re-measure (primary flow walks in code)

| Surface | Walk | Notes |
|---|---|---|
| mcp | read catalogue → understand deferrals | frictionless; read-only by design: the status line states the documentation stance, the count line gives the shape (24 tools · 6 classes), the deferral block names the three classes an integration cannot do headlessly yet, the docs hint points at the contract files; **fixed:** the rows now walk as lists for AT |
| scr | record → author → save → run → undo | frictionless; ● Record for script starts the engine session (a foreign session is CAPTURED, not stolen — both outcomes honest); ■ Script it converts through the bridge (drops ride a warning toast); the editor's live verdict + warnings channel gate the save (library-clean rule — a dirty entry refuses with the reason); the run rides normalizeScript → unrollLoop → defineMacro → replay with the macro path's two-tier atomicity; refusals are loud (the engine's reason, the restore contract); **fixed:** focus survives every step rebuild. Documented notes: the save keeps the editor open (the focused-session shape — the toast confirms, a second save overwrites by name, the chain precedent); a run of N ops is N undo steps (the house per-mutator contract — documented in the section head, the run toast counts the ops) |
| scr | dataLoop preview | the CSV textarea recomputes the unroll on input (empty paste previews the script's own source rows — the engine's contract); junk rows degrade with the engine's reason (never silent); the seam note states row-batch execution stays in the batch machinery |
| pxio | export bundle → import preview → land → re-import | frictionless; the engine picker defaults to the honest state (libraries that carry entries); a zero-pick export refuses with `pxio.export.noengines` (never a dead click); the export refuses on ANY entry rejection (the reasons listed, nothing written); the import previews the engine's report BEFORE anything lands (the honesty core); the confirm lands under each library's own duplicate policy (skip+report / chains overwrite / caps refuse overflow — every outcome reported); a dirty bundle refuses whole with the engine's message (all-or-nothing); re-imports never overwrite the id libraries (the skip + the report); **fixed:** focus hands to Cancel when the confirm button hides under the final report |
| pxio | .cube exports | the no-selection path toasts with the reason; the engine refusal reasons ride verbatim; the pack path is byte-stable (the engine composes the generator) |

Error paths verified surfaced on every surface: corrupt scripts.json (degrades
to empty + the warning toast) / full library / duplicate rename / engine run
refusal / unroll refusal / junk or foreign import file / version mismatch /
write failure (the honest in-memory state) / bundle all-or-nothing refusal /
knobs-only .cube refusal / unreadable .cube path — all toast or inline-status,
none silent, none half-acting.

---

## Phase-12-specific section

1. **The CLI/MCP documentation-stance coherence (cross-surface):** the 🔌
   card, its help row, the README bullet and the zh/en catalogs all carry the
   SAME stance — the catalogue is DOCUMENTATION of what an MCP client finds
   through `tools/list`; there is NO live seam (main.js/preload.js carry zero
   MCP wiring; the server is Node-side stdio, not import-safe); the status
   line says so verbatim. The deferral block (macro record/play, queue/batch,
   report reads) matches the S93-A/S93-C deferred classes exactly. The
   audit confirms the stance is coherent end-to-end — no fake status
   indicator exists anywhere in the renderer.
2. **The file-dialog IPC constraint (the S97-B documented judgment, audit-
   confirmed):** no generic save/open dialog IPC exists for arbitrary paths
   (main.js's dialog channels are purpose-filtered; main.js/preload.js are
   outside the GUI write scope) — so export rides the house `download()` text
   path (the SRT-export precedent; Electron saves to the default download
   location, the toast names the file) and import rides the S70-B .cube
   import's hidden-input + `getPathForFile` + `readProject` precedent. The
   ?dev=1 hook `bundleExportNow({path})` writes through `window.api.writeProject`
   as the smoke seam. NO new channel was invented. **Deferral (documented in
   the code, re-confirmed here):** a purpose-filtered bundle dialog channel
   would need main.js/preload.js work — a future sprint's scope, not polish.
3. **Engine-data verbatim zones (confirmed, not "fixed"):** the catalogue's
   24 titles/descriptions, the picker's engine ids, the op/param names + enum
   values + type tokens, the import report's engine reasons/warnings — all EN
   verbatim via `textContent` (the S93-B stance). The audit re-confirms this
   is CORRECT (the contract an MCP client / the engine sees); the zh naturalness
   work therefore touched ONLY the surrounding labels.
4. **New zh terminology introduced by phase 12 (documented judgments):** 无头
   (headless), 捆绑包 (bundle), 数据循环 (dataLoop) — all zero-precedence
   coinages, each internally consistent across the family; the GUI drift
   (图形界面) was unified onto the house's raw GUI token instead.

## Summary

- **Fixed: 26** — 5 a11y: step-editor row-rebuild focus hand-back (op/move/
  remove), the byKey rebind focus hand-back, the pxio confirm-button hand-back
  to Cancel, the MCP catalogue list semantics (6 groups + heads + 24 rows),
  the param-control SR naming (+ patch slots); **21 zh-CN value rewrites**
  (dimension 5: 3 GUI-token unifications + the 数据批量 surface-name fix ×2 +
  the 内置风格/内置 LUT pack-term fix ×2 + 7 携带/佩戴 calque fixes + the
  policy-note subject inversion + 洁净→干净 + the 进行×2 dedup + the 即将要
  redundancy ×2 + the row.note.library pile-up + the land.dup identity re-word).
- **Deferred: 7** — library-row delete/rename focus hand-back (the house-wide
  pattern: deleteMacroEntry/renameMacroEntry and every library surface share
  it; a script-only fix would be inconsistent, a house-wide fix is beyond the
  phase-12 write scope; the S19-B fallback landing is sane — not a trap);
  dataLoop unroll-preview list semantics (compact transient projection,
  recomputes per input — the S91 high-frequency-repaint stance); patch-slot
  focus KEYS (the SR NAMES are fixed; the byKey-rebind-inside-a-patch-slot
  edge is rare); 无头/捆绑包/数据循环 coinages (consistent, standard,
  zero-precedence); 本应用 self-reference (minimal-touch); the generic
  bundle-dialog IPC channel (main.js/preload.js out of scope — documented in
  the S97-B section head); the S93-B help-roster comment's "creator group"
  phrasing (a pinned line, minor drift).
- **Coverage:** 3625/3625 = 100%, 0 missing (re-run post-fix).
- **Tests:** 412 pass / 0 fail for `tests/ui-wiring.test.mjs` +
  `tests/i18n.test.mjs` (baseline 408 = the S97-B state; + 4 new S99 pins).
  Phase-12 engine suites: 95 pass / 0 fail across scriptapi + presetio.
  Combined: 507 pass / 0 fail / zero "not ok". `node tests/check-syntax.mjs`:
  all files parse.
- **Census re-run (unchanged, comment-stripped counts):** S82B→S81B = 1
  setClipProp, S81B→S80B = 1, S80B→S78B = 1, S78B→S77B = 1, S77B→S69B = 2,
  S71B→EOF = 2. The phase-12 span (S97B→S90B boundary) carries ZERO
  setClipProp, ZERO pushHistory, ZERO confirm/prompt sites. All decorated
  markers unique. The hook adjacency chain (S97B block → S95B block → S93B
  block → S80B block) stands; every tly→X span budget unchanged (the round-9
  edits ride the section bodies, ABOVE the hook block); ingestLoudnessMeasure
  stays the last key. The S99 census pin re-asserts all of it in-suite.

## Reviewer double-checks

1. `node --test tests/ui-wiring.test.mjs tests/i18n.test.mjs`
   → 412 pass, 0 fail, zero "not ok" (the 4 S99 pins are pure tail appends).
2. `node --test tests/scriptapi.test.mjs tests/presetio.test.mjs`
   → 95 pass, 0 fail, zero "not ok".
3. `node tests/check-syntax.mjs` → all files parse.
4. `git status --short` + `git diff --numstat` → ONLY the scoped files:
   renderer/js/app.js (+89/−12 — the hand-back + SR-naming + list-semantics
   edits, all inside the three phase-12 sections), renderer/js/i18n.js
   (+21/−21, values in place), tests/ui-wiring.test.mjs (+178/−0 — pure
   appends), docs/product/AUDIT-S99.md (new). index.html + style.css +
   i18n.test.mjs ended UNTOUCHED (no defect found — the S83/S91 precedent).
5. Coverage re-run → 100% (3625 keys); the S99 pin re-asserts it in-suite.
6. Census + hook-adjacency re-run → every band/span unchanged (summary
   above); the S99 census pin re-asserts it in-suite.
7. Confirm no pre-existing pin was edited: the S99 additions are append-only
   at the tail of tests/ui-wiring.test.mjs; `git diff` on the test file shows
   pure appends (178 insertions, 0 deletions).
8. Confirm the S75 lesson held: no fix required a pin revert. The
   pin-adjacent near-misses handled: (a) the S93-B i18n pin locks 宏/队列/报告
   in the deferred notes — the GUI-side rewrites rode through them; (b) the
   S95-B pins lock `o.textContent = op; // engine data verbatim` + the
   `lab.textContent` template line — both untouched by the tagging edits;
   (c) the S97-B pins lock `renderPxioFinal`'s signature + caller shape — the
   hand-back edit kept both; (d) the help-roster registration pins match the
   comment lines between roster entries — untouched.