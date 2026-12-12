// Packs the media kit into one zip beside it (~/Documents/coys-graphs-media.zip, replacing an older one),
// after the secret scan passes on every file (no zip when it does not). Prints the zip's size.
//
//   npx tsx scripts/graph-media/zip.ts [--out ~/Documents/coys-graphs-media] [--secrets-env <file>]
import { spawnSync } from 'node:child_process';
import { existsSync, rmSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const args = process.argv.slice(2);
const opt = (name: string, fallback: string) => (args.includes(name) ? (args[args.indexOf(name) + 1] ?? fallback) : fallback);
const OUT = opt('--out', join(homedir(), 'Documents/coys-graphs-media'));
const ZIP = `${OUT.replace(/\/+$/, '')}.zip`;
const LIMIT_MB = 400;

const scan = spawnSync(process.execPath, [join(dirname(fileURLToPath(import.meta.url)), '../../node_modules/.bin/tsx'), join(dirname(fileURLToPath(import.meta.url)), 'scan.ts'), '--out', OUT, ...(args.includes('--secrets-env') ? ['--secrets-env', opt('--secrets-env', '')] : [])], { stdio: 'inherit' });
if (scan.status !== 0) {
  console.error('zip: the scan found something: no zip made');
  process.exit(1);
}
if (existsSync(ZIP)) rmSync(ZIP);
// hidden files (work folders, .DS_Store) stay out
const z = spawnSync('zip', ['-r', '-q', '-X', ZIP, basename(OUT), '-x', '*/.*', '-x', '.*'], { cwd: dirname(OUT), stdio: 'inherit' });
if (z.status !== 0) {
  console.error('zip: zip failed');
  process.exit(1);
}
const mb = statSync(ZIP).size / 1048576;
console.log(`zip: ${ZIP} (${mb.toFixed(1)} MB)${mb > LIMIT_MB ? `: over ${LIMIT_MB} MB, re-encode the recordings smaller` : ''}`);
