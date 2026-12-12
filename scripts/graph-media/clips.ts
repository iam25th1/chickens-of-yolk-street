// The media kit's clips/ folder: 30 fps screencasts of the agents acting in the game, recorded on a
// LOCAL COPY of the database (its name must contain "demo"; settlements are a no-op, the demo session
// signs in, never production), with the recorder and helpers of scripts/demo-video/capture.ts:
//
//   market-reasons  the Market's prices and the AI traders' public reasons
//   day-close       the Market across a day close, the agents' new moves and lines coming in
//   rival-entry     the Farms list across day closes until a new AI farm enters Yolk Street
//   haggle          a counter on an agent's card, met at its price: the SOLD stamp
//   brain           HOW AGENTS THINK (/brain) replaying the decisions recorded during the clips
//
// Each clip is clips/<scene>.mp4 (30 fps, from the frames as Chrome painted them, then checked with
// scripts/demo-video/flashcheck.py) with clips/<scene>.json beside it: the action timestamps (seconds
// from the clip's first frame), the wall clock of its first frame, the flash check's result, and the
// graph_runs traces the local copy recorded while it ran (scrubbed), so footage, diagrams and data
// can be synced in an edit.
//
//   npx tsx scripts/graph-media/clips.ts [--out ~/Documents/coys-graphs-media] [--prepare [--backup <dump>]]
//        [--models] [--only market-reasons,day-close,...] [--short-seconds 40] [--entry-days 12] [--keep-frames]
//        [--bust-rival]
//
// --bust-rival  for the rival-entry clip on the local copy only: right after a close, the poorest open AI
//               rival's coins go under the bust line, so the game busts it at the next close and a new AI farm can
//               enter by the game's own rule (the clip's sidecar notes it).
//
// --prepare   restores the newest ~/.coys/backups dump (or --backup) into the local copy, then runs
//             scripts/demo-video/seed.ts and warm.ts on it (DEMO_DATABASE_URL, default
//             postgres://$USER@127.0.0.1:5432/coys_graphs_demo).
// --models    passes SERV_API_KEY and the GRAPH_* ids from this process's environment to the local
//             server (never printed), under its own small cap (LLM_DAILY_CAP_USD, default 0.25), so the
//             agents decide through the graphs or the plain SERV call and the traces are real. Without
//             it the agents use their rules and the sidecars hold no model traces.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { chromium, type Browser } from 'playwright-core';
import { ECONOMY } from '@coys/shared';
import { openDb, type Db } from '../../apps/server/src/db/db';
import { scrub } from '../../apps/server/src/agents/graph-brain';
import { toBrainRun } from '../../apps/server/src/game/graph-runs';
import { CURSOR, H, W, Recorder, counter, endTour, makeCtx, openCard, openFarm, type Ctx } from '../demo-video/capture';
import { REPO, demoDatabase, startLocal, type LocalServer } from '../demo-video/local';
import { LATE_FARM } from '../demo-video/names';

const args = process.argv.slice(2);
const opt = (name: string, fallback: string) => (args.includes(name) ? (args[args.indexOf(name) + 1] ?? fallback) : fallback);
const OUT = opt('--out', join(homedir(), 'Documents/coys-graphs-media'));
const CLIPS = join(OUT, 'clips');
const FRAMES = join(OUT, 'clips', '.frames');
const ONLY = opt('--only', '').split(',').filter(Boolean);
const SHORT_SECONDS = Number(opt('--short-seconds', '40'));
const BUST_RIVAL = args.includes('--bust-rival');
/** The local copy, for the rival-entry clip's set-up. */
let localDb: Db | null = null;
const ENTRY_DAYS = Number(opt('--entry-days', '12'));
process.env.DEMO_DATABASE_URL ??= `postgres://${process.env.USER ?? 'postgres'}@127.0.0.1:5432/coys_graphs_demo`;
const DB_URL = demoDatabase(process.env.DEMO_DATABASE_URL);
const DB_NAME = /\/([^/?]+)(\?|$)/.exec(DB_URL)?.[1] ?? '';
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

function run(cmd: string, argv: string[], env: Record<string, string> = {}): void {
  const r = spawnSync(cmd, argv, { cwd: REPO, stdio: 'inherit', env: { ...process.env, ...env } });
  if (r.status !== 0) throw new Error(`${cmd} ${argv[0] ?? ''} failed (${r.status})`);
}

/** A fresh local copy: the newest backup restored, the demo farms seeded, the day's cards warmed up. */
function prepare(): void {
  const dir = join(homedir(), '.coys/backups');
  const dump = opt('--backup', existsSync(dir) ? join(dir, readdirSync(dir).filter((f) => f.endsWith('.dump')).sort().at(-1) ?? '') : '');
  if (!dump || !existsSync(dump)) throw new Error('no backup to restore: pass --backup <dump>');
  console.log(`prepare: restoring ${dump.split('/').at(-1)} into ${DB_NAME}`);
  spawnSync('dropdb', ['--if-exists', DB_NAME], { stdio: 'inherit' });
  run('createdb', [DB_NAME]);
  // role and privilege lines of the live database do not apply here
  spawnSync('pg_restore', ['--no-owner', '--no-privileges', '-d', DB_NAME, dump], { stdio: ['ignore', 'ignore', 'ignore'] });
  run(process.execPath, ['node_modules/.bin/tsx', 'scripts/demo-video/seed.ts'], { DATABASE_URL: DB_URL });
  run(process.execPath, ['node_modules/.bin/tsx', 'scripts/demo-video/warm.ts'], { DEMO_DATABASE_URL: DB_URL });
}

function modelEnv(): Record<string, string> {
  if (!args.includes('--models')) return {};
  const env: Record<string, string> = { LLM_DAILY_CAP_USD: process.env.LLM_DAILY_CAP_USD ?? '0.25' };
  for (const k of ['SERV_API_KEY', 'GRAPH_AGENT_DAY_ID', 'GRAPH_HAGGLE_ID', 'GRAPH_WEEKLY_ID', 'GRAPH_RIVAL_ENTRY_ID', 'LLM_TARGET_CALLS_PER_DAY']) {
    const v = process.env[k];
    if (v) env[k] = v;
  }
  console.log(`models: ${env.SERV_API_KEY ? 'SERV key set' : 'no SERV key'}, ${Object.keys(env).filter((k) => k.startsWith('GRAPH_')).length} graph ids set, cap ${env.LLM_DAILY_CAP_USD} USD`);
  return env;
}

interface Clock {
  dayStartedAt: number;
  dayLengthMs: number;
  serverNow: number;
}
const clockOf = async (server: LocalServer): Promise<Clock & { day: number }> => {
  const m = (await (await fetch(`${server.url}/api/market`)).json()) as { clock: Clock; day?: number };
  const h = (await (await fetch(`${server.url}/healthz`)).json()) as { day: number };
  return { ...m.clock, day: h.day };
};
const msLeft = (c: Clock) => c.dayStartedAt + c.dayLengthMs - c.serverNow;

/** Opens the Market on a tab. */
async function market(c: Ctx, tab: string): Promise<void> {
  if (!(await c.page.locator('[data-ui="market-page"]').count())) {
    await c.click('[data-ui="market-button"]', 'click', 'MARKET');
    await c.page.locator('[data-ui="market-page"]').waitFor();
    await c.hold(900);
  }
  await c.click(`[data-tour="market-${tab}"]`, 'tab', tab.toUpperCase());
  await c.hold(900);
}

type Scene = (c: Ctx, server: LocalServer, lines: string[]) => Promise<void>;

const SCENES: Record<string, { days: 'short' | 'long'; run: Scene }> = {
  'market-reasons': {
    days: 'short',
    async run(c, server) {
      await openFarm(c, server, LATE_FARM);
      await endTour(c);
      await c.hold(1200);
      c.rec.begin('market-reasons');
      await c.hold(800);
      await market(c, 'prices');
      await c.moveToSel('[data-ui="market-supply"]');
      await c.hold(2000);
      await c.moveToSel('[data-ui="market-chart"]');
      await c.hold(2000);
      for (let i = 0; i < 3; i++) {
        const reason = c.page.locator('[data-ui="cast-reason"] >> visible=true').nth(i);
        if (!(await reason.count())) break;
        const box = await reason.boundingBox();
        if (!box) break;
        await c.moveTo(box.x + Math.min(box.width / 2, 120), box.y + box.height / 2);
        c.rec.act('reason', (await reason.innerText()).slice(0, 80));
        await c.hold(2200);
      }
      c.rec.end();
    },
  },
  'day-close': {
    days: 'short',
    async run(c, server) {
      await openFarm(c, server, LATE_FARM);
      await endTour(c);
      await market(c, 'prices');
      // start a few seconds before the day closes
      for (let i = 0; i < 120; i++) {
        const left = msLeft(await clockOf(server));
        if (left < 7000 && left > 3000) break;
        await pause(500);
      }
      const day0 = (await clockOf(server)).day;
      c.rec.begin('day-close');
      for (let i = 0; i < 40; i++) {
        if ((await clockOf(server)).day !== day0) {
          c.rec.act('day-close', `day ${day0} closed`);
          break;
        }
        await pause(250);
      }
      await c.hold(2500);
      for (let i = 0; i < 2; i++) {
        const reason = c.page.locator('[data-ui="cast-reason"] >> visible=true').nth(i);
        if (!(await reason.count())) break;
        const box = await reason.boundingBox();
        if (box) await c.moveTo(box.x + Math.min(box.width / 2, 120), box.y + box.height / 2);
        c.rec.act('reason', (await reason.innerText().catch(() => '')).slice(0, 80));
        await c.hold(2200);
      }
      c.rec.end();
    },
  },
  'rival-entry': {
    days: 'short',
    async run(c, server, lines) {
      await openFarm(c, server, LATE_FARM);
      await endTour(c);
      await market(c, 'farms');
      c.rec.begin('rival-entry');
      if (BUST_RIVAL && localDb) {
        // right after a close, so no close is writing the farm: the poorest open AI rival's coins go to zero
        // on the local copy; the game busts it at the next close, and what follows (the rival-entry graph,
        // the entry rule, the new farm) is the game's own
        const day0 = (await clockOf(server)).day;
        for (let i = 0; i < 120 && (await clockOf(server)).day === day0; i++) await pause(500);
        const [rival] = await localDb.query(
          `SELECT a.name, a.farm_id FROM agents a JOIN farms f ON f.id = a.farm_id WHERE a.status = 'open' AND a.role = 'rival' AND f.bust_day IS NULL ORDER BY f.cash_milli LIMIT 1`,
        );
        if (rival) {
          // well under the bust line (the day's own sales at the close cannot lift it back), so the close's bust check takes it
          await localDb.query('UPDATE farms SET cash_milli = $2 WHERE id = $1', [rival.farm_id, Math.round(ECONOMY.agents.bustBelowCash * 1000) - 500_000]);
          c.rec.act('setup', `${String(rival.name)}'s coins set under the bust line on the local copy: it goes bust at the next close`);
        }
      }
      const seen = lines.length;
      const t = Date.now();
      // up to --entry-days short days for a rival to go bust or the street to run short, and a new AI farm to enter
      while (Date.now() - t < ENTRY_DAYS * SHORT_SECONDS * 1000) {
        // a new AI farm by the rival-entry graph and the entry rule, or a bust rival's replacement opening
        const entry = lines.slice(seen).find((l) => /enters Yolk Street as a new AI farm|opens as the new (upstart|old-money)\b/.test(l));
        if (entry) {
          c.rec.act('rival-entry', entry.replace(/^.*\[agents\]\s*/, '').slice(0, 120));
          // the list reloads with the market: tap the tab again so the new farm shows at once
          await c.hold(1500);
          await market(c, 'farms');
          await c.hold(4000);
          break;
        }
        await pause(500);
      }
      c.rec.end();
    },
  },
  haggle: {
    days: 'long',
    async run(c, server) {
      await openFarm(c, server, LATE_FARM);
      await endTour(c);
      // today's cards, arrived, with time left in the day
      const t = Date.now();
      while (Date.now() - t < 600_000) {
        const side = (await c.page.locator('[data-ui="side"]').first().innerText().catch(() => '')).toUpperCase();
        if (/LOYALIST|WHOLESALER|BAKERY|SQUEEZER/.test(side) && msLeft(await clockOf(server)) > 90_000) break;
        await pause(2000);
      }
      c.rec.begin('haggle');
      await c.hold(800);
      const who = [/LOYALIST/i, /WHOLESALER/i, /BAKERY/i, /SQUEEZER/i];
      let opened = false;
      for (const w of who) if (!opened) opened = await openCard(c, w);
      if (opened) {
        await c.hold(2000);
        // a counter a little past the offer: the agent answers (haggle-round, or its rules)
        await counter(c, 'Higher', 2, 'counter');
        await c.hold(1800);
        if (await c.page.locator('[data-tour="counter"] >> visible=true').count()) {
          const line = await c.page.locator('text=/^ACCEPT: .* AT \\$?[0-9.]+/ >> visible=true').first().innerText().catch(() => '');
          const theirs = Number(/AT \$?([0-9.]+)/.exec(line)?.[1] ?? 'NaN');
          for (let i = 0; i < 12; i++) {
            const ask = Number((await c.page.locator('.chip.on >> visible=true').first().innerText().catch(() => '0')).replace(/[^0-9.]/g, ''));
            if (!Number.isFinite(theirs) || Math.abs(ask - theirs) < 0.005) break;
            await c.click(`[aria-label="${ask > theirs ? 'Lower' : 'Higher'}"]`, 'step', 'to their price');
            await pause(200);
          }
          await pause(400);
          await c.click('[data-tour="counter"]', 'counter', 'COUNTER at their price');
          await pause(2600);
        }
        c.rec.act('stamp', 'deal stamped');
        await c.hold(2600);
        await c.page.keyboard.press('Escape');
      }
      await c.hold(600);
      c.rec.end();
    },
  },
  brain: {
    days: 'long',
    async run(c, server) {
      await c.page.goto(`${server.url}/brain`);
      await c.page.locator('[data-ui="brain-graphs"]').waitFor({ timeout: 60_000 });
      await c.hold(1500);
      c.rec.begin('brain');
      await c.hold(2000);
      const runs = c.page.locator('[data-ui="brain-run"] >> visible=true');
      const n = Math.min(4, await runs.count());
      for (let i = 0; i < n; i++) {
        const r = runs.nth(i);
        const box = await r.boundingBox();
        if (!box) continue;
        await c.clickAt(box.x + Math.min(box.width / 2, 160), box.y + box.height / 2, 'run', (await r.innerText().catch(() => '')).replace(/\s+/g, ' ').slice(0, 80));
        await c.hold(3600);
      }
      await c.hold(1200);
      c.rec.end();
    },
  },
};

/** The traces the local copy recorded between two wall-clock times (scrubbed, newest last). */
async function tracesBetween(db: Db, from: number, to: number): Promise<unknown[]> {
  const rows = await db.query(
    'SELECT id, at, game_day, graph, path, why, agent_name, agent_kind, steps, input, output, summary, prompt_tokens, completion_tokens, cost_micro_usd, ms, chain_id FROM graph_runs WHERE at BETWEEN $1 AND $2 ORDER BY at',
    [from, to],
  );
  return rows.map((r) => scrub(toBrainRun(r)));
}

/** Each frame's mean luma (0 to 255), from one ffmpeg pass over the frames. */
function lumas(dir: string, files: string[]): number[] | null {
  writeFileSync(join(dir, 'luma.txt'), files.map((f) => `file '${f}'\nduration 0.0333`).join('\n'));
  const r = spawnSync('ffmpeg', ['-v', 'error', '-f', 'concat', '-safe', '0', '-i', 'luma.txt', '-fps_mode', 'passthrough', '-vf', 'scale=160:90:flags=area,format=gray', '-f', 'rawvideo', '-'], { cwd: dir, maxBuffer: 1 << 30 });
  const px = 160 * 90;
  const n = Math.floor((r.stdout?.length ?? 0) / px);
  if (r.status !== 0 || Math.abs(n - files.length) > 1) return null;
  return files.map((_, i) => {
    const frame = r.stdout.subarray(Math.min(i, n - 1) * px, (Math.min(i, n - 1) + 1) * px);
    let sum = 0;
    for (const v of frame) sum += v;
    return sum / px;
  });
}

/**
 * The frames to keep, as scripts/demo-video/build.py keeps them: a frame Chrome sent half painted (a
 * single frame much darker or brighter than both neighbours, or a short run away from a steady frame
 * and back) is left out and the frame before it held for its time. A change to somewhere new is kept.
 */
export function settled(values: number[], spike = 0.12, back = 0.04, runMax = 8): number[] {
  const rel = (a: number, b: number) => Math.abs(a - b) / Math.max(a, b, 1e-6);
  const keep: number[] = [];
  let i = 0;
  const n = values.length;
  while (i < n) {
    keep.push(i);
    const a = values[i] as number;
    const j = i + 1;
    if (j < n && rel(values[j] as number, a) > spike) {
      const up = (values[j] as number) > a;
      let m = j;
      while (m < n && m - j < runMax && (values[m] as number) > a === up && rel(values[m] as number, a) > back) m++;
      if (m < n && m - j < runMax && rel(values[m] as number, a) <= back) {
        i = m;
        continue;
      }
      if (j + 1 < n && rel(values[j + 1] as number, values[j] as number) > spike && (values[j] as number) > a === (values[j] as number) > (values[j + 1] as number)) {
        i = j + 1;
        continue;
      }
    }
    i++;
  }
  return keep;
}

/** The frames as Chrome painted them, at their own times (half-painted ones left out), to a 30 fps H.264 file. */
function encode(scene: string): { mp4: string; seconds: number } | null {
  const dir = join(FRAMES, scene);
  const meta = join(dir, 'clip.json');
  if (!existsSync(meta)) return null;
  const clip = JSON.parse(readFileSync(meta, 'utf8')) as { frames: { file: string; t: number }[]; duration: number };
  if (clip.frames.length < 2) return null;
  const values = lumas(dir, clip.frames.map((f) => f.file));
  const frames = values ? settled(values).map((i) => clip.frames[i] as { file: string; t: number }) : clip.frames;
  if (frames.length < clip.frames.length) console.log(`  ${scene}: ${clip.frames.length - frames.length} half-painted frames left out`);
  const list = frames
    .map((f, i) => {
      const next = frames[i + 1]?.t ?? clip.duration;
      return `file '${f.file}'\nduration ${Math.max(0.001, next - f.t).toFixed(4)}`;
    })
    .join('\n');
  writeFileSync(join(dir, 'frames.txt'), `${list}\nfile '${frames.at(-1)?.file}'\n`);
  const mp4 = join(CLIPS, `${scene}.mp4`);
  const r = spawnSync('ffmpeg', ['-v', 'error', '-y', '-f', 'concat', '-safe', '0', '-i', 'frames.txt', '-vf', `fps=30,scale=${W}:${H}:flags=lanczos,format=yuv420p`, '-c:v', 'libx264', '-preset', 'medium', '-crf', '18', '-movflags', '+faststart', mp4], { cwd: dir, stdio: 'inherit' });
  return r.status === 0 ? { mp4, seconds: clip.duration } : null;
}

function flashCheck(mp4: string): { pass: boolean; detail: string } {
  const py = existsSync(join(homedir(), '.coys/demo/venv/bin/python')) ? join(homedir(), '.coys/demo/venv/bin/python') : 'python3';
  const r = spawnSync(py, [join(REPO, 'scripts/demo-video/flashcheck.py'), mp4], { encoding: 'utf8' });
  return { pass: r.status === 0, detail: `${r.stdout ?? ''}${r.stderr ?? ''}`.trim().split('\n').slice(-3).join(' ') };
}

async function main(): Promise<void> {
  if (args.includes('--prepare')) prepare();
  mkdirSync(FRAMES, { recursive: true });
  const env = modelEnv();
  const db = await openDb(DB_URL);
  localDb = db;
  const order = ONLY.length ? ONLY : Object.keys(SCENES);
  const results: string[] = [];
  let browser: Browser | null = null;
  try {
    browser = await chromium.launch({ headless: true, args: ['--disable-sync', '--no-first-run', '--disable-extensions', '--hide-scrollbars'] });
    for (const days of ['short', 'long'] as const) {
      const names = order.filter((n) => SCENES[n]?.days === days);
      if (!names.length) continue;
      const lines: string[] = [];
      const server = await startLocal({ daySeconds: days === 'short' ? SHORT_SECONDS : 600, env, log: (l) => lines.push(l) });
      try {
        for (const name of names) {
          const scene = SCENES[name];
          if (!scene) continue;
          console.log(`clip ${name}...`);
          const ctx = await browser.newContext({ viewport: { width: W, height: H }, deviceScaleFactor: 1 });
          await ctx.addInitScript(CURSOR);
          const page = await ctx.newPage();
          const cdp = await ctx.newCDPSession(page);
          const rec = new Recorder(cdp, FRAMES);
          await rec.start();
          const from = Date.now();
          try {
            await scene.run(makeCtx(page, rec), server, lines);
          } catch (err) {
            console.log(`clip ${name} stopped: ${err instanceof Error ? err.message.split('\n')[0] : String(err)}`);
            rec.end();
          }
          await cdp.send('Page.stopScreencast').catch(() => undefined);
          await ctx.close();
          const to = Date.now();
          const enc = encode(name);
          const metaFile = join(FRAMES, name, 'clip.json');
          const clip = existsSync(metaFile) ? (JSON.parse(readFileSync(metaFile, 'utf8')) as { actions: unknown[]; duration: number }) : { actions: [], duration: 0 };
          const flash = enc ? flashCheck(enc.mp4) : { pass: false, detail: 'no footage' };
          // the brain clip replays decisions made earlier in the run: its sidecar holds every trace of the run so far
          const traces = await tracesBetween(db, name === 'brain' ? from - 3_600_000 : from, to);
          writeFileSync(
            join(CLIPS, `${name}.json`),
            `${JSON.stringify({ scene: name, file: enc ? `${name}.mp4` : null, fps: 30, size: `${W}x${H}`, startedAt: new Date(from).toISOString(), seconds: Math.round(clip.duration * 100) / 100, flashCheck: flash, actions: clip.actions, traces }, null, 1)}\n`,
          );
          results.push(`${name}: ${enc ? `${clip.duration.toFixed(1)} s` : 'no footage'}, flash check ${flash.pass ? 'pass' : `FAIL (${flash.detail})`}, ${clip.actions.length} actions, ${traces.length} traces`);
        }
      } finally {
        await server.stop();
      }
    }
  } finally {
    await browser?.close();
    await db.close();
  }
  if (!args.includes('--keep-frames')) rmSync(FRAMES, { recursive: true, force: true });
  console.log(`clips:\n  ${results.join('\n  ')}`);
}

await main();
