# AUDIT-S83 — phase-10 polish + a11y/i18n audit round 7 (task-141)

Sprint 83 (phase 10, pre-v2.8.0 gate). Round-7 audit of the six phase-10 GUI
surfaces — ✨ kt-card (S77-B), 🔤 tt-card (S78-B), 🎨 cs-card (S79-B), 📐
tly-card (S80-B), ✦ txe-card (S81-B), 🎴 tp-card (S82-B) — using the S35/S45
audit-table method: **item → before → fixed/deferred (+why) → after**.

Method note: this file is the persistent artifact of the round; the S75 table
lived in its commit message, so no AUDIT-* precedent existed. Every claim
below is machine-checkable: the 7 new S83 pins appended to
`tests/ui-wiring.test.mjs` (all two-arg `test(name, fn)`) carry the census
re-run, the terminology scan, the focus-hand-back pins, the aria-live pins and
the coverage re-assert. No pre-existing pin was edited (the S75 lesson).

---

## Dimension 1 — Keyboard operability

| Surface | Item | Before | Disposition | After |
|---|---|---|---|---|
| kt | Tab order + activation | `<select>` + native `<button>`; both natively operable | PASS (document) | unchanged |
| kt | Canvas loop vs keyboard | preview loop is decorative-by-content; keyboard needs no loop interaction | PASS | unchanged |
| tt | Browser rows | S75 round-6 shape already shipped: `row.tabIndex = 0`, Enter/Space, `dataset.tt` focus hand-back in `ttSelectRow` | PASS (document) | unchanged |
| tt | Row ▶ apply focus | **GAP:** activating a row's ▶ button applies + `renderTtAll` rebuilds every row — the activated button is destroyed, focus fell to `<body>` | **FIXED** | `ttApplyRow` now hands focus back to the same row by `dataset.tt` key (the `ttSelectRow` stance); early-refusal paths keep focus inside the browser too |
| cs | \an 3×3 grid | plain `<button>`s in DOM order inside `role="group"`, `aria-pressed` synced by attribute update only (never rebuilt) | PASS (document) — arrow-key navigation was the ideal but the house precedent (S75 browser rows, loudness platform chips) is plain Tab-reachable buttons; Enter/Space ride the native button | **DEFERRED** (arrow-key grid nav — enhancement, no house precedent for roving tabindex; documented) |
| cs | Focus survives re-render | `renderCsControls` updates `aria-pressed` in place; the locale switcher re-labels buttons in place (no rebuild) | PASS | unchanged |
| tly | Placement 3×3 grid | same plain-button + `aria-pressed` shape as cs | PASS (document); arrow-key nav **DEFERRED** (same why) | unchanged |
| tly | Controls vs empty-state gate | `#tly-controls` hides when the title is off; focus inside a hidden subtree is impossible because the gate flips only on selection change (explicit action), and the grid buttons are rebuilt only once at wire time | PASS (document) | unchanged |
| txe | Knobs | native inputs/checkboxes in `label.fld`/`label.chk`; no custom widgets | PASS | unchanged |
| tp | Browser rows | S75 shape shipped (`tabIndex`, Enter/Space, `dataset.tp` hand-back in `tpSelectRow`) | PASS | unchanged |
| tp | Row ▶ apply focus | **GAP:** identical to tt — the rebuilt list destroyed the activated ▶ button | **FIXED** | `tpApplyRow` hands focus back by `dataset.tp` key |
| tp | Filter box | `#tp-filter` is static markup; `renderTpBrowser` rebuilds only `#tp-list`, so the input keeps focus across every keystroke | PASS | unchanged |
| all | Keyboard traps / Escape | no card opens a dialog or overlay; the global Esc sweep (`wireKeys`) is untouched; no new surface for the S19-B sweep | PASS (document) | unchanged |

Pins: `S83: the two 3x3 position grids ride plain Tab-reachable buttons…`,
`S83: the row-apply paths hand focus back after the re-render…`.

## Dimension 2 — Screen-reader semantics

| Surface | Item | Before | Disposition | After |
|---|---|---|---|---|
| kt | Accessible names | select: `data-i18n-aria` + static `aria-label`; canvas: `role="img"` + translated `aria-label`; status: `aria-live="polite"` | PASS | unchanged |
| tt | List semantics | `#tt-list role="list"` + rows `role="listitem"`; status `aria-live`; preview lines deliberately silent (repaint per selection — the S59-B/S67 contract lives on the status line) | PASS | unchanged |
| cs | Grid semantics | `#cs-align role="group"` + `aria-label`; buttons carry `aria-label` + `aria-pressed`; `cs-burn-status`/`cs-warn`/`cs-status` all `aria-live="polite"`; karaoke scrub has `aria-label` | PASS | unchanged |
| cs | `cs-karaoke-warn` | no `aria-live`; it repaints on the **playhead** path (`on('playhead', …)` fires ~60 Hz) | **DEFERRED (deliberate)** — a live region there would spam at 60 Hz (the audit's own sentinel-guard rule); the karaoke state is also legible from the scrub slider + the styled preview. Documented; S83 pin asserts it STAYS aria-live-free | unchanged (pin-locked stance) |
| tly | Grid + canvases | `#tly-align role="group"` + `aria-pressed` buttons; preview canvas `role="img"` + label; `#tly-safe-overlay` `aria-hidden="true"` (view-only paint); warn/status `aria-live` | PASS | unchanged |
| tly | `tly-clamped` note | dynamic honesty note (anchor was moved) toggled sentinel-guarded; no `aria-live` | **FIXED** — it toggles on explicit gestures only (the rAF loop early-returns on the sentinel), so `aria-live="polite"` is safe and the note is the only carrier of the clamp fact | announced |
| txe | Slots + preview | checkboxes/inputs labeled; `#txe-stage role="img"` + label; warn/status `aria-live` | PASS | unchanged |
| txe | `txe-kinetic-note` | kinetic caveat toggled on selection change (explicit); no `aria-live` | **FIXED** | `aria-live="polite"` |
| tp | Rows + chips | `role="list"`/`listitem`; chips are text spans inside the listitem (readable); ▶/🗑 buttons carry `aria-label` | PASS | unchanged |
| tp | Caveat notes | `tp-kinetic-note` / `tp-cue-note` toggle on explicit actions (select/group/apply); no `aria-live` | **FIXED** | both `aria-live="polite"` |
| all | Static note lines | `.kt-note/.tt-note/.tly-note/.txe-note/.tp-note` are static explanatory copy | PASS — no live region needed (they never change at runtime) | unchanged |

Pins: `S83: the dynamic caveat/note lines announce…`.

## Dimension 3 — Contrast

| Surface | Item | Before | Disposition | After |
|---|---|---|---|---|
| all six | CSS color declarations | every `.kt-/.tt-/.cs-/.tly-/.txe-/.tp-` rule rides `var(--nc-*)` tokens (`--nc-text`, `--nc-text-soft`, `--nc-text-muted`, `--nc-border`, `--nc-border-strong`, `--nc-surface`, `--nc-accent-deep`, `--nc-status-warn`); zero hardcoded hex | PASS — machine-verified by the six pre-existing "CSS block is token-riding, motion-free and collision-free" tests (S77-B…S82-B), all green | unchanged |
| all six | Selection states | row/grid selected states ride the S67 `--nc-accent-deep` border step (the S75-audited ladder) | PASS | unchanged |
| kt/tly canvas | paint colors | `#17141C` backdrop + rgba strokes inside canvas paint | PASS (document) — canvas content mirrors preview.js's own backdrop/outline stance; not UI chrome, out of the token system by design | unchanged |

## Dimension 4 — Reduced motion

| Surface | Item | Before | Disposition | After |
|---|---|---|---|---|
| all six | CSS animation/transition | none added — every block header documents the S43/S67 stance ("the card's motion lives in the canvas/preview, never in CSS"); the universal `@media (prefers-reduced-motion: reduce)` collapse covers any inherited chrome | PASS | unchanged |
| kt | canvas preview LOOP | continuous rAF loop | **PASS (documented judgment call, essential)** — the loop IS the content: it previews the exact animation the creator picked (the card's reason to exist); it is not decorative motion. The tly/overlay loops are sentinel-guarded (repaint only on real change). No CSS motion was added anywhere | unchanged |
| tly | preview + overlay loops | rAF loops, sentinel-guarded repaint | PASS (document) | unchanged |
| txe | DOM preview | inline-style repaints on explicit gestures only; no loop | PASS | unchanged |

## Dimension 5 — zh-CN naturalness (346 family keys + 13 help rows reviewed)

House checks run: no ASCII straight quotes anywhere in the six families
(machine scan); no sprint/task tokens (`\bS\d{1,2}[A-C]?\b`, `task-\d+`) in any
family value (machine scan — `cs.hint` already dropped "S79-A"); the four S75
banned machine-translation markers (度量货币/携带意图/完整门类/缩小采样) absent;
「」（）—— punctuation throughout; research-N## citations are the established
house voice (dk.hint's "research N38" precedent), not token leaks.

Fixes made (values in place; S75 discipline — re-worded, never re-keyed):

| Key | Before (smell) | After |
|---|---|---|
| `txe.hint` | 动感文字标题 (third kinetic term) | 动态文字标题 (the ✨ card's term wins) |
| `txe.kinetic.note` | 此片段带有动感文字动画 | 此片段带有动态文字动画 |
| `tp.hint` | 五个文字**界面**… 预设的**界面**决定作用位置…标题侧的**界面**…字幕样式**界面**… **动效**按文档化映射走**传统**动画旋钮… **动力学**标题 | 五个文字**层面**… 预设的**层面**决定…标题侧的**层面**…字幕样式**层面**… **动画**按文档化映射走**经典**动画旋钮… **动态文字**标题 ("界面" = UI interface is a machine-translation smell for "surface"; 层面 is the natural term) |
| `tp.kinetic.fx` | 动力学动画 / 动力学标题 (×3) | 动态文字动画 / 动态文字标题 |
| `tp.save.kinetic` | 动力学动画 / 动画界面 | 动态文字动画 / 动画层面 |
| `tp.preview.surf.anim` | 落在标题**动效**上 | 落在标题**动画**上 — **传统旋钮 + kinetic 载体 kept verbatim: a pre-existing S82-B pin requires them (S75 lesson: never break a pin)** |
| `tp.filter.ph` | 按名称、描述或界面筛选 | 按名称、描述或层面筛选 |
| `tp.apply.nothings` | 没有可应用的界面 | 没有可应用的层面 |
| `tp.apply.title` | 预设的界面决定…界面未携带的参数 | 预设的层面决定…层面未携带的参数 |
| `tp.apply.done` | 已应用「{name}」—— {targets} (missing space) | 已应用「{name}」 —— {targets} (house spacing) |
| `tly.preview.note` | 留给后续的导出接线**冲刺** (internal sprint vocabulary leaked into user-facing zh) | 导出器保持原样 —— 这是留给后续版本的文档化接缝 (txe.kinetic.note's 留待后续版本 stance) |
| `cs.hint` | 新增参数（…）走烧录引擎消费的…模型 (flat) | …（…）**则**走…模型 (the contrastive particle the sentence wanted) |
| `help.row.textpresets` (zh) | 界面决定片段与字幕的目标划分；动效走传统旋钮 | 层面决定片段与字幕的目标划分；动画走经典旋钮 |

Unfixed, documented:
- **Kinetic terminology residual:** `tp.preview.surf.anim` must keep 传统旋钮
  (pre-existing pin). The rest of the app rides 经典 for "legacy" — the
  inconsistency survives in that one preview line. DEFERRED (pin-locked;
  reverting the pin is not an option per the fix discipline).
- **help.row.captionstyle card name:** the help row + its pinned `.keys` line
  say 「🎨 字幕样式」 while the card head reads 「🎨 字幕样式与烧录」.
  `zh['help.row.captionstyle.keys']` is PINNED by the S79-B test; changing the
  body alone would desync the pair. DEFERRED (pin-locked).
- Technical-detail lines ride raw engine ids in BOTH catalogs by design
  (`tp.preview.anim.detail`'s `{id}`, `tp.preview.style.detail`'s `{keys}`,
  `tp.preview.fx.detail`'s `{slots}` — the hex-colour stance; en identical).
  Documented, not a leak.

## Dimension 6 — i18n coverage

- `coverageReport()`: **3236 keys, 3236 translated, 100%, 0 missing** — re-run
  after every edit; the S82-B `pct === 100` pin and the i18n.test.mjs
  baseline pins all stand.
- Every literal `t('...')` key in the six sections resolves in BOTH catalogs —
  the pre-existing section-scoped extraction tests (S77-B/S78-B/S79-B/S80-B/
  S81-B/S82-B) all pass; the S83 audit edit added two literal fallback keys
  (`tly.halign.center`, `tly.valign.middle`) inside the S82B section — both
  resolve in both catalogs (asserted by the new S83 layout-detail pin).
- S83 pin: `S83: the coverage bar stands at 100% after the audit round`
  (total ≥ 3236).

## Dimension 7 — Consistency sweeps

| Item | Before | Disposition | After |
|---|---|---|---|
| Empty states | tt/tp: filter empty notes (`.tt-empty`/`.tp-empty`, same shape + copy pattern); tly/txe: activation-gate empty notes (same copy pattern "…本卡片绝不隐式创建标题"); kt: none needed (select always populated); cs: none needed (project-level, always live) | PASS | unchanged |
| Warn rows | cs/tly/txe/tp: identical shape — `--nc-status-warn` row, first message verbatim + `(+N)` tail, toast announces | PASS | unchanged |
| tt warn channel | tt has NO inline warn row — warnings ride toasts only | PASS (document) — deliberate: the tt section cites the S71-B `cm.sample.warn` toast precedent in its own comments; inline warn row deferred as an enhancement (markup + render addition beyond polish scope) | unchanged |
| Dev hooks | all six: `get*Session` + action hooks, all riding ABOVE `ingestLoudnessMeasure` (the S62-B/S71-B way), none carrying setClipProp | PASS | unchanged |
| Help rows | all six cards have `help.row.*` + `.keys` pairs; zh fragment style (no terminal 。) machine-asserted per family; zh `.keys` all 「工作室面板 → …」/「字幕面板 → …」 | PASS | unchanged |
| en help `.keys` shape | **GAP:** S77-B/S78-B shipped "Studio · ✨/🔤 …" while S80-B/S81-B/S82-B shipped "Studio panel · …" | **FIXED** | en `help.row.kinetic.keys` / `help.row.texttemplates.keys` now "Studio panel · …" (zh pins untouched) |
| README bullets | each card's bullet matches what shipped (cards, carriers, undo contract, seams, dev hooks all verified against the code) | PASS | unchanged |
| CSS namespaces | each block's collision-guard comment + the six token-riding tests stand | PASS | unchanged |

## Dimension 8 — Friction re-measure (primary flow walk: open → pick → preview → apply → undo)

| Surface | Walk | Notes |
|---|---|---|
| kt | open → pick from 7-group select → watch canvas loop → 💧 apply | frictionless; no-clip and bad-id paths toast with guidance; status line announces the result |
| tt | open → filter by category → browse groups → row select previews the patch → 💧 apply (or row ▶) | frictionless; **fixed:** keyboard focus loss on row-▶ apply; save-capacity + kinetic-capture caveats toast instead of silently dropping |
| cs | open → base preset or knobs (live commit) → \an grid → burn mode/format → refusal shows engine message + one-click SRT fix → karaoke honest (no-word-timings case stated) | frictionless; refusal never silent; empty-margin inputs mean auto with placeholder guidance |
| tly | select titled clip → grid/margins/knobs (live commit) → safe-zone overlay paints on preview → clamped note explains anchor override | frictionless; activation-gate empty state names the reason; no implicit title creation |
| txe | select titled clip → toggle slots → DOM sample previews honestly (labeled CSS approximations) → kinetic caveat shows live | frictionless; off-slot knob edit flips the slot on — the engine quirk is documented in the section header and the values persist canonically |
| tp | open → group picker (track select live only in track mode) → filter → browse families → preview composes through the SAME engine call the apply rides → 💧 apply to group → count line names titles vs cues | frictionless; **fixed:** keyboard focus loss on row-▶ apply; **fixed (code):** `tp.preview.layout.detail` rode raw engine ids — a zh locale read "left × top" inside a Chinese line; it now rides the S80B label maps (左 × 上 in zh, byte-identical in en) |

Error paths verified surfaced on every surface: no-clip / no-select /
no-group / unknown-id / empty-library-file / corrupt-library / save-cap /
save-no-name / junk-normalizer — all toast or inline-warn, none half-apply,
none silent.

---

## Summary

- **Fixed: 8** — tt row-apply focus hand-back; tp row-apply focus hand-back;
  tly-clamped / txe-kinetic-note / tp-kinetic-note / tp-cue-note aria-live
  (4); tp layout-detail alignment-pair localization; en help `.keys`
  "Studio panel ·" unification; **13 zh-CN value rewrites** (dimension 5) +
  1 en value pair (the two `.keys` lines).
- **Deferred: 5** — cs/tly grid arrow-key navigation (house precedent is
  plain buttons; enhancement); cs-karaoke-warn aria-live (60 Hz playhead
  spam — deliberate silence, pin-asserted); tp.preview.surf.anim 传统旋钮
  residual (pin-locked); help.row.captionstyle short card name (pin-locked
  `.keys`); tt inline warn row (toast precedent cited in code).
- **Coverage:** 3236/3236 = 100%, 0 missing (re-run post-fix).
- **Tests:** 485 pass / 0 fail (baseline 478 + 7 new S83 pins). Baseline for
  the task brief's "ui-wiring+i18n+textpresets was 348" refers to that
  three-file subset at S82-B close; the eight-file suite ran 478 before the
  audit edits and 485 after.
- **Census re-run (unchanged, comment-stripped counts):** S82B→S81B = 1
  setClipProp (+1 pushHistory, +1 emit — the S82-B slice), S81B→S80B = 1,
  S80B→S78B = 1, S78B→S77B = 1 (holds the zero-site S79B section; its 2
  pushHistory/2 emit are the pre-existing cs write paths), S77B→S69B = 2,
  S71B→EOF = 2. All six decorated markers unique.

## Reviewer double-checks

1. `node --test tests/ui-wiring.test.mjs tests/i18n.test.mjs
   tests/kinetictext.test.mjs tests/texttemplates.test.mjs
   tests/subtitlestyle.test.mjs tests/textlayout.test.mjs
   tests/texteffects.test.mjs tests/textpresets.test.mjs`
   → 485 pass, 0 fail, zero "not ok".
2. `node tests/check-syntax.mjs` → all files parse.
3. `git status --short` + `git diff --numstat` → ONLY the seven scoped files
   (renderer/js/app.js, renderer/index.html, renderer/css/style.css — note:
   style.css ended UNTOUCHED, the audit found no CSS defect — renderer/js/i18n.js,
   tests/ui-wiring.test.mjs, docs/product/AUDIT-S83.md).
4. Coverage re-run → 100% (3236 keys).
5. Census re-run → every band count unchanged (table above); the S83 census
   pin re-asserts it in-suite.
6. Spot-check the zh terminology unification: search renderer/js/i18n.js for
   动力学 / 动感文字 / 冲刺 → zero hits in the six families; 传统旋钮 survives
   exactly once (tp.preview.surf.anim, pin-locked).
7. Confirm no pre-existing pin was edited: the S83 additions are
   append-only at the tail of tests/ui-wiring.test.mjs; `git diff` on the
   test file shows pure appends.
8. Confirm the S75 lesson held: no fix required a pin revert — the two
   pin-locked residuals (传统旋钮, captionstyle .keys) were documented as
   deferrals instead of fighting the pins.