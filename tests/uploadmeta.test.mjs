// tests/uploadmeta.test.mjs - Sprint 34 (task-70): the upload-metadata
// engine (renderer/js/uploadmeta.js). Hermetic: pure module, no DOM, no
// ffmpeg, no file side effects. Covers chaptersFromProject (sorting,
// timecode formats, junk tolerance), descriptionSkeleton (determinism,
// purity, md/txt formats, sponsor slot + 🤝 marker convention, tags,
// placeholders) and module purity.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import nodePath from 'node:path';
import { ROOT } from './helpers.mjs';

const um = await import('../renderer/js/uploadmeta.js');

// A project with markers out of order, a blank label and junk entries - the
// engine must sort, fall back and skip, never throw.
const JUNKY_PROJECT = {
  name: 'My Weekly Vlog',
  markers: [
    { id: 'm2', time: 90, label: 'second bit' },
    { id: 'm1', time: 0, label: 'intro' },
    { id: 'm3', time: 3725, label: '' },              // blank label -> Chapter N
    { id: 'm4', time: 'soon', label: 'junk time' },   // non-finite -> skipped
    { id: 'm5', time: -4, label: 'negative' },        // negative -> skipped
    null,                                              // not an object -> skipped
    { id: 'm7', time: 62, label: '   spaced   out  ' } // label whitespace collapsed
  ]
};

// ---------- formatTimecode ----------
test('formatTimecode renders mm:ss below an hour and h:mm:ss at an hour+', () => {
  assert.equal(um.formatTimecode(0), '0:00');
  assert.equal(um.formatTimecode(5), '0:05');
  assert.equal(um.formatTimecode(65), '1:05');
  assert.equal(um.formatTimecode(125.4), '2:05');   // rounds to the nearest second
  assert.equal(um.formatTimecode(59.6), '1:00');    // 59.6s rounds up into the next minute
  assert.equal(um.formatTimecode(3600), '1:00:00');
  assert.equal(um.formatTimecode(3725), '1:02:05');
  assert.equal(um.formatTimecode(-10), '0:00');     // junk clamps
  assert.equal(um.formatTimecode('nope'), '0:00');
  assert.equal(um.formatTimecode(null), '0:00');
});

// ---------- chaptersFromProject ----------
test('chaptersFromProject sorts markers and formats the timecodes', () => {
  const chapters = um.chaptersFromProject(JUNKY_PROJECT);
  // junk entries (m4 non-finite, m5 negative, null) are skipped; m3 (3725s)
  // and m2 (90s) sort after m1 (0s) and m7 (62s)
  assert.deepEqual(chapters, [
    { time: '0:00', title: 'intro' },
    { time: '1:02', title: 'spaced out' },
    { time: '1:30', title: 'second bit' },
    { time: '1:02:05', title: 'Chapter 4' }
  ], 'sorted, timecoded, blank label falls back to the post-sort index');
});

test('chaptersFromProject is junk-tolerant and never mutates the input', () => {
  const snapshot = JSON.stringify(JUNKY_PROJECT);
  assert.deepEqual(um.chaptersFromProject({}), [], 'missing markers -> empty');
  assert.deepEqual(um.chaptersFromProject(null), [], 'null project -> empty');
  assert.deepEqual(um.chaptersFromProject({ markers: 'nope' }), [], 'non-array markers -> empty');
  assert.deepEqual(um.chaptersFromProject({ markers: [{ time: NaN }, { time: 1.5, label: 42 }] }), [
    { time: '0:02', title: 'Chapter 1' }  // NaN time skipped; non-string label -> fallback
  ], 'junk fields are replaced, not thrown');
  assert.equal(JSON.stringify(JUNKY_PROJECT), snapshot, 'the input project is never mutated');
  // determinism: same input -> deep-equal output, twice
  assert.deepEqual(um.chaptersFromProject(JUNKY_PROJECT), um.chaptersFromProject(JUNKY_PROJECT));
});

// ---------- sponsor marker convention ----------
test('isSponsorMarker + sponsorHandleFromLabel implement the 🤝 convention', () => {
  assert.equal(um.isSponsorMarker({ label: '🤝 Sponsor · @nova' }), true);
  assert.equal(um.isSponsorMarker({ label: '🤝 Sponsor' }), true);
  assert.equal(um.isSponsorMarker({ label: 'sponsor lowercase only' }), false, 'the prefix is exact');
  assert.equal(um.isSponsorMarker({ label: 'intro' }), false);
  assert.equal(um.isSponsorMarker(null), false);
  assert.equal(um.sponsorHandleFromLabel('🤝 Sponsor · @nova'), 'nova');
  assert.equal(um.sponsorHandleFromLabel('🤝 Sponsor'), '');
  assert.equal(um.sponsorHandleFromLabel('🤝 Sponsor · no handle here'), '');
});

// ---------- descriptionSkeleton ----------
test('descriptionSkeleton is deterministic and pure (input never mutated)', () => {
  const snapshot = JSON.stringify(JUNKY_PROJECT);
  const a = um.descriptionSkeleton(JUNKY_PROJECT, { chapters: true });
  const b = um.descriptionSkeleton(JUNKY_PROJECT, { chapters: true });
  assert.equal(a, b, 'same opts -> identical string');
  assert.equal(JSON.stringify(JUNKY_PROJECT), snapshot, 'the project is never mutated');
  assert.ok(a.includes('# My Weekly Vlog'), 'the project name becomes the title');
  assert.ok(a.includes('## Chapters'), 'markdown chapters header');
  assert.ok(a.includes('0:00 intro') && a.includes('1:30 second bit'), 'chapter lines ride the timecodes');
  assert.ok(a.includes('@your-handle'), 'handle placeholder when no handle given');
  assert.ok(a.includes('your-link-here'), 'link placeholder');
  assert.ok(a.endsWith('\n'), 'a trailing newline keeps the skeleton paste-friendly');
});

test('descriptionSkeleton honours format md|txt, chapters:false, handle, tags and title override', () => {
  const txt = um.descriptionSkeleton(JUNKY_PROJECT, { format: 'txt' });
  assert.ok(!txt.includes('#'), 'txt drops the markdown hash markers');
  assert.ok(txt.includes('CHAPTERS'), 'txt section label is uppercase');
  const md = um.descriptionSkeleton(JUNKY_PROJECT, { format: 'md' });
  assert.ok(md.includes('## Chapters'));
  // unknown formats fall back to md (documented), never throw
  assert.equal(um.descriptionSkeleton(JUNKY_PROJECT, { format: 'html' }), md);

  const noChapters = um.descriptionSkeleton(JUNKY_PROJECT, { chapters: false });
  assert.ok(!noChapters.includes('Chapters'), 'chapters:false drops the block');

  const withHandle = um.descriptionSkeleton(JUNKY_PROJECT, { handle: ' novacut ' });
  assert.ok(withHandle.includes('- @novacut'), 'the handle replaces the placeholder, trimmed');

  const tags = um.descriptionSkeleton(JUNKY_PROJECT, { tags: 'tips, beauty ,, vlog ' });
  assert.ok(tags.includes('Tags: tips, beauty, vlog'), 'csv tags are normalised (trimmed, empties dropped)');
  const tags2 = um.descriptionSkeleton(JUNKY_PROJECT, { tags: ['a', ''] });
  assert.ok(tags2.includes('Tags: a'));
  assert.ok(!um.descriptionSkeleton(JUNKY_PROJECT, { tags: '' }).includes('Tags:'), 'empty tags -> no line');

  const titled = um.descriptionSkeleton(JUNKY_PROJECT, { title: 'Override title' });
  assert.ok(titled.startsWith('# Override title'));
  // junk opts never throw
  assert.equal(typeof um.descriptionSkeleton(JUNKY_PROJECT, null), 'string');
  assert.equal(typeof um.descriptionSkeleton(null, undefined), 'string');
  assert.ok(um.descriptionSkeleton(null).includes('Untitled video'), 'no project -> untitled');
});

test('descriptionSkeleton adds the sponsor slot only for the 🤝 marker convention or opts.sponsor', () => {
  const plain = um.descriptionSkeleton({ name: 'x', markers: [{ time: 0, label: 'intro' }] });
  assert.ok(!plain.includes('Sponsor'), 'no sponsor marker -> no slot');

  const sponsorProject = {
    name: 'x',
    markers: [
      { time: 0, label: 'intro' },
      { time: 30, label: '🤝 Sponsor · @nova' }
    ]
  };
  const withSponsor = um.descriptionSkeleton(sponsorProject);
  assert.ok(withSponsor.includes('## Sponsor'), 'the 🤝 marker opens the slot');
  assert.ok(withSponsor.includes('@nova'), 'the handle woven into the label rides the slot text');
  // and the marker still rides the chapter list (a sponsor segment is a chapter)
  assert.ok(withSponsor.includes('0:30 🤝 Sponsor · @nova'));

  // forced slot without any marker: opts.sponsor string / true
  const forced = um.descriptionSkeleton({ name: 'x', markers: [] }, { sponsor: 'acme' });
  assert.ok(forced.includes('## Sponsor') && forced.includes('@acme'));
  const forcedBare = um.descriptionSkeleton({ name: 'x', markers: [] }, { sponsor: true });
  assert.ok(forcedBare.includes('## Sponsor') && forcedBare.includes('(name them here)'));
  // 'none'/false/empty never force a slot
  assert.ok(!um.descriptionSkeleton({ name: 'x', markers: [] }, { sponsor: 'none' }).includes('## Sponsor'));
  assert.ok(!um.descriptionSkeleton({ name: 'x', markers: [] }, { sponsor: false }).includes('## Sponsor'));
  // the marker wins over the forced string for the handle (label handle first)
  const both = um.descriptionSkeleton(sponsorProject, { sponsor: 'other' });
  assert.ok(both.includes('@nova') && !both.includes('@other'));
});

test('descriptionSkeleton empty-chapters placeholder is format-aware', () => {
  const md = um.descriptionSkeleton({ name: 'x', markers: [] });
  assert.ok(md.includes('_No chapters yet'), 'md placeholder is italic');
  const txt = um.descriptionSkeleton({ name: 'x', markers: [] }, { format: 'txt' });
  assert.ok(txt.includes('(No chapters yet'), 'txt placeholder is parenthesised');
});

// ---------- module purity ----------
test('uploadmeta.js is pure: no imports, no DOM, no node:', () => {
  const src = fs.readFileSync(nodePath.join(ROOT, 'renderer', 'js', 'uploadmeta.js'), 'utf8');
  const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
  assert.ok(!/\bimport\b/.test(code), 'no imports at all (pure standalone module)');
  assert.ok(!/\bdocument\b/.test(code), 'no document references');
  assert.ok(!/\bwindow\b/.test(code), 'no window references');
  assert.ok(!/\brequire\s*\(/.test(code), 'no require()');
  assert.ok(!/node:/.test(code), 'no node: builtins');
});