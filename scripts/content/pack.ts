// One content pack: ready-to-post pictures, clips and drafted captions from the live game's Graph
// Sharding data for the period since the last pack (the first pack: the UTC day so far), plus the
// day-so-far totals, in ~/Documents/coys-content/<YYYY-MM-DD-HHMM-UTC>/:
//
//   agent-of-the-day, decision-flow, jev-vs-market, spend-vs-cap, code-vs-model, strategy-notes
//                         PNG at 1920x1080 and 1080x1350 (strategy-notes only when a note was written)
//   haggle-of-the-day.mp4 the best real haggle, split screen (recreated on a local copy), when there was one
//   brain-timelapse.mp4   an hour of the public /brain page (with --timelapse: the first and last packs)
//   captions.md           one drafted X post per visual with alt text, and a long post; nothing is posted
//   pack.json             the numbers behind every visual
//
// The live database is read READ ONLY (query.ts), its address from Pier's env, never printed. The pack
// is made in a work folder outside ~/Documents and moved into place only after the secret and email
// scan passes on every file (exact values from Pier's yolkstreet env and ~/coys.env, read only, plus
// graph ids, emails, tokens and keys); a pack that fails is deleted, not saved.
//
//   npx tsx scripts/content/pack.ts [--out ~/Documents/coys-content] [--timelapse] [--timelapse-minutes 60] [--no-clip]
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright-core';
import type { BrainRun } from '@coys/shared';
import { pierEnv } from '../lib/pier-env';
import { envValues, scanDir } from '../graph-media/scan';
import { captionsFor, captionsMarkdown, type CaptionInput } from './captions';
import { SIZES, agentOfTheDayHtml, codeVsModelHtml, decisionFlowHtml, hhmm, jevVsMarketHtml, rasterise, spendVsCapHtml, strategyNotesHtml, type Size } from './draw';
import { haggleClip, type ClipResult } from './haggle';
import {
  REGIMES,
  codeVsModel,
  decisionFlow,
  heldInPeriod,
  hourlySpend,
  inPeriod,
  lineOf,
  manualOf,
  moveOf,
  onUtcDay,
  periodFor,
  pickAgentOfTheDay,
  pickHaggle,
  pickNotes,
  priceLine,
  regimeCalls,
  startOfUtcDay,
  totals,
  utcDayOf,
  type Regime,
  type Snapshot,
} from './period';
import { readLive } from './query';
import { brainTimelapse, type TimelapseResult } from './timelapse';

const args = process.argv.slice(2);
const opt = (name: string, fallback: string) => (args.includes(name) ? (args[args.indexOf(name) + 1] ?? fallback) : fallback);
export const CONTENT_DIR = opt('--out', join(homedir(), 'Documents/coys-content'));
const WORK_ROOT = join(homedir(), '.coys/content-work');
const CAP_USD = Number(process.env.LLM_DAILY_CAP_USD ?? '1.5');

export const packStamp = (ms: number): string => new Date(ms).toISOString().slice(0, 16).replace('T', '-').replace(':', '') + '-UTC';

/** The newest saved pack's snapshot (where its period ended, the day's counters then), or null. */
export function lastSnapshot(dir: string): Snapshot | null {
  if (!existsSync(dir)) return null;
  const packs = readdirSync(dir)
    .filter((d) => /^\d{4}-\d{2}-\d{2}-\d{4}-UTC$/.test(d) && existsSync(join(dir, d, 'pack.json')))
    .sort();
  const last = packs.at(-1);
  if (!last) return null;
  const j = JSON.parse(readFileSync(join(dir, last, 'pack.json'), 'utf8')) as { snapshot?: Snapshot };
  return j.snapshot ?? null;
}

const files = (dir: string): { name: string; bytes: number }[] =>
  readdirSync(dir)
    .filter((f) => !f.startsWith('.') && statSync(join(dir, f)).isFile())
    .sort()
    .map((f) => ({ name: f, bytes: statSync(join(dir, f)).size }));

const runBrief = (r: BrainRun) => ({
  at: new Date(r.at).toISOString(),
  day: r.day,
  agent: r.agent,
  agentKind: r.agentKind,
  graph: r.graph,
  path: r.path,
  manual: manualOf(r),
  summary: r.summary,
  usd: r.usd,
  ms: r.ms,
  steps: r.steps.map((s) => ({ node: s.node, type: s.type, model: s.model, out: s.out, usd: s.usd, estimated: s.estimated ?? false })),
});

async function secretValues(): Promise<string[]> {
  const values = new Set<string>();
  for (const v of Object.values(await pierEnv())) if (typeof v === 'string' && v.length >= 8) values.add(v);
  const coysEnv = join(homedir(), 'coys.env');
  if (existsSync(coysEnv)) for (const v of envValues(readFileSync(coysEnv, 'utf8'))) values.add(v);
  return [...values];
}

export async function makePack(o: { timelapse: boolean; timelapseMinutes: number; clip: boolean }): Promise<{ dir: string; pack: Record<string, unknown> } | null> {
  const last = lastSnapshot(CONTENT_DIR);
  const guess = Date.now();
  const since = Math.min(last?.to ?? startOfUtcDay(guess), startOfUtcDay(guess));
  const live = await readLive(since);
  const period = periodFor(last, live.now);
  const stamp = packStamp(live.now);
  const work = join(WORK_ROOT, stamp);
  rmSync(work, { recursive: true, force: true });
  mkdirSync(join(work, '.scratch'), { recursive: true });
  const hours = Math.round(((period.to - period.from) / 3_600_000) * 10) / 10;
  const periodWords = period.first ? 'today so far' : `in the last ${Math.round(hours)} hours`;
  const periodLabel = period.first ? `${utcDayOf(period.to)} 00:00 to ${hhmm(period.to)} UTC` : `${new Date(period.from).toISOString().slice(0, 16).replace('T', ' ')} to ${hhmm(period.to)} UTC`;
  const chrome = { stamp: `pack ${stamp} | ${periodLabel}` };
  console.log(`pack ${stamp}: period ${periodLabel} (${hours} h${period.first ? ', the first pack: the UTC day so far' : ''})`);

  // the timelapse watches the public page for an hour while everything else is made
  const timelapse: Promise<TimelapseResult | null> = o.timelapse ? brainTimelapse(join(work, 'brain-timelapse.mp4'), join(work, '.scratch'), { minutes: o.timelapseMinutes }) : Promise.resolve(null);

  const runs = inPeriod(live.runs, period);
  const todayDay = utcDayOf(live.now);
  const today = onUtcDay(live.runs, todayDay);
  const usageToday = live.usage.find((u) => u.utcDay === todayDay) ?? null;
  const held = heldInPeriod(live.usage, last, live.now);
  const flow = decisionFlow(runs, held);
  const calls = regimeCalls(runs);
  const points = priceLine(live.market, period);
  const spend = hourlySpend(live.runs, usageToday, live.now, CAP_USD);
  const code = codeVsModel(live.runs, usageToday, live.now);
  const notes = pickNotes(runs);
  const star = pickAgentOfTheDay(runs);
  const haggle = pickHaggle(runs);
  const counts = Object.fromEntries(REGIMES.map((r) => [r, calls.filter((c) => c.regime === r).length])) as Record<Regime, number>;
  const skipped: string[] = [];

  const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROME_PATH || undefined });
  try {
    const draw = async (name: string, html: (s: Size) => string) => {
      for (const s of Object.keys(SIZES) as Size[]) await rasterise(browser, html(s), s, join(work, `${name}-${SIZES[s].suffix}.png`));
    };
    if (star) await draw('agent-of-the-day', (s) => agentOfTheDayHtml(star, lineOf(star), s, chrome));
    else skipped.push('agent-of-the-day: no graph run with a line in this period');
    await draw('decision-flow', (s) => decisionFlowHtml(flow, s, chrome, periodWords));
    await draw('jev-vs-market', (s) => jevVsMarketHtml(points, calls, period, s, chrome));
    await draw('spend-vs-cap', (s) => spendVsCapHtml(spend, s, chrome));
    await draw('code-vs-model', (s) => codeVsModelHtml(code, s, chrome));
    if (notes.length) await draw('strategy-notes', (s) => strategyNotesHtml(notes, s, chrome));
    else skipped.push('strategy-notes: no weekly-strategy note was written by a model in this period');
  } finally {
    await browser.close();
  }

  let clip: ClipResult | null = null;
  if (!haggle) skipped.push('haggle-of-the-day.mp4: no real haggle-round run in this period (replays never count)');
  else if (!o.clip) skipped.push('haggle-of-the-day.mp4: left out with --no-clip');
  else {
    clip = await haggleClip(haggle, join(work, 'haggle-of-the-day.mp4'), join(work, '.scratch')).catch((e: unknown) => ({ file: null, seconds: 0, flash: null, note: `the clip failed: ${e instanceof Error ? e.message.slice(0, 160) : 'error'}`, timeline: [] }));
    if (!clip.file) skipped.push(`haggle-of-the-day.mp4: ${clip.note}`);
  }
  const lapse = await timelapse.catch((e: unknown) => ({ file: null, frames: 0, watchedMinutes: 0, seconds: 0, flash: null, note: `the timelapse failed: ${e instanceof Error ? e.message.slice(0, 160) : 'error'}` }) as TimelapseResult);
  if (o.timelapse && !lapse?.file) skipped.push(`brain-timelapse.mp4: ${lapse?.note ?? 'not made'}`);

  const peak = [...spend.hours].sort((a, b) => b.usd - a.usd)[0];
  const input: CaptionInput = {
    period: periodWords,
    agentOfTheDay: star ? { agent: star.agent, move: moveOf(star) ?? star.summary.split(' ')[0] ?? '', time: hhmm(star.at), line: lineOf(star), steps: star.steps.length, codeSteps: star.steps.filter((s) => s.type === 'script').length, usd: star.usd } : null,
    flow,
    market: points.length ? { calls: calls.length, counts, from: points[0]?.price ?? 0, to: points.at(-1)?.price ?? 0, low: Math.min(...points.map((p) => p.price)), high: Math.max(...points.map((p) => p.price)), days: points.length } : null,
    haggle: haggle && clip?.file ? { agent: haggle.run.agent, response: haggle.response, price: haggle.price, ask: haggle.ask, line: haggle.line, time: hhmm(haggle.run.at) } : null,
    spend: { countedUsd: spend.countedUsd, capUsd: spend.capUsd, calls: spend.calls, peakHour: peak && peak.usd > 0 ? peak.hour : null, peakUsd: peak?.usd ?? 0 },
    code: { script: code.steps.script, decision: code.steps.decision, agent: code.steps.agent, codeShare: code.codeShare, held: code.held },
    notes: notes.map((x) => ({ agent: x.agent, note: x.note })),
    timelapse: Boolean(lapse?.file),
  };
  const captions = captionsFor(input);
  writeFileSync(join(work, 'captions.md'), captionsMarkdown(stamp, captions, skipped));

  const pack = {
    pack: stamp,
    generatedAt: new Date(live.now).toISOString(),
    source: 'graph_runs, market_days and inference_usage of the live game, read only',
    period: { from: new Date(period.from).toISOString(), to: new Date(period.to).toISOString(), hours, first: period.first, words: periodWords },
    snapshot: { to: period.to, usage: usageToday ?? { utcDay: todayDay, calls: 0, failures: 0, skipped: 0, spendUsd: 0 } } satisfies Snapshot,
    totals: { period: totals(runs), today: totals(today), heldInPeriod: held, heldToday: usageToday?.skipped ?? 0 },
    visuals: {
      'agent-of-the-day': star ? { run: runBrief(star), move: moveOf(star), line: lineOf(star) } : null,
      'decision-flow': flow,
      'jev-vs-market': { points: points.map((p) => ({ ...p, at: new Date(p.at).toISOString() })), calls: calls.map((c) => ({ ...c, at: new Date(c.at).toISOString() })), counts },
      'haggle-of-the-day': haggle ? { run: runBrief(haggle.run), response: haggle.response, price: haggle.price, ask: haggle.ask, opening: haggle.opening, item: haggle.item, line: haggle.line, clip: clip && { ...clip, file: clip.file && basename(clip.file) } } : null,
      'spend-vs-cap': spend,
      'code-vs-model': code,
      'strategy-notes': notes.map((x) => ({ ...x, at: new Date(x.at).toISOString() })),
      'brain-timelapse': lapse && { ...lapse, file: lapse.file && basename(lapse.file) },
    },
    captions: captions.captions.map((c) => ({ file: c.file, characters: [...c.post].length })),
    skipped,
    files: files(work),
  };
  writeFileSync(join(work, 'pack.json'), `${JSON.stringify(pack, null, 1)}\n`);
  rmSync(join(work, '.scratch'), { recursive: true, force: true });

  // the scan, before the pack is kept: a hit deletes the whole pack
  const scan = scanDir(work, await secretValues());
  if (scan.hits.size) {
    for (const [what, where] of scan.hits) console.error(`scan: ${what} in ${where.size} file(s): ${[...where].join(', ')}`);
    rmSync(work, { recursive: true, force: true });
    console.error(`pack ${stamp}: the scan found something, so the pack was not saved`);
    return null;
  }
  console.log(`scan: ${scan.scanned} files, ${(scan.bytes / 1e6).toFixed(1)} MB: nothing found (no key, graph id, email or token)`);
  mkdirSync(CONTENT_DIR, { recursive: true });
  const dir = join(CONTENT_DIR, stamp);
  if (existsSync(dir)) throw new Error(`${dir} already exists`);
  renameSync(work, dir);
  rmSync(WORK_ROOT, { recursive: true, force: true });
  return { dir, pack };
}

async function main(): Promise<void> {
  const made = await makePack({ timelapse: args.includes('--timelapse'), timelapseMinutes: Number(opt('--timelapse-minutes', '60')), clip: !args.includes('--no-clip') });
  if (!made) process.exit(1);
  console.log(`pack saved: ${made.dir}`);
  for (const f of files(made.dir)) console.log(`  ${f.name.padEnd(34)} ${(f.bytes / 1024).toFixed(0).padStart(7)} KB`);
  for (const s of made.pack.skipped as string[]) console.log(`  not in this pack: ${s}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
