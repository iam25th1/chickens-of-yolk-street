// Scans every file of the media kit for anything that must never be in it: a gr_ graph id, an email,
// a session or API token, a NEAR key, and (with --secrets-env) the exact value of every key in an env
// file. Prints counts and file names only, never what matched; exits 1 on any hit.
//
//   npx tsx scripts/graph-media/scan.ts [--out ~/Documents/coys-graphs-media] [--secrets-env <file>]
//
// scanDir() is the same check for other folders (the content packs scan each pack before it is kept).
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { extname, join, relative } from 'node:path';
import { pathToFileURL } from 'node:url';

export const PATTERNS: [string, RegExp][] = [
  ['graph id', /gr_[A-Za-z0-9_-]{6,}/],
  ['email', /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+\.[A-Za-z0-9.-]*[A-Za-z]{2,}/],
  ['jwt or session token', /eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\./],
  ['bearer token', /Bearer\s+[A-Za-z0-9._~+/-]{16,}/],
  ['api key', /\b(?:sk|pk|rk|serv)[-_][A-Za-z0-9]{20,}/],
  ['near key', /ed25519:[1-9A-HJ-NP-Za-km-z]{40,}/],
];
const TEXT = new Set(['.json', '.csv', '.md', '.svg', '.txt', '.mmd', '.html']);

/** The values of an env file's KEY=value lines (8 characters or more), for an exact-value check. */
export const envValues = (body: string): string[] =>
  body
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => /^[A-Z_]+=/.test(l))
    .map((l) => l.slice(l.indexOf('=') + 1).replace(/^['"]|['"]$/g, '').trim())
    .filter((v) => v.length >= 8);

function* files(dir: string): Generator<string> {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) yield* files(p);
    else yield p;
  }
}

export interface ScanResult {
  scanned: number;
  bytes: number;
  /** what was found, by kind, with the files (relative to the folder); never the matched text */
  hits: Map<string, Set<string>>;
}

export function scanDir(dir: string, secretValues: string[] = []): ScanResult {
  let scanned = 0;
  let bytes = 0;
  const hits = new Map<string, Set<string>>();
  for (const f of files(dir)) {
    const buf = readFileSync(f);
    scanned++;
    bytes += buf.length;
    const isText = TEXT.has(extname(f).toLowerCase());
    const body = buf.toString(isText ? 'utf8' : 'latin1');
    const rel = relative(dir, f);
    const hit = (what: string) => {
      if (!hits.has(what)) hits.set(what, new Set());
      hits.get(what)?.add(rel);
    };
    // pictures and video are checked for exact secrets and graph ids only (their bytes match text patterns by chance)
    for (const [what, re] of PATTERNS) if ((isText || what === 'graph id') && re.test(body)) hit(what);
    for (const v of secretValues) if (body.includes(v)) hit('a value from the secrets env file');
  }
  return { scanned, bytes, hits };
}

function main(): void {
  const args = process.argv.slice(2);
  const opt = (name: string, fallback: string) => (args.includes(name) ? (args[args.indexOf(name) + 1] ?? fallback) : fallback);
  const OUT = opt('--out', join(homedir(), 'Documents/coys-graphs-media'));
  const SECRETS = opt('--secrets-env', '');
  const secretValues = SECRETS ? envValues(readFileSync(SECRETS, 'utf8')) : [];
  const { scanned, bytes, hits } = scanDir(OUT, secretValues);
  console.log(`scan: ${scanned} files, ${(bytes / 1e6).toFixed(1)} MB, ${secretValues.length} exact secret values checked`);
  if (!hits.size) {
    console.log('scan: nothing found (no key, graph id, email or token)');
  } else {
    for (const [what, where] of hits) console.log(`scan: ${what} in ${where.size} file(s): ${[...where].slice(0, 8).join(', ')}`);
    process.exit(1);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
