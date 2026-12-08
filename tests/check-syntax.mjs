// tests/check-syntax.mjs - parse every ESM source file without executing it (DOM modules included).
import fs from 'node:fs';
import nodePath from 'node:path';
import { spawnSync } from 'node:child_process';

const ROOT = nodePath.resolve('.');
const TMP = nodePath.join(ROOT, 'tests', '.tmp', 'syntax');
fs.mkdirSync(TMP, { recursive: true });
const files = [
  'renderer/js/util.js', 'renderer/js/store.js', 'renderer/js/subtitles.js', 'renderer/js/exporter.js',
  'renderer/js/preview.js', 'renderer/js/timeline.js', 'renderer/js/props.js', 'renderer/js/app.js',
  'renderer/js/validate.js', 'renderer/js/presets.js', 'renderer/js/beat.js', 'renderer/js/montage.js',
  'renderer/js/cards.js', 'cli/cli.mjs',
];
let bad = 0;
for (const rel of files) {
  const src = nodePath.join(ROOT, rel);
  if (!fs.existsSync(src)) { console.log(`SKIP ${rel} (missing)`); continue; }
  const dst = nodePath.join(TMP, rel.replace(/[\\/]/g, '_') + '.mjs');
  fs.copyFileSync(src, dst);
  const r = spawnSync(process.execPath, ['--check', dst], { encoding: 'utf8' });
  if (r.status === 0) console.log(`OK   ${rel}`);
  else { bad++; console.log(`FAIL ${rel}\n${(r.stderr || '').split('\n').slice(0, 4).join('\n')}`); }
}
for (const rel of ['main.js', 'preload.js']) {
  const r = spawnSync(process.execPath, ['--check', nodePath.join(ROOT, rel)], { encoding: 'utf8' });
  if (r.status === 0) console.log(`OK   ${rel}`);
  else { bad++; console.log(`FAIL ${rel}\n${(r.stderr || '').split('\n').slice(0, 4).join('\n')}`); }
}
console.log(bad ? `\n${bad} file(s) failed to parse` : '\nall files parse');
process.exit(bad ? 1 : 0);
