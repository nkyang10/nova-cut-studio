# AUDIT-S115 — phase-14 polish + audit round 11 (task-175)

Sprint 115 (phase 14 "Review & Delivery", pre-v2.12.0 release gate). Round-11 audit
of the three phase-14 GUI surfaces — 💬 Review walkthrough (S112-B, baa801c), 🎯
Delivery specs (S113-B, 6979da5), 📦 Archive bundles (S114-B, b601eb7) — through
the round-11 lenses: keyboard reachability, screen-reader labels, focus
management, contrast of the new inks, prefers-reduced-motion, error
identification (3.3.1) + the es/pt-BR/hi naturalness review of the S112/S113/S114
key families (the S102 glossary discipline) + the BACKLOG-POOL candidate verdicts.
House method: the S83/S91/S99 audit-table pattern — **item → before →
fixed/already-ok/deferred (+why) → after**.

Method note: every claim below is machine-checkable. The 4 new S115 pins appended
to `tests/ui-wiring.test.mjs` (all two-arg `test(name, fn)`) carry the
walkthrough label-sync + segbtn aria-pressed + focus-hand-back bundle, the
timeline ruler-ink recompute (the S43/S45/S46 pattern), the es/pt-BR/hi
glossary-discipline scan + coverage re-assert, and the phase-14 chip/pill
contrast recompute (the S46/S51 pattern). No pre-existing pin was edited;
`renderer/index.html`, `renderer/css/style.css`, `renderer/js/mediaorg.js`,
`tests/i18n.test.mjs`, `tests/localedata.test.mjs` and `README.md` ended
UNTOUCHED this round (the audit found no markup/CSS/README defect and the
coverage machinery needed no adjustment — the S83/S91/S99 precedents). The
round-11 i18n pass moved VALUES ONLY in es/pt-BR/hi — the en/zh catalogs did not
move, so the en/zh hash baseline (the S102 anti-regression pin) needed NO fifth
re-baseline and every count literal (3756) stands. Engines (feedback.js,
deliveryspecs.js, archivebundle.js), main.js, preload.js, store.js, validate.js,
localedata.js, accessibility.js, hctokens.js, feedback.js: READ-ONLY all sprint
(engines/IPC frozen for polish — needed changes are reported, never made).

---

## Dimension 1 — Keyboard operability

| Surface | Item | Before | Disposition | After |
|---|---|---|---|---|
| walkthrough | ⏮ / ⏭ buttons | native `<button>`s in the `.rvw-bar` with `data-i18n-aria` + `data-i18n-title` + title in the markup (S112-B shipped them so; pinned at the S112-B Esc/focus pin) — Tab-reachable by construction | PASS (already-ok) | unchanged |
| walkthrough | **the dialog playhead label across a jump** | **GAP (round-11 finding):** the walkthrough (⏮/⏭) and the row's own Jump both ride `rvJumpToPin` → `setPlayhead`, but NEITHER path rebuilds the list (the `'change'` subscriber only fires on store events) — the dialog's "New comment at the playhead" label (`#rv-playhead`, timecode + frame index) went STALE between re-renders: walk to a pin, the dialog still showed the old frame — the frame-anchoring promise (N62) broken on exactly the surface that promises it | **FIXED** | `rvJumpToPin` refreshes `#rv-playhead` IN PLACE after the seek (same `t('review.playhead.frame')` expression as the list render; no list rebuild, so no focus hand-back needed on the jump path — the S91/S99 hand-back machinery stays on the status path where the rebuild actually happens) |
| walkthrough | segmented status buttons | native `<button>`s (`sb.type = 'button'`), Tab order = DOM order, Enter/Space native; the status write rides store `setCommentStatus` (ONE history step) | PASS | unchanged |
| review rows | **focus across the status re-render** | S112-B shipped the hand-back: the capture (`hadFocus`) rides BEFORE the write (the `'change'` subscriber rebuilds the list synchronously — the pressed button is replaced at that moment), the restore re-finds the same pin's same button by its `data-pin`/`data-status` attributes after the rebuild | PASS (already-ok — now PINNED: the round-11 pin locks the capture + `again.focus({ preventScroll: true })` lines, the S91/S99 precedent) | unchanged |
| review rows | delete (✕) focus hand-back | the ✕ click removes the pin + rebuilds the list — the focused ✕ is destroyed, focus falls to `<body>` | **DEFERRED (documented)** — the S99 house-wide class: `deleteMacroEntry`/`renameMacroEntry` and EVERY library surface share it; a review-row-only fix would be inconsistent, a house-wide fix is beyond this sprint's scope; the S19-B fallback landing is sane — not a trap | unchanged |
| review modal | modal skeleton | `role="dialog"` + `aria-modal` + `data-i18n-aria`; the S19-B MutationObserver adopts the `.modal` root (focus in / Tab trap / restore); the wireKeys Esc sweep line rides (pinned); no `data-autofocus` — the S19-B first-visible-focusable fallback lands on the ✕ close (the safe default; the dialog is read-mostly) | PASS (document) | unchanged |
| delivery | platform select + apply button | native `<select>` (`#exp-platform`, options runtime-built from the registry) + native `<button>` (`#exp-conform-apply`) — Tab-reachable; the conformance chips are read-only spans (title + aria-label), correctly NOT Tab stops (nothing to activate) | PASS | unchanged |
| delivery | pack spec selects | native `<select>`s on the pack targets (`#pp-spec-<id>`), one per spec-mapped video target; null-mapped targets show no affordance (documented honesty) | PASS | unchanged |
| archive | dialog actions | 📦 Create / 🔄 Refresh / Done — native `.tbtn`s; the bundle rows' ↩ Restore buttons are native (`restore.type = 'button'`, pinned); the report's per-row relink buttons + 🔗 Relink hand-off are native | PASS | unchanged |
| archive | modal skeletons | both dialogs ride the house skeleton (`.modal` root + `role="dialog"` + `aria-modal` + `data-i18n-aria` + `.modal-box` + ✕ + `.modal-actions`); the wireKeys Esc sweep carries BOTH lines (the report is a focused session — a sweep close discards nothing, the bundle stays on disk); no `data-autofocus` — the fallback lands on the ✕ (safe default); the relink hand-off (close report → open wizard) rides the S19-B stack chain | PASS | unchanged |
| all | keyboard traps / native dialogs | the dialogs ride the S19-B Tab trap + Escape + focus stack; ZERO confirm()/prompt() sites in the phase-14 span (the S112-B/S113-B/S114-B census pins re-assert) | PASS | unchanged |

## Dimension 2 — Screen-reader semantics

| Surface | Item | Before | Disposition | After |
|---|---|---|---|---|
| walkthrough | segmented controls | `aria-pressed` on the active button of every row's trio + `aria-label` ("Set status: {status}") + title on all three — the pressed state is announced, never colour alone | PASS (already-ok — now PINNED by the S115 bundle pin) | unchanged |
| walkthrough | progress pill | `#rvw-progress` carries `role="status"` (the polite live region rides) — every summary recompute announces | PASS (pinned at S112-B + re-pinned S115) | unchanged |
| walkthrough | the playhead label across a jump | the label updates in place (the Dimension-1 fix) but is NOT a live region — the walk step itself announces nothing beyond the named buttons + the progress pill | **DEFERRED (documented)** — making `#rv-playhead` a live region risks redundant re-announcements on EVERY list re-render (the label re-sets on status changes too); the SR path for the walk is: named buttons ("Next pin") + the role=status progress pill + the visual readout; a guarded-set live-region pattern is a future round's design call | unchanged |
| review rows | list semantics | `#rv-list` `role="list"` + every row `role="listitem"` (S17 + S112); the status chip + the frame index + the timecode ride as TEXT in the head (the S93-B chip language — never colour alone) | PASS | unchanged |
| delivery | conformance chips | every chip rides `aria-label` ("{dimension} — {verdict}") + title = the engine's detail key translated (`t(check.detailKey, check.params)`) — the verdict is announced, the detail is one hover away (the S93-B tooltip stance); the strip host carries `role="group"` + `data-i18n-aria` | PASS | unchanged |
| delivery | pack report line | `#pp-conform` rides `aria-live="polite"` — the counts re-announce on every spec change | PASS | unchanged |
| archive | bundle list rows | `#ab-list` `role="list"` (pinned) + every row `role="listitem"` + a composed `aria-label` ("{name}, {size}, modified {when}", pinned) — the versions-dialog geometry carries the semantics | PASS | unchanged |
| archive | the validation report | `#ar-body` rows are plain `.arc-line` divs — no list semantics; the ok/not-ok banner + the section heads (counts) + the dest line ride as text, read in document order on open (focus lands inside the modal) | **DEFERRED (documented)** — the S91/S97-B compact-report stance: the pxio import report (the closest precedent) is read by navigation on open + announces the preview→final swap live; the archive report renders BEFORE the modal opens (no swap while open), the heads carry the counts, and the rows are few — a list walk adds ceremony, not information | unchanged |
| archive | async status lines | `#ab-status` + `#ab-list-status` ride `aria-live="polite"` (the S19-B async-status pattern; the loading/empty/failed states announce) | PASS | unchanged |
| all | error identification (3.3.1) | the throw-channel toasts name the failing surface + carry the engine/main message (`Archive failed: {message}` / `Restore failed: {message}` / `Could not list bundles: {message}` / `Preview failed: {message}`); the status lines (polite live) carry the same text; the validation report names every row (missing/extra/mismatch + the version stance); the unsaved hint names the precondition (save first, Ctrl+S); the engine warnings ride VERBATIM under the Diagnostics head (the S89-B precedent) — nothing silent, nothing half-acting | PASS | unchanged |
| all | dev hooks | the ?dev=1 hook blocks (getArchiveSession/archiveOpenNow/archiveCreateNow/archiveRestoreNow above getReviewWalkSession/rvSetStatusNow/rvWalkStepNow/rvSheetChipsNow above getDeliverySession/deliverySetPlatformNow/deliveryApplyNow/getPackSpecSession/ppSetSpecNow) UNTOUCHED — the adjacency pins re-assert the chain + the zero-setClipProp hook lines | PASS | unchanged |

## Dimension 3 — Contrast

The round-11 measurement used the S103 accessibility engine's math
(`accessibility.js` `contrastRatio`/`composite` — the same WCAG 2.x relative-
luminance formula the S43/S45/S46/S51 pins ride). Every phase-14 text pair was
measured on its REAL ground; the numbers below are the measured ratios.

| Surface | Item | Measured | Disposition |
|---|---|---|---|
| walkthrough | `.rvw-progress` text (`--nc-text-soft` on `--blush-100`, 10.5px) | 5.16 | PASS |
| walkthrough | `.rvw-progress-done` (`--nc-status-ok` on `--mint-100`) | 4.75 | PASS (rides the S51 status token) |
| walkthrough | `.rvw-frame` / `.rvw-status-open` (`--nc-text-muted` on `--blush-50` rv-row / on white) | 4.84 / 5.34 | PASS (the S46 muted pair clears every real ground) |
| walkthrough | `.rvw-status-done` (`--nc-status-ok` on `--mint-100`) | 4.75 | PASS |
| walkthrough | `.rvw-segbtn` unpressed (`--nc-text-soft` on white, 10px) / pressed-open (`--nc-text` on white) / pressed-done (`--nc-status-ok` on white) | 6.28 / 10.30 / 5.41 | PASS |
| walkthrough | the open chip's `--nc-border` (`--line` #FFE1EF) border on white | 1.22 (non-text) | PASS (classification) — 1.4.11 governs "graphical objects REQUIRED to understand the content"; the chip's state rides the WORD (5.34), the border is the decorative container outline (the house-wide line-border language — `.rv-row` borders, modal borders, the S93-B neutral chip stance). Not a sole indicator |
| delivery | the `.dk-chip` trio via HEALTH_CHIP_STYLE (ok 4.75 on mint-100 / warn 4.77 on butter-100 / fail 4.76 on #FFE3E3, 9.5px) | re-measured | PASS — the S51 tokens ride unchanged (the S51 pin recomputes them) |
| delivery | `.dsv-report` (`#pp-conform`, `--nc-text-soft` on white, 11px) | 6.28 | PASS |
| archive | `.arc-head`/`.arc-warn` (`--nc-text-muted` on white modal body, 11px) | 5.34 | PASS |
| archive | `.arc-ok` (`--nc-status-ok` on white, banner 11.5px) / `.arc-bad` (`--nc-status-fail` on white) | 5.41 / 5.76 | PASS |
| archive | `.arc-line` default ink (`--nc-text` on white) | 10.30 | PASS |
| archive | `.vs-row-sub` (`--nc-text-muted` on blush-50 row / white hover, 10.5px) | 4.84 / 5.34 | PASS |
| archive | `.export-summary` status rows (`--nc-text-soft` on the blush-50→white gradient worst ground, 11.5px) | 5.70 | PASS |
| review rows | the pre-existing S17 `.rv-time`/`.rv-ann-chip` (`#7C3FB8` on the rgba(176,111,224,.14) chip over blush-50) | 5.09 | PASS (reference measurement — S17 ink, untouched) |
| token discipline | the `.rvw-*`/`.dsv-*`/`.arc-*` blocks | ZERO ad-hoc hex (the three "namespaced at EOF + no new motion" pins re-assert; the `.arc-*` pin machine-scans for hardcoded hex; the dsv chips ride HEALTH_CHIP_STYLE inline — the S51-audited status tokens) | PASS |
| **timeline canvas** | `COLORS.rulerText` #8A7B93 on white (the ruler timecodes 10px + the TRACKS header 9.5px) | **3.94 FAIL** (the pre-S46 `--muted` value — the canvas twin S46 left behind; S46's scope was style.css ONLY) | **FIXED** — rides the S46 house pair EXACTLY (#8A7B93 → #74667C, hue-locked lightness-only): **5.34** on the white ruler band + **4.94** on the #FFF3F8 zone-glyph buttons; the S115 pin recomputes both (the S43/S45/S46 pattern). See the backlog verdict (a) below |
| timeline canvas | marker label chip `#3E7BB8` on the rgba(111,179,242,.16) ground (9.5px) | 3.94 FAIL | **DEFERRED (documented)** — a text-class residual, but NO documented house pair exists for the blue (an invented hue-locked variant + an LOD-tier visual review = not "provably cheap"); a future ink-sprint ticket |
| timeline canvas | clip badge ink `rgba(74,59,82,.72)` on the video light stop (9.5px) | 3.65 FAIL | **DEFERRED (documented)** — same class: an alpha change shifts the badge's visual weight (a design call, not a token swap) |
| timeline canvas | `kfDim` rgba(74,59,82,.5) on lane (graphic) / `sceneTick` rgba(142,102,214,.6) on white (graphic) / marker flag #6FB3F2 on white (graphic) | 2.59 / 2.21 / 2.23 (1.4.11 ≥3:1) | **DEFERRED (documented)** — graphic-class residuals; the marker flag is the S8 brand sky token (a brand-ink design decision, not polish); all three ride the LOD gates + the selection/border carries the state redundantly |

## Dimension 4 — Reduced motion

| Surface | Item | Before | Disposition | After |
|---|---|---|---|---|
| all three | CSS animation/transition | the three blocks claim motion-free in their headers — VERIFIED: zero `transition`/`animation`/`@keyframes` in the `.rvw-*`/`.dsv-*`/`.arc-*` stripped blocks (the three "namespaced at EOF" pins machine-enforce it); the universal `@media (prefers-reduced-motion: reduce)` collapse (style.css, the S8 block) covers the inherited modal chrome (fadeIn/popIn) | PASS | unchanged |
| walkthrough | repaint cadence | the list + the pill + the label repaint on action/store/locale events only — text, not motion; the playhead seek is a functional state change (the preview/timeline already move for every mouse user) | PASS | unchanged |
| archive | create/restore progress | rides the status line + toasts (text), never a progress animation | PASS | unchanged |

## Dimension 5 — es/pt-BR/hi naturalness (the S112/S113/S114 families, round 11)

House checks run (machine + read): every family value in es, pt-BR and hi was
read in full against the S102 glossaries (%TEMP%\s102\GLOSSARY-es.md /
GLOSSARY-pt.md / GLOSSARY-hi.md) — fixed terms exact, no calques, house
punctuation per locale, brand tokens untranslated, no sprint/task tokens. The
en/zh catalogs are the hash-pinned reference and did not move. 20 value fixes
fixed in place (S75/S83/S91 discipline — re-worded, never re-keyed; the
placeholder sets ride en exactly, verified by the S112-B/S113-B/S114-B
placeholder pins + the re-run).

### es fixes (8)

| Key | Before (smell) | After |
|---|---|---|
| `archive.restore.title` | Extrae "{name}" y **validarlo** contra su manifiesto — imperative + infinitive coordination is UNGRAMMATICAL | Extrae "{name}" y **validalo** contra su manifiesto (the tú pair) |
| `archive.report.relink.title` | **Pásale** al flujo… — a voseo blend in a tú-form catalog (the glossary: tú throughout, NEVER the voseo/usted forms) | **Pasa** al flujo… |
| `delivery.conform.resolution.offtier` | fuera de los **tiers** de tamaño — the raw EN loanword; the house es tier term is nivel (the S86-B scale rows: "Nivel LOD") | fuera de los **niveles** de tamaño |
| `delivery.conform.resolution.fail` | los **tiers** de tamaño (same) | los **niveles** de tamaño |
| `delivery.conform.quality.warn` | un **tier** por debajo (same) | un **nivel** por debajo |
| `delivery.conform.quality.unknown` | Ningún **tier** de calidad (same) | Ningún **nivel** de calidad |
| `delivery.conform.audio.unknown` | no lleva un códec … tampoco **trae** campo — the lleva/trae drift WITHIN one sentence; the house carries "lleva" (tp.save.kinetic "lleva solo un id", tt.save.kinetic, mcp.row.note.library "cada rechazo lleva su motivo") | no lleva un códec … tampoco **lleva** campo |
| `archive.unsaved.hint` | planificará entonces **contra** la lista — "plans against" calque (no es structure) | **se planificará entonces a partir de** la lista |

### pt-BR fixes (10)

| Key | Before (smell) | After |
|---|---|---|
| `delivery.apply.title` | **Ajusta** os seletores — tu-form; the glossary mandates the você imperative (third-person singular) | **Ajuste** os seletores |
| `review.sheet.chips.title` | **Coloca** um chip — tu-form | **Coloque** um chip |
| `archive.create.title` | **Cria** o pacote — tu-form; the family's OWN list.empty rides the vous form ("crie um acima") | **Crie** o pacote |
| `archive.restore.title` | **Extrai** "{name}" e **valida** contra o manifesto — tu-form + the object dropped (en: "validate it") | **Extraia** "{name}" e **valide-o** contra o manifesto |
| `delivery.conform.resolution.offtier` | fora dos **tiers** de tamanho — the raw EN loanword; the house pt tier term is nível (the S86-B scale rows: "Nível de LOD") | fora dos **níveis** de tamanho |
| `delivery.conform.resolution.fail` | dos **tiers** de tamanho (same) | dos **níveis** de tamanho |
| `delivery.conform.quality.warn` | um **tier** abaixo (same) | um **nível** abaixo |
| `delivery.conform.quality.unknown` | Nenhum **tier** de qualidade (same) | Nenhum **nível** de qualidade |
| `delivery.conform.audio.unknown` | não **leva** um codec … também não **traz** campo — the leva/traz drift within one sentence (no pt house precedent for "leva" = carry) | não **traz** um codec … também não traz campo |
| `archive.unsaved.hint` | planejará então **contra** a lista — "plans against" calque | **será planejado então a partir da** lista |

### hi fixes (2)

| Key | Before (smell) | After |
|---|---|---|
| `archive.intro` | हर एंट्री की उसके मैनिफ़ेस्ट **के विरुद्ध** जाँच करता है — विरुद्ध is book Hindi (the glossary voice: everyday UI Hindi, NOT Sanskritized); the family's OWN restore.title rides "उसके मैनिफ़ेस्ट से जाँचें" | हर एंट्री की उसके मैनिफ़ेस्ट **से** जाँच करता है |
| `archive.unsaved.hint` | पहले प्रोजेक्ट सेव करें (Ctrl+S)**.** — an ASCII period where en has its terminal punctuation; the house hi pattern is the danda mirror (disk.unsaved.hint + versions.unsaved.hint both ride "(Ctrl+S)।") | पहले प्रोजेक्ट सेव करें (Ctrl+S)**।** |

### Unfixed, documented (judgment calls)

- **es/pt "orientación"/"orientação" (piso/banda de …) ×6+×6** — the standard
  dictionary translation of "guidance", consistent across both families; no
  house drift, no structural calque. Kept.
- **es/pt "apuntar X a Y"** (the relink titles) — mirrors en's own informal
  "point library media at replacement files"; consistent across es/pt/hi (hi
  rides "पॉइंट किया जा सके"). A cross-locale rework would be churn. Kept.
- **es/pt "legendar"** (help.row.reviewwalk) — RAE verbs, consistent across
  locales; the family's checkbox titles ride the plainer "Pon/Coloque un chip".
  Kept.
- **es/pt/hi button labels "Paquetes"/"Pacotes"/"बंडल"** (en "📦 Archive") —
  the native archive words collide with "File" (es Archivo, pt Arquivo); the
  trio consistently rides the artifact noun and the tooltip/title carries the
  full term ("Paquetes de archivo" / "Pacotes de arquivo" / "आर्काइव बंडल").
  Kept (family-consistent).
- **es "chincheta"** — rides the S17 house review term (review.addpin/pins)
  exactly. PASS.
- **pt "órfãs"** (help.row.archive "a contagem de órfãs") — rides the house pt
  precedent (media.disk.title, health.value.media, health.open.disk.title all
  ride "órfãs" for orphan MEDIA — mídia is feminine). PASS.
- **hi "टियर्स"** — rides the house hi tier precedent (LOD टियर: the scale +
  health families); es/pt moved to nivel/nível because THEIR houses ride
  nivel/nível — each locale rides its own house term. PASS.
- **hi "अज्ञात" ×2** (container.unknown / audio.unknown) — rides
  relink.kind.unknown = 'अज्ञात' (the house unknown-KIND token); the glossary's
  anti-Sanskritization voice yields to the established product term. Kept.
- **hi "ध्यान दें"** (verdict.warn + the pack report) — rides
  health.status.warn = 'ध्यान दें' + mem.sev.warn (the house warn word). Kept.
- **hi "उपयोगयोग्य" ×3 / "चक्कर लगाता है" ×2 / "मंज़िल" / "सेव करें"** —
  consistent coinages / everyday forms / house precedents (the disk + versions
  unsaved hints ride "सेव करें (Ctrl+S)।" exactly). Kept.
- **es/pt help.row.delivery "✨ Aplicar sugerencia/sugestão explícito (nunca
  silencioso)"** — mirrors en's compressed structure ("an explicit ✨ Apply
  suggestion (never silent)"); the masculine default rides the implicit button
  noun. Kept (minimal-touch).
- **OUT-OF-SCOPE drift observed (documented, not fixed):** pt
  `disk.selectorphans.title` mixes the tu-form "Seleciona" with the vous
  "marque/avalie/remova" in ONE string — an S18-era family outside the
  phase-14 scope; a future round's candidate.

## Dimension 6 — i18n coverage

- `coverageReport()`: **3756 keys, 3756 translated, 100%, 0 missing — for EVERY
  one of the five catalogs** (en, zh-CN, es, pt-BR, hi) — verified by direct
  re-run before AND after the value pass (the S115 pin re-asserts it in-suite).
- The round-11 pass ADDED no keys and deleted none — the 20 fixes are
  value-only in place (the placeholder sets ride en exactly; the key order of
  every catalog is untouched). The en/zh catalogs did not move, so the en/zh
  hash baseline needed NO fifth re-baseline (the S102 anti-regression stance
  holds), and every count literal in `tests/i18n.test.mjs` (3756) +
  `tests/localedata.test.mjs` stands UNREFRESHED.
- Every literal `t('...')` key + every `data-i18n*` key on the phase-14
  surfaces resolves in all five catalogs (the S112-B/S113-B/S114-B family pins
  + the S102 shape validation re-assert: 0 missing, 0 extra, identical key
  order).

## Dimension 7 — Consistency sweeps

| Item | Before | Disposition | After |
|---|---|---|---|
| Toolbar stack | 📦 Archive rides the mini-toolbar directly beside 📦 Disk, before 🕘 Versions (the media-org trio — the archive packs exactly what the disk report measures) | PASS (the adjacency pin stands) | unchanged |
| Modal conventions | both archive dialogs ride the house skeleton (role=dialog + aria-modal + data-i18n-aria + .modal-box + ✕ + .modal-actions); the safe-default autofocus split is consistent (read-mostly dialogs → the ✕ fallback); the review modal's S112-B upgrade rides the S17 skeleton | PASS | unchanged |
| Help rows | the phase-14 trio rides the roster directly under the phase-12 trio: delivery → reviewwalk → archive (the registration order — PINNED at the S112-B/S114-B roster pins; the order is the registration sequence, not the sprint-number sequence; reordering would break two pins for zero user-facing gain) + the `.keys` variants ride the compact "where to find it" line in all five catalogs | PASS (document) | unchanged |
| README bullets | all three phase-14 bullets exist, archive on top (the two order pins stand), each verified against what shipped (the preview-over-disk-rows + orphan count, the default create home, the list rows, the restore report + relink hand-off; the segmented status + cyclic walk + frame anchoring + sheet chips; the picker + badge strip + explicit apply + pack selects + report line) | PASS | unchanged (README.md ended UNTOUCHED — the bullets were already accurate) |
| Documentation stance | the archive intro + the create tooltip + the help row + the README bullet all state the SAME stance (one deterministic local file, the default home documented, delete deferred — no main-side handler); the delivery stance (conformance visible before render, apply never silent) is coherent across the help row + the tooltips + the README | PASS | unchanged |
| Dev-hook naming + adjacency | the S114B hook block → S112B hook block → S113B hook block → S97B hook block chain (the newest-on-top slots, all pinned); zero setClipProp in the hook blocks; the round-11 app.js edit rides the S112B section BODY (rvJumpToPin), above every hook block — every span-budget pin re-runs green (417/417) | PASS | unchanged |
| CSS namespaces | the .rvw-*/.dsv-*/.arc-* blocks ride EOF with the collision census + zero-new-motion pins; style.css ended UNTOUCHED this round | PASS | unchanged |
| Engine-data verbatim zones | the conformance detail keys translate through t() at render (the engine carries no user-facing text — the I18N discipline); the archive engine warnings ride VERBATIM (the S89-B precedent); the pack report counts compose with t() | PASS | unchanged |

## Dimension 8 — Friction re-measure (primary flow walks in code)

| Surface | Walk | Notes |
|---|---|---|
| review | open → walk → status → jump → sheet | frictionless; ⏮/⏭ step the engine's cyclic order (wrap; a lost cursor restarts with a toast; an empty pass toasts — never a dead click); every status click is ONE undo step + explicit (the walk NEVER auto-marks) + the focus survives the re-render; **fixed:** every jump now refreshes the dialog's frame label in place (the round-11 fix — the walk's feedback is complete: the playhead lands, the label shows the frame, the pill counts); the sheet-chips checkbox is opt-in (the classic sheet stays the engine-pinned default) |
| review | error paths | empty-text add warns; the pin cap toasts with the max; parse failures toast the engine's reason (+ the extra errors, capped); read failures toast; the cap-exceeded truncation warns; junk statuses degrade to open (the engine's conservative bucket, mirrored) — none silent |
| delivery | pick platform → badges → apply → pack | frictionless; the badge strip recomputes over EVERY relevant select change (platform/format/resolution/fps/quality + the custom W/H) — conformance is visible before any render burns time; the apply is explicit (one click lands the suggested shape, the fps snaps onto the 24/25/30/60 ladder, a toast confirms — never silent); the pack report counts only spec-carrying video targets (null-mapped targets honestly show no affordance; junk picks degrade to "not checked", never a fabricated verdict); legacy pack behavior byte-stable (the plan/queue paths never read the selects) |
| delivery | error paths | the engine's unknown verdicts degrade honestly (the detail keys say "cannot be checked — never fabricated"); the fps ladder has no dead ends (the nearest-option rule + option order breaks ties) |
| archive | open → preview → create → list → restore → report | frictionless; the preview rides planArchiveBundle over the disk-report rows (unsaved → the precondition hint; a plan throw → the status line + the honest message); create guards the double-click, disables the button, rides the progress toast + status line, failure → the bad toast + status + the button re-enables; the list rides loading/empty/failed states; restore rides the default dest (collision-suffixed main-side) + the honest report (banner + rows + version-warn + the relink hand-off gated on missing MEDIA only); the per-row relink says so when the entry has no match in the current library (never a fake relink) |
| archive | error paths | every throw-channel catch names the surface + carries {message} (capped at 200 chars); the unsaved path toasts + hints; the list failure rides the polite status line; Esc closes both dialogs without discarding anything (the bundle stays on disk) — no native confirm/prompt anywhere |

## BACKLOG-POOL verdicts (PHASE6-15-PLAN.md §Known backlog)

### (a) timeline.js canvas-ink AA darkening (S43 deferral #1) — PARTIALLY ABSORBED + remainder deferred WITH evidence

The S43 deferral note (ROADMAP-S45-52.md §research item 1) named exactly two
ink classes: the beat ticks (#CDB4FF, 1.2–1.8:1) + the suggestion-diamond
strokes (2.35–4.18:1). **Both shipped in S45** (task-83, commit 2cf7b8f:
COLORS.beat → #3107a3, the suggestion diamonds → the S43 badge inks by
identity; the timeline-lod.test.mjs S45 ratio pins lock them; the current
COLORS values confirm). The PHASE6-15-PLAN pool entry is STALE — the named
items are done.

The round-11 audit measured the RESIDUAL canvas inks (the table above): the
text-class failures are rulerText 3.94, the marker label chip 3.94, the clip
badges 3.65; the graphic-class (1.4.11) residuals are kfDim 2.59, sceneTick
2.21, the marker flag 2.23.

- **ABSORBED (provably cheap + pin-safe):** `COLORS.rulerText` #8A7B93 →
  #74667C — the EXACT S46 house pair (the canvas twin of --nc-text-muted;
  hue-locked lightness-only, the documented move), 3.94 → 5.34 on white +
  3.64 → 4.94 on the zone-glyph ground. ONE constant (three paint sites),
  ZERO perf/layout impact (a fillStyle value swap inside the existing paints
  — the LOD gating + every draw path untouched). Pin-safe: the S45 ratio pins
  lock beat + sugg* ONLY (verified by reading timeline-lod.test.mjs — no pin
  asserts rulerText; the ui-wiring timeline pins never touch it; the
  timeline-lod suite re-runs 35/35). The S115 pin recomputes both surfaces
  from the shipped constant (the S43/S45/S46 recompute pattern) so a future
  edit cannot silently regress it. This rides the candidate's write-scope
  clause (timeline.js — "ONLY if backlog candidate (a) is absorbed").
- **DEFERRED with evidence:** the marker label chip (3.94) + the clip badges
  (3.65) — both need an INVENTED hue-locked variant (no documented house pair
  exists) + an LOD-tier visual review; the kfDim/sceneTick/marker-flag
  graphic-class residuals (2.59/2.21/2.23) — the marker flag is the S8 brand
  sky token (a brand-ink design decision, not polish) and the tick/kf inks
  ride the LOD gates with redundant state carriage. None of the five is
  "provably cheap"; all five are documented in Dimension 3 with measured
  numbers for a future dedicated ink-sprint ticket (the S46 follow-up-list
  precedent).

### (b) --nc-text-muted global token sprint (S43 deferral #3) — ALREADY SHIPPED (stale pool entry)

The S43 deferral note (ROADMAP-S45-52.md §research item 2) shipped in **S46**
(task-84, commit 7c366c1): --muted #8A7B93 → #74667C lightness-only hue-locked;
--nc-text-muted 3.57–3.94 → 4.84–5.34 AA on all four real surfaces (the
ui-wiring S46 pin at the "muted text tier" test recomputes the ratios from the
shipped CSS + locks the hue; the current :root carries --muted: #74667C). The
PHASE6-15-PLAN pool entry is STALE — a re-sprint would be a regression, not
polish. The default DEFER stance (a global token migration is high-risk late
in a phase) is MOOT: the migration happened eight phases ago. The S115
rulerText fix (verdict (a)) completes the canvas twin's alignment with the
shipped token — after this round the canvas ruler ink and the CSS muted tier
ride ONE pair.

## Summary

- **Fixed: 22** — 1 a11y/UX: the review dialog's playhead label rides every
  walkthrough/row jump in place (the frame-anchoring promise completed);
  20 i18n value rewrites (Dimension 5: es 8 — the validarlo ungrammatical
  coordination + the Pásale voseo blend + the tier→nivel ×4 + the
  lleva/trae unification + the contra calque; pt-BR 10 — the tu→vous
  imperatives ×4 + the tier→nível ×4 + the leva/traz unification + the
  contra calque; hi 2 — the विरुद्ध→से family term + the (Ctrl+S) danda
  mirror); 1 canvas ink: COLORS.rulerText rides the S46 house pair (the S43
  deferral #1 remainder — 3.94 → 5.34/4.94, the backlog-candidate absorption).
- **Already-ok: 17 rows** (Dimensions 1–4: the walkthrough buttons + the
  segbtn structure + the S112-B focus hand-back + the modal skeletons + the
  native archive controls + the Esc sweeps + the aria-pressed/role=status/list-
  semantics/chip-aria-label bundle + the async status lines + the error
  identification + every measured phase-14 contrast pair + the motion-free
  blocks).
- **Deferred: 8** — the review-row delete focus hand-back (the S99 house-wide
  class); the #rv-playhead live-region design call (announcement-noise risk on
  every re-render; the SR path rides the named buttons + the progress pill);
  the archive-report list semantics (the S91/S97-B compact-report stance); the
  five residual canvas inks (marker label 3.94 / clip badges 3.65 / kfDim
  2.59 / sceneTick 2.21 / marker flag 2.23 — measured, classified, no
  documented house pair for the blue/alpha cases, the brand-ink case is a
  design decision); the pt disk.selectorphans.title tu-form drift (out-of-
  scope S18 family — documented for a future round); the help-roster phase-14
  registration order (pinned, zero user-facing gain); the es/pt "orientación"
  + "apuntar" coinages + the hi coinages (consistent, standard, documented).
- **Backlog pool:** (a) PARTIALLY ABSORBED (the rulerText subset — cheap +
  pin-safe + precedent-backed) + the remainder deferred with measured
  evidence; the named S43 items had already shipped in S45 (the pool entry
  stale). (b) ALREADY SHIPPED in S46 (the pool entry stale; a re-sprint would
  be a regression).
- **Coverage:** 3756/3756 = 100% for EVERY catalog (re-run post-fix; the S115
  pin re-asserts ×5). No keys added/deleted; no hash re-baseline needed (the
  en/zh catalogs did not move); no count refresh needed.
- **Tests:** 417 pass / 0 fail `tests/ui-wiring.test.mjs` (baseline 413 = the
  S114-B state; + 4 new S115 pins, pure tail appends). 31/31
  `tests/i18n.test.mjs` (the en/zh hash baseline + the S102 shape validation
  stand). 46/46 `tests/localedata.test.mjs`. 35/35
  `tests/timeline-lod.test.mjs` (the S45 ratio pins stand after the rulerText
  swap — they lock beat + sugg* only). `node tests/check-syntax.mjs`: all
  files parse. `node --check` green on app.js + timeline.js + i18n.js.
- **Census re-run:** every tly→X span budget + the hook-adjacency chain
  re-run green in-suite (the round-11 app.js edit rides the S112B section
  BODY — rvJumpToPin — above every hook block; the S112B/S113B/S114B section
  census pins (zero setClipProp/pushHistory/confirm/prompt) re-assert).
  ingestLoudnessMeasure stays the last key.

## Reviewer double-checks

1. `node --test tests/ui-wiring.test.mjs` → 417 pass, 0 fail, zero "not ok"
   (the 4 S115 pins are pure tail appends; every older pin re-runs green).
2. `node --test tests/i18n.test.mjs` → 31 pass / 0 fail (the en/zh hash
   baseline UNTOUCHED — the round-11 pass moved es/pt-BR/hi VALUES only; the
   S102 shape validation + the placeholder pins re-assert the five catalogs).
3. `node --test tests/localedata.test.mjs` → 46 pass / 0 fail.
4. `node --test tests/timeline-lod.test.mjs` → 35 pass / 0 fail (the rulerText
   swap touches no pinned ink).
5. `node tests/check-syntax.mjs` → all files parse.
6. `git status --short` + `git diff --numstat` → ONLY the scoped files:
   renderer/js/app.js (+12/−0 — the rvJumpToPin label sync, inside the S112B
   section), renderer/js/i18n.js (+20/−20 — values in place, CRLF preserved
   exactly), renderer/js/timeline.js (+8/−1 — the rulerText pair + the
   documentation comment), tests/ui-wiring.test.mjs (+155/−0 — pure appends,
   CRLF preserved), docs/product/AUDIT-S115.md (new). index.html, style.css,
   mediaorg.js, i18n.test.mjs, localedata.test.mjs, README.md ended UNTOUCHED
   (no defect found — the S83/S91/S99 precedents).
7. Coverage re-run → 100% ×5 (3756 keys; the S115 pin re-asserts it in-suite).
8. Confirm no pre-existing pin was edited: the S115 additions are append-only
   at the tail of tests/ui-wiring.test.mjs (git diff shows pure appends);
   every es/pt-BR/hi value fix preserves its placeholder set (the S112-B/
   S113-B/S114-B placeholder pins re-assert) and its key (the S102 key-order
   pins re-assert).
9. Confirm the S75 lesson held: no fix required a pin revert. The
   pin-adjacent near-misses handled: (a) the S112-B walkthrough pin locks the
   `setPlayhead(snapToFrame(c.time, ...))` line — the label sync rides AFTER
   it (the line untouched); (b) the S112-B census pins scan the S112B section
   body — the addition carries zero setClipProp/pushHistory/confirm/prompt;
   (c) the S45 timeline pins lock beat + sugg* only — rulerText is unpinned
   (verified by reading the pin); (d) the en/zh hash baseline — the es/pt-BR/hi
   value fixes cannot move it (the hashes cover en + zh-CN only).