// tests/pacing.test.mjs - unit tests for the Retention & Pacing Toolkit engine
// (renderer/js/pacing.js, Sprint 39A). Fully hermetic: small synthetic projects
// built inline, no ffmpeg, no DOM, no files touched. NOT registered in
// package.json (run via `node --test tests/pacing.test.mjs` directly).
import test from 'node:test';
import assert from 'node:assert/strict';
import { core } from './helpers.mjs';

const P = await core('pacing');
const {
  PACING_DEFAULTS, HOOK_LABEL_WORDS,
  cutDensityMap, holdAnalysis, patternInterruptSuggestions, pacingVerdict
} = P;

// ---------- inline fixtures ----------

const clip = (id, mediaId, start, duration, extra = {}) =>
  ({ id, mediaId, start, duration, inPoint: 0, speed: 1, transition: null, ...extra });
const marker = (id, time, label = '') => ({ id, time, label });
const project = (tracks, extra = {}) => ({
  name: 't', width: 1920, height: 1080, fps: 30,
  tracks, media: [], markers: [], ...extra
});

// ---------- PACING_DEFAULTS / HOOK_LABEL_WORDS ----------

test('PACING_DEFAULTS matches the frozen contract', () => {
  assert.equal(PACING_DEFAULTS.windowSec, 10);
  assert.equal(PACING_DEFAULTS.holdThresholdSec, 8);
  assert.equal(PACING_DEFAULTS.nearbySec, 1);
  assert.equal(PACING_DEFAULTS.minSuggestSec, 8);
  assert.equal(PACING_DEFAULTS.longHoldSec, 25);
  assert.equal(PACING_DEFAULTS.hookMinGapSec, 10);
  assert.deepEqual(PACING_DEFAULTS.fastBand, [10, 15]);
  assert.equal(PACING_DEFAULTS.slowBandMax, 40);
  assert.deepEqual(HOOK_LABEL_WORDS, ['hook', 'gold']);
});

// ---------- cutDensityMap ----------

test('cutDensityMap: known cut positions across video+audio tracks, deduped, half-open windows', () => {
  // boundaries: video 0,10,20,25 + audio 5,15 -> distinct {0,5,10,15,20,25}
  const proj = project([
    { id: 'v1', kind: 'video', clips: [clip('c1', 'm1', 0, 10), clip('c2', 'm2', 10, 10), clip('c3', 'm3', 20, 5)] },
    { id: 'a1', kind: 'audio', clips: [clip('a1c', 'music', 5, 10)] }
  ]);
  const map = cutDensityMap(proj, { windowSec: 10 });
  assert.deepEqual(map, [
    { start: 0, end: 10, cuts: 2, silences: 0 },   // boundaries 0, 5
    { start: 10, end: 20, cuts: 2, silences: 0 },  // boundaries 10, 15
    { start: 20, end: 30, cuts: 2, silences: 0 }   // boundaries 20, 25
  ]);
});

test('cutDensityMap: coincident multi-track boundaries count once', () => {
  const proj = project([
    { id: 'v1', kind: 'video', clips: [clip('c1', 'm1', 0, 10), clip('c2', 'm2', 10, 10)] },
    { id: 'v2', kind: 'video', clips: [clip('c3', 'm3', 0, 10)] } // end coincides with c2 start
  ]);
  const map = cutDensityMap(proj, { windowSec: 10 });
  // boundaries {0, 10, 20}: window [0,10) holds ONE cut at 0 even though two
  // clips start there (c1.start === c3.start deduped); [10,20) holds the
  // coincident c1.end/c2.start switch (counted once, not twice).
  assert.deepEqual(map, [
    { start: 0, end: 10, cuts: 1, silences: 0 },
    { start: 10, end: 20, cuts: 1, silences: 0 }
  ]);
});

test('cutDensityMap: silence input mapped source->timeline (inPoint + speed)', () => {
  // clip start 10, inPoint 5, speed 2; source silence [7,9) ->
  // timeline [10 + (7-5)/2, 10 + (9-5)/2) = [11, 12) -> window [10,20)
  const proj = project([
    { id: 'v1', kind: 'video', clips: [clip('c1', 'm1', 0, 10), clip('c2', 'm2', 10, 10, { inPoint: 5, speed: 2 })] }
  ]);
  const map = cutDensityMap(proj, {
    windowSec: 10,
    silencesByMedia: { m2: [{ start: 7, end: 9 }, { start: 100, end: 102 }] } // 2nd is outside the used range
  });
  assert.equal(map.length, 2); // span ends at 20 -> two windows
  assert.equal(map[0].silences, 0);
  assert.equal(map[1].silences, 1);
});

test('cutDensityMap: junk project yields empty map; warnings announced', () => {
  const warnings = [];
  assert.deepEqual(cutDensityMap(null), []);
  assert.deepEqual(cutDensityMap({}), [], 'junk project, no warnings array');
  assert.deepEqual(cutDensityMap({ tracks: [null, { id: 't', kind: 'video' }] }), []);
  cutDensityMap({ tracks: [null] }, { warnings });
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /no usable video\/audio clips/);
});

// ---------- holdAnalysis ----------

test('holdAnalysis: one long clip yields one hold; threshold is inclusive', () => {
  const proj = project([{ id: 'v1', kind: 'video', clips: [clip('c1', 'm1', 0, 30)] }]);
  assert.deepEqual(holdAnalysis(proj, { holdThresholdSec: 8 }), [
    { clipId: 'c1', start: 0, end: 30, durationSec: 30, hasMotionMarker: false }
  ]);
  // exactly at the threshold -> included; below -> excluded
  const exact = project([{ id: 'v1', kind: 'video', clips: [clip('c1', 'm1', 0, 8)] }]);
  assert.equal(holdAnalysis(exact, { holdThresholdSec: 8 }).length, 1);
  const below = project([{ id: 'v1', kind: 'video', clips: [clip('c1', 'm1', 0, 7.5)] }]);
  assert.deepEqual(holdAnalysis(below, { holdThresholdSec: 8 }), []);
});

test('holdAnalysis: markers, keyframes and transitions split the hold', () => {
  // marker at 15 splits the 30s clip into two 15s holds, both flagged (marker at their edge)
  const proj = project(
    [{ id: 'v1', kind: 'video', clips: [clip('c1', 'm1', 0, 30)] }],
    { markers: [marker('mk1', 15, 'x')] }
  );
  const holds = holdAnalysis(proj, { holdThresholdSec: 8 });
  assert.deepEqual(holds, [
    { clipId: 'c1', start: 0, end: 15, durationSec: 15, hasMotionMarker: true },
    { clipId: 'c1', start: 15, end: 30, durationSec: 15, hasMotionMarker: true }
  ]);

  // keyframe t is clip-relative: clip starts at 5, key at t=10 -> timeline 15
  const kf = project([{
    id: 'v1', kind: 'video',
    clips: [clip('c1', 'm1', 5, 30, { keyframes: [{ t: 10, prop: 'scale', value: 1.2 }] })]
  }]);
  assert.deepEqual(holdAnalysis(kf, { holdThresholdSec: 8 }), [
    { clipId: 'c1', start: 5, end: 15, durationSec: 10, hasMotionMarker: false },
    { clipId: 'c1', start: 15, end: 35, durationSec: 20, hasMotionMarker: false }
  ]);

  // outgoing transition (2s) trims the hold end inward
  const tr = project([{
    id: 'v1', kind: 'video',
    clips: [clip('c1', 'm1', 0, 30, { transition: { type: 'fade', duration: 2 } })]
  }]);
  assert.deepEqual(holdAnalysis(tr, { holdThresholdSec: 8 }), [
    { clipId: 'c1', start: 0, end: 28, durationSec: 28, hasMotionMarker: false }
  ]);
});

test('holdAnalysis: hasMotionMarker uses the nearby window (edges + just outside)', () => {
  // marker at 31: 1s beyond the hold end [0,30], inside nearbySec=1 -> flagged
  const proj = project(
    [{ id: 'v1', kind: 'video', clips: [clip('c1', 'm1', 0, 30)] }],
    { markers: [marker('mk1', 31)] }
  );
  const holds = holdAnalysis(proj, { holdThresholdSec: 8 });
  assert.equal(holds.length, 1);
  assert.equal(holds[0].hasMotionMarker, true);
  // ...and NOT flagged when the marker is farther than nearbySec
  const far = project(
    [{ id: 'v1', kind: 'video', clips: [clip('c1', 'm1', 0, 30)] }],
    { markers: [marker('mk1', 33)] }
  );
  assert.equal(holdAnalysis(far, { holdThresholdSec: 8 })[0].hasMotionMarker, false);
  // nearbySec is configurable
  assert.equal(holdAnalysis(far, { holdThresholdSec: 8, nearbySec: 4 })[0].hasMotionMarker, true);
});

test('holdAnalysis: junk projects yield empty results', () => {
  assert.deepEqual(holdAnalysis(null), []);
  assert.deepEqual(holdAnalysis({ tracks: [null, { id: 't', kind: 'video', clips: [null, { id: '', start: 0, duration: 5 }, { id: 'c', mediaId: 'm', start: 0, duration: NaN }] }] }), []);
});

// ---------- patternInterruptSuggestions ----------

const hold = (clipId, start, end, extra = {}) =>
  ({ clipId, start, end, durationSec: end - start, hasMotionMarker: false, ...extra });

test('patternInterruptSuggestions: zoom-in/cut-in alternate by position', () => {
  const holds = [hold('c1', 0, 20), hold('c2', 20, 40), hold('c3', 40, 55)];
  const out = patternInterruptSuggestions(holds, []);
  assert.deepEqual(out.map(s => s.type), ['zoom-in', 'cut-in', 'zoom-in']);
  assert.deepEqual(out.map(s => s.time), [10, 30, 47.5]); // hold midpoints, r3
  assert.match(out[0].reason, /no nearby marker/);
});

test('patternInterruptSuggestions: holds with a nearby marker are skipped; long holds get B-roll', () => {
  const holds = [
    hold('c1', 0, 20, { hasMotionMarker: true }), // skipped
    hold('c2', 20, 55)                            // 35s >= longHoldSec 25 -> broll
  ];
  const out = patternInterruptSuggestions(holds, []);
  assert.deepEqual(out.map(s => s.type), ['broll']);
  assert.equal(out[0].time, 37.5);
});

test('patternInterruptSuggestions: hook-class marker spacing -> graphic suggestion + warning', () => {
  const markers = [
    marker('h1', 5, 'Hook: cold open'),
    marker('h2', 7.5, 'gold moment'),   // 2.5s apart < 10s minimum
    marker('h3', 40, 'best take'),      // 'best' is NOT hook-class in this engine
    marker('h4', 42, 'wow')
  ];
  const warnings = [];
  const out = patternInterruptSuggestions([], markers, { warnings });
  const graphic = out.filter(s => s.type === 'graphic');
  assert.equal(graphic.length, 1);
  assert.equal(graphic[0].time, 6.25); // midpoint of 5 and 7.5
  assert.match(graphic[0].reason, /hook-class markers 2.5s apart/);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /hook spacing/);
});

test('patternInterruptSuggestions: junk tolerance + determinism', () => {
  assert.deepEqual(patternInterruptSuggestions(null, null), []);
  assert.deepEqual(patternInterruptSuggestions([null, { start: 'x', end: 5 }], [null, { time: NaN }]), []);
  const holds = [hold('c1', 0, 20), hold('c2', 20, 40)];
  const markers = [marker('h1', 5, 'hook')];
  const a = patternInterruptSuggestions(holds, markers);
  const b = patternInterruptSuggestions(holds, markers);
  assert.deepEqual(a, b); // deterministic double-run
});

// ---------- pacingVerdict ----------

test('pacingVerdict: fast band (avg interval within 10-15s)', () => {
  // 4 windows x 10s, 1 cut each -> avg 10s/cut -> fast
  const map = [
    { start: 0, end: 10, cuts: 1, silences: 0 },
    { start: 10, end: 20, cuts: 1, silences: 0 },
    { start: 20, end: 30, cuts: 1, silences: 0 },
    { start: 30, end: 40, cuts: 1, silences: 0 }
  ];
  const v = pacingVerdict(map);
  assert.equal(v.mode, 'fast');
  assert.match(v.verdict, /Fast micro-cut pace/);
  assert.equal(v.hints.length, 1); // no sub-band hint at exactly 10s
});

test('pacingVerdict: boundary inclusivity (avg exactly hi is fast; run exactly slowBandMax is slow)', () => {
  // covered 30s, 2 cuts -> avg 15 == fastBand[1] -> fast (<=)
  const edge = [
    { start: 0, end: 10, cuts: 1, silences: 0 },
    { start: 10, end: 20, cuts: 1, silences: 0 },
    { start: 20, end: 30, cuts: 0, silences: 0 }
  ];
  assert.equal(pacingVerdict(edge).mode, 'fast');
  // covered 20s, 1 cut -> avg 20 > 15; longest run 10 <= 40 -> slow
  const slow = [
    { start: 0, end: 10, cuts: 1, silences: 0 },
    { start: 10, end: 20, cuts: 0, silences: 0 }
  ];
  const sv = pacingVerdict(slow);
  assert.equal(sv.mode, 'slow');
  assert.match(sv.verdict, /within the 40s ceiling/);
});

test('pacingVerdict: mixed when the cut-free run exceeds the slow ceiling', () => {
  // avg 60s/cut > 15 and the cut-free run [10,60) = 50s > 40 -> mixed
  const map = [
    { start: 0, end: 10, cuts: 1, silences: 0 },
    { start: 10, end: 20, cuts: 0, silences: 0 },
    { start: 20, end: 30, cuts: 0, silences: 0 },
    { start: 30, end: 40, cuts: 0, silences: 0 },
    { start: 40, end: 50, cuts: 0, silences: 0 },
    { start: 50, end: 60, cuts: 0, silences: 0 }
  ];
  const v = pacingVerdict(map);
  assert.equal(v.mode, 'mixed');
  assert.ok(v.hints.some(h => /exceeds the 40s slow-focus ceiling/.test(h)));
  // a run of EXACTLY slowBandMax seconds is slow by the <= boundary rule
  const edge = [
    { start: 0, end: 10, cuts: 1, silences: 0 },
    { start: 10, end: 20, cuts: 0, silences: 0 },
    { start: 20, end: 30, cuts: 0, silences: 0 },
    { start: 30, end: 40, cuts: 0, silences: 0 },
    { start: 40, end: 50, cuts: 0, silences: 0 }
  ];
  assert.equal(pacingVerdict(edge).mode, 'slow'); // run [10,50) = 40s == ceiling
});

test('pacingVerdict: sub-band fast hint + no-data + junk opts', () => {
  // 3 cuts in 30s -> avg 10 -> fast, no sub-band hint; 6 cuts in 30s -> avg 5 -> sub-band hint
  const dense = [
    { start: 0, end: 10, cuts: 2, silences: 0 },
    { start: 10, end: 20, cuts: 2, silences: 0 },
    { start: 20, end: 30, cuts: 2, silences: 0 }
  ];
  const v = pacingVerdict(dense);
  assert.equal(v.mode, 'fast');
  assert.ok(v.hints.some(h => /FASTER than the 10-15s/.test(h)));

  // empty / junk map -> mixed + no-data verdict
  const empty = pacingVerdict([]);
  assert.equal(empty.mode, 'mixed');
  assert.match(empty.verdict, /no cut data/);
  assert.equal(pacingVerdict('junk').mode, 'mixed');
  assert.equal(pacingVerdict([null, { start: 5, end: 1 }]).mode, 'mixed');

  // junk fastBand falls back with a warning
  const warnings = [];
  const vj = pacingVerdict(dense, { fastBand: [15, 10], warnings }); // hi < lo -> junk
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /invalid fastBand/);
  assert.equal(vj.mode, 'fast'); // default band [10,15] applied

  // no cuts at all: within ceiling -> slow, over ceiling -> mixed
  const quiet = [{ start: 0, end: 30, cuts: 0, silences: 0 }];
  assert.equal(pacingVerdict(quiet).mode, 'slow');
  assert.equal(pacingVerdict([{ start: 0, end: 50, cuts: 0, silences: 0 }]).mode, 'mixed');
});

// ---------- purity (frozen inputs) + determinism ----------

function deepFreeze(o) {
  if (o && typeof o === 'object') {
    Object.freeze(o);
    for (const v of Object.values(o)) deepFreeze(v);
  }
  return o;
}

test('purity: frozen inputs are never mutated; outputs deep-equal a double run', () => {
  const proj = deepFreeze(project(
    [
      { id: 'v1', kind: 'video', clips: [
        clip('c1', 'm1', 0, 30, { keyframes: [{ t: 10, prop: 'scale', value: 1.1 }], transition: null }),
        clip('c2', 'm2', 30, 40)
      ] },
      { id: 'a1', kind: 'audio', clips: [clip('a1c', 'music', 5, 60)] }
    ],
    { markers: [marker('h1', 5, 'hook'), marker('h2', 7, 'hook part two')] }
  ));
  const silencesByMedia = deepFreeze({ m1: [{ start: 20, end: 22 }] });
  const before = JSON.stringify(proj);

  const map = cutDensityMap(proj, { silencesByMedia });
  const holds = holdAnalysis(proj);
  const sugs = patternInterruptSuggestions(holds, proj.markers);
  const verdict = pacingVerdict(map);

  assert.equal(JSON.stringify(proj), before, 'input project was mutated');
  assert.deepEqual(JSON.parse(JSON.stringify(silencesByMedia)), { m1: [{ start: 20, end: 22 }] });

  // deterministic double-run
  assert.deepEqual(cutDensityMap(proj, { silencesByMedia }), map);
  assert.deepEqual(holdAnalysis(proj), holds);
  assert.deepEqual(patternInterruptSuggestions(holds, proj.markers), sugs);
  assert.deepEqual(pacingVerdict(map), verdict);

  // sanity: the fixture produced the expected shapes
  assert.ok(map.length >= 7);
  assert.ok(holds.length >= 1);
  assert.ok(verdict.mode === 'fast' || verdict.mode === 'slow' || verdict.mode === 'mixed');
  assert.ok(Array.isArray(sugs));
});