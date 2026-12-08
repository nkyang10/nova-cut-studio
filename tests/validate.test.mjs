// tests/validate.test.mjs - project schema validation/normalization contract.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import nodePath from 'node:path';
import { ROOT, project, track, clip, media } from './helpers.mjs';

const validatePath = nodePath.join(ROOT, 'renderer', 'js', 'validate.js');
const hasValidate = fs.existsSync(validatePath);
const V = hasValidate ? await import('file:///' + validatePath.replace(/\\/g, '/')) : null;

const opts = { skip: !hasValidate ? 'renderer/js/validate.js not implemented yet' : false };

test('normalizeProject fills defaults for missing clip fields', opts, () => {
  const p = V.normalizeProject({
    tracks: [{ id: 't', kind: 'video', name: 'V', clips: [{ id: 'c', mediaId: 'm1', start: 0, duration: 2, speed: 1, inPoint: 0 }] }],
    media: [media('m1', 'clip1.mp4', 'video', 10)],
  });
  const c = p.tracks[0].clips[0];
  assert.deepEqual(c.transform, { x: 0, y: 0, scale: 1, rotation: 0 });
  assert.equal(c.volume, 1);
  assert.equal(c.opacity, 1);
  assert.equal(c.muted, false);
  assert.equal(c.title.on, false);
  assert.equal(c.transition, null);
});

test('normalizeProject clamps duration to available source and warns', () => {
  const p = V.normalizeProject({
    tracks: [{ id: 't', kind: 'video', name: 'V', clips: [clip('c', 'm1', 0, 99, { inPoint: 8 })] }],
    media: [media('m1', 'clip1.mp4', 'video', 10)],
    warnings: [],
  });
  assert.ok(p.tracks[0].clips[0].duration <= 2 + 1e-9);
  assert.ok(p.warnings.length >= 1);
});

test('normalizeProject drops clips whose media is unknown and warns', () => {
  const p = V.normalizeProject({
    tracks: [{ id: 't', kind: 'video', name: 'V', clips: [clip('c', 'ghost', 0, 2)] }],
    media: [], warnings: [],
  });
  assert.equal(p.tracks[0].clips.length, 0);
  assert.ok(p.warnings.length >= 1);
});

test('normalizeProject rejects prototype-pollution keys', () => {
  const raw = JSON.parse('{"tracks":[],"media":[],"__proto__":{"polluted":true},"constructor":{"x":1}}');
  assert.throws(() => V.normalizeProject(raw));
  assert.equal({}.polluted, undefined);
});

test('normalizeProject enforces limits', () => {
  const clips = Array.from({ length: 5001 }, (_, i) => clip('c' + i, 'm1', i, 1));
  assert.throws(() => V.normalizeProject({
    tracks: [{ id: 't', kind: 'video', name: 'V', clips }],
    media: [media('m1', 'clip1.mp4', 'video', 100000)],
  }));
});

test('normalizeProject repairs or drops non-finite / non-positive timing', () => {
  for (const bad of [{ duration: NaN }, { duration: 0 }, { duration: -1 }, { speed: 0 }, { speed: Infinity }]) {
    let repaired = false;
    try {
      const p = V.normalizeProject({
        tracks: [{ id: 't', kind: 'video', name: 'V', clips: [{ ...clip('c', 'm1', 0, 2), ...bad }] }],
        media: [media('m1', 'clip1.mp4', 'video', 10)],
        warnings: [],
      });
      repaired = p.tracks[0].clips.length === 0 && p.warnings.length >= 1;
    } catch { repaired = true; }
    assert.ok(repaired, `expected drop-or-throw for ${JSON.stringify(bad)}`);
  }
  // negative start is repairable: clamp to 0 with a warning
  const p = V.normalizeProject({
    tracks: [{ id: 't', kind: 'video', name: 'V', clips: [{ ...clip('c', 'm1', 0, 2), start: -1 }] }],
    media: [media('m1', 'clip1.mp4', 'video', 10)], warnings: [],
  });
  assert.equal(p.tracks[0].clips[0].start, 0);
  assert.ok(p.warnings.length >= 1);
});

test('validateProject reports rather than throws', opts, () => {
  const r = V.validateProject({ tracks: null, media: [] });
  assert.equal(r.valid, false);
  assert.ok(r.errors.length >= 1);
});

test('validateProject accepts a clean project', opts, () => {
  const r = V.validateProject(project([track('vt', 'video', [clip('c', 'm1', 0, 2)])], [media('m1', 'clip1.mp4', 'video', 10)]));
  assert.equal(r.valid, true);
  assert.deepEqual(r.errors, []);
});
