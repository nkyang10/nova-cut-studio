// renderer/js/startuptrace.js - Sprint 88-A (task-146): STARTUP-PHASE LEDGER engine.
// Pure ESM, no DOM, no node built-ins, no I/O, ZERO imports: a deterministic
// model of the NovaCut boot sequence - named boot phases with measured
// durations fed in, budget predicates against the perf-probe startup budget
// (2500 ms), a deferral-plan model (which boot wiring can ride after first
// paint and what each deferral saves), a regression-check model (phase over
// budget -> which deferrals to apply) and a versioned baseline persistence
// shape. Phase 11 "Performance & Scale", sprints 85-92 -> v2.9.0. Same house
// discipline as scalemodel.js / memoryguard.js / textpresets.js: frozen-input
// purity (same inputs -> deep-equal outputs, outputs deep-frozen, inputs
// never mutated), junk tolerance through a warnings channel (the
// textpresets.js opts.warn callback precedent + result.warnings arrays).
// THROW POLICY (documented loud refusals): the MODEL surface (createLedger /
// startupVerdict / deferralPlan / regressionCheck) NEVER throws - every junk
// input degrades with a warning. The PERSISTENCE surface (serializeBaseline /
// parseBaseline) is ALL-OR-NOTHING and THROWS on junk (the textpresets.js
// library-serialize precedent: one bad entry refuses the whole file, never
// half-loads). NO clock reads anywhere: durations are INPUTS fed by the GUI's
// ?dev=1 hooks - the engine never calls performance.now/Date.now itself.
//
// ---------- what this engine owns ----------
//   1. A PHASE LEDGER: named boot phases (BOOT_PHASES below - each mapped to
//      the REAL app.js boot() step it covers, with line references) carrying
//      fed-in measured durations { phase, durationMs, deferred?, dependsOn? },
//      the sum (total), the pre-first-paint subset (prePaintMs - the sum over
//      phases NOT marked deferred; boot() is strictly sequential so the sum
//      IS the wall-clock span when nothing overlaps), and a verdict against
//      the 2500 ms startup budget.
//   2. BUDGET PREDICATES: startupVerdict(ledger, opts) - total (pre-first-
//      paint) vs the budget in three documented bands (scalemodel/mediaorg
//      warn-band + fail stance): pass under the warn threshold, warn inside
//      the warn band, fail at/over budget. Per-phase budget shares are ONLY
//      checked when the caller FEDS them (opts.phaseBudgets): the measured
//      anchor (576 ms real path) is not decomposed per phase anywhere in
//      docs/PERF.md, so inventing per-phase budgets would be vibes - the
//      engine refuses to fabricate them (honesty stance of the sprint spec).
//   3. A DEFERRAL-PLAN MODEL: deferralPlan(ledger, opts) returns an ORDERED
//      candidate list (biggest estimated saving first) of boot wiring that CAN
//      ride after first paint - each candidate carries the estimated saving
//      (the MEASURED duration when the ledger carries one, else the documented
//      planning default), a risk level + note, and the rationale. THE PLAN IS
//      DATA: the S88-B GUI applies deferrals in app.js; the engine never does.
//   4. A REGRESSION-CHECK MODEL: regressionCheck(current, baseline) -
//      phase-level deltas vs a recorded baseline ledger, over-budget flags,
//      and the deferral recommendations to apply when a phase regresses (the
//      roadmap's "phase over budget -> which deferrals to apply" answer).
//   5. BASELINE PERSISTENCE SHAPE: serializeBaseline/parseBaseline - a pure
//      versioned all-or-nothing envelope for the baseline ledger (the GUI
//      persists it to disk; the engine only shapes the bytes).
//
// ---------- the boot-phase map (READ-ONLY source: renderer/js/app.js boot(),
// L28655-L29600; each BOOT_PHASES entry below carries its boot() line range) --
//   L28656       newProject()                       -> project-init
//   L28657-28659 await initLocale()                 -> locale
//   L28660       await loadMediaToken()             -> media-token
//   L28662-28668 await api.fontDir()                -> font-dir
//   L28670       await preview.initPreview()        -> preview-init
//   L28671       initTimeline()                     -> timeline-init
//   L28672       initProps()                        -> props-init
//   L28673-28684 wireToolbar..wireReview (12 calls) -> core-wiring
//   L28685-28726 wireMediaOrg..wireTextPresetsCard
//                (42 wire* calls)                   -> card-wiring
//   L28727       wireTour()                         -> tour-setup
//   L28728-28732 await loadShortcutPrefs() + wireKeys() + wireShortcuts()
//                                                    -> shortcuts
//   L28733-28749 wireRenameDialog..wireProjectHealth (7 dialog builders,
//                each built BEFORE wireModalFocus so the S19-B MutationObserver
//                adopts the runtime-created roots)  -> dialog-build
//   L28750-28754 wireModalFocus/wireCtxMenu/wireMenus/wireTime/wireLocale
//                                                    -> focus-menus
//   L28756-28799 nine awaited userData library restores
//                (media-group/macro/template/chain/lut/looks/grade-recipes/
//                text-templates/text-presets)       -> library-restore
//   L28801-28818 renderMediaBin..renderTpAll (18 render calls) -> first-render
//   L28820-28825 on('media'/'change'/'selection'/'preset'/'beats'/'playhead')
//                (6 store subscriptions)            -> store-hooks
//   L28827-28830 await api.version() + status text  -> version-status
//   L28832-28838 await restoreQueueFromPrefs() + updateAutosaveIndicator()
//                                                    -> queue-restore
//   L28840-28844 autosave interval + beforeunload   -> autosave-arm
//   L28846-28847 await openWelcome() + status ready -> welcome-open
//   L28849-29599 the ?dev=1 automation-hook object  -> dev-hooks
//                (~750 lines, ~250 bindings - ONLY under ?dev=1)
// Mapping notes against the roadmap's example names ("welcome/media-scan/
// first-paint/hook-install/etc."): welcome-open = welcome open; first-render =
// first-paint territory (the probe's first meaningful paint is the timeline
// canvas drawing); dev-hooks = hook install. There is NO media-scan step in
// boot() - media rows arrive through the import flow, not at boot (the
// closest boot step is media-token, the per-launch /__media/ token fetch);
// the ledger documents that absence rather than inventing a phase.
//
// ---------- calibration basis (docs/PERF.md measured section, 2026-12-09) --
// Host: win32/x64 - 16 logical CPUs (AMD Ryzen 7 9700X) - 125.7 GB RAM -
// Node v24.22.3 - Electron 45.6.1. Anchors (frozen in CALIBRATION below):
//   A1 startup, real user path (spawn -> first timeline paint): 576 ms
//      < 2500 ms budget (the budget verdict figure).
//   A2 startup, probe harness (spawn -> __novacut + timeline drawn, includes
//      the ?dev=1 reload): 895 ms (the harness ceiling; the dev-hooks phase
//      exists in this measured path).
//   A3 budget: tools/perf-probe.mjs BUDGET_STARTUP_MS = 2500 (mirrored here,
//      pinned in tests against the probe source - the engine mirrors, it does
//      not import; perf-probe.mjs is a node tool and cannot be imported from
//      the renderer graph).
// There are NO measured per-phase durations anywhere in the repo yet - the
// S88-B GUI sprint owns the ?dev=1 feed that produces them. Every per-phase
// saving default in DEFERRAL_CANDIDATES is therefore labelled a PLAN ESTIMATE
// with its derivation basis, never presented as measured.
//
// ---------- S88-B consumer contract ----------
//   * The GUI measures boot phases with real performance.now deltas (the
//     ?dev=1 hooks) and FEEDS them: createLedger([{ phase, durationMs, ... }])
//     - input order is preserved (the ledger is a measurement record); the
//     registry order in BOOT_PHASES is documentation + tie-break only.
//   * startupVerdict(ledger, opts) judges the PRE-FIRST-PAINT subset
//     (phases not marked deferred) against the budget - a deferred phase runs
//     after first paint and is outside the budget window, so marking a phase
//     deferred:true BOTH records the deferral and moves its duration out of
//     the verdict's reading (total stays the full recorded span).
//   * opts.budgetMs / opts.warnBandPct override the bands; opts.phaseBudgets
//     = { phaseId: ms } is the ONLY source of per-phase checks (fed, never
//     fabricated). opts.toleranceMs sets the regression delta threshold.
//   * deferralPlan output is DATA - the GUI decides which candidates to apply
//     in app.js; each candidate's risk note is the pin the GUI sprint must
//     honour (e.g. dialog-build must stay BEFORE wireModalFocus, the
//     S19-B/S47/S48/S49/task-58 adoption order).
//   * serializeBaseline/parseBaseline round-trip a ledger exactly; the GUI
//     stamps host/capturedAt strings into the envelope (PERF.md stance: the
//     host line rides every measurement - the engine carries, never reads).
//   * warnings ride opts.warn (callback) and/or result.warnings (array);
//     the model surface never throws.
// ============================================================================

// ---------------------------------------------------------------------------
// helpers (house shapes: scalemodel.js deepFreeze, textpresets.js coercion)
// ---------------------------------------------------------------------------

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

function deepFreeze(o) {
  if (o && typeof o === 'object' && !Object.isFrozen(o)) {
    Object.freeze(o);
    for (const k of Object.keys(o)) deepFreeze(o[k]);
  }
  return o;
}

const r3 = (n) => Math.round(n * 1000) / 1000;
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);

// ---------------------------------------------------------------------------
// 1. Constants (every value traced to a documented source in the header)
// ---------------------------------------------------------------------------

// tools/perf-probe.mjs BUDGET_STARTUP_MS (v2.0.0 launch budget, Sprint 20 /
// ROADMAP-S9-20.md): process spawn -> first meaningful paint. Mirrored +
// pinned in tests, never imported (the probe is a node tool).
export const STARTUP_BUDGET_MS = 2500;

// The warn band: a total inside the last 10% of the budget is a planning
// warning ("approaching budget"), not a failure. JUDGMENT CALL (documented):
// the probe verdict is binary (< 2500 pass); the warn band is a chosen
// planning margin in the mediaorg HEALTH_THRESHOLDS warn/fail-band stance -
// NOT a measured fact. The measured real-path figure (576 ms = 23% of budget)
// sits far below it; the band only bites near budget.
export const WARN_BAND_PCT = 10;

// The regression tolerance: a phase delta WITHIN +/- this many ms is "stable"
// (measurement noise on a single quiet-machine run - the PERF.md stance is
// single-run comparisons on the same host). JUDGMENT CALL (documented): 5 ms
// is the chosen noise floor for single-run phase timings; the GUI may tighten
// it via opts.toleranceMs. Not a measured constant.
export const DEFAULT_REGRESS_TOLERANCE_MS = 5;

// The canonical boot-phase registry: the REAL app.js boot() sequence, one
// record per phase, in boot() order. bootLines are app.js line references
// (the read at sprint time; the S88-B boot surgery may shift them - the ids
// are the stable contract). deferrable marks the phases the deferral model
// considers as post-first-paint candidates; the candidate rationale/risk live
// in DEFERRAL_CANDIDATES.
export const BOOT_PHASES = Object.freeze([
  Object.freeze({
    id: 'project-init', label: 'new project state', bootLines: 'L28656', deferrable: false,
    covers: 'newProject() - empty store state + default project'
  }),
  Object.freeze({
    id: 'locale', label: 'UI locale resolution', bootLines: 'L28657-L28659', deferrable: false,
    covers: 'await initLocale() - persisted ui-prefs locale, else navigator.language, else en; i18n must never block boot'
  }),
  Object.freeze({
    id: 'media-token', label: 'per-launch media token', bootLines: 'L28660', deferrable: false,
    covers: 'await loadMediaToken() - every /__media/ URL needs the per-launch token (NOT a media scan: media rows arrive through the import flow, not at boot)'
  }),
  Object.freeze({
    id: 'font-dir', label: 'OFL font dir resolution', bootLines: 'L28662-L28668', deferrable: false,
    covers: 'await api.fontDir() - fonts copied out of app.asar so ffmpeg drawtext can read them; falls back to Arial'
  }),
  Object.freeze({
    id: 'preview-init', label: 'preview subsystem init', bootLines: 'L28670', deferrable: false,
    covers: 'await preview.initPreview()'
  }),
  Object.freeze({
    id: 'timeline-init', label: 'timeline canvas init', bootLines: 'L28671', deferrable: false,
    covers: 'initTimeline() - the first-paint surface itself (the probe waits for its first non-transparent pixel)'
  }),
  Object.freeze({
    id: 'props-init', label: 'props panel init', bootLines: 'L28672', deferrable: false,
    covers: 'initProps()'
  }),
  Object.freeze({
    id: 'core-wiring', label: 'core UI wiring', bootLines: 'L28673-L28684', deferrable: false,
    covers: 'wireToolbar/wireTransport/wireTimelineTools/wireSubsUI/wireStudio/wireExport/wireMontage/wireAutoCut/wireSceneCuts/wireMulticam/wireCovers/wireReview (12 calls - live UI on the first screen)'
  }),
  Object.freeze({
    id: 'card-wiring', label: 'studio card wiring', bootLines: 'L28685-L28726', deferrable: true,
    covers: 'wireMediaOrg..wireTextPresetsCard (42 wire* calls - media org/albums/disk/versions/shorts/publish/batch/beat/pacing/audio cluster/card libraries/grading/text cluster; includes wireWelcome, which the welcome screen needs)'
  }),
  Object.freeze({
    id: 'tour-setup', label: 'onboarding tour setup', bootLines: 'L28727', deferrable: true,
    covers: 'wireTour() - onboarding tour wiring only'
  }),
  Object.freeze({
    id: 'shortcuts', label: 'shortcut prefs + key dispatch', bootLines: 'L28728-L28732', deferrable: false,
    covers: 'await loadShortcutPrefs() BEFORE wireKeys() builds the dispatch map, then wireShortcuts() (the shortcut editor)'
  }),
  Object.freeze({
    id: 'dialog-build', label: 'runtime dialog build', bootLines: 'L28733-L28749', deferrable: true,
    covers: 'wireRenameDialog/wireOvdConfirm/wireSampleConfirm/wireRecentSwitchGuard/wireRecentSwitcher/wireRelinkBatch/wireProjectHealth (7 builders, each BEFORE wireModalFocus so the S19-B MutationObserver adopts the runtime-created roots)'
  }),
  Object.freeze({
    id: 'focus-menus', label: 'focus/menus/time wiring', bootLines: 'L28750-L28754', deferrable: false,
    covers: 'wireModalFocus/wireCtxMenu/wireMenus/wireTime/wireLocale'
  }),
  Object.freeze({
    id: 'library-restore', label: 'library restore (9 loads)', bootLines: 'L28756-L28799', deferrable: true,
    covers: 'await loadMediaGroupPrefs/loadMacroLibrary/loadTemplateLibrary/loadChainLibrary/loadLutLibrary/loadLooksLibrary/loadGradeRecipes/loadTextTemplateLibrary/loadTextPresetLibrary - all BEFORE the first card render so the lists paint loaded'
  }),
  Object.freeze({
    id: 'first-render', label: 'first render pass', bootLines: 'L28801-L28818', deferrable: false,
    covers: 'renderMediaBin/renderStudio/renderSubs/renderBrandPicker/refreshPreviewEmpty/updateTitle + 12 card renders (18 calls - first-paint territory)'
  }),
  Object.freeze({
    id: 'store-hooks', label: 'store event subscriptions', bootLines: 'L28820-L28825', deferrable: false,
    covers: "on('media')/on('change')/on('selection')/on('preset')/on('beats')/on('playhead') (6 subscriptions - events must have subscribers before any mutation fires)"
  }),
  Object.freeze({
    id: 'version-status', label: 'version status readout', bootLines: 'L28827-L28830', deferrable: true,
    covers: 'await api.version() + the status-bar version text (cosmetic)'
  }),
  Object.freeze({
    id: 'queue-restore', label: 'queue + autosave indicator restore', bootLines: 'L28832-L28838', deferrable: true,
    covers: 'await restoreQueueFromPrefs() (interrupted jobs listed, never auto-resumed - "before the welcome screen so the queue state is ready when it closes") + updateAutosaveIndicator()'
  }),
  Object.freeze({
    id: 'autosave-arm', label: 'autosave arm', bootLines: 'L28840-L28844', deferrable: false,
    covers: 'the autosave interval + the beforeunload persistence binding (deferring opens a work-loss window; the arm itself is O(1))'
  }),
  Object.freeze({
    id: 'welcome-open', label: 'welcome screen open', bootLines: 'L28846-L28847', deferrable: false,
    covers: 'await openWelcome() + the status-ready line - the user-facing endpoint of the startup window'
  }),
  Object.freeze({
    id: 'dev-hooks', label: '?dev=1 hook install', bootLines: 'L28849-L29599', deferrable: true,
    covers: 'the __novacut automation-hook object (~750 lines, ~250 bindings) - installed ONLY under ?dev=1 (the probe harness path); zero cost on the real user path'
  })
]);

export const PHASE_IDS = Object.freeze(BOOT_PHASES.map((p) => p.id));

// Deferral candidates: the boot wiring that CAN ride after first paint, with
// the risk the S88-B GUI sprint must honour when applying each. Order here is
// the registry order (application-priority tie-break); deferralPlan sorts by
// estimated saving, biggest first. defaultSavingMs values are PLAN ESTIMATES
// (the repo has no measured per-phase durations yet - the S88-B ?dev=1 feed
// produces them); each carries its derivation basis. Phases considered and
// REJECTED as deferral candidates (documented judgment calls): timeline-init
// / first-render (the paint itself - the budget endpoint), core-wiring (live
// UI on the first screen), shortcuts (key dispatch must be live before first
// user input; welcome is keyboard-reachable), store-hooks (events must have
// subscribers before mutations fire), autosave-arm (work-loss window),
// welcome-open (the endpoint), project-init/locale/media-token/font-dir/
// preview-init/props-init/focus-menus (small and on the ordered critical path).
export const DEFERRAL_CANDIDATES = Object.freeze([
  Object.freeze({
    phase: 'library-restore', defaultSavingMs: 40, riskLevel: 'medium',
    savingBasis: 'PLAN ESTIMATE (not measured): 9 sequential userData JSON loads x ~4 ms each (IPC round-trip + small-file parse)',
    risk: 'the nine loads run BEFORE the first card render today so the lists paint loaded; deferring past first paint means cards render empty and must re-render when each load settles (the GUI owns that sequencing; no data loss - every load already degrades to empty)',
    rationale: 'I/O-bound awaited reads (media-group/macro/template/chain/lut/looks/grade-recipes/text-templates/text-presets); the largest pre-paint I/O block in boot()'
  }),
  Object.freeze({
    phase: 'card-wiring', defaultSavingMs: 12, riskLevel: 'medium',
    savingBasis: 'PLAN ESTIMATE (not measured): 42 wire* calls x ~0.3 ms listener setup each',
    risk: 'welcome-reachable dialogs live in this block (export/montage/templates/sfx/tts/shorts/multicam/covers/review AND wireWelcome itself); the GUI must split the block - keep welcome-reachable wiring eager or guarantee it lands before those buttons go live',
    rationale: 'studio cards are not visible while the welcome screen is open; the user\'s first interaction is the welcome flow'
  }),
  Object.freeze({
    phase: 'dialog-build', defaultSavingMs: 6, riskLevel: 'low',
    savingBasis: 'PLAN ESTIMATE (not measured): 7 dialog builders x ~0.8 ms DOM build + listeners each',
    risk: 'each builder is built BEFORE wireModalFocus (L28750) so the S19-B MutationObserver adopts the runtime-created roots (the task-45/47/48/49/58 pins); a deferral must preserve that adjacency or move wireModalFocus with it',
    rationale: 'all seven are on-demand modals (rename/destructive-replace/sample-reload/recent-switch/relink/health) - nothing opens them during boot'
  }),
  Object.freeze({
    phase: 'dev-hooks', defaultSavingMs: 5, riskLevel: 'low',
    savingBasis: 'PLAN ESTIMATE (not measured): ~250 hook bindings on one object literal; ZERO on the real user path (gated on ?dev=1)',
    risk: 'the perf-probe harness waits for the __novacut hook object - deferring the install shifts the harness dev-FMP figure (895 ms anchor); keep the install before the probe wait resolves or accept the harness-number change',
    rationale: 'dev-only block; on the production path the phase never runs, so the deferral is a dev-mode measurement-shape change only'
  }),
  Object.freeze({
    phase: 'queue-restore', defaultSavingMs: 4, riskLevel: 'medium',
    savingBasis: 'PLAN ESTIMATE (not measured): 1 ui-prefs read + indicator refresh',
    risk: 'the boot comment pins restore BEFORE the welcome screen "so the queue state is ready when it closes"; a deferral must still complete before welcome close',
    rationale: 'the interrupted-jobs dock list is not visible while welcome is open; one awaited prefs read'
  }),
  Object.freeze({
    phase: 'tour-setup', defaultSavingMs: 3, riskLevel: 'low',
    savingBasis: 'PLAN ESTIMATE (not measured): onboarding tour wiring',
    risk: 'the tour trigger affordance must survive - deferring means the tour cannot start until wired (first-run users could miss the cue for the deferred window)',
    rationale: 'onboarding only; no first-paint or welcome-flow dependency'
  }),
  Object.freeze({
    phase: 'version-status', defaultSavingMs: 2, riskLevel: 'low',
    savingBasis: 'PLAN ESTIMATE (not measured): 1 IPC round-trip + one textContent write',
    risk: 'the status bar shows no version string until the IPC resolves (cosmetic gap)',
    rationale: 'purely cosmetic status text'
  })
]);

// The measured anchors as data (frozen) - the calibration basis in one place
// (docs/PERF.md PERF:MEASURED section, 2026-12-09; host line verbatim).
export const CALIBRATION = Object.freeze({
  measuredAt: '2026-12-09T21:27:15.088Z',
  host: 'win32/x64 - 16 logical CPUs (AMD Ryzen 7 9700X) - 125.7 GB RAM - Node v24.22.3 - Electron 45.6.1',
  source: 'docs/PERF.md PERF:MEASURED section (tools/perf-probe.mjs)',
  anchors: Object.freeze({
    startupBudgetMs: STARTUP_BUDGET_MS,
    realPathMs: 576,      // spawn -> first timeline paint (the budget verdict)
    devHarnessMs: 895,    // spawn -> __novacut + timeline drawn (?dev=1 reload)
    headroomMs: STARTUP_BUDGET_MS - 576 // 1924 - the measured real-path margin
  })
});

// Baseline persistence envelope (textpresets.js library-serialize precedent:
// versioned format string + ALL-OR-NOTHING shape).
export const BASELINE_FORMAT = 'novacut-startup-baseline';
export const BASELINE_VERSION = 1;

// ---------------------------------------------------------------------------
// 2. Canonicalisation (shared by every entry point - one shape everywhere)
// ---------------------------------------------------------------------------

const KNOWN_PHASES = new Set(PHASE_IDS);

// Coerce one raw entry to the canonical ledger shape:
//   { phase, durationMs, deferred?: true, dependsOn?: [...] }
// Returns null when the entry is unusable (the caller warns). Repairs:
// negative duration clamps to 0; dependsOn entries that are not registry
// phases are dropped; deferred is emitted ONLY when true (absent stays absent
// - the byte-stability precedent). Duplicate ids are the caller's call.
function canonicalEntry(raw, knownPhaseIds, warn) {
  if (!isObj(raw)) { warn(`startuptrace: entry is not an object - dropped (${raw === null ? 'null' : typeof raw})`); return null; }
  const phase = typeof raw.phase === 'string' ? raw.phase.trim() : '';
  if (!phase) { warn('startuptrace: entry has no phase name - dropped'); return null; }
  if (!isNum(raw.durationMs)) {
    warn(`startuptrace: entry "${phase.slice(0, 40)}" has a non-finite durationMs - dropped`);
    return null;
  }
  if (!knownPhaseIds.has(phase)) warn(`startuptrace: unknown phase "${phase.slice(0, 40)}" - kept (the ledger is a measurement record; the registry may lag the GUI feed)`);
  let durationMs = raw.durationMs;
  if (durationMs < 0) { warn(`startuptrace: phase "${phase.slice(0, 40)}" duration is negative (${durationMs}) - clamped to 0`); durationMs = 0; }
  const out = { phase, durationMs: r3(durationMs) };
  if (raw.deferred === true) out.deferred = true;
  if (Array.isArray(raw.dependsOn)) {
    const deps = [];
    for (const d of raw.dependsOn) {
      if (typeof d !== 'string' || !d.trim()) continue;
      const id = d.trim();
      if (!KNOWN_PHASES.has(id)) { warn(`startuptrace: phase "${phase.slice(0, 40)}" depends on unknown phase "${id.slice(0, 40)}" - dependency dropped`); continue; }
      if (!deps.includes(id)) deps.push(id);
    }
    if (deps.length) out.dependsOn = deps;
  }
  return out;
}

// Normalize a feed to the canonical entry list, preserving input order:
//   array of entries | { phases: [...] } | { phaseId: {durationMs,...} } map.
// Anything else degrades to an empty list with a warning (the model surface
// never throws). Duplicate phase ids keep the FIRST occurrence (the later one
// warns). Returns { list, seen }.
// Object-map note: the KEY carries the phase identity - a map entry value
// may omit `phase`; a value carrying a CONFLICTING phase field warns and the
// key wins (the map is the authority).
function mapEntry(value, id, warn) {
  if (!isObj(value)) return value; // canonicalEntry warns/drops non-objects
  const out = { ...value };
  if (typeof value.phase === 'string' && value.phase.trim() && value.phase.trim() !== id) {
    warn(`startuptrace: map entry "${id}" carries a conflicting phase field - the map key wins`);
  }
  out.phase = id;
  return out;
}
function normalizeEntries(feed, warn) {
  const list = [];
  const seen = new Set();
  let raw;
  if (Array.isArray(feed)) raw = feed.map((e) => ({ raw: e }));
  else if (isObj(feed) && Array.isArray(feed.phases)) raw = feed.phases.map((e) => ({ raw: e }));
  else if (isObj(feed)) {
    // object map: registry order first, unknown keys appended in insertion
    // order (they warn in canonicalEntry)
    raw = [];
    for (const id of PHASE_IDS) if (Object.prototype.hasOwnProperty.call(feed, id)) raw.push({ raw: mapEntry(feed[id], id, warn) });
    for (const k of Object.keys(feed)) if (!KNOWN_PHASES.has(k)) raw.push({ raw: mapEntry(feed[k], k, warn) });
  } else {
    warn(`startuptrace: feed is not a ledger/array/phases-object (${feed === null ? 'null' : typeof feed}) - treated as empty`);
    return { list, seen };
  }
  for (const { raw: e } of raw) {
    const c = canonicalEntry(e, KNOWN_PHASES, warn);
    if (!c) continue;
    if (seen.has(c.phase)) { warn(`startuptrace: duplicate phase "${c.phase.slice(0, 40)}" - the later entry is dropped`); continue; }
    seen.add(c.phase);
    list.push(c);
  }
  return { list, seen };
}

// Accept what the model functions take as a "ledger": createLedger output
// ({ phases: [...] } - its entries are already canonical, but re-run through
// canonicalEntry so a hand-built shape behaves identically), or any raw feed
// normalizeEntries understands.
function ledgerEntries(ledger, warn) {
  if (isObj(ledger) && Array.isArray(ledger.phases)) return normalizeEntries(ledger.phases, warn).list;
  return normalizeEntries(ledger, warn).list;
}

// Dependency-cycle detection among the listed phases (a cycle is DATA to
// warn about, never a throw). Deterministic: visits in feed order.
function dependencyCycleWarnings(list, warn) {
  const byPhase = new Map(list.map((e) => [e.phase, e]));
  const state = new Map(); // phase -> 'visiting' | 'done'
  const stack = [];
  const visit = (id) => {
    const s = state.get(id);
    if (s === 'done') return;
    if (s === 'visiting') {
      const at = stack.indexOf(id);
      const cyc = stack.slice(at < 0 ? 0 : at).concat(id);
      warn(`startuptrace: dependency cycle: ${cyc.join(' -> ')}`);
      return;
    }
    state.set(id, 'visiting');
    stack.push(id);
    const e = byPhase.get(id);
    if (e && Array.isArray(e.dependsOn)) {
      for (const d of e.dependsOn) {
        if (!byPhase.has(d)) warn(`startuptrace: phase "${id}" depends on "${d}" which has no measurement in this ledger`);
        else visit(d);
      }
    }
    stack.pop();
    state.set(id, 'done');
  };
  for (const e of list) visit(e.phase);
}

// The three-band verdict for a figure against a budget (warn band inclusive
// at its lower edge): fail at/over budget, warn inside the band, pass below.
function bandThreshold(budgetMs, warnPct) {
  return budgetMs * (100 - warnPct) / 100;
}
function verdictFor(figureMs, budgetMs, warnPct) {
  if (figureMs >= budgetMs) return 'fail';
  if (figureMs >= bandThreshold(budgetMs, warnPct)) return 'warn';
  return 'pass';
}

function sum(list, skipDeferred) {
  let s = 0;
  for (const e of list) {
    if (skipDeferred && e.deferred === true) continue;
    s += e.durationMs;
  }
  return r3(s);
}

// opts coercion shared by every entry point.
function makeWarnChannel(opts) {
  const o = isObj(opts) ? opts : {};
  const outer = typeof o.warn === 'function' ? o.warn : () => {};
  const warnings = [];
  const warn = (m) => { warnings.push(m); outer(m); };
  return { o, warn, warnings };
}

// ---------------------------------------------------------------------------
// 3. The phase ledger
// ---------------------------------------------------------------------------

// createLedger(feed, opts) -> deep-frozen ledger:
//   { phases: [canonical entries in FEED order], total, prePaintMs, verdict,
//     ok, budgetMs, meta, warnings }
//   total        - the sum over ALL phases (the full recorded boot span);
//   prePaintMs   - the sum over phases NOT marked deferred:true (the
//                  pre-first-paint budget window - boot() is sequential, so
//                  with no deferrals recorded prePaintMs === total);
//   verdict      - the three-band verdict of prePaintMs against STARTUP_BUDGET_MS
//                  (the ledger's built-in reading; startupVerdict re-reads with
//                  custom opts);
//   meta         - { host?, capturedAt? } strings (opts.meta; junk degrades),
//                  or null. The engine never stamps time itself - the GUI
//                  feeds capturedAt from its own clock (the PERF.md host-line
//                  stance).
// Never throws: every junk input degrades with a warning.
export function createLedger(feed, opts = {}) {
  const { o, warn, warnings } = makeWarnChannel(opts);
  const { list } = normalizeEntries(feed, warn);
  dependencyCycleWarnings(list, warn);
  let meta = null;
  if (isObj(o.meta)) {
    const m = {};
    for (const key of ['host', 'capturedAt']) {
      const v = o.meta[key];
      if (v === undefined) continue;
      if (typeof v === 'string' && v.trim()) m[key] = v.trim();
      else warn(`startuptrace: meta.${key} is not a non-empty string - dropped`);
    }
    if (Object.keys(m).length) meta = m;
  } else if (o.meta !== undefined && o.meta !== null) {
    warn('startuptrace: opts.meta is not an object - dropped');
  }
  const total = sum(list, false);
  const prePaintMs = sum(list, true);
  const verdict = verdictFor(prePaintMs, STARTUP_BUDGET_MS, WARN_BAND_PCT);
  return deepFreeze({
    phases: list, total, prePaintMs, verdict,
    ok: verdict === 'pass', budgetMs: STARTUP_BUDGET_MS, meta, warnings
  });
}

// ---------------------------------------------------------------------------
// 4. Budget predicates
// ---------------------------------------------------------------------------

// startupVerdict(ledger, opts) -> deep-frozen predicate result:
//   { ok, verdict, total, prePaintMs, budgetMs, warnThresholdMs, headroomMs,
//     phaseFindings, warnings }
// The verdict reads prePaintMs (the pre-first-paint window) in three bands:
//   pass - under the warn threshold (budget * (100 - warnBandPct) / 100);
//   warn - inside the warn band (approaching budget - the mediaorg warn-band
//          stance);
//   fail - at/over budget (the probe verdict is binary: >= 2500 is a fail;
//          the engine mirrors that severity).
// opts: { budgetMs?, warnBandPct?, phaseBudgets?: { phaseId: ms }, warn }.
// Junk overrides degrade to defaults with a warning. Per-phase findings are
// emitted ONLY for phases the caller feeds a budget for (phaseBudgets) - the
// engine fabricates no phase budgets (the measured anchor is not decomposed;
// see the header). ok === (verdict === 'pass').
export function startupVerdict(ledger, opts = {}) {
  const { o, warn, warnings } = makeWarnChannel(opts);
  const list = ledgerEntries(ledger, warn);
  let budgetMs = STARTUP_BUDGET_MS;
  if (o.budgetMs !== undefined) {
    if (isNum(o.budgetMs) && o.budgetMs > 0) budgetMs = o.budgetMs;
    else warn(`startuptrace: opts.budgetMs is not a positive finite number (${o.budgetMs}) - using ${STARTUP_BUDGET_MS}`);
  }
  let warnPct = WARN_BAND_PCT;
  if (o.warnBandPct !== undefined) {
    if (isNum(o.warnBandPct) && o.warnBandPct >= 0 && o.warnBandPct < 100) warnPct = o.warnBandPct;
    else warn(`startuptrace: opts.warnBandPct is not a number in [0, 100) (${o.warnBandPct}) - using ${WARN_BAND_PCT}`);
  }
  const total = sum(list, false);
  const prePaintMs = sum(list, true);
  const threshold = r3(bandThreshold(budgetMs, warnPct));
  const verdict = verdictFor(prePaintMs, budgetMs, warnPct);
  const phaseFindings = [];
  if (isObj(o.phaseBudgets)) {
    for (const e of list) {
      const pb = o.phaseBudgets[e.phase];
      if (!isNum(pb) || pb <= 0) continue; // absent/junk budget for this phase: not checked
      const pbThreshold = r3(bandThreshold(pb, warnPct));
      if (e.durationMs >= pb) {
        phaseFindings.push({ phase: e.phase, durationMs: e.durationMs, budgetMs: pb, severity: 'fail',
          message: `phase "${e.phase}" ${e.durationMs} ms is at/over its ${pb} ms budget` });
      } else if (e.durationMs >= pbThreshold) {
        phaseFindings.push({ phase: e.phase, durationMs: e.durationMs, budgetMs: pb, severity: 'warn',
          message: `phase "${e.phase}" ${e.durationMs} ms is inside its ${pb} ms warn band (threshold ${pbThreshold} ms)` });
      }
    }
  } else if (o.phaseBudgets !== undefined && o.phaseBudgets !== null) {
    warn('startuptrace: opts.phaseBudgets is not an object - per-phase checks skipped');
  }
  return deepFreeze({
    ok: verdict === 'pass', verdict, total, prePaintMs, budgetMs,
    warnThresholdMs: threshold, headroomMs: r3(budgetMs - prePaintMs),
    phaseFindings, warnings
  });
}

// ---------------------------------------------------------------------------
// 5. The deferral-plan model (DATA - the S88-B GUI applies deferrals)
// ---------------------------------------------------------------------------

// deferralPlan(ledger, opts) -> deep-frozen plan:
//   { plan: [ { phase, estimatedSavingMs, savingSource, measuredDurationMs,
//               applied, riskLevel, risk, rationale, savingBasis } ],
//     totalEstimatedSavingMs, warnings }
// ORDER: biggest estimated saving first, registry order as the deterministic
// tie-break. estimatedSavingMs = the phase's MEASURED duration when the
// ledger carries one (deferring the phase moves its whole measured cost past
// first paint), else the candidate's documented planning default;
// savingSource labels which ('measured' | 'estimated-default'). applied
// reflects the ledger's deferred:true marks (the deferral already taken in
// this run). opts: { exclude?: [phaseId], warn } - a no-op filter for ids
// that are not candidates (documented, no warning). Junk exclude entries warn.
export function deferralPlan(ledger, opts = {}) {
  const { o, warn, warnings } = makeWarnChannel(opts);
  const list = ledgerEntries(ledger, warn);
  const durationByPhase = new Map();
  const deferredSet = new Set();
  for (const e of list) {
    if (!durationByPhase.has(e.phase)) durationByPhase.set(e.phase, e.durationMs);
    if (e.deferred === true) deferredSet.add(e.phase);
  }
  const exclude = new Set();
  if (Array.isArray(o.exclude)) {
    for (const x of o.exclude) {
      if (typeof x === 'string' && x.trim()) exclude.add(x.trim());
      else warn(`startuptrace: opts.exclude entry is not a non-empty string - ignored (${x === null ? 'null' : typeof x})`);
    }
  } else if (o.exclude !== undefined && o.exclude !== null) {
    warn('startuptrace: opts.exclude is not an array - ignored');
  }
  const plan = [];
  for (let i = 0; i < DEFERRAL_CANDIDATES.length; i++) {
    const c = DEFERRAL_CANDIDATES[i];
    if (exclude.has(c.phase)) continue;
    const measured = durationByPhase.has(c.phase);
    const measuredMs = measured ? durationByPhase.get(c.phase) : null;
    plan.push({
      phase: c.phase,
      estimatedSavingMs: measured ? measuredMs : c.defaultSavingMs,
      savingSource: measured ? 'measured' : 'estimated-default',
      measuredDurationMs: measuredMs,
      applied: deferredSet.has(c.phase),
      riskLevel: c.riskLevel, risk: c.risk, rationale: c.rationale, savingBasis: c.savingBasis,
      _order: i
    });
  }
  plan.sort((a, b) => (b.estimatedSavingMs - a.estimatedSavingMs) || (a._order - b._order));
  const out = plan.map(({ _order, ...rest }) => rest);
  return deepFreeze({
    plan: out,
    totalEstimatedSavingMs: r3(out.reduce((s, c) => s + c.estimatedSavingMs, 0)),
    warnings
  });
}

// ---------------------------------------------------------------------------
// 6. The regression-check model
// ---------------------------------------------------------------------------

// regressionCheck(current, baseline, opts) -> deep-frozen result:
//   { ok, verdict, currentVerdict, baselineVerdict, currentPrePaintMs,
//     baselinePrePaintMs, totalDeltaMs, toleranceMs, phases, recommendations,
//     warnings }
// Phase comparison (union of both ledgers, registry order first, then
// current-only feeds, then baseline-only feeds):
//   status     - 'added' (current-only) | 'removed' (baseline-only) |
//                'regressed' (delta > tolerance) | 'improved'
//                (delta < -tolerance) | 'stable' (within tolerance);
//   overBudget - true when the caller fed a phase budget (opts.phaseBudgets)
//                and the current duration is at/over it; null otherwise.
// Recommendations (the roadmap's "phase over budget -> which deferrals to
// apply"): every 'regressed' or over-budget phase gets one - 'defer-past-
// first-paint' when it is a deferral candidate (carrying that candidate's
// estimated saving + risk), else 'investigate' (the phase is not a safe
// deferral; see the phase map). Defer recommendations sort by estimated
// saving, biggest first; investigate recommendations follow. Fallback: when
// the current verdict FAILS and no defer recommendation fired, the top plan
// candidate is prepended (the largest available deferral is the answer).
// ok = verdict 'pass' AND zero regressed phases AND zero over-budget phases.
// Junk on either side degrades with a warning; never throws.
export function regressionCheck(current, baseline, opts = {}) {
  const { o, warn, warnings } = makeWarnChannel(opts);
  const cur = ledgerEntries(current, warn);
  const base = ledgerEntries(baseline, warn);
  let toleranceMs = DEFAULT_REGRESS_TOLERANCE_MS;
  if (o.toleranceMs !== undefined) {
    if (isNum(o.toleranceMs) && o.toleranceMs >= 0) toleranceMs = o.toleranceMs;
    else warn(`startuptrace: opts.toleranceMs is not a non-negative finite number (${o.toleranceMs}) - using ${DEFAULT_REGRESS_TOLERANCE_MS}`);
  }
  const curBy = new Map(cur.map((e) => [e.phase, e]));
  const baseBy = new Map(base.map((e) => [e.phase, e]));
  // union order: registry order first, then current-only feed order, then
  // baseline-only feed order
  const ids = [];
  const pushed = new Set();
  for (const id of PHASE_IDS) {
    if (curBy.has(id) || baseBy.has(id)) { ids.push(id); pushed.add(id); }
  }
  for (const e of cur) if (!pushed.has(e.phase)) { ids.push(e.phase); pushed.add(e.phase); }
  for (const e of base) if (!pushed.has(e.phase)) { ids.push(e.phase); pushed.add(e.phase); }
  const phaseBudgets = isObj(o.phaseBudgets) ? o.phaseBudgets : null;
  const phases = [];
  let regressed = 0;
  let overBudgetCount = 0;
  for (const id of ids) {
    const c = curBy.get(id) || null;
    const b = baseBy.get(id) || null;
    let status;
    let deltaMs = null;
    if (!b) status = 'added';
    else if (!c) status = 'removed';
    else {
      deltaMs = r3(c.durationMs - b.durationMs);
      status = deltaMs > toleranceMs ? 'regressed' : deltaMs < -toleranceMs ? 'improved' : 'stable';
      if (status === 'regressed') regressed++;
    }
    let overBudget = null;
    let budgetMs = null;
    if (phaseBudgets) {
      const pb = phaseBudgets[id];
      if (isNum(pb) && pb > 0) {
        budgetMs = pb;
        overBudget = c ? c.durationMs >= pb : null;
        if (overBudget === true) overBudgetCount++;
      }
    }
    phases.push({
      phase: id,
      baselineMs: b ? b.durationMs : null,
      currentMs: c ? c.durationMs : null,
      deltaMs, status, overBudget, budgetMs
    });
  }
  const curTotal = sum(cur, false);
  const baseTotal = sum(base, false);
  const curPre = sum(cur, true);
  const basePre = sum(base, true);
  const verdict = verdictFor(curPre, STARTUP_BUDGET_MS, WARN_BAND_PCT);
  const baselineVerdict = verdictFor(basePre, STARTUP_BUDGET_MS, WARN_BAND_PCT);
  // recommendations
  const deferPlan = deferralPlan(cur, { warn: () => {} }); // internal: no double-warning channel
  const savingByPhase = new Map(deferPlan.plan.map((c) => [c.phase, c]));
  const recs = [];
  for (const p of phases) {
    if (p.status !== 'regressed' && p.overBudget !== true) continue;
    const cand = savingByPhase.get(p.phase);
    const why = p.overBudget === true
      ? `over its ${p.budgetMs} ms phase budget`
      : `regressed by ${p.deltaMs} ms (tolerance ${toleranceMs} ms)`;
    if (cand) {
      recs.push({
        phase: p.phase, action: 'defer-past-first-paint',
        estimatedSavingMs: cand.estimatedSavingMs, savingSource: cand.savingSource,
        riskLevel: cand.riskLevel, risk: cand.risk,
        note: `phase ${why} - deferring it past first paint saves an estimated ${cand.estimatedSavingMs} ms`
      });
    } else {
      recs.push({
        phase: p.phase, action: 'investigate',
        note: `phase ${why} - not a deferral candidate (see the boot-phase map); investigate the regression itself`
      });
    }
  }
  const deferRecs = recs.filter((r) => r.action === 'defer-past-first-paint')
    .sort((a, b) => b.estimatedSavingMs - a.estimatedSavingMs);
  const investigateRecs = recs.filter((r) => r.action === 'investigate');
  const recommendations = deferRecs.concat(investigateRecs);
  if (verdict === 'fail' && deferRecs.length === 0 && deferPlan.plan.length) {
    const top = deferPlan.plan[0];
    recommendations.unshift({
      phase: top.phase, action: 'defer-past-first-paint',
      estimatedSavingMs: top.estimatedSavingMs, savingSource: top.savingSource,
      riskLevel: top.riskLevel, risk: top.risk,
      note: `startup total ${curPre} ms fails the ${STARTUP_BUDGET_MS} ms budget with no phase-level candidate fired - apply the largest available deferral`
    });
  }
  return deepFreeze({
    ok: verdict === 'pass' && regressed === 0 && overBudgetCount === 0,
    verdict, currentVerdict: verdict, baselineVerdict,
    currentPrePaintMs: curPre, baselinePrePaintMs: basePre,
    totalDeltaMs: r3(curPre - basePre),
    currentTotalMs: curTotal, baselineTotalMs: baseTotal,
    toleranceMs, phases, recommendations, warnings
  });
}

// ---------------------------------------------------------------------------
// 7. Baseline persistence (ALL-OR-NOTHING - the textpresets.js precedent)
// ---------------------------------------------------------------------------

// STRICT entry coercion for the persistence surface: throws on anything
// unusable (the model surface repairs with warnings; the file refuses whole).
function strictEntry(raw, index) {
  if (!isObj(raw)) throw new Error(`startuptrace: baseline phase ${index} is not an object - the whole baseline is refused (all-or-nothing, textpresets precedent)`);
  const phase = typeof raw.phase === 'string' ? raw.phase.trim() : '';
  if (!phase) throw new Error(`startuptrace: baseline phase ${index} has no phase name - the whole baseline is refused`);
  if (!KNOWN_PHASES.has(phase)) throw new Error(`startuptrace: baseline phase "${phase.slice(0, 40)}" is not a known boot phase - the whole baseline is refused`);
  if (!isNum(raw.durationMs)) throw new Error(`startuptrace: baseline phase "${phase.slice(0, 40)}" has a non-finite durationMs - the whole baseline is refused`);
  let durationMs = raw.durationMs;
  if (durationMs < 0) durationMs = 0; // the canonical repair, applied silently here
  if (raw.deferred !== undefined && typeof raw.deferred !== 'boolean') {
    throw new Error(`startuptrace: baseline phase "${phase.slice(0, 40)}" deferred flag is not a boolean - the whole baseline is refused`);
  }
  if (raw.dependsOn !== undefined) {
    if (!Array.isArray(raw.dependsOn)) throw new Error(`startuptrace: baseline phase "${phase.slice(0, 40)}" dependsOn is not an array - the whole baseline is refused`);
    for (const d of raw.dependsOn) {
      if (typeof d !== 'string' || !KNOWN_PHASES.has(d.trim())) {
        throw new Error(`startuptrace: baseline phase "${phase.slice(0, 40)}" depends on an unknown phase - the whole baseline is refused`);
      }
    }
  }
  const out = { phase, durationMs: r3(durationMs) };
  if (raw.deferred === true) out.deferred = true;
  if (Array.isArray(raw.dependsOn) && raw.dependsOn.length) out.dependsOn = raw.dependsOn.map((d) => d.trim());
  return out;
}

// The phases array of a serializeBaseline input (createLedger output, a
// { phases: [...] } shape, or a bare array - the textpresets envelope
// precedent). Throws on junk / duplicates / unknown phases.
function strictPhases(ledger) {
  let raw;
  if (Array.isArray(ledger)) raw = ledger;
  else if (isObj(ledger) && Array.isArray(ledger.phases)) raw = ledger.phases;
  else throw new Error('startuptrace: serializeBaseline expects a ledger ({ phases: [...] }) or an array of phase entries');
  const out = [];
  const seen = new Set();
  for (let i = 0; i < raw.length; i++) {
    const e = strictEntry(raw[i], i);
    if (seen.has(e.phase)) throw new Error(`startuptrace: duplicate baseline phase "${e.phase.slice(0, 40)}" - the whole baseline is refused`);
    seen.add(e.phase);
    out.push(e);
  }
  return out;
}

function metaStrings(meta, warnLabel) {
  const out = {};
  for (const key of ['host', 'capturedAt']) {
    const v = meta[key];
    if (v === undefined) continue;
    if (typeof v === 'string' && v.trim()) out[key] = v.trim();
    else throw new Error(`startuptrace: ${warnLabel} meta.${key} is not a non-empty string - the whole baseline is refused`);
  }
  return out;
}

// serializeBaseline(ledger, opts) -> JSON text of the versioned envelope:
//   { format, version, host?, capturedAt?, phases: [...] }
// Accepts a createLedger output, a { phases: [...] } shape or a bare array
// (opts.meta strings ride over the ledger's own meta - the GUI stamps at
// persist time). ALL-OR-NOTHING (textpresets.js precedent): one unusable
// entry or one junk meta THROWS - nothing is serialised. Absent keys stay
// absent (byte-stability).
export function serializeBaseline(ledger, opts = {}) {
  const o = isObj(opts) ? opts : {};
  const phases = strictPhases(ledger);
  let meta = {};
  if (isObj(ledger) && isObj(ledger.meta)) {
    try { Object.assign(meta, metaStrings(ledger.meta, 'ledger')); } catch (e) {
      throw new Error(`startuptrace: ${e.message}`);
    }
  }
  if (o.meta !== undefined) {
    if (!isObj(o.meta)) throw new Error('startuptrace: serializeBaseline opts.meta is not an object - the whole baseline is refused');
    Object.assign(meta, metaStrings(o.meta, 'opts'));
  }
  const env = { format: BASELINE_FORMAT, version: BASELINE_VERSION };
  if (meta.host) env.host = meta.host;
  if (meta.capturedAt) env.capturedAt = meta.capturedAt;
  env.phases = phases;
  return JSON.stringify(env);
}

// parseBaseline(text) -> deep-frozen ledger (createLedger output). BOM
// tolerated; object input accepted (the textpresets precedent). THROWS on
// invalid JSON / wrong format / unknown version / junk entry / unknown phase
// / duplicate phase / junk dependsOn - ALL-OR-NOTHING (never half-loaded).
export function parseBaseline(text) {
  let doc;
  try {
    const t = typeof text === 'string'
      ? (text.charCodeAt(0) === 0xfeff ? text.slice(1) : text)
      : text;
    doc = typeof t === 'string' ? JSON.parse(t) : t;
  } catch {
    throw new Error('startuptrace: baseline is not valid JSON');
  }
  if (!isObj(doc)) throw new Error('startuptrace: expected a baseline object');
  if (doc.format !== BASELINE_FORMAT) {
    throw new Error(`startuptrace: baseline format must be "${BASELINE_FORMAT}" (got ${typeof doc.format === 'string' ? doc.format.slice(0, 40) : typeof doc.format})`);
  }
  if (doc.version !== BASELINE_VERSION) {
    throw new Error(`startuptrace: unsupported baseline version ${String(doc.version).slice(0, 20)} (engine writes ${BASELINE_VERSION})`);
  }
  if (!Array.isArray(doc.phases)) throw new Error('startuptrace: baseline phases must be an array');
  const phases = strictPhases(doc.phases);
  let meta = null;
  const m = {};
  if (doc.host !== undefined || doc.capturedAt !== undefined) {
    const rawMeta = {};
    if (doc.host !== undefined) rawMeta.host = doc.host;
    if (doc.capturedAt !== undefined) rawMeta.capturedAt = doc.capturedAt;
    const strings = metaStrings(rawMeta, 'baseline');
    if (Object.keys(strings).length) { meta = strings; }
  }
  return createLedger(phases, { meta });
}