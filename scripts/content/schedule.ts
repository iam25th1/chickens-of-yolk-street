// The content packs' schedule: a launchd user agent (com.25th.coys-content) that makes a pack every 6
// hours after the first, 8 packs in all, the last one with the /brain timelapse, then removes itself.
// It starts nothing but its own pack run and touches no other process.
//
//   npx tsx scripts/content/schedule.ts install [--first <ISO time of pack 1>] [--every-hours 6] [--packs 8]
//   npx tsx scripts/content/schedule.ts status
//   npx tsx scripts/content/schedule.ts stop
//   npx tsx scripts/content/schedule.ts check     (the tools and reads a pack needs, nothing made)
//   npx tsx scripts/content/schedule.ts run       (what launchd calls)
//
// To stop it early, in one line (this is all stop does too):
//   launchctl bootout gui/$(id -u)/com.25th.coys-content; rm -f ~/Library/LaunchAgents/com.25th.coys-content.plist
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, userInfo } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { REPO } from '../demo-video/local';

export const LABEL = 'com.25th.coys-content';
const PLIST = join(homedir(), 'Library/LaunchAgents', `${LABEL}.plist`);
const STATE = join(homedir(), '.coys/content-schedule.json');
const LOG = join(homedir(), '.coys/logs/content.log');
const HOUR = 3_600_000;
export const STOP_COMMAND = `launchctl bootout gui/$(id -u)/${LABEL}; rm -f ~/Library/LaunchAgents/${LABEL}.plist`;

export interface State {
  label: string;
  firstAt: number;
  everyHours: number;
  packs: number;
  /** the scheduled packs (2 to packs), in ms */
  planned: number[];
  /** what each scheduled run did */
  runs: { slot: number; startedAt: number; endedAt: number; ok: boolean; timelapse: boolean }[];
}

/** The scheduled times after the first pack, on the minute. */
export function plan(firstAt: number, everyHours: number, packs: number): number[] {
  const first = Math.floor(firstAt / 60_000) * 60_000;
  return Array.from({ length: packs - 1 }, (_, i) => first + (i + 1) * everyHours * HOUR);
}

/** launchd's calendar entries (local time, every day) that cover the plan: one per distinct hour and minute. */
export function calendar(planned: number[]): { Hour: number; Minute: number }[] {
  const seen = new Map<string, { Hour: number; Minute: number }>();
  for (const t of planned) {
    const d = new Date(t);
    seen.set(`${d.getHours()}:${d.getMinutes()}`, { Hour: d.getHours(), Minute: d.getMinutes() });
  }
  return [...seen.values()].sort((a, b) => a.Hour - b.Hour || a.Minute - b.Minute);
}

/** The scheduled slots a run at `now` covers: those due (within 5 minutes) and not yet run. */
export function dueSlots(s: State, now: number): number[] {
  const done = new Set(s.runs.map((r) => r.slot));
  return s.planned.map((t, i) => ({ t, i })).filter(({ t, i }) => t <= now + 5 * 60_000 && !done.has(i)).map(({ i }) => i);
}

const xml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
function plistXml(node: string, entries: { Hour: number; Minute: number }[]): string {
  const path = [dirname(node), '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin', '/usr/sbin', '/sbin'].join(':');
  const tsx = join(REPO, 'node_modules/.bin/tsx');
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${LABEL}</string>
  <key>ProgramArguments</key><array><string>${xml(node)}</string><string>${xml(tsx)}</string><string>${xml(join(REPO, 'scripts/content/schedule.ts'))}</string><string>run</string></array>
  <key>WorkingDirectory</key><string>${xml(REPO)}</string>
  <key>EnvironmentVariables</key><dict><key>PATH</key><string>${xml(path)}</string><key>HOME</key><string>${xml(homedir())}</string><key>USER</key><string>${xml(userInfo().username)}</string><key>LANG</key><string>en_US.UTF-8</string></dict>
  <key>StartCalendarInterval</key><array>${entries.map((e) => `<dict><key>Hour</key><integer>${e.Hour}</integer><key>Minute</key><integer>${e.Minute}</integer></dict>`).join('')}</array>
  <key>RunAtLoad</key><false/>
  <key>StandardOutPath</key><string>${xml(LOG)}</string>
  <key>StandardErrorPath</key><string>${xml(LOG)}</string>
</dict>
</plist>
`;
}

const uid = () => String(process.getuid?.() ?? 501);
const loaded = () => spawnSync('launchctl', ['print', `gui/${uid()}/${LABEL}`], { stdio: 'ignore' }).status === 0;
const readState = (): State | null => (existsSync(STATE) ? (JSON.parse(readFileSync(STATE, 'utf8')) as State) : null);
const writeState = (s: State) => writeFileSync(STATE, `${JSON.stringify(s, null, 1)}\n`);
const utc = (t: number) => `${new Date(t).toISOString().slice(0, 16).replace('T', ' ')} UTC`;

function install(): void {
  const args = process.argv.slice(3);
  const opt = (name: string, fallback: string) => (args.includes(name) ? (args[args.indexOf(name) + 1] ?? fallback) : fallback);
  const firstAt = Date.parse(opt('--first', new Date().toISOString()));
  const everyHours = Number(opt('--every-hours', '6'));
  const packs = Number(opt('--packs', '8'));
  if (!Number.isFinite(firstAt) || !(everyHours > 0) || !(packs >= 2)) throw new Error('install: bad --first, --every-hours or --packs');
  const planned = plan(firstAt, everyHours, packs);
  const state: State = { label: LABEL, firstAt, everyHours, packs, planned, runs: [] };
  mkdirSync(dirname(LOG), { recursive: true });
  writeState(state);
  writeFileSync(PLIST, plistXml(realpathSync(process.execPath), calendar(planned)));
  // only this job's own label is ever booted out
  if (loaded()) spawnSync('launchctl', ['bootout', `gui/${uid()}/${LABEL}`], { stdio: 'ignore' });
  const r = spawnSync('launchctl', ['bootstrap', `gui/${uid()}`, PLIST], { stdio: 'inherit' });
  if (r.status !== 0) throw new Error('install: launchctl bootstrap failed');
  status();
}

function status(): void {
  const s = readState();
  if (!s) return console.log(`${LABEL}: not installed`);
  console.log(`${LABEL}: ${loaded() ? 'loaded' : 'not loaded'}; pack 1 at ${utc(s.firstAt)}, then every ${s.everyHours} h, ${s.packs} packs in all`);
  s.planned.forEach((t, i) => {
    const r = s.runs.find((x) => x.slot === i);
    console.log(`  pack ${i + 2}: ${utc(t)}${i === s.planned.length - 1 ? ' (with the /brain timelapse)' : ''}${r ? `: ${r.ok ? 'made' : 'failed'} at ${utc(r.endedAt)}` : ''}`);
  });
  console.log(`  stop it early: ${STOP_COMMAND}`);
}

function stop(): void {
  rmSync(PLIST, { force: true });
  console.log(`${LABEL}: stopped, plist removed`);
  // last: booting the job out ends this process too when launchd runs it
  spawnSync('launchctl', ['bootout', `gui/${uid()}/${LABEL}`], { stdio: 'ignore' });
}

function runScheduled(): void {
  const s = readState();
  const now = Date.now();
  console.log(`\n[${utc(now)}] ${LABEL}: run`);
  if (!s) return stop();
  const due = dueSlots(s, now);
  const last = s.planned.length - 1;
  if (!due.length) {
    const allDone = s.runs.some((r) => r.slot === last) || now > (s.planned[last] ?? 0) + 3 * HOUR;
    console.log(allDone ? 'every pack is made: stopping' : 'no pack due at this time');
    if (allDone) stop();
    return;
  }
  const timelapse = due.includes(last);
  const startedAt = Date.now();
  const r = spawnSync(process.execPath, [join(REPO, 'node_modules/.bin/tsx'), join(REPO, 'scripts/content/pack.ts'), ...(timelapse ? ['--timelapse'] : [])], { cwd: REPO, stdio: 'inherit', env: process.env });
  for (const slot of due) s.runs.push({ slot, startedAt, endedAt: Date.now(), ok: r.status === 0, timelapse });
  writeState(s);
  console.log(`pack ${due.map((d) => d + 2).join(', ')}: ${r.status === 0 ? 'made' : 'failed'}`);
  if (timelapse || s.runs.some((x) => x.slot === last)) stop();
}

/** What a scheduled run needs, checked without making anything: tools on PATH, Pier's env, a read of the live database, Chromium. */
async function check(): Promise<void> {
  for (const tool of ['ffmpeg', 'pg_restore', 'createdb', 'dropdb']) console.log(`check: ${tool} ${spawnSync('which', [tool], { stdio: 'ignore' }).status === 0 ? 'found' : 'MISSING'}`);
  const { pierEnv } = await import('../lib/pier-env');
  console.log(`check: Pier env has ${Object.keys(await pierEnv()).length} keys`);
  const { readLive } = await import('./query');
  const live = await readLive(Date.now() - HOUR);
  console.log(`check: live database read: ${live.runs.length} traces in the last hour`);
  const { chromium } = await import('playwright-core');
  const b = await chromium.launch({ headless: true, executablePath: process.env.CHROME_PATH || undefined });
  await b.close();
  console.log('check: Chromium starts');
}

async function main(): Promise<void> {
  const cmd = process.argv[2] ?? 'status';
  if (cmd === 'install') install();
  else if (cmd === 'status') status();
  else if (cmd === 'stop') stop();
  else if (cmd === 'run') runScheduled();
  else if (cmd === 'check') await check();
  else throw new Error(`unknown command ${cmd}: install, status, stop, check or run`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
