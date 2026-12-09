// tests/previewcache.test.mjs - Sprint 86A (task-143): the incremental
// preview-rendering LRU frame-cache POLICY contract (renderer/js/previewcache.js).
// Hermetic: the engine imports nothing, so this suite pins the policy itself -
// key stability/sensitivity per hash input, quantization semantics, LRU
// eviction-order determinism, byte-budget enforcement, every invalidation
// rule per edit kind (the rule table in the engine header), stats honesty on
// scripted op sequences (hand-computed counters), warm-up ordering, the
// disabled pass-through (S86-B byte-stability contract), junk tolerance,
// frozen outputs + frozen-input purity, and reducer determinism.
//
// NODE.TEST DISCIPLINE: every case is the two-arg test(name, fn) form - the
// four-arg test() passes vacuously and is never used here.
// UNREGISTERED: the lead registers this file after the wave; run directly
// with `node --test tests/previewcache.test.mjs`.
import test from 'node:test';
import assert from 'node:assert/strict';
import { core } from './helpers.mjs';

const PC = await core('previewcache');

// ---------- shared fixtures ----------
// 16x16 RGBA = 1024 bytes/frame; budget 3072 = exactly 3 frames (clean
// eviction math). Frame grid at 30 fps.
const CFG = Object.freeze({ enabled: true, budgetBytes: 3072, frame: Object.freeze({ width: 16, height: 16, fps: 30 }) });
const comp = (over = {}) => ({
  fit: 'contain', opacity: 1, fadeIn: 0, fadeOut: 0, speed: 1,
  transform: { x: 0, y: 0, scale: 1, rotation: 0 },
  keyframes: [], color: null, chroma: null,
  title: { on: false, text: '', x: 960, y: 540, size: 64, color: '#ffffff' },
  transition: null,
  ...over
});
const entryInput = (clipId, mediaId, t, composite = comp()) => ({
  clipId, mediaId, sourceTimeSec: t, composite, config: CFG
});
const deepClone = (v) => JSON.parse(JSON.stringify(v));
const hashOf = (c) => PC.computeCompositeHash(c);
const keyAt = (mediaId, slot, composite = comp(), frame = { width: 16, height: 16, fps: 30 }) =>
  `pc1|${frame.width}x${frame.height}@${frame.fps}|${mediaId}|${slot}|${hashOf(composite)}`;

// The scripted stats sequence (test 30 hand-computes the counters):
//   A(c1,m1,t=.1) B(c2,m2,t=.2) get A(hit) get ghost(cold)
//   C(c3,m3,t=.3) D(c4,m4,t=.4) -> evicts B  get B(evicted)  get A(hit)
//   invalidate clipProp c3/title -> drops C  get C(invalidated)
//   oversized put (4096 > 3072)  get big(not-cached-policy)
const runStatsScript = (session) => {
  const A = session.put(entryInput('c1', 'm1', 0.1));
  const B = session.put(entryInput('c2', 'm2', 0.2));
  const gA1 = session.get(A.key);
  const gGhost = session.get('ghost:key');
  session.put(entryInput('c3', 'm3', 0.3));
  const D = session.put(entryInput('c4', 'm4', 0.4)); // evicts B (LRU)
  const gB = session.get(B.key);
  const gA2 = session.get(A.key);
  const inv = session.invalidate({ kind: 'clipProp', clipId: 'c3', key: 'title' });
  const gC = session.get(session.state.entries.find(e => e.clipId === 'c3') ? '' : keyAt('m3', 9));
  // oversized: a 64x64 RGBA frame (16384 B) cannot fit the 3072 B budget
  const big = session.put({
    clipId: 'cx', mediaId: 'mx', sourceTimeSec: 0, composite: comp(),
    config: CFG, frame: { width: 64, height: 64, fps: 30 }, format: 'rgba'
  });
  const gBig = session.get(big.key);
  return { A, B, D, gA1, gGhost, gB, gA2, inv, gC, gBig, big };
};

// =====================================================================
// 1. Config normalization
// =====================================================================

test('S86-A: normalizeCacheConfig defaults + frozen config shape', () => {
  const res = PC.normalizeCacheConfig(null);
  assert.deepEqual(res.warnings, []);
  const c = res.config;
  assert.equal(c.enabled, true);
  assert.equal(c.budgetBytes, 134217728); // 128 MiB
  assert.deepEqual(deepClone(c.frame), { width: 1920, height: 1080, fps: 30 });
  assert.equal(c.quantumMs, null);
  assert.equal(c.quantumMode, 'frame');
  assert.equal(c.quantum, 30);
  assert.ok(Object.isFrozen(c) && Object.isFrozen(c.frame));
  // explicit disabled config
  const off = PC.normalizeCacheConfig({ enabled: false });
  assert.equal(off.config.enabled, false);
});

test('S86-A: normalizeCacheConfig junk fallbacks warn with documented defaults', () => {
  const res = PC.normalizeCacheConfig({
    budgetBytes: 'abc', frame: { width: -5, height: 0, fps: 999 }, quantumMs: 0
  });
  assert.ok(res.warnings.length >= 4, `expected a warning per junk field, got ${res.warnings.length}`);
  const c = res.config;
  assert.equal(c.budgetBytes, 134217728);
  assert.deepEqual(deepClone(c.frame), { width: 1920, height: 1080, fps: 30 });
  assert.equal(c.quantumMode, 'frame'); // quantumMs 0 is junk -> frame grid
  // non-object config: silent defaults (absent config is not junk)
  assert.deepEqual(PC.normalizeCacheConfig(undefined).warnings, []);
  // non-object-but-present config warns
  assert.ok(PC.normalizeCacheConfig(42).warnings.length >= 1);
});

test('S86-A: enabled strictness - only an explicit false disables', () => {
  assert.equal(PC.normalizeCacheConfig({ enabled: false }).config.enabled, false);
  for (const junk of [true, 0, 1, 'off', 'no', null, undefined, NaN]) {
    assert.equal(PC.normalizeCacheConfig({ enabled: junk }).config.enabled, true,
      `enabled ${String(junk)} must stay enabled (byte-stability: no fuzzy truthiness)`);
  }
});

test('S86-A: quantum modes - fps frame grid vs explicit quantumMs ms grid', () => {
  const frameGrid = PC.normalizeCacheConfig({ frame: { width: 16, height: 16, fps: 60 } }).config;
  assert.equal(frameGrid.quantumMode, 'frame');
  assert.equal(frameGrid.quantum, 60);
  const msGrid = PC.normalizeCacheConfig({ quantumMs: 50 }).config;
  assert.equal(msGrid.quantumMode, 'ms');
  assert.equal(msGrid.quantum, 50);
  // fractional fps is legal (1..240 per store.js clamp)
  assert.equal(PC.normalizeCacheConfig({ frame: { fps: 29.97 } }).config.frame.fps, 29.97);
});

// =====================================================================
// 2. Quantization
// =====================================================================

test('S86-A: quantizeTimeSlot frame grid - sub-quantum jitter lands on the same slot', () => {
  const cfg = CFG; // 30 fps frame grid
  assert.equal(PC.quantizeTimeSlot(0.1, cfg).slot, 3);          // round(3.0)
  assert.equal(PC.quantizeTimeSlot(0.1001, cfg).slot, 3);        // jitter within a frame
  assert.equal(PC.quantizeTimeSlot(0.0834, cfg).slot, 3);        // round(2.502)
  assert.equal(PC.quantizeTimeSlot(0.05, cfg).slot, 2);          // round(1.5) = 2 (halves round UP, documented)
  // monotone non-decreasing over a sweep
  let prev = -1;
  for (let t = 0; t < 10; t += 0.013) {
    const s = PC.quantizeTimeSlot(t, cfg).slot;
    assert.ok(s >= prev, `slot must be monotone at t=${t}`);
    prev = s;
  }
});

test('S86-A: quantizeTimeSlot ms grid - floor semantics per slot boundaries', () => {
  const cfg = PC.normalizeCacheConfig({ quantumMs: 100 }).config;
  assert.equal(PC.quantizeTimeSlot(0.25, cfg).slot, 2);  // floor(250/100)
  assert.equal(PC.quantizeTimeSlot(0.2999, cfg).slot, 2);
  assert.equal(PC.quantizeTimeSlot(0.3, cfg).slot, 3);   // floor(300/100)
  assert.equal(PC.quantizeTimeSlot(0, cfg).slot, 0);
});

test('S86-A: quantizeTimeSlot junk/negative/out-of-range times refuse with warnings', () => {
  for (const junk of ['abc', NaN, Infinity, null, undefined, {}, []]) {
    const r = PC.quantizeTimeSlot(junk, CFG);
    assert.equal(r.slot, null, `${String(junk)} must refuse`);
    assert.ok(r.warnings.length >= 1, `${String(junk)} must warn`);
  }
  assert.equal(PC.quantizeTimeSlot(-1, CFG).slot, null); // negative source times refuse
  assert.ok(PC.quantizeTimeSlot(-1, CFG).warnings.length >= 1);
  assert.equal(PC.quantizeTimeSlot(1e300, CFG).slot, null); // outside safe-integer range
});

// =====================================================================
// 3. Key builder + composite hash
// =====================================================================

test('S86-A: buildFrameKey determinism - identical inputs -> identical frozen key', () => {
  const a = PC.buildFrameKey({ mediaId: 'm1', sourceTimeSec: 0.1, composite: comp(), config: CFG });
  const b = PC.buildFrameKey({ mediaId: 'm1', sourceTimeSec: 0.1, composite: comp(), config: CFG });
  assert.equal(a.key, b.key);
  assert.equal(a.key, keyAt('m1', 3)); // pc1|16x16@30|m1|3|hash
  assert.match(a.key, /^pc1\|16x16@30\|m1\|3\|[0-9a-f]{16}$/);
  assert.ok(Object.isFrozen(a));
  assert.equal(a.sourceSlot, 3);
  assert.equal(a.compositeHash, hashOf(comp()));
  assert.deepEqual(a.warnings, []);
});

test('S86-A: buildFrameKey sensitivity - every composite input changes the key', () => {
  const base = PC.buildFrameKey({ mediaId: 'm1', sourceTimeSec: 0.1, composite: comp(), config: CFG }).key;
  const modifiers = {
    fit: { fit: 'cover' },
    opacity: { opacity: 0.5 },
    fadeIn: { fadeIn: 0.2 },
    fadeOut: { fadeOut: 0.3 },
    speed: { speed: 2 },
    transform: { transform: { x: 10, y: 0, scale: 1, rotation: 0 } },
    keyframes: { keyframes: [{ t: 0, x: 1 }] },
    color: { color: { on: true, exposure: 0.1 } },
    chroma: { chroma: { on: true, color: '#00ff00' } },
    title: { title: { on: true, text: 'hello' } },
    transition: { transition: { type: 'fade', duration: 0.5 } }
  };
  // the modifier map must cover exactly the closed input list (pin)
  assert.deepEqual(Object.keys(modifiers).sort(), [...PC.COMPOSITE_INPUTS].sort());
  for (const [k, over] of Object.entries(modifiers)) {
    const k2 = PC.buildFrameKey({ mediaId: 'm1', sourceTimeSec: 0.1, composite: comp(over), config: CFG }).key;
    assert.notEqual(k2, base, `changing "${k}" must change the key`);
  }
  // title sub-keys ride the carrier (kinetic/effects are title fields)
  assert.notEqual(
    PC.buildFrameKey({ mediaId: 'm1', sourceTimeSec: 0.1, composite: comp({ title: { on: true, kinetic: 'scalebounce' } }), config: CFG }).key,
    base
  );
});

test('S86-A: buildFrameKey sensitivity - mediaId / time slot / frame dims change the key', () => {
  const base = { mediaId: 'm1', sourceTimeSec: 0.1, composite: comp(), config: CFG };
  const k0 = PC.buildFrameKey(base).key;
  assert.notEqual(PC.buildFrameKey({ ...base, mediaId: 'm2' }).key, k0);
  assert.notEqual(PC.buildFrameKey({ ...base, sourceTimeSec: 0.2 }).key, k0); // slot 6 vs 3
  assert.notEqual(
    PC.buildFrameKey({ ...base, frame: { width: 32, height: 16, fps: 30 } }).key, k0);
  // fps moves the slot grid: 0.1s at 60fps = slot 6
  assert.notEqual(
    PC.buildFrameKey({ ...base, frame: { width: 16, height: 16, fps: 60 } }).key, k0);
  assert.equal(PC.buildFrameKey({ ...base, frame: { width: 16, height: 16, fps: 60 } }).sourceSlot, 6);
});

test('S86-A: buildFrameKey junk refusal - unusable mediaId/time -> null key + warnings', () => {
  for (const junk of [null, undefined, '', '  ', 42, {}]) {
    const r = PC.buildFrameKey({ mediaId: junk, sourceTimeSec: 0.1, composite: comp(), config: CFG });
    assert.equal(r.key, null, `mediaId ${String(junk)} must refuse`);
    assert.ok(r.warnings.length >= 1);
  }
  const r2 = PC.buildFrameKey({ mediaId: 'm1', sourceTimeSec: 'abc', composite: comp(), config: CFG });
  assert.equal(r2.key, null);
  assert.ok(r2.warnings.length >= 1);
  // the non-object input itself refuses
  assert.equal(PC.buildFrameKey(null).key, null);
});

test('S86-A: composite canonicalization - key order never leaks, numeric equality holds', () => {
  const h1 = hashOf(comp({ transform: { x: 1, y: 2, scale: 1, rotation: 0 } }));
  const h2 = hashOf(comp({ transform: { rotation: 0, scale: 1, y: 2, x: 1 } })); // shuffled insertion order
  assert.equal(h1, h2);
  // 1 vs 1.0 are the same number -> same hash (String() formatting)
  assert.equal(hashOf(comp({ opacity: 1 })), hashOf(comp({ opacity: 1.0 })));
  // array order DOES matter (keyframe lists are ordered)
  assert.notEqual(
    hashOf(comp({ keyframes: [{ t: 0, x: 1 }, { t: 1, x: 2 }] })),
    hashOf(comp({ keyframes: [{ t: 1, x: 2 }, { t: 0, x: 1 }] }))
  );
});

test('S86-A: composite canonicalization - junk hashes deterministically, never throws', () => {
  for (const junk of [null, undefined, 'x', 42, [], () => {}]) {
    const h = hashOf(junk);
    assert.match(h, /^[0-9a-f]{16}$/, `junk ${String(junk)} must still hash`);
  }
  // circular junk: depth cap terminates
  const circ = { title: { on: true } };
  circ.self = circ;
  const h = hashOf(circ);
  assert.match(h, /^[0-9a-f]{16}$/);
  // NaN/Infinity canonicalize as distinct deterministic tokens
  assert.notEqual(hashOf(comp({ opacity: NaN })), hashOf(comp({ opacity: 1 })));
  assert.equal(hashOf(comp({ opacity: NaN })), hashOf(comp({ opacity: NaN })));
  assert.notEqual(hashOf(comp({ opacity: Infinity })), hashOf(comp({ opacity: NaN })));
});

// =====================================================================
// 4. Size estimator
// =====================================================================

test('S86-A: estimateFrameBytes - formats, calibration pin, junk dims refuse', () => {
  assert.equal(PC.estimateFrameBytes({ width: 16, height: 16, format: 'rgba' }).bytes, 1024);
  assert.equal(PC.estimateFrameBytes({ width: 16, height: 16, format: 'rgb24' }).bytes, 768);
  assert.equal(PC.estimateFrameBytes({ width: 16, height: 16 }).bytes, 1024); // rgba default
  const png = PC.estimateFrameBytes({ width: 16, height: 16, format: 'png' });
  assert.equal(png.bytes, 1024); // unknown -> rgba ceiling
  assert.ok(png.warnings.length >= 1);
  assert.equal(png.format, 'rgba');
  // calibration pin: 1920x1080 RGBA = 8,294,400 B (~7.91 MiB); the 128 MiB
  // default budget holds 16 whole frames + 1,507,328 B remainder
  assert.equal(PC.estimateFrameBytes({ width: 1920, height: 1080, format: 'rgba' }).bytes, 8294400);
  assert.equal(Math.floor(134217728 / 8294400), 16);
  assert.equal(134217728 - 16 * 8294400, 1507328);
  // junk dims refuse rather than guess
  for (const junk of [null, {}, { width: 'abc', height: 16 }, { width: 16, height: -2 }, { height: 0 }]) {
    const r = PC.estimateFrameBytes(junk);
    assert.equal(r.bytes, null, `junk ${JSON.stringify(junk)} must refuse`);
    assert.ok(r.warnings.length >= 1);
  }
});

test('S86-A: buildCacheEntry - frozen entry shape, bytes from dims, warnings channel', () => {
  const r = PC.buildCacheEntry(entryInput('c1', 'm1', 0.1));
  assert.ok(r.entry, 'entry must build');
  assert.deepEqual(r.warnings, []);
  const e = r.entry;
  assert.equal(e.key, keyAt('m1', 3));
  assert.equal(e.bytes, 1024);
  assert.equal(e.clipId, 'c1');
  assert.equal(e.mediaId, 'm1');
  assert.equal(e.sourceSlot, 3);
  assert.equal(e.compositeHash, hashOf(comp()));
  assert.deepEqual(deepClone(e.frame), { width: 16, height: 16, fps: 30 });
  assert.ok(Object.isFrozen(e) && Object.isFrozen(e.frame));
  // rgb24 format rides through
  const e24 = PC.buildCacheEntry({ ...entryInput('c1', 'm1', 0.1), format: 'rgb24' }).entry;
  assert.equal(e24.bytes, 768);
  assert.equal(e24.format, 'rgb24');
  // missing clipId: entry still builds (media scope works) + warns
  const noClip = PC.buildCacheEntry({ mediaId: 'm1', sourceTimeSec: 0.1, composite: comp(), config: CFG });
  assert.ok(noClip.entry);
  assert.equal(noClip.entry.clipId, '');
  assert.ok(noClip.warnings.length >= 1);
  // junk time refuses the whole entry
  assert.equal(PC.buildCacheEntry({ ...entryInput('c1', 'm1', 'abc') }).entry, null);
});

// =====================================================================
// 5. Reducer: put/get/eviction/budget
// =====================================================================

test('S86-A: put/get round trip - hit, stats, recency stamp', () => {
  const s = PC.createFrameCache(CFG);
  const r = s.put(entryInput('c1', 'm1', 0.1));
  assert.equal(r.stored, true);
  assert.equal(r.key, keyAt('m1', 3));
  assert.deepEqual(r.warnings, []);
  const g = s.get(r.key);
  assert.equal(g.hit, true);
  assert.equal(g.reason, null);
  assert.equal(g.entry.key, r.key);
  const st = s.stats();
  assert.equal(st.requests, 1);
  assert.equal(st.hits, 1);
  assert.equal(st.misses, 0);
  assert.equal(st.putBytes, 1024);
  assert.equal(st.usedBytes, 1024);
  assert.equal(st.entryCount, 1);
  // the get refreshed recency: lastUsedSeq > insertedSeq
  const rec = s.state.entries[0];
  assert.ok(rec.lastUsedSeq > rec.insertedSeq, 'get must stamp recency');
  assert.ok(Object.isFrozen(s.state.entries) && Object.isFrozen(rec));
});

test('S86-A: budget enforcement - usedBytes never exceeds budget across a scripted sequence', () => {
  const s = PC.createFrameCache(CFG); // 3072 B = 3 frames
  let seed = 42;
  const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
  const keysSeen = [];
  for (let i = 0; i < 300; i++) {
    const roll = rnd();
    if (roll < 0.55) {
      const clipId = `c${Math.floor(rnd() * 5)}`;
      const mediaId = `m${Math.floor(rnd() * 5)}`;
      const t = rnd() * 10;
      const variants = [comp(), comp({ opacity: 0.6 }), comp({ title: { on: true, text: 'x' } })];
      const res = s.put(entryInput(clipId, mediaId, t, variants[Math.floor(rnd() * 3)]));
      if (res.stored && res.key) keysSeen.push(res.key);
    } else if (roll < 0.8) {
      const key = keysSeen.length && rnd() < 0.5
        ? keysSeen[Math.floor(rnd() * keysSeen.length)]
        : `ghost-${Math.floor(rnd() * 50)}`;
      s.get(key);
    } else if (roll < 0.9) {
      s.invalidate({ kind: 'clipProp', clipId: `c${Math.floor(rnd() * 5)}`, key: 'opacity' });
    } else {
      s.setBudget(2048 + Math.floor(rnd() * 4096));
    }
    // invariants after EVERY op
    const st = s.state;
    assert.ok(st.usedBytes <= st.config.budgetBytes, `op ${i}: usedBytes ${st.usedBytes} > budget ${st.config.budgetBytes}`);
    const sum = st.entries.reduce((acc, e) => acc + e.bytes, 0);
    assert.equal(sum, st.usedBytes, `op ${i}: usedBytes must equal the entry-bytes sum`);
    assert.equal(st.entries.length, st.stats.entryCount, `op ${i}: entryCount drift`);
    assert.equal(st.stats.requests, st.stats.hits + st.stats.misses, `op ${i}: requests drift`);
    const reasonSum = Object.values(st.stats.missReasons).reduce((a, b) => a + b, 0);
    assert.equal(reasonSum, st.stats.misses, `op ${i}: miss reasons must sum to misses`);
    for (const list of Object.values(st.tombstones)) {
      assert.ok(list.length <= 256, `op ${i}: tombstone cap breached`);
    }
  }
});

test('S86-A: LRU eviction order is deterministic - same op sequence -> same eviction set', () => {
  // Budget 3072 = 3 frames. A,B,C fill it; the get on A moves A to MRU, so
  // D's put evicts B (oldest lastUsedSeq) - hand-computed victim.
  const script = (s) => {
    const A = s.put(entryInput('c1', 'm1', 0.1));
    const B = s.put(entryInput('c2', 'm2', 0.2));
    const C = s.put(entryInput('c3', 'm3', 0.3));
    s.get(A.key); // A becomes MRU (lastUsedSeq 3)
    const D = s.put(entryInput('c4', 'm4', 0.4)); // evicts B
    return { A, B, C, D };
  };
  const s1 = PC.createFrameCache(CFG);
  const r1 = script(s1);
  const lastPut1 = s1.state.lastResult;
  assert.deepEqual(deepClone(lastPut1.evicted), [r1.B.key]); // exactly B, in order
  assert.equal(s1.stats().evictions, 1);
  assert.equal(s1.stats().evictedBytes, 1024);
  assert.deepEqual(deepClone(s1.state.entries.map(e => e.key)), [r1.A.key, r1.C.key, r1.D.key]);
  // second run: byte-identical outcome (determinism pin)
  const s2 = PC.createFrameCache(CFG);
  script(s2);
  assert.equal(JSON.stringify(s2.state), JSON.stringify(s1.state));
});

test('S86-A: LRU tie-break - lastUsedSeq, then insertedSeq, then key', () => {
  const base = PC.initialCacheState({ budgetBytes: 150, frame: { width: 8, height: 8, fps: 30 } }).state;
  const mkEntry = (key, lastUsedSeq, insertedSeq) => ({
    key, clipId: 'c', mediaId: 'm', frame: base.config.frame, sourceSlot: 0,
    compositeHash: 'h', bytes: 100, format: 'rgba', insertedSeq, lastUsedSeq
  });
  // (1) lastUsedSeq decides: 'old' (stamp 1) goes before 'new' (stamp 2)
  let state = {
    config: base.config, seq: 2,
    entries: [mkEntry('new', 2, 1), mkEntry('old', 1, 2)],
    usedBytes: 200, tombstones: { evicted: [], invalidated: [], rejected: [] },
    stats: base.stats, lastResult: null
  };
  let next = PC.applyCacheOp(state, {
    op: 'put',
    entry: { key: 'mm', clipId: 'c', mediaId: 'm', frame: base.config.frame, sourceSlot: 1, compositeHash: 'h', bytes: 100, format: 'rgba' }
  });
  // used 300 > 150: evict 'old' (lastUsedSeq 1), still > 150: evict 'new'
  assert.deepEqual(deepClone(next.lastResult.evicted), ['old', 'new']);
  // (2) identical stamps -> key ascending: 'aa' before 'zz'
  state = {
    config: base.config, seq: 2,
    entries: [mkEntry('zz', 1, 1), mkEntry('aa', 1, 1)],
    usedBytes: 200, tombstones: { evicted: [], invalidated: [], rejected: [] },
    stats: base.stats, lastResult: null
  };
  next = PC.applyCacheOp(state, {
    op: 'put',
    entry: { key: 'mm', clipId: 'c', mediaId: 'm', frame: base.config.frame, sourceSlot: 1, compositeHash: 'h', bytes: 100, format: 'rgba' }
  });
  assert.deepEqual(deepClone(next.lastResult.evicted), ['aa', 'zz']);
});

test('S86-A: re-put replaces in place and prunes the key from every tombstone', () => {
  // (1) replace: an identical re-put updates the record, no duplicate entry
  const s = PC.createFrameCache(CFG);
  const A = s.put(entryInput('c1', 'm1', 0.1));
  s.put(entryInput('c2', 'm2', 0.2));
  const again = s.put(entryInput('c1', 'm1', 0.1));
  assert.equal(again.stored, true);
  assert.equal(again.key, A.key);
  assert.equal(s.stats().entryCount, 2);
  assert.equal(s.stats().usedBytes, 2048);
  assert.equal(s.stats().puts, 3);
  // (2) tombstone prune: evict A by budget pressure, then re-put the SAME key
  const s2 = PC.createFrameCache(CFG);
  const A2 = s2.put(entryInput('c1', 'm1', 0.1)); // stamp 1
  s2.put(entryInput('c2', 'm2', 0.2));             // stamp 2
  s2.put(entryInput('c3', 'm3', 0.3));             // stamp 3, budget full
  s2.put(entryInput('c4', 'm4', 0.4));             // evicts A2 (LRU, stamp 1)
  assert.ok(s2.state.tombstones.evicted.includes(A2.key), 'A2 must be tombstoned as evicted');
  const rePut = s2.put(entryInput('c1', 'm1', 0.1));
  assert.equal(rePut.stored, true);
  assert.ok(!s2.state.tombstones.evicted.includes(A2.key), 're-put must prune the evicted tombstone');
  assert.ok(s2.state.entries.some(e => e.key === A2.key), 'the re-put key is live again');
  assert.ok(s2.stats().usedBytes <= s2.config.budgetBytes);
});

test('S86-A: oversized put rejected - later get reports not-cached-policy', () => {
  const s = PC.createFrameCache(CFG); // 3072 budget
  const big = {
    key: 'pc1|oversized', clipId: 'cx', mediaId: 'mx',
    frame: { width: 64, height: 64, fps: 30 }, sourceSlot: 0,
    compositeHash: 'deadbeefdeadbeef', bytes: 16384, format: 'rgba'
  };
  const next = PC.applyCacheOp(s.state, { op: 'put', entry: big });
  assert.equal(next.lastResult.stored, false);
  assert.equal(next.lastResult.reason, 'oversized');
  assert.equal(next.stats.putsRejected, 1);
  assert.equal(next.stats.puts, 0);
  assert.equal(next.usedBytes, 0); // nothing stored
  assert.ok(next.tombstones.rejected.includes('pc1|oversized'));
  const g = PC.applyCacheOp(next, { op: 'get', key: 'pc1|oversized' });
  assert.equal(g.lastResult.hit, false);
  assert.equal(g.lastResult.reason, 'not-cached-policy');
  assert.equal(g.stats.missReasons.notCachedPolicy, 1);
});

test('S86-A: setBudget shrink evicts deterministically; junk budget refused', () => {
  const s = PC.createFrameCache(CFG); // 3072
  const A = s.put(entryInput('c1', 'm1', 0.1));
  s.put(entryInput('c2', 'm2', 0.2));
  s.put(entryInput('c3', 'm3', 0.3)); // exactly full
  const shrunk = s.setBudget(2048); // 2 frames: evict the LRU (A, stamp 1)
  assert.equal(shrunk.ok, true);
  assert.deepEqual(deepClone(shrunk.evicted), [A.key]);
  assert.equal(s.stats().usedBytes, 2048);
  assert.equal(s.config.budgetBytes, 2048);
  // junk budget: rejected op, state otherwise untouched
  const stBefore = s.stats();
  const junk = s.setBudget('abc');
  assert.equal(junk.ok, false);
  assert.equal(s.stats().rejectedOps, stBefore.rejectedOps + 1);
  assert.equal(s.config.budgetBytes, 2048);
  // grow is inert (no eviction needed)
  const grown = s.setBudget(8192);
  assert.deepEqual(deepClone(grown.evicted), []);
  assert.equal(s.config.budgetBytes, 8192);
});

test('S86-A: clear drops everything; later gets report invalidated', () => {
  const s = PC.createFrameCache(CFG);
  const A = s.put(entryInput('c1', 'm1', 0.1));
  s.put(entryInput('c2', 'm2', 0.2));
  const r = s.clear();
  assert.equal(r.cleared, true);
  assert.equal(r.dropped, 2);
  assert.equal(s.stats().clears, 1);
  assert.equal(s.stats().invalidatedEntries, 2);
  assert.equal(s.stats().usedBytes, 0);
  assert.equal(s.state.entries.length, 0);
  const g = s.get(A.key);
  assert.equal(g.hit, false);
  assert.equal(g.reason, 'invalidated');
});

// =====================================================================
// 6. Invalidation rules (one pin per edit kind)
// =====================================================================

test('S86-A: invalidation - clipProp style keys -> clip-scope (conservative) directives', () => {
  for (const key of ['title', 'chroma', 'color', 'fit', 'keyframes', 'opacity', 'fadeIn', 'fadeOut', 'transform.x', 'transform.scale']) {
    const plan = PC.planInvalidation({ kind: 'clipProp', clipId: 'c1', key });
    assert.deepEqual(deepClone(plan.directives), [
      { scope: 'clip', clipId: 'c1', reason: 'clipProp:style-conservative' }
    ], `style key ${key} must plan a whole-clip directive without composite contexts`);
    assert.deepEqual(plan.warnings, []); // conservative default is documented, not junk
  }
});

test('S86-A: invalidation - style edit with contexts: equal hashes -> nothing, different -> staleHash', () => {
  const before = comp();
  const same = comp(); // semantically equal
  const after = comp({ title: { on: true, text: 'hello' } });
  // equal hashes: the patch changed no rendering input -> no directive, no warning
  const p0 = PC.planInvalidation({ kind: 'clipProp', clipId: 'c1', key: 'title', previousComposite: before, nextComposite: same });
  assert.deepEqual(deepClone(p0.directives), []);
  assert.deepEqual(p0.warnings, []);
  // different hashes: precise composite directive carrying the OLD hash
  const p1 = PC.planInvalidation({ kind: 'clipProp', clipId: 'c1', key: 'title', previousComposite: before, nextComposite: after });
  assert.deepEqual(deepClone(p1.directives), [
    { scope: 'composite', clipId: 'c1', staleHash: hashOf(before), reason: 'clipProp:style' }
  ]);
  assert.deepEqual(p1.warnings, []);
  // exactly one context: conservative fallback + warning
  const p2 = PC.planInvalidation({ kind: 'clipProp', clipId: 'c1', key: 'opacity', previousComposite: before });
  assert.deepEqual(deepClone(p2.directives), [
    { scope: 'clip', clipId: 'c1', reason: 'clipProp:style-conservative' }
  ]);
  assert.equal(p2.warnings.length, 1);
});

test('S86-A: invalidation - timing keys -> clip scope; audio keys -> nothing; unknown -> clip + warning', () => {
  for (const key of ['start', 'duration', 'inPoint', 'speed']) {
    const plan = PC.planInvalidation({ kind: 'clipProp', clipId: 'c1', key, value: 2 });
    assert.deepEqual(deepClone(plan.directives), [
      { scope: 'clip', clipId: 'c1', reason: 'clipProp:timing' }
    ], `timing key ${key} must invalidate the clip (timeline->source mapping moved)`);
    assert.deepEqual(plan.warnings, []);
  }
  for (const key of ['volume', 'muted']) {
    const plan = PC.planInvalidation({ kind: 'clipProp', clipId: 'c1', key, value: 0.5 });
    assert.deepEqual(deepClone(plan.directives), [], `audio key ${key} must NOT invalidate (not a render prop)`);
    assert.deepEqual(plan.warnings, []);
  }
  const unknown = PC.planInvalidation({ kind: 'clipProp', clipId: 'c1', key: 'wibble' });
  assert.deepEqual(deepClone(unknown.directives), [
    { scope: 'clip', clipId: 'c1', reason: 'clipProp:unknown-key' }
  ]);
  assert.equal(unknown.warnings.length, 1);
  // missing clipId: unattributable -> empty + warning (never nuking unrelated entries)
  const noId = PC.planInvalidation({ kind: 'clipProp', key: 'title' });
  assert.deepEqual(deepClone(noId.directives), []);
  assert.equal(noId.warnings.length, 1);
});

test('S86-A: invalidation - clipMove / clipSplit / clipRemove / trackRemove scopes', () => {
  assert.deepEqual(
    deepClone(PC.planInvalidation({ kind: 'clipMove', clipId: 'c1' }).directives),
    [{ scope: 'clip', clipId: 'c1', reason: 'clipMove' }]);
  const split = PC.planInvalidation({ kind: 'clipSplit', clipId: 'c1', newClipId: 'c2' });
  assert.deepEqual(deepClone(split.directives), [
    { scope: 'clip', clipId: 'c1', reason: 'clipSplit:left' },
    { scope: 'clip', clipId: 'c2', reason: 'clipSplit:right' }
  ]);
  assert.deepEqual(split.warnings, []);
  const splitNoNew = PC.planInvalidation({ kind: 'clipSplit', clipId: 'c1' });
  assert.equal(splitNoNew.directives.length, 1);
  assert.equal(splitNoNew.warnings.length, 1);
  assert.deepEqual(
    deepClone(PC.planInvalidation({ kind: 'clipRemove', clipId: 'c1' }).directives),
    [{ scope: 'clip', clipId: 'c1', reason: 'clipRemove' }]);
  // trackRemove: dedupe + per-id scopes; junk list warns
  const track = PC.planInvalidation({ kind: 'trackRemove', clipIds: ['c1', 'c2', 'c1', 42] });
  assert.deepEqual(deepClone(track.directives.map(d => d.clipId)), ['c1', 'c2']);
  assert.ok(track.warnings.length >= 1);
  const trackJunk = PC.planInvalidation({ kind: 'trackRemove', clipIds: 'nope' });
  assert.deepEqual(deepClone(trackJunk.directives), []);
  assert.equal(trackJunk.warnings.length, 1);
});

test('S86-A: invalidation - transitionEdit hits both clips; missing neighbor warns', () => {
  const pair = PC.planInvalidation({ kind: 'transitionEdit', clipId: 'c1', neighborClipId: 'c2' });
  assert.deepEqual(deepClone(pair.directives.map(d => d.clipId)), ['c1', 'c2']);
  assert.deepEqual(pair.warnings, []);
  const solo = PC.planInvalidation({ kind: 'transitionEdit', clipId: 'c1' });
  assert.deepEqual(deepClone(solo.directives.map(d => d.clipId)), ['c1']);
  assert.equal(solo.warnings.length, 1); // the pair overlap spans both clips
});

test('S86-A: invalidation - projectFormat -> ALL; junk-only -> empty + warning', () => {
  const fmt = PC.planInvalidation({ kind: 'projectFormat', width: 1280, height: 720, fps: 24 });
  assert.deepEqual(deepClone(fmt.directives), [{ scope: 'all', reason: 'projectFormat' }]);
  assert.deepEqual(fmt.warnings, []);
  // fps-only change also moves the slot grid -> all
  const fpsOnly = PC.planInvalidation({ kind: 'projectFormat', fps: 60 });
  assert.deepEqual(deepClone(fpsOnly.directives), [{ scope: 'all', reason: 'projectFormat' }]);
  for (const junk of [{}, { width: 'abc', height: null, fps: 0 }, { width: -1 }]) {
    const p = PC.planInvalidation({ kind: 'projectFormat', ...junk });
    assert.deepEqual(deepClone(p.directives), [], `junk format ${JSON.stringify(junk)} must not invalidate`);
    assert.equal(p.warnings.length, 1);
  }
});

test('S86-A: invalidation - mediaReplace/mediaRemove -> media scope; subtitle/brand documented no-ops', () => {
  assert.deepEqual(
    deepClone(PC.planInvalidation({ kind: 'mediaReplace', mediaId: 'm1' }).directives),
    [{ scope: 'media', mediaId: 'm1', reason: 'mediaReplace' }]);
  assert.deepEqual(
    deepClone(PC.planInvalidation({ kind: 'mediaRemove', mediaId: 'm1' }).directives),
    [{ scope: 'media', mediaId: 'm1', reason: 'mediaRemove' }]);
  const noId = PC.planInvalidation({ kind: 'mediaReplace' });
  assert.deepEqual(deepClone(noId.directives), []);
  assert.equal(noId.warnings.length, 1);
  // overlays are executor-drawn per frame, not cache entries: known no-ops,
  // silent (not junk) - documented in the engine rule table.
  for (const kind of ['subtitleEdit', 'brandEdit']) {
    const p = PC.planInvalidation({ kind });
    assert.deepEqual(deepClone(p.directives), []);
    assert.deepEqual(p.warnings, []);
  }
});

test('S86-A: invalidation - unknown kind / junk event refuse with warnings; outputs frozen', () => {
  const unknown = PC.planInvalidation({ kind: 'wibble', clipId: 'c1' });
  assert.deepEqual(deepClone(unknown.directives), []);
  assert.equal(unknown.warnings.length, 1);
  for (const junk of [null, undefined, 'x', 42, [], () => {}]) {
    const p = PC.planInvalidation(junk);
    assert.deepEqual(deepClone(p.directives), []);
    assert.ok(p.warnings.length >= 1, `junk ${String(junk)} must warn`);
  }
  const p = PC.planInvalidation({ kind: 'clipMove', clipId: 'c1' });
  assert.ok(Object.isFrozen(p) && Object.isFrozen(p.directives) && Object.isFrozen(p.directives[0]));
});

test('S86-A: reducer applies directives - right entries drop, dedupe across directives, tombstones', () => {
  const s0 = PC.initialCacheState({ enabled: true, budgetBytes: 10000, frame: { width: 8, height: 8, fps: 30 } }).state;
  const mk = (key, clipId, mediaId, compositeHash) => ({
    op: 'put',
    entry: { key, clipId, mediaId, frame: s0.config.frame, sourceSlot: 0, compositeHash, bytes: 100, format: 'rgba' }
  });
  let st = s0;
  st = PC.applyCacheOp(st, mk('k1', 'c1', 'm1', 'h1'));
  st = PC.applyCacheOp(st, mk('k2', 'c1', 'm2', 'h1'));
  st = PC.applyCacheOp(st, mk('k3', 'c2', 'm1', 'h2'));
  st = PC.applyCacheOp(st, mk('k4', 'c2', 'm2', 'h1'));
  st = PC.applyCacheOp(st, mk('k5', 'c3', 'm3', 'h3'));
  assert.equal(st.entries.length, 5);
  const directives = [
    { scope: 'clip', clipId: 'c1' },        // drops k1, k2
    { scope: 'clip', clipId: 'c1' },        // dedupe: applies, drops nothing new
    { scope: 'composite', clipId: 'c2', staleHash: 'h1' }, // drops k4 only (k3 is h2)
    { scope: 'media', mediaId: 'm1' },      // drops k3
    { scope: 'bogus' }                      // junk: skipped + warning
  ];
  const res = PC.applyCacheOp(st, { op: 'invalidate', directives });
  assert.deepEqual(deepClone(res.entries.map(e => e.key)), ['k5']);
  assert.deepEqual(deepClone(res.lastResult.droppedKeys), ['k1', 'k2', 'k4', 'k3']); // drop order
  assert.equal(res.lastResult.directives, 4); // junk directive not counted
  assert.equal(res.stats.invalidatedEntries, 4); // dedupe: k1 counted once
  assert.equal(res.stats.invalidations, 4);
  assert.equal(res.usedBytes, 100);
  assert.deepEqual(deepClone(res.tombstones.invalidated), ['k1', 'k2', 'k4', 'k3']);
  assert.ok(res.lastResult.warnings.length >= 1); // the junk directive warned
  // scope 'all' drops everything
  const all = PC.applyCacheOp(res, { op: 'invalidate', directives: [{ scope: 'all' }] });
  assert.equal(all.entries.length, 0);
  assert.equal(all.usedBytes, 0);
  // junk directives array refuses
  const junkOp = PC.applyCacheOp(all, { op: 'invalidate', directives: 'nope' });
  assert.equal(junkOp.stats.rejectedOps, 1);
});

// =====================================================================
// 7. Stats honesty
// =====================================================================

test('S86-A: stats honesty - scripted op sequence reproduces hand-computed counters', () => {
  const s = PC.createFrameCache(CFG);
  const r = runStatsScript(s);
  // intermediate results the script relies on
  assert.equal(r.gA1.hit, true);
  assert.equal(r.gGhost.hit, false);
  assert.equal(r.gGhost.reason, 'cold');
  assert.equal(r.gB.hit, false);
  assert.equal(r.gB.reason, 'evicted'); // D's put evicted B
  assert.equal(r.gA2.hit, true);
  assert.equal(r.gC.hit, false);
  assert.equal(r.gC.reason, 'invalidated'); // clipProp c3/title dropped C
  assert.equal(r.gBig.hit, false);
  assert.equal(r.gBig.reason, 'not-cached-policy'); // oversized put rejected
  // the hand-computed final counters
  const st = s.stats();
  assert.equal(st.requests, 6);
  assert.equal(st.hits, 2);
  assert.equal(st.misses, 4);
  assert.ok(Math.abs(st.hitRate - 2 / 6) < 1e-12);
  assert.deepEqual(deepClone(st.missReasons), { cold: 1, evicted: 1, invalidated: 1, notCachedPolicy: 1 });
  assert.equal(st.puts, 4);            // A, B, C, D
  assert.equal(st.putsRejected, 1);    // the oversized put
  assert.equal(st.putBytes, 4096);     // 4 x 1024
  assert.equal(st.evictions, 1);
  assert.equal(st.evictedBytes, 1024);
  assert.equal(st.invalidations, 1);
  assert.equal(st.invalidatedEntries, 1);
  assert.equal(st.clears, 0);
  assert.equal(st.rejectedOps, 0);
  assert.equal(st.usedBytes, 2048);    // A + D remain
  assert.equal(st.entryCount, 2);
  assert.equal(st.budgetBytes, 3072);
});

test('S86-A: miss reasons each fire on their scripted path (per-reason pins)', () => {
  const s = PC.createFrameCache(CFG);
  // cold: never-seen key
  assert.equal(s.get('never-seen').reason, 'cold');
  // evicted: budget pressure
  const A = s.put(entryInput('c1', 'm1', 0.1));
  s.put(entryInput('c2', 'm2', 0.2));
  s.put(entryInput('c3', 'm3', 0.3)); // full
  s.put(entryInput('c4', 'm4', 0.4)); // evicts the LRU
  assert.equal(s.get(A.key).hit, false); // A or whoever got evicted
  const evictReason = s.get('some-other-ghost').reason;
  assert.equal(evictReason, 'cold');
  // find the actually evicted key via the tombstone and re-get it
  const evictedKey = s.state.tombstones.evicted[0];
  assert.equal(s.get(evictedKey).reason, 'evicted');
  // invalidated: explicit clear
  const s2 = PC.createFrameCache(CFG);
  const B = s2.put(entryInput('c1', 'm1', 0.1));
  s2.clear();
  assert.equal(s2.get(B.key).reason, 'invalidated');
  // not-cached-policy: oversized
  const s3 = PC.createFrameCache(CFG);
  const bigPut = PC.applyCacheOp(s3.state, {
    op: 'put',
    entry: { key: 'big', clipId: 'c', mediaId: 'm', frame: CFG.frame, sourceSlot: 0, compositeHash: 'h', bytes: 99999, format: 'rgba' }
  });
  assert.equal(bigPut.lastResult.reason, 'oversized');
  const g = PC.applyCacheOp(bigPut, { op: 'get', key: 'big' });
  assert.equal(g.lastResult.reason, 'not-cached-policy');
});

test('S86-A: hitRate = hits/requests; zero requests -> zero', () => {
  const s = PC.createFrameCache(CFG);
  assert.equal(s.stats().hitRate, 0); // no requests yet
  s.put(entryInput('c1', 'm1', 0.1));
  assert.equal(s.stats().hitRate, 0); // puts are not requests
  s.get('miss1');
  assert.equal(s.stats().hitRate, 0);
  s.get('miss2');
  assert.equal(s.stats().hitRate, 0);
  const A = s.state.entries[0];
  s.get(A.key);
  const st = s.stats();
  assert.equal(st.requests, 3);
  assert.equal(st.hits, 1);
  assert.ok(Math.abs(st.hitRate - 1 / 3) < 1e-12);
});

// =====================================================================
// 8. Warm-up policy
// =====================================================================

test('S86-A: warm-up ordering - playhead-adjacent first, ties by slot ascending', () => {
  // playhead 1.0s @30fps -> slot 30; window 2 -> slots 28..32; span covers all.
  const res = PC.planWarmup({
    playheadSec: 1.0, windowFrames: 2,
    candidates: [{ clipId: 'c1', mediaId: 'm1', startTime: 0.9, endTime: 1.1, composite: comp(), config: CFG }],
    config: CFG
  });
  const h = hashOf(comp());
  // distance order: 30 (d0), 29/31 (d1), 28/32 (d2)
  assert.deepEqual(deepClone(res.keys), [
    keyAt('m1', 30, comp()), keyAt('m1', 29, comp()), keyAt('m1', 31, comp()),
    keyAt('m1', 28, comp()), keyAt('m1', 32, comp())
  ]);
  assert.equal(res.keys.length, 5);
  assert.ok(Object.isFrozen(res.keys));
  assert.deepEqual(res.warnings, []);
  // window 0 -> only the playhead slot
  const narrow = PC.planWarmup({ playheadSec: 1.0, windowFrames: 0, candidates: [{ mediaId: 'm1', startTime: 0, endTime: 10, composite: comp(), config: CFG }], config: CFG });
  assert.deepEqual(deepClone(narrow.keys), [keyAt('m1', 30, comp())]);
});

test('S86-A: warm-up - span filtering, dedupe, candidate-order tie-break', () => {
  // span [0.9, 1.1] = slots 27..33; window 5 around slot 30 covers 25..35,
  // so the span filter keeps exactly slots 27..33 -> 7 keys.
  const filtered = PC.planWarmup({
    playheadSec: 1.0, windowFrames: 5,
    candidates: [{ mediaId: 'm1', startTime: 0.9, endTime: 1.1, composite: comp(), config: CFG }],
    config: CFG
  });
  // window 5 -> slots 25..35; span keeps 27..33 -> 7 keys
  assert.equal(filtered.keys.length, 7);
  assert.ok(filtered.keys.every(k => [27, 28, 29, 30, 31, 32, 33].some(sl => k.endsWith(`|${sl}|${hashOf(comp())}`))));
  // dedupe: identical candidates collapse to one key set
  const dup = PC.planWarmup({
    playheadSec: 1.0, windowFrames: 1,
    candidates: [
      { mediaId: 'm1', startTime: 0, endTime: 10, composite: comp(), config: CFG },
      { mediaId: 'm1', startTime: 0, endTime: 10, composite: comp(), config: CFG }
    ],
    config: CFG
  });
  assert.equal(dup.keys.length, 3); // slots 29,30,31 - once each
  // same distance + slot across candidates -> candidate order breaks the tie
  const tie = PC.planWarmup({
    playheadSec: 1.0, windowFrames: 0,
    candidates: [
      { mediaId: 'm2', startTime: 0, endTime: 10, composite: comp(), config: CFG },
      { mediaId: 'm1', startTime: 0, endTime: 10, composite: comp(), config: CFG }
    ],
    config: CFG
  });
  assert.deepEqual(deepClone(tie.keys), [keyAt('m2', 30, comp()), keyAt('m1', 30, comp())]);
});

test('S86-A: warm-up - missing span warns and warms the window; junk inputs refuse', () => {
  const noSpan = PC.planWarmup({ playheadSec: 1.0, windowFrames: 2, candidates: [{ mediaId: 'm1', composite: comp(), config: CFG }], config: CFG });
  assert.equal(noSpan.keys.length, 5); // 2*2+1 slots
  assert.equal(noSpan.warnings.length, 1);
  // junk playhead refuses
  for (const junk of ['abc', -1, NaN, null, undefined]) {
    const r = PC.planWarmup({ playheadSec: junk, windowFrames: 2, candidates: [{ mediaId: 'm1', startTime: 0, endTime: 10, composite: comp(), config: CFG }], config: CFG });
    assert.deepEqual(deepClone(r.keys), [], `playhead ${String(junk)} must refuse`);
    assert.ok(r.warnings.length >= 1);
  }
  // candidates not an array / junk candidate entries
  const noList = PC.planWarmup({ playheadSec: 1.0, windowFrames: 2, candidates: 'nope', config: CFG });
  assert.deepEqual(deepClone(noList.keys), []);
  assert.equal(noList.warnings.length, 1);
  const badCand = PC.planWarmup({ playheadSec: 1.0, windowFrames: 1, candidates: [null, { mediaId: '' }, { mediaId: 'm1', startTime: 0, endTime: 10, composite: comp(), config: CFG }], config: CFG });
  assert.equal(badCand.keys.length, 3); // only the usable candidate contributes
  assert.ok(badCand.warnings.length >= 2);
  // window junk -> documented default (15)
  const defaultWin = PC.planWarmup({ playheadSec: 1.0, windowFrames: 'abc', candidates: [{ mediaId: 'm1', startTime: 0, endTime: 100, composite: comp(), config: CFG }], config: CFG });
  assert.equal(defaultWin.keys.length, 31); // 2*15+1
  assert.ok(defaultWin.warnings.length >= 1);
});

// =====================================================================
// 9. Disabled pass-through (S86-B byte-stability contract)
// =====================================================================

test('S86-A: disabled cache - every reducer op returns the IDENTICAL state object', () => {
  const off = PC.initialCacheState({ enabled: false, budgetBytes: 3072, frame: { width: 16, height: 16, fps: 30 } }).state;
  const ops = [
    { op: 'get', key: 'anything' },
    { op: 'put', entry: { key: 'k', clipId: 'c', mediaId: 'm', frame: off.config.frame, sourceSlot: 0, compositeHash: 'h', bytes: 100, format: 'rgba' } },
    { op: 'invalidate', directives: [{ scope: 'all' }] },
    { op: 'clear' },
    { op: 'setBudget', budgetBytes: 99999 },
    { op: 'wibble' }, // unknown kind
    null, 'junk', {}
  ];
  for (const op of ops) {
    assert.equal(PC.applyCacheOp(off, op), off, `disabled op ${JSON.stringify(op)} must pass through with zero movement`);
  }
  assert.equal(off.stats.requests, 0);
  assert.equal(off.stats.puts, 0);
  assert.equal(off.stats.rejectedOps, 0);
  assert.equal(off.entries.length, 0);
  assert.equal(off.usedBytes, 0);
  assert.equal(off.lastResult, null);
});

test('S86-A: disabled session - get/put/clear/setBudget inert; invalidate still plans', () => {
  const s = PC.createFrameCache({ enabled: false, budgetBytes: 3072, frame: { width: 16, height: 16, fps: 30 } });
  const initial = s.state;
  const p = s.put(entryInput('c1', 'm1', 0.1));
  assert.equal(p.stored, false);
  const g = s.get(keyAt('m1', 3));
  assert.equal(g.hit, false);
  assert.equal(g.entry, null);
  const c = s.clear();
  assert.equal(c.cleared, false);
  const b = s.setBudget(123);
  assert.equal(b.ok, false);
  // invalidate still PLANS (pure) but drops nothing
  const inv = s.invalidate({ kind: 'clipProp', clipId: 'c1', key: 'title' });
  assert.equal(inv.directives.length, 1);
  assert.equal(inv.dropped, 0);
  // zero behavioral difference: the state object never moved
  assert.equal(s.state, initial);
  assert.equal(JSON.stringify(s.state), JSON.stringify(PC.initialCacheState({ enabled: false, budgetBytes: 3072, frame: { width: 16, height: 16, fps: 30 } }).state));
});

// =====================================================================
// 10. Junk tolerance, loud refusal, frozen outputs, purity, determinism
// =====================================================================

test('S86-A: junk tolerance - every public entry point survives junk without throwing', () => {
  const junk = [null, undefined, 0, -1, NaN, Infinity, '', '  ', 'x', true, false, [], [1, 2], {}, () => {}, Symbol('s'), 10n];
  for (const j of junk) {
    PC.normalizeCacheConfig(j);
    PC.quantizeTimeSlot(j, CFG);
    PC.quantizeTimeSlot(j, j);
    PC.buildFrameKey(j);
    PC.buildFrameKey({ mediaId: j, sourceTimeSec: j, composite: j, config: j });
    PC.buildCacheEntry(j);
    PC.planInvalidation(j);
    PC.planWarmup(j);
    PC.planWarmup({ playheadSec: j, windowFrames: j, candidates: j, config: j });
    PC.computeCompositeHash(j);
    PC.estimateFrameBytes(j);
    PC.classifyClipPropKey(j);
    PC.initialCacheState(j);
  }
  // reducer: junk ops on a valid state only move rejectedOps + lastResult
  const s = PC.initialCacheState(CFG).state;
  for (const j of junk) {
    const next = PC.applyCacheOp(s, j);
    assert.equal(next.stats.rejectedOps, s.stats.rejectedOps + 1);
    assert.equal(next.entries.length, 0);
    assert.equal(next.usedBytes, 0);
  }
  // get/put with junk keys refuse inside the reducer
  const g = PC.applyCacheOp(s, { op: 'get', key: '  ' });
  assert.equal(g.stats.rejectedOps, 1);
  const p = PC.applyCacheOp(s, { op: 'put', entry: { key: '', bytes: 10 } });
  assert.equal(p.stats.rejectedOps, 1);
});

test('S86-A: the ONE loud refusal - applyCacheOp throws on a structurally invalid state', () => {
  assert.throws(() => PC.applyCacheOp(null, { op: 'get', key: 'k' }), TypeError);
  assert.throws(() => PC.applyCacheOp({ foo: 1 }, { op: 'get', key: 'k' }), TypeError);
  assert.throws(() => PC.applyCacheOp({ ...PC.initialCacheState(CFG).state, entries: 'nope' }, { op: 'get', key: 'k' }), TypeError);
  // ...but junk OPS on a valid state never throw (covered above)
});

test('S86-A: frozen outputs - state, entries, stats, directives, keys deep-frozen', () => {
  const s = PC.createFrameCache(CFG);
  s.put(entryInput('c1', 'm1', 0.1));
  const walk = (o) => {
    if (o && typeof o === 'object') {
      assert.ok(Object.isFrozen(o), 'every object in the output tree must be frozen');
      for (const k of Object.keys(o)) walk(o[k]);
    }
  };
  walk(s.state);
  assert.throws(() => { s.state.seq = 99; }, TypeError); // strict-mode frozen assignment
  assert.throws(() => { s.stats().hits = 99; }, TypeError);
  const plan = PC.planInvalidation({ kind: 'clipMove', clipId: 'c1' });
  assert.ok(Object.isFrozen(plan.directives[0]));
  const warm = PC.planWarmup({ playheadSec: 1, windowFrames: 1, candidates: [{ mediaId: 'm1', startTime: 0, endTime: 10, composite: comp(), config: CFG }], config: CFG });
  assert.ok(Object.isFrozen(warm.keys));
  const built = PC.buildCacheEntry(entryInput('c1', 'm1', 0.1));
  assert.ok(Object.isFrozen(built.entry.frame));
});

test('S86-A: frozen-input purity - inputs are never mutated by any call', () => {
  const input = Object.freeze(entryInput('c1', 'm1', 0.1, Object.freeze(comp())));
  const before = JSON.stringify(input);
  PC.buildCacheEntry(input);
  PC.buildFrameKey(input);
  const event = Object.freeze({ kind: 'clipProp', clipId: 'c1', key: 'title', previousComposite: Object.freeze(comp()), nextComposite: Object.freeze(comp({ opacity: 0.4 })) });
  const eventBefore = JSON.stringify(event);
  PC.planInvalidation(event);
  const warmInput = Object.freeze({ playheadSec: 1, windowFrames: 2, candidates: Object.freeze([Object.freeze({ mediaId: 'm1', startTime: 0, endTime: 10, composite: Object.freeze(comp()), config: Object.freeze(CFG) })]), config: Object.freeze(CFG) });
  const warmBefore = JSON.stringify(warmInput);
  PC.planWarmup(warmInput);
  // reducer: the prior state is never mutated either
  const s0 = PC.initialCacheState(CFG).state;
  const s0Before = JSON.stringify(s0);
  const s1 = PC.applyCacheOp(s0, {
    op: 'put',
    entry: { key: 'k1', clipId: 'c1', mediaId: 'm1', frame: CFG.frame, sourceSlot: 3, compositeHash: 'h', bytes: 1024, format: 'rgba' }
  });
  assert.equal(JSON.stringify(s0), s0Before, 'applyCacheOp must not mutate the prior state');
  assert.notEqual(s1, s0);
  assert.equal(JSON.stringify(input), before);
  assert.equal(JSON.stringify(event), eventBefore);
  assert.equal(JSON.stringify(warmInput), warmBefore);
});

test('S86-A: determinism - two fresh sessions on identical op sequences produce deep-equal states', () => {
  const s1 = PC.createFrameCache(CFG);
  const s2 = PC.createFrameCache(CFG);
  runStatsScript(s1);
  runStatsScript(s2);
  assert.equal(JSON.stringify(s1.state), JSON.stringify(s2.state));
  // also across config rebuilds (same inputs, fresh objects)
  const s3 = PC.createFrameCache(deepClone(CFG));
  runStatsScript(s3);
  assert.equal(JSON.stringify(s3.state), JSON.stringify(s1.state));
});