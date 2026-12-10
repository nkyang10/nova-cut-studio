// tests/startuptrace.test.mjs - Sprint 88-A (task-146): startuptrace engine
// (hermetic suite). startuptrace.js is pure ESM with ZERO imports, so every
// function is tested directly - no DOM, no disk, no ffmpeg, no Electron.
// The READ-ONLY composition sources are pinned the house way (source-regex
// pins, the tests/scalemodel.test.mjs validate.js pattern):
//   * renderer/js/app.js boot() - the phase-map anchors (boot(), openWelcome,
//     wireTour, the ?dev=1 hook object) must still exist where the registry
//     says they do;
//   * tools/perf-probe.mjs - BUDGET_STARTUP_MS = 2500 (the mirrored budget);
//   * docs/PERF.md - the measured anchors (576 / 895 / 2500).
// NODE.TEST TRAP: test(name, fn) takes EXACTLY two args - the four-arg form
// passes vacuously. Every test below has exactly two.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import nodePath from 'node:path';
import { ROOT, core } from './helpers.mjs';

const ST = await core('startuptrace');

const appSrc = fs.readFileSync(nodePath.join(ROOT, 'renderer', 'js', 'app.js'), 'utf8');
const probeSrc = fs.readFileSync(nodePath.join(ROOT, 'tools', 'perf-probe.mjs'), 'utf8');
const perfSrc = fs.readFileSync(nodePath.join(ROOT, 'docs', 'PERF.md'), 'utf8');
const stSrc = fs.readFileSync(nodePath.join(ROOT, 'renderer', 'js', 'startuptrace.js'), 'utf8');

// Deep-freeze check: primitives and null are immutable by definition (the
// house deepFreeze never touches them); objects/arrays must be frozen all
// the way down.
const deepFrozen = (o) => {
  if (o === null || typeof o !== 'object') return true;
  if (!Object.isFrozen(o)) return false;
  return Object.values(o).every(deepFrozen);
};

// A representative measured feed (the GUI's ?dev=1 deltas are inputs; these
// fixtures are test data, not measured facts).
const FEED = [
  { phase: 'project-init', durationMs: 2 },
  { phase: 'locale', durationMs: 3 },
  { phase: 'media-token', durationMs: 8 },
  { phase: 'font-dir', durationMs: 5 },
  { phase: 'preview-init', durationMs: 12 },
  { phase: 'timeline-init', durationMs: 15 },
  { phase: 'props-init', durationMs: 4 },
  { phase: 'core-wiring', durationMs: 20 },
  { phase: 'card-wiring', durationMs: 120 },
  { phase: 'tour-setup', durationMs: 3 },
  { phase: 'shortcuts', durationMs: 6 },
  { phase: 'dialog-build', durationMs: 6 },
  { phase: 'focus-menus', durationMs: 8 },
  { phase: 'library-restore', durationMs: 45 },
  { phase: 'first-render', durationMs: 90 },
  { phase: 'store-hooks', durationMs: 1 },
  { phase: 'version-status', durationMs: 2 },
  { phase: 'queue-restore', durationMs: 4 },
  { phase: 'autosave-arm', durationMs: 1 },
  { phase: 'welcome-open', durationMs: 30 },
  { phase: 'dev-hooks', durationMs: 7 }
];
const FEED_TOTAL = FEED.reduce((s, e) => s + e.durationMs, 0); // 392

// ---------------------------------------------------------------------------
// 0. Purity contract + export surface + source pins
// ---------------------------------------------------------------------------

test('module is pure: no DOM, no node built-ins, no nondeterminism, zero imports', () => {
  for (const forbidden of [
    /Math\.random\s*\(/, /Date\.now\s*\(/, /\brequire\s*\(/,
    /from\s+'node:/, /from\s+"node:/, /\bdocument\s*\./, /\bwindow\s*\./,
    /\bprocess\./, /\bsetTimeout\s*\(/, /\bfetch\s*\(/
  ]) {
    assert.ok(!forbidden.test(stSrc), `startuptrace.js must not contain ${forbidden}`);
  }
  const imports = [...stSrc.matchAll(/from\s+'([^']+)'/g)].map((m) => m[1]);
  assert.deepEqual(imports, [], 'startuptrace.js must have zero imports');
  // durations are INPUTS: no clock reads at module scope OR anywhere
  assert.ok(!/\bperformance\s*\.\s*now\s*\(/.test(stSrc), 'no performance.now() calls');
});

test('export surface is complete and the constant tables are frozen', () => {
  for (const name of ['STARTUP_BUDGET_MS', 'WARN_BAND_PCT', 'DEFAULT_REGRESS_TOLERANCE_MS',
    'BOOT_PHASES', 'PHASE_IDS', 'DEFERRAL_CANDIDATES', 'CALIBRATION',
    'BASELINE_FORMAT', 'BASELINE_VERSION',
    'createLedger', 'startupVerdict', 'deferralPlan', 'regressionCheck',
    'serializeBaseline', 'parseBaseline']) {
    assert.ok(ST[name] !== undefined, `missing export: ${name}`);
  }
  for (const frozen of [ST.BOOT_PHASES, ST.PHASE_IDS, ST.DEFERRAL_CANDIDATES,
    ST.CALIBRATION, ST.CALIBRATION.anchors]) {
    assert.ok(Object.isFrozen(frozen), 'constant tables must be frozen');
  }
  assert.equal(ST.STARTUP_BUDGET_MS, 2500);
  assert.equal(ST.WARN_BAND_PCT, 10);
  assert.equal(ST.BASELINE_FORMAT, 'novacut-startup-baseline');
  assert.equal(ST.BASELINE_VERSION, 1);
});

test('boot-phase map: unique ids, registry order, every phase documented', () => {
  const ids = ST.BOOT_PHASES.map((p) => p.id);
  assert.equal(new Set(ids).size, ids.length, 'phase ids must be unique');
  assert.deepEqual([...ST.PHASE_IDS], ids, 'PHASE_IDS mirrors BOOT_PHASES order');
  for (const p of ST.BOOT_PHASES) {
    assert.ok(typeof p.label === 'string' && p.label.length, `${p.id}: label`);
    assert.ok(/^L\d+/.test(p.bootLines), `${p.id}: bootLines must reference app.js lines (${p.bootLines})`);
    assert.ok(typeof p.covers === 'string' && p.covers.length, `${p.id}: covers`);
    assert.equal(typeof p.deferrable, 'boolean', `${p.id}: deferrable`);
  }
  // the 21 phases of the real boot() sequence, in order
  assert.deepEqual(ids, [
    'project-init', 'locale', 'media-token', 'font-dir', 'preview-init',
    'timeline-init', 'props-init', 'core-wiring', 'card-wiring', 'tour-setup',
    'shortcuts', 'dialog-build', 'focus-menus', 'library-restore',
    'first-render', 'store-hooks', 'version-status', 'queue-restore',
    'autosave-arm', 'welcome-open', 'dev-hooks'
  ]);
});

test('app.js boot() anchors still exist where the registry says (source pin)', () => {
  assert.ok(appSrc.includes('async function boot() {'), 'boot() anchor');
  assert.ok(appSrc.includes('await openWelcome();'), 'welcome-open anchor');
  assert.ok(appSrc.includes('wireTour();'), 'tour-setup anchor');
  assert.ok(appSrc.includes('window.__novacut = {'), 'dev-hooks anchor');
  assert.ok(appSrc.includes('await loadMediaToken();'), 'media-token anchor');
  assert.ok(appSrc.includes('renderMediaBin();'), 'first-render anchor');
});

// S88-B (task-151) anchor refresh - the NARROW exception (data refresh, NOT
// pin weakening; the S75 lesson stands): tools/perf-probe.mjs refreshes the
// docs/PERF.md measured section on EVERY run, so the two PERF.md literals
// below moved with the S88-B AFTER runs while this sprint refreshed them.
// Same host as the calibration (win32/x64 - 16 logical CPUs AMD Ryzen 7
// 9700X - 125.7 GB RAM - Node v24.22.3 - Electron 45.6.1), single-run
// comparisons (the PERF.md stance). The measured series on this host:
//   576 ms  2026-12-09T21:27 pre-S88-B (the engine's CALIBRATION anchor)
//   553 ms  2026-12-09T21:50 pre-S88-B
//   607 ms  S88-B BEFORE run (pre-surgery tree)
//   696 ms  S88-B AFTER run #1   \  the AFTER pair brackets the pre-surgery
//   597 ms  S88-B AFTER run #2   /  band - single-run variance on this host
//                                   spans ~140 ms across same-code runs
// The deferrals move work PAST the measured budget window (the eager path
// only shrinks; the feed is ~21 performance.now() deltas), so no structural
// startup regression is possible from them - the two AFTER figures sitting
// inside/below the pre-surgery band is the expected outcome. The pins below
// carry the CURRENT refreshed figures the PERF.md measured section holds
// (the tool refreshes it on every probe run; the series on this host:
// 576 (S88-A baseline) -> 597/910 (S88-B AFTER 22:13Z) -> 604/? (v2.9.0
// gate) -> 601/911 (v2.9.0 gate refresh) -> 600 ms real path / 918 ms
// dev harness (v2.10.0 gate run) -> 561 ms real path / 882 ms
// dev harness (v2.11.0 gate run) -> 553 ms real path / 860 ms
// dev harness (v2.12.0 gate run) -> **599 ms** real path / 923 ms
// dev harness (v3.0.0 gate run) - all inside the 553-696 single-run
// variance band, none near the 2500 budget). REFRESH RULE: when a probe run
// moves these literals, update the pin + the series comment here
// (measured-data refresh, never pin-weakening); the engine's frozen
// CALIBRATION (576/895) is engine DATA - it stays untouched, and the
// deepEqual below still pins it.
test('budget + anchor pins against the read-only sources', () => {
  assert.ok(/BUDGET_STARTUP_MS = 2500/.test(probeSrc), 'perf-probe budget pin');
  assert.ok(perfSrc.includes('**599 ms**'), 'PERF.md real-path anchor pin (v3.0.0 gate-run refreshed: was **553 ms**, **561 ms**, **600 ms**, **601 ms**, **597 ms** S88-B, **576 ms** S88-A - see the refresh rule above)');
  assert.ok(perfSrc.includes('923 ms'), 'PERF.md dev-harness anchor pin (v3.0.0 gate-run refreshed: was 860 ms, 882 ms, 918 ms, 911 ms, 910 ms S88-B, 895 ms S88-A - see the refresh rule above)');
  assert.deepEqual(ST.CALIBRATION.anchors, {
    startupBudgetMs: 2500, realPathMs: 576, devHarnessMs: 895, headroomMs: 1924
  });
  assert.ok(ST.CALIBRATION.host.includes('Ryzen 7 9700X'), 'host line rides the calibration');
});

test('deferral candidates reference real phases and carry risk + basis', () => {
  const ids = new Set(ST.PHASE_IDS);
  for (const c of ST.DEFERRAL_CANDIDATES) {
    assert.ok(ids.has(c.phase), `candidate phase ${c.phase} must be a registered phase`);
    assert.ok(['low', 'medium', 'high'].includes(c.riskLevel), `${c.phase}: riskLevel`);
    assert.ok(c.risk.length > 20, `${c.phase}: risk note`);
    assert.ok(c.rationale.length > 20, `${c.phase}: rationale`);
    assert.ok(/PLAN ESTIMATE/.test(c.savingBasis), `${c.phase}: saving basis must be labelled an estimate`);
    assert.ok(c.defaultSavingMs > 0, `${c.phase}: default saving`);
  }
  // the roadmap's named candidates are present
  const cand = new Set(ST.DEFERRAL_CANDIDATES.map((c) => c.phase));
  for (const p of ['card-wiring', 'library-restore', 'dialog-build', 'tour-setup', 'dev-hooks']) {
    assert.ok(cand.has(p), `deferral candidate missing: ${p}`);
  }
  // rejected phases are marked non-deferrable in the registry
  for (const p of ['timeline-init', 'first-render', 'welcome-open', 'autosave-arm', 'shortcuts', 'store-hooks']) {
    const ph = ST.BOOT_PHASES.find((x) => x.id === p);
    assert.equal(ph.deferrable, false, `${p} must be non-deferrable`);
    assert.ok(!cand.has(p), `${p} must not be a candidate`);
  }
});

// ---------------------------------------------------------------------------
// 1. createLedger
// ---------------------------------------------------------------------------

test('createLedger: totals, pre-first-paint subset, verdict at the default budget', () => {
  const led = ST.createLedger(FEED);
  assert.equal(led.total, FEED_TOTAL);
  assert.equal(led.prePaintMs, FEED_TOTAL, 'no deferrals recorded: prePaintMs === total');
  assert.equal(led.budgetMs, 2500);
  assert.equal(led.verdict, 'pass');
  assert.equal(led.ok, true);
  assert.deepEqual(led.warnings, []);
  assert.equal(led.meta, null);
  assert.deepEqual(led.phases.map((p) => p.phase), FEED.map((p) => p.phase), 'feed order preserved');
});

test('createLedger: deferred phases leave the verdict reading but stay in total', () => {
  const feed = FEED.map((e) => (e.phase === 'library-restore' ? { ...e, deferred: true } : e));
  const led = ST.createLedger(feed);
  assert.equal(led.total, FEED_TOTAL);
  assert.equal(led.prePaintMs, FEED_TOTAL - 45);
  assert.equal(led.phases.find((p) => p.phase === 'library-restore').deferred, true);
  // a deferred-heavy ledger still passes on its pre-paint window
  assert.equal(led.verdict, 'pass');
});

test('createLedger: object-map + { phases } feeds accepted, registry order for maps', () => {
  const mapFeed = { 'library-restore': { durationMs: 40 }, 'timeline-init': { durationMs: 15 } };
  const a = ST.createLedger(mapFeed);
  assert.deepEqual(a.phases.map((p) => p.phase), ['timeline-init', 'library-restore'], 'registry order');
  assert.equal(a.total, 55);
  const wrapped = ST.createLedger({ phases: [{ phase: 'locale', durationMs: 3 }] });
  assert.equal(wrapped.total, 3);
  // a map value carrying a conflicting phase field warns; the key wins
  const seen = [];
  const b = ST.createLedger({ 'locale': { phase: 'timeline-init', durationMs: 3 } }, { warn: (m) => seen.push(m) });
  assert.deepEqual(b.phases.map((p) => p.phase), ['locale']);
  assert.ok(seen.some((m) => m.includes('map key wins')));
});

test('createLedger: junk tolerance - drops, clamps, warns, never throws', () => {
  const seen = [];
  const led = ST.createLedger([
    null, 42, 'str',
    { durationMs: 5 },                                  // no phase name
    { phase: 'locale', durationMs: NaN },               // non-finite
    { phase: 'locale', durationMs: '12' },              // non-number
    { phase: 'media-token', durationMs: -7 },           // negative -> clamp
    { phase: 'experimental-phase', durationMs: 9 },     // unknown -> keep + warn
    { phase: 'timeline-init', durationMs: 15 },
    { phase: 'timeline-init', durationMs: 99 }          // duplicate -> keep first
  ], { warn: (m) => seen.push(m) });
  assert.deepEqual(led.phases.map((p) => p.phase), ['media-token', 'experimental-phase', 'timeline-init']);
  assert.equal(led.phases[0].durationMs, 0, 'negative clamped to 0');
  assert.equal(led.total, 24, '0 (clamped) + 9 (unknown kept) + 15 (first timeline-init)');
  assert.ok(led.warnings.length >= 7, 'every drop/clamp/unknown warns');
  assert.ok(seen.length === led.warnings.length, 'opts.warn mirrors result.warnings');
});

test('createLedger: junk feeds degrade to an empty ledger with warnings', () => {
  for (const junk of [null, undefined, 42, 'str', true, [], { phases: 'nope' }]) {
    const led = ST.createLedger(junk);
    assert.equal(led.total, 0);
    assert.equal(led.prePaintMs, 0);
    assert.deepEqual(led.phases, []);
    assert.equal(led.verdict, 'pass'); // 0 < 2250 - empty is a pass, honestly labelled
  }
  const led = ST.createLedger({ phases: null });
  assert.ok(led.warnings.length >= 1);
});

test('createLedger: dependsOn validation + cycle detection', () => {
  const seen = [];
  const led = ST.createLedger([
    { phase: 'timeline-init', durationMs: 10, dependsOn: ['props-init', 'not-a-phase', 7] },
    { phase: 'props-init', durationMs: 4 },
    { phase: 'first-render', durationMs: 50, dependsOn: ['timeline-init', 'library-restore'] }
  ], { warn: (m) => seen.push(m) });
  const tl = led.phases.find((p) => p.phase === 'timeline-init');
  assert.deepEqual(tl.dependsOn, ['props-init'], 'unknown dependency dropped');
  assert.ok(seen.some((m) => m.includes('not-a-phase')));
  assert.ok(seen.some((m) => m.includes('library-restore')), 'dependency on an unmeasured phase warns');
  // cycle
  const seen2 = [];
  ST.createLedger([
    { phase: 'timeline-init', durationMs: 1, dependsOn: ['props-init'] },
    { phase: 'props-init', durationMs: 1, dependsOn: ['timeline-init'] }
  ], { warn: (m) => seen2.push(m) });
  assert.ok(seen2.some((m) => m.includes('dependency cycle')), 'cycle warned');
});

test('createLedger: meta carries host/capturedAt strings; junk meta degrades', () => {
  const led = ST.createLedger([{ phase: 'locale', durationMs: 3 }], { meta: { host: 'test-host', capturedAt: '2026-12-10T00:00:00.000Z' } });
  assert.deepEqual(led.meta, { host: 'test-host', capturedAt: '2026-12-10T00:00:00.000Z' });
  const seen = [];
  const led2 = ST.createLedger([{ phase: 'locale', durationMs: 3 }], { meta: { host: 42, capturedAt: '  ' }, warn: (m) => seen.push(m) });
  assert.equal(led2.meta, null);
  assert.equal(seen.length, 2, 'junk meta keys warn');
});

test('createLedger: frozen-input purity + deep-frozen outputs', () => {
  const feed = Object.freeze(FEED.map((e) => Object.freeze(e)));
  const before = JSON.stringify(feed);
  const led = ST.createLedger(feed);
  assert.equal(JSON.stringify(feed), before, 'input never mutated');
  assert.ok(deepFrozen(led), 'ledger deep-frozen');
  assert.throws(() => { led.phases.push({}); }, TypeError);
});

// ---------------------------------------------------------------------------
// 2. startupVerdict - budget boundaries
// ---------------------------------------------------------------------------

test('startupVerdict: three bands at the default budget (2249/2250/2499/2500/2501)', () => {
  const at = (ms) => ST.startupVerdict([{ phase: 'first-render', durationMs: ms }]);
  assert.equal(at(2249).verdict, 'pass');
  assert.equal(at(2250).verdict, 'warn');   // warn band inclusive at its lower edge
  assert.equal(at(2499).verdict, 'warn');
  assert.equal(at(2500).verdict, 'fail');   // probe stance: >= budget is a fail
  assert.equal(at(2501).verdict, 'fail');
  assert.equal(at(2249).ok, true);
  assert.equal(at(2250).ok, false);
  assert.equal(at(2500).ok, false);
});

test('startupVerdict: warn band is the last 10% of budget by default', () => {
  const v = ST.startupVerdict([{ phase: 'first-render', durationMs: 2400 }]);
  assert.equal(v.warnThresholdMs, 2250);
  assert.equal(v.budgetMs, 2500);
  assert.equal(v.headroomMs, 100);
  assert.equal(v.verdict, 'warn');
});

test('startupVerdict: custom budgetMs + warnBandPct overrides', () => {
  const v = ST.startupVerdict([{ phase: 'first-render', durationMs: 100 }], { budgetMs: 120, warnBandPct: 20 });
  assert.equal(v.budgetMs, 120);
  assert.equal(v.warnThresholdMs, 96);
  assert.equal(v.verdict, 'warn'); // 100 >= 96 and < 120
  const v2 = ST.startupVerdict([{ phase: 'first-render', durationMs: 90 }], { budgetMs: 120, warnBandPct: 20 });
  assert.equal(v2.verdict, 'pass');
  const v3 = ST.startupVerdict([{ phase: 'first-render', durationMs: 125 }], { budgetMs: 120 });
  assert.equal(v3.verdict, 'fail');
});

test('startupVerdict: junk overrides degrade to defaults with warnings', () => {
  const seen = [];
  const v = ST.startupVerdict(
    [{ phase: 'first-render', durationMs: 100 }],
    { budgetMs: 'lots', warnBandPct: 500, warn: (m) => seen.push(m) }
  );
  assert.equal(v.budgetMs, 2500);
  assert.equal(v.warnThresholdMs, 2250);
  assert.equal(seen.length, 2);
});

test('startupVerdict: verdict reads the pre-first-paint window, not the full total', () => {
  // 2400 eager + 200 deferred: total 2600 (over budget) but the pre-paint
  // window is 2400 (warn band) - the deferred phase runs after first paint.
  const v = ST.startupVerdict([
    { phase: 'first-render', durationMs: 2400 },
    { phase: 'library-restore', durationMs: 200, deferred: true }
  ]);
  assert.equal(v.total, 2600);
  assert.equal(v.prePaintMs, 2400);
  assert.equal(v.verdict, 'warn');
});

test('startupVerdict: per-phase findings ONLY for fed phase budgets', () => {
  const led = [{ phase: 'timeline-init', durationMs: 30 }, { phase: 'first-render', durationMs: 200 }];
  const none = ST.startupVerdict(led);
  assert.deepEqual(none.phaseFindings, [], 'no budgets fed: no per-phase findings');
  const v = ST.startupVerdict(led, { phaseBudgets: { 'timeline-init': 25, 'first-render': 100, 'locale': 5 } });
  // timeline-init 30 >= 25 -> fail; first-render 200 >= 100 -> fail;
  // locale has no measurement -> no finding even though a budget was fed.
  assert.equal(v.phaseFindings.length, 2);
  assert.deepEqual(v.phaseFindings.map((f) => f.phase), ['timeline-init', 'first-render']);
  assert.ok(v.phaseFindings.every((f) => f.severity === 'fail'));
  const w = ST.startupVerdict([{ phase: 'timeline-init', durationMs: 23 }], { phaseBudgets: { 'timeline-init': 25 } });
  assert.equal(w.phaseFindings.length, 1);
  assert.equal(w.phaseFindings[0].severity, 'warn'); // 23 >= 22.5 band
});

test('startupVerdict: accepts createLedger output and raw feeds identically', () => {
  const a = ST.startupVerdict(ST.createLedger(FEED));
  const b = ST.startupVerdict(FEED);
  assert.equal(a.verdict, b.verdict);
  assert.equal(a.prePaintMs, b.prePaintMs);
  assert.equal(a.total, FEED_TOTAL);
});

// ---------------------------------------------------------------------------
// 3. deferralPlan
// ---------------------------------------------------------------------------

test('deferralPlan: ordered by estimated saving, defaults when unmeasured', () => {
  const { plan } = ST.deferralPlan([]);
  const order = plan.map((c) => c.phase);
  assert.deepEqual(order, ['library-restore', 'card-wiring', 'dialog-build', 'dev-hooks', 'queue-restore', 'tour-setup', 'version-status']);
  for (const c of plan) {
    assert.equal(c.savingSource, 'estimated-default');
    assert.equal(c.measuredDurationMs, null);
    assert.equal(c.applied, false);
    assert.ok(c.risk.length && c.rationale.length && c.savingBasis.length);
  }
  // savings math against the documented defaults
  const byPhase = Object.fromEntries(plan.map((c) => [c.phase, c.estimatedSavingMs]));
  assert.deepEqual(byPhase, {
    'library-restore': 40, 'card-wiring': 12, 'dialog-build': 6,
    'dev-hooks': 5, 'queue-restore': 4, 'tour-setup': 3, 'version-status': 2
  });
});

test('deferralPlan: measured durations override the defaults and relabel', () => {
  const led = ST.createLedger([
    { phase: 'library-restore', durationMs: 88.5 },
    { phase: 'card-wiring', durationMs: 30 },
    { phase: 'version-status', durationMs: 0 }
  ]);
  const { plan } = ST.deferralPlan(led);
  const byPhase = Object.fromEntries(plan.map((c) => [c.phase, c]));
  assert.equal(byPhase['library-restore'].estimatedSavingMs, 88.5);
  assert.equal(byPhase['library-restore'].savingSource, 'measured');
  assert.equal(byPhase['library-restore'].measuredDurationMs, 88.5);
  assert.equal(byPhase['card-wiring'].estimatedSavingMs, 30);
  // 88.5 > 30 > 12(default card-wiring dropped: measured 30) ... order check:
  assert.equal(plan[0].phase, 'library-restore');
  assert.equal(plan[1].phase, 'card-wiring');
  // version-status measured 0 keeps its measured label (saving 0)
  assert.equal(byPhase['version-status'].savingSource, 'measured');
  assert.equal(byPhase['version-status'].estimatedSavingMs, 0);
  // unmeasured candidates keep defaults
  assert.equal(byPhase['tour-setup'].estimatedSavingMs, 3);
  assert.equal(byPhase['tour-setup'].savingSource, 'estimated-default');
});

test('deferralPlan: applied flags reflect the ledger deferred marks', () => {
  const led = ST.createLedger([
    { phase: 'library-restore', durationMs: 40, deferred: true },
    { phase: 'card-wiring', durationMs: 12 }
  ]);
  const { plan } = ST.deferralPlan(led);
  const byPhase = Object.fromEntries(plan.map((c) => [c.phase, c]));
  assert.equal(byPhase['library-restore'].applied, true);
  assert.equal(byPhase['card-wiring'].applied, false);
});

test('deferralPlan: exclude filter + junk exclude warnings', () => {
  const { plan } = ST.deferralPlan([], { exclude: ['library-restore', 'card-wiring'] });
  assert.deepEqual(plan.map((c) => c.phase), ['dialog-build', 'dev-hooks', 'queue-restore', 'tour-setup', 'version-status']);
  const seen = [];
  ST.deferralPlan([], { exclude: [42, ''], warn: (m) => seen.push(m) });
  assert.equal(seen.length, 2, 'junk exclude entries warn');
  const seen2 = [];
  ST.deferralPlan([], { exclude: 'nope', warn: (m) => seen2.push(m) });
  assert.equal(seen2.length, 1);
});

test('deferralPlan: deterministic + deep-frozen output', () => {
  const a = ST.deferralPlan(FEED);
  const b = ST.deferralPlan(FEED);
  assert.equal(JSON.stringify(a), JSON.stringify(b));
  assert.ok(deepFrozen(a));
  assert.equal(a.totalEstimatedSavingMs, a.plan.reduce((s, c) => s + c.estimatedSavingMs, 0));
});

// ---------------------------------------------------------------------------
// 4. regressionCheck
// ---------------------------------------------------------------------------

const BASE = ST.createLedger([
  { phase: 'timeline-init', durationMs: 15 },
  { phase: 'card-wiring', durationMs: 120 },
  { phase: 'library-restore', durationMs: 45 },
  { phase: 'first-render', durationMs: 90 },
  { phase: 'welcome-open', durationMs: 30 }
]);

test('regressionCheck: phase deltas - regressed/improved/stable/added/removed', () => {
  const cur = ST.createLedger([
    { phase: 'timeline-init', durationMs: 15 },        // stable (delta 0)
    { phase: 'card-wiring', durationMs: 132 },         // +12 -> regressed
    { phase: 'library-restore', durationMs: 40 },      // -5 -> stable (tolerance 5)
    { phase: 'first-render', durationMs: 100 },        // +10 -> regressed
    { phase: 'welcome-open', durationMs: 24 },         // -6 -> improved
    { phase: 'props-init', durationMs: 4 }             // added
    // timeline-init... base also had no 'removed' here; add one below
  ]);
  const r = ST.regressionCheck(cur, BASE);
  const byPhase = Object.fromEntries(r.phases.map((p) => [p.phase, p]));
  assert.equal(byPhase['timeline-init'].status, 'stable');
  assert.equal(byPhase['card-wiring'].status, 'regressed');
  assert.equal(byPhase['card-wiring'].deltaMs, 12);
  assert.equal(byPhase['library-restore'].status, 'stable'); // -5 within tolerance
  assert.equal(byPhase['first-render'].status, 'regressed');
  assert.equal(byPhase['welcome-open'].status, 'improved');
  assert.equal(byPhase['props-init'].status, 'added');
  assert.equal(byPhase['props-init'].deltaMs, null);
  // removed: base-only phase
  const r2 = ST.regressionCheck(ST.createLedger([{ phase: 'timeline-init', durationMs: 15 }]), BASE);
  assert.equal(Object.fromEntries(r2.phases.map((p) => [p.phase, p]))['card-wiring'].status, 'removed');
});

test('regressionCheck: tolerance boundary + custom toleranceMs', () => {
  const base = ST.createLedger([{ phase: 'card-wiring', durationMs: 100 }]);
  const cur = ST.createLedger([{ phase: 'card-wiring', durationMs: 105 }]);
  assert.equal(ST.regressionCheck(cur, base).phases[0].status, 'stable'); // delta 5 = tolerance
  const cur2 = ST.createLedger([{ phase: 'card-wiring', durationMs: 105.5 }]);
  assert.equal(ST.regressionCheck(cur2, base).phases[0].status, 'regressed');
  const cur3 = ST.createLedger([{ phase: 'card-wiring', durationMs: 102 }]);
  assert.equal(ST.regressionCheck(cur3, base, { toleranceMs: 1 }).phases[0].status, 'regressed');
  const seen = [];
  ST.regressionCheck(cur, base, { toleranceMs: -3, warn: (m) => seen.push(m) });
  assert.equal(seen.length, 1);
});

test('regressionCheck: totals, delta and verdicts', () => {
  const cur = ST.createLedger(FEED);
  const r = ST.regressionCheck(cur, BASE);
  const basePre = BASE.prePaintMs; // 300
  assert.equal(r.currentPrePaintMs, FEED_TOTAL);
  assert.equal(r.baselinePrePaintMs, basePre);
  assert.equal(r.totalDeltaMs, FEED_TOTAL - basePre);
  assert.equal(r.verdict, 'pass');
  assert.equal(r.baselineVerdict, 'pass');
  // every shared phase is delta 0 (stable) and the extra FEED phases are
  // 'added' - so ok holds: pass verdict, zero regressions, zero over-budget.
  assert.equal(r.ok, true);
});

test('regressionCheck: ok requires pass verdict AND no regressions AND no over-budget phases', () => {
  const base = ST.createLedger([{ phase: 'card-wiring', durationMs: 100 }]);
  const clean = ST.createLedger([{ phase: 'card-wiring', durationMs: 102 }]);
  assert.equal(ST.regressionCheck(clean, base).ok, true, 'stable delta, passing verdict');
  const regressed = ST.createLedger([{ phase: 'card-wiring', durationMs: 120 }]);
  assert.equal(ST.regressionCheck(regressed, base).ok, false, 'a regression breaks ok even under budget');
  // over-budget phase flag breaks ok even without a delta regression
  const cur = ST.createLedger([{ phase: 'card-wiring', durationMs: 100 }]);
  const r = ST.regressionCheck(cur, base, { phaseBudgets: { 'card-wiring': 50 } });
  assert.equal(r.phases[0].overBudget, true);
  assert.equal(r.phases[0].budgetMs, 50);
  assert.equal(r.ok, false);
});

test('regressionCheck: recommendations - defer candidates first, investigate after', () => {
  const cur = ST.createLedger([
    { phase: 'card-wiring', durationMs: 200 },    // candidate, +80 -> defer rec
    { phase: 'first-render', durationMs: 190 },   // NOT a candidate -> investigate
    { phase: 'library-restore', durationMs: 45 }, // candidate but stable -> no rec
    { phase: 'timeline-init', durationMs: 15 },
    { phase: 'welcome-open', durationMs: 30 }
  ]);
  const r = ST.regressionCheck(cur, BASE);
  const recs = r.recommendations;
  assert.equal(recs.length, 2);
  assert.equal(recs[0].phase, 'card-wiring');
  assert.equal(recs[0].action, 'defer-past-first-paint');
  assert.equal(recs[0].estimatedSavingMs, 200, 'saving rides the measured duration');
  assert.equal(recs[0].savingSource, 'measured');
  assert.ok(recs[0].risk.length > 20);
  assert.equal(recs[1].phase, 'first-render');
  assert.equal(recs[1].action, 'investigate');
  assert.equal(recs[1].estimatedSavingMs, undefined);
});

test('regressionCheck: failing total with no phase candidate fires the top-deferral fallback', () => {
  // a ledger whose pre-paint total fails the budget, with every regressed
  // phase non-candidate (first-render) -> the fallback prepends the top plan
  // candidate (library-restore, the largest default).
  const base = ST.createLedger([
    { phase: 'first-render', durationMs: 2400 },
    { phase: 'timeline-init', durationMs: 10 }
  ]);
  const cur = ST.createLedger([
    { phase: 'first-render', durationMs: 2600 },
    { phase: 'timeline-init', durationMs: 10 }
  ]);
  const r = ST.regressionCheck(cur, base);
  assert.equal(r.verdict, 'fail');
  assert.equal(r.ok, false);
  assert.equal(r.recommendations[0].phase, 'library-restore');
  assert.equal(r.recommendations[0].action, 'defer-past-first-paint');
  assert.equal(r.recommendations[0].savingSource, 'estimated-default');
  assert.ok(/fails the 2500 ms budget/.test(r.recommendations[0].note));
});

test('regressionCheck: junk on either side degrades with warnings, never throws', () => {
  const seen = [];
  const r = ST.regressionCheck(null, 'junk', { warn: (m) => seen.push(m) });
  assert.equal(r.verdict, 'pass'); // empty vs empty
  assert.equal(r.ok, true);
  assert.ok(seen.length >= 2, 'both junk sides warn');
  assert.ok(deepFrozen(r));
  const r2 = ST.regressionCheck(BASE, ST.createLedger(FEED));
  assert.equal(r2.baselineVerdict, 'pass');
  assert.equal(typeof r2.currentVerdict, 'string');
});

// ---------------------------------------------------------------------------
// 5. Baseline persistence (all-or-nothing)
// ---------------------------------------------------------------------------

test('serializeBaseline: round-trips a ledger exactly (deep-equal)', () => {
  const led = ST.createLedger([
    { phase: 'timeline-init', durationMs: 15.25 },
    { phase: 'library-restore', durationMs: 40, deferred: true },
    { phase: 'first-render', durationMs: 90, dependsOn: ['timeline-init', 'library-restore'] }
  ], { meta: { host: 'test-host', capturedAt: '2026-12-10T00:00:00.000Z' } });
  const text = ST.serializeBaseline(led);
  const doc = JSON.parse(text);
  assert.equal(doc.format, ST.BASELINE_FORMAT);
  assert.equal(doc.version, ST.BASELINE_VERSION);
  assert.equal(doc.host, 'test-host');
  assert.equal(doc.capturedAt, '2026-12-10T00:00:00.000Z');
  const back = ST.parseBaseline(text);
  assert.deepEqual(back, led);
  // byte-stability: serialize(parse(serialize(x))) === serialize(x)
  assert.equal(ST.serializeBaseline(back), text);
});

test('parseBaseline: BOM + object input tolerated; absent keys stay absent', () => {
  const text = ST.serializeBaseline([{ phase: 'locale', durationMs: 3 }]);
  const bom = ST.parseBaseline('\ufeff' + text);
  assert.equal(bom.total, 3);
  const obj = ST.parseBaseline(JSON.parse(text));
  assert.equal(obj.total, 3);
  assert.equal(obj.phases[0].deferred, undefined, 'absent stays absent');
  assert.equal(obj.meta, null);
});

test('serializeBaseline: accepts ledger / {phases} / bare array; opts.meta rides over', () => {
  const a = ST.serializeBaseline({ phases: [{ phase: 'locale', durationMs: 3 }] });
  const b = ST.serializeBaseline([{ phase: 'locale', durationMs: 3 }]);
  assert.equal(a, b);
  const led = ST.createLedger([{ phase: 'locale', durationMs: 3 }], { meta: { host: 'old' } });
  const c = ST.serializeBaseline(led, { meta: { host: 'new', capturedAt: '2026-12-10T01:00:00.000Z' } });
  const doc = JSON.parse(c);
  assert.equal(doc.host, 'new');
  assert.equal(doc.capturedAt, '2026-12-10T01:00:00.000Z');
});

test('serializeBaseline: all-or-nothing refusals (throws)', () => {
  assert.throws(() => ST.serializeBaseline(null), /expects a ledger/);
  assert.throws(() => ST.serializeBaseline(42), /expects a ledger/);
  assert.throws(() => ST.serializeBaseline([{ phase: 'locale', durationMs: 'x' }]), /non-finite/);
  assert.throws(() => ST.serializeBaseline([{ phase: 'no-such-phase', durationMs: 1 }]), /not a known boot phase/);
  assert.throws(() => ST.serializeBaseline([{ phase: 'locale', durationMs: 1 }, { phase: 'locale', durationMs: 2 }]), /duplicate/);
  assert.throws(() => ST.serializeBaseline([{ phase: 'locale', durationMs: 1, deferred: 'yes' }]), /not a boolean/);
  assert.throws(() => ST.serializeBaseline([{ phase: 'locale', durationMs: 1, dependsOn: 'nope' }]), /dependsOn is not an array/);
  assert.throws(() => ST.serializeBaseline([{ phase: 'locale', durationMs: 1, dependsOn: ['ghost'] }]), /unknown phase/);
  assert.throws(() => ST.serializeBaseline([{ phase: 'locale', durationMs: 1 }], { meta: 42 }), /opts.meta/);
  assert.throws(() => ST.serializeBaseline([{ phase: 'locale', durationMs: 1 }], { meta: { host: 42 } }), /meta.host/);
});

test('parseBaseline: all-or-nothing refusals (throws)', () => {
  assert.throws(() => ST.parseBaseline('{not json'), /not valid JSON/);
  assert.throws(() => ST.parseBaseline(null), /expected a baseline object/);
  assert.throws(() => ST.parseBaseline('42'), /expected a baseline object/);
  assert.throws(() => ST.parseBaseline(JSON.stringify({ format: 'wrong', version: 1, phases: [] })), /format must be/);
  assert.throws(() => ST.parseBaseline(JSON.stringify({ format: ST.BASELINE_FORMAT, version: 99, phases: [] })), /unsupported baseline version/);
  assert.throws(() => ST.parseBaseline(JSON.stringify({ format: ST.BASELINE_FORMAT, version: 1, phases: 'nope' })), /must be an array/);
  assert.throws(() => ST.parseBaseline(JSON.stringify({ format: ST.BASELINE_FORMAT, version: 1, phases: [{ phase: 'ghost', durationMs: 1 }] })), /not a known boot phase/);
  assert.throws(() => ST.parseBaseline(JSON.stringify({ format: ST.BASELINE_FORMAT, version: 1, phases: [{ phase: 'locale' }] })), /non-finite/);
  assert.throws(() => ST.parseBaseline(JSON.stringify({ format: ST.BASELINE_FORMAT, version: 1, phases: [{ phase: 'locale', durationMs: 1 }, { phase: 'locale', durationMs: 2 }] })), /duplicate/);
  assert.throws(() => ST.parseBaseline(JSON.stringify({ format: ST.BASELINE_FORMAT, version: 1, phases: [{ phase: 'locale', durationMs: 1, dependsOn: ['ghost'] }] })), /unknown phase/);
  // a negative duration is the documented silent repair (clamps to 0)
  const rep = ST.parseBaseline(JSON.stringify({ format: ST.BASELINE_FORMAT, version: 1, phases: [{ phase: 'locale', durationMs: -5 }] }));
  assert.equal(rep.total, 0);
});

// ---------------------------------------------------------------------------
// 6. Cross-cutting: determinism + the full consumer flow
// ---------------------------------------------------------------------------

test('every entry point is deterministic: same inputs -> identical outputs', () => {
  const j = (x) => JSON.stringify(x);
  assert.equal(j(ST.createLedger(FEED)), j(ST.createLedger(FEED)));
  assert.equal(j(ST.startupVerdict(FEED)), j(ST.startupVerdict(FEED)));
  assert.equal(j(ST.deferralPlan(FEED)), j(ST.deferralPlan(FEED)));
  assert.equal(j(ST.regressionCheck(FEED, BASE)), j(ST.regressionCheck(FEED, BASE)));
  const led = ST.createLedger(FEED);
  assert.equal(j(ST.serializeBaseline(led)), j(ST.serializeBaseline(ST.createLedger(FEED))));
});

test('the S88-B consumer flow: feed -> verdict -> plan -> persist -> regress', () => {
  // 1. the GUI feeds measured phase durations (fixture) and reads the verdict
  const run1 = ST.createLedger(FEED);
  assert.equal(ST.startupVerdict(run1).verdict, 'pass');
  // 2. the plan says what CAN ride after first paint
  const plan = ST.deferralPlan(run1);
  assert.ok(plan.plan.length >= 5);
  // 3. the baseline is persisted (parse round-trips)
  const text = ST.serializeBaseline(run1, { meta: { host: 'ci-host' } });
  const baseline = ST.parseBaseline(text);
  // 4. a later run regresses card-wiring past tolerance -> the plan's
  //    top measured candidate is recommended
  const regressedFeed = FEED.map((e) => (e.phase === 'card-wiring' ? { ...e, durationMs: e.durationMs + 30 } : e));
  const run2 = ST.createLedger(regressedFeed);
  const r = ST.regressionCheck(run2, baseline);
  assert.equal(r.ok, false);
  const deferRec = r.recommendations.find((x) => x.action === 'defer-past-first-paint');
  assert.ok(deferRec, 'the regressed candidate gets a deferral recommendation');
  assert.equal(deferRec.phase, 'card-wiring');
  assert.equal(deferRec.estimatedSavingMs, 150); // the measured regressed duration
  // 5. applying the deferral (marking the phase deferred) moves its cost out
  //    of the verdict window
  const deferred = ST.createLedger(regressedFeed.map((e) => (e.phase === 'card-wiring' ? { ...e, deferred: true } : e)));
  assert.equal(ST.startupVerdict(deferred).prePaintMs, run1.total - 120);
  assert.ok(deepFrozen(r));
});