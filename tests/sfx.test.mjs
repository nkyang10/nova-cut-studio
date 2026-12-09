// tests/sfx.test.mjs - the built-in sound-effect library (Sprint 5, task-12).
// Covers: pack contract, catalogue helpers, builder purity/determinism,
// injection-safe opts, sfxGenerateArgs argv shape, real-ffmpeg generation of
// EVERY pack member (exit 0 + nonzero size + ffprobe duration within +/-30%),
// and the main.js CJS mirror staying in sync with renderer/js/sfx.js.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import nodePath from 'node:path';
import { spawnSync } from 'node:child_process';
import { ROOT, FFMPEG, FFPROBE, core } from './helpers.mjs';

const S = await core('sfx');
const hasApi = typeof S.SFX_PACK === 'object' && typeof S.listSfx === 'function'
  && typeof S.sfxGenerateArgs === 'function' && typeof S.isValidSfxId === 'function';
const opts = { skip: !hasApi ? 'renderer/js/sfx.js not implemented yet' : false };

const REQUIRED_IDS = ['whoosh', 'pop', 'ding', 'rise', 'click', 'swipe'];
const TMP = nodePath.join(ROOT, 'tests', '.tmp');
fs.mkdirSync(TMP, { recursive: true });

test('SFX_PACK covers the required effects with sane metadata', opts, () => {
  assert.ok(Array.isArray(S.SFX_PACK) && S.SFX_PACK.length >= 6);
  const ids = S.SFX_PACK.map(e => e.id);
  assert.equal(new Set(ids).size, ids.length, 'sfx ids must be unique');
  for (const id of REQUIRED_IDS) assert.ok(ids.includes(id), `pack is missing "${id}"`);
  for (const e of S.SFX_PACK) {
    assert.equal(typeof e.name, 'string');
    assert.ok(e.name.length, `${e.id} needs a display name`);
    assert.ok(e.duration >= 0.2 && e.duration <= 3, `${e.id} duration ${e.duration} outside 0.2..3s`);
    assert.equal(typeof e.description, 'string');
    assert.ok(e.description.length, `${e.id} needs a description`);
    assert.equal(typeof e.build, 'function');
  }
});

test('listSfx returns the public catalogue (no builders leak)', opts, () => {
  const list = S.listSfx();
  assert.ok(Array.isArray(list) && list.length >= 6);
  for (const e of list) {
    assert.deepEqual(Object.keys(e).sort(), ['description', 'duration', 'id', 'name']);
  }
  const ids = list.map(e => e.id);
  for (const id of REQUIRED_IDS) assert.ok(ids.includes(id));
});

test('sfxById / isValidSfxId are exact and injection-proof', opts, () => {
  assert.equal(S.sfxById('whoosh').id, 'whoosh');
  assert.equal(S.sfxById('nope'), null);
  assert.equal(S.sfxById(null), null);
  assert.equal(S.sfxById(42), null);
  assert.equal(S.isValidSfxId('pop'), true);
  assert.equal(S.isValidSfxId('nope'), false);
  assert.equal(S.isValidSfxId("whoosh';amix=x"), false);
  assert.equal(S.isValidSfxId(null), false);
  assert.equal(S.isValidSfxId(undefined), false);
});

test('build() is pure and deterministic across calls and opt shapes', opts, () => {
  for (const e of S.SFX_PACK) {
    const a = e.build();
    const b = e.build();
    const c = e.build({});
    assert.deepEqual(a, b, `${e.id}: build() not deterministic`);
    assert.deepEqual(a, c, `${e.id}: build() vs build({}) differ`);
    // the shared contract: { inputs: [lavfi specs], filter: string }
    assert.ok(Array.isArray(a.inputs) && a.inputs.length >= 1, `${e.id}: inputs`);
    for (const spec of a.inputs) assert.equal(typeof spec, 'string');
    assert.equal(typeof a.filter, 'string');
    assert.ok(a.filter.length > 10, `${e.id}: filter too short`);
    // every chain ends on the shared [sfxout] label
    assert.ok(a.filter.endsWith('[sfxout]'), `${e.id}: filter must end on [sfxout]`);
    // lavfi sources only carry safe option characters (no quotes/semicolons
    // that could break out of the -i spec)
    for (const spec of a.inputs) {
      assert.ok(!/[;'"]/.test(spec) || spec.startsWith('aevalsrc='),
        `${e.id}: lavfi spec carries unexpected quoting`);
    }
  }
});

test('build() opts are numeric-only: hostile strings cannot reach the graph', opts, () => {
  const hostile = {
    volume: "1,afade=t=out:st=0:d=1'[sfxout]",
    pitch: "2);amix=inputs=2:normalize=1[x"
  };
  for (const e of S.SFX_PACK) {
    const def = e.build({});
    const out = e.build(hostile);
    // junk falls back to the defaults: byte-identical output
    assert.deepEqual(out, def, `${e.id}: hostile opts changed the build output`);
    assert.ok(!/NaN|Infinity|undefined|null/.test(out.filter), `${e.id}: non-finite leaked`);
  }
  // numeric strings that parse ARE honoured, and change the output
  const whoosh = S.sfxById('whoosh');
  assert.notDeepEqual(whoosh.build({ volume: 0.5 }), whoosh.build({}), 'volume must affect the chain');
  assert.notDeepEqual(whoosh.build({ pitch: 1.5 }), whoosh.build({}), 'pitch must affect the chain');
  // clamping: out-of-range numbers stay inside the documented bounds
  const hi = whoosh.build({ volume: 50, pitch: 99 });
  const lo = whoosh.build({ volume: -7, pitch: 0.001 });
  assert.ok(!/volume=50/.test(hi.filter), 'volume must clamp to 1');
  assert.ok(!/volume=-7/.test(lo.filter), 'volume must clamp to 0');
  assert.ok(!/NaN/.test(hi.filter + lo.filter));
  // volume 0 renders silence but stays a valid chain
  const zero = whoosh.build({ volume: 0 });
  assert.ok(/volume=0[,;]/.test(zero.filter) || /volume=0$/.test(zero.filter), 'volume=0 expected');
  // every effect reacts to volume (the knob is wired everywhere)
  for (const e of S.SFX_PACK) {
    assert.notDeepEqual(e.build({ volume: 0.4 }), e.build({}), `${e.id}: volume ignored`);
    assert.notDeepEqual(e.build({ pitch: 1.25 }), e.build({}), `${e.id}: pitch ignored`);
  }
});

test('sfxGenerateArgs builds a WAV-rendering argv', opts, () => {
  const out = nodePath.join(TMP, 'sfx-argv-target.wav');
  const argv = S.sfxGenerateArgs('ding', { outPath: out });
  assert.ok(Array.isArray(argv));
  assert.equal(argv[0], '-hide_banner');
  assert.ok(argv.includes('-filter_complex'));
  assert.ok(argv.includes('-map'));
  const mapIdx = argv.indexOf('-map');
  assert.equal(argv[mapIdx + 1], '[sfxout]');
  const cIdx = argv.indexOf('-c:a');
  assert.equal(argv[cIdx + 1], 'pcm_s16le');
  assert.equal(argv[argv.length - 1], out);
  // one '-f lavfi -i <spec>' pair per build input
  const nInputs = S.sfxById('ding').build().inputs.length;
  assert.equal(argv.filter(a => a === '-i').length, nInputs);
  assert.equal(argv.filter((a, i) => a === '-f' && argv[i + 1] === 'lavfi').length, nInputs);
  // unknown ids throw instead of rendering junk
  assert.throws(() => S.sfxGenerateArgs('nope', { outPath: out }));
  assert.throws(() => S.sfxGenerateArgs("whoosh';rm -rf /", {}));
});

// Real-ffmpeg sanity: EVERY pack member renders to a real WAV through the
// bundled binary, with a probed duration within +/-30% of the spec.
test('every SFX renders via the bundled ffmpeg to a valid WAV', { skip: opts.skip, timeout: 120000 }, () => {
  for (const e of S.SFX_PACK) {
    const out = nodePath.join(TMP, `sfx-gen-${e.id}.wav`);
    try { fs.unlinkSync(out); } catch { /* fresh */ }
    const argv = S.sfxGenerateArgs(e.id, { outPath: out });
    const r = spawnSync(FFMPEG, ['-y', ...argv], { encoding: 'utf8', maxBuffer: 1 << 24 });
    assert.equal(r.status, 0, `${e.id}: ffmpeg exit ${r.status}: ${String(r.stderr).slice(-400)}`);
    const st = fs.statSync(out);
    assert.ok(st.size > 1000, `${e.id}: output too small (${st.size} bytes)`);
    const probe = spawnSync(FFPROBE, ['-v', 'quiet', '-print_format', 'json', '-show_format', out], { encoding: 'utf8' });
    assert.equal(probe.status, 0, `${e.id}: ffprobe failed`);
    let dur = NaN;
    try { dur = Number(JSON.parse(probe.stdout).format.duration); } catch { /* NaN */ }
    assert.ok(Number.isFinite(dur) && dur > 0, `${e.id}: no usable duration`);
    const tol = 0.3 * e.duration + 0.02;
    assert.ok(Math.abs(dur - e.duration) <= tol,
      `${e.id}: duration ${dur}s outside ${e.duration} +/- ${tol.toFixed(2)}s`);
  }
});

// main.js is CommonJS and mirrors the pack for the sfx:generate IPC handler.
// Pin the mirror so the two can never drift silently.
test('main.js mirrors the SFX specs (CJS duplication stays in sync)', opts, () => {
  const main = fs.readFileSync(nodePath.join(ROOT, 'main.js'), 'utf8');
  for (const e of S.SFX_PACK) {
    const def = e.build({});
    assert.ok(main.includes(e.id), `main.js is missing sfx id "${e.id}"`);
    assert.ok(main.includes(def.filter), `main.js filter chain out of sync for "${e.id}"`);
    for (const input of def.inputs) {
      assert.ok(main.includes(input), `main.js lavfi input out of sync for "${e.id}": ${input}`);
    }
    assert.ok(new RegExp(`${e.id}:\\s*\\{\\s*duration:\\s*${e.duration}\\b`).test(main),
      `main.js duration out of sync for "${e.id}"`);
  }
  assert.ok(main.includes("handle('sfx:generate'"), 'main.js must handle sfx:generate');
});