// haggle-of-the-day.mp4: the period's best real haggle-round run, replayed as a split screen. Left:
// the offer card recreated on a LOCAL COPY of the game (the newest backup restored into a database
// whose name contains "demo", DEMO_MODE on loopback, chain writes off, no model keys) with the same
// agent, price and line, recorded as Chrome paints it. Right: haggle-round lighting up step by step
// from the real trace, timed so its last step lands just before the card opens. 1920x1080, 30 fps,
// checked with scripts/demo-video/flashcheck.py. Nothing here touches the live game or its database.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { chromium, type Page } from 'playwright-core';
import type { AgentKind, CardKind } from '@coys/shared';
import { lineFor } from '../../apps/server/src/agents/cast';
import { openDb } from '../../apps/server/src/db/db';
import { newId } from '../../apps/server/src/game/ctx';
import { CURSOR, Recorder, endTour, makeCtx, openCard, openFarm } from '../demo-video/capture';
import { REPO, demoDatabase, startLocal } from '../demo-video/local';
import { LATE_FARM } from '../demo-video/names';
import { flashCheck, lumas, settled } from '../graph-media/frames';
import { HALF, haggleBannerHtml, hagglePanelHtml, rasteriseAt } from './draw';
import type { Haggle } from './period';

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

export interface ClipResult {
  file: string | null;
  seconds: number;
  flash: { pass: boolean; detail: string } | null;
  note: string;
  timeline: { t: number; what: string }[];
  /** what the card's price box and COUNTER button showed on screen, read back after it was set to the player's counter */
  priceBox?: { shown: string | null; button: string | null; matches: boolean };
}

/**
 * The open card's price box set to the player's real counter. The box steps by 2% of the offer, so a
 * counter such as 76.50 cannot be reached by clicking: the card's own price state (React's, on the
 * local copy only) is set to the counter, so the box and the COUNTER button both show it. Reads both
 * back from the screen.
 */
export async function setPriceBox(page: Page, milli: number): Promise<{ shown: string | null; button: string | null; matches: boolean }> {
  const done = await page.evaluate((target) => {
    type Hook = { memoizedState?: unknown; queue?: { dispatch?: (v: number) => void } | null; next?: Hook | null };
    type Fiber = { memoizedState?: Hook | null; return?: Fiber | null };
    type El = { textContent: string | null };
    const doc = (globalThis as unknown as { document: { querySelectorAll(sel: string): Iterable<El> } }).document;
    const box = [...doc.querySelectorAll('[data-ui="modal"] .chip.on')].find((e) => /^\s*[0-9.]+\s*$/.test(e.textContent ?? ''));
    if (!box) return false;
    const shown = Math.round(Number((box.textContent ?? '').trim()) * 1000);
    const key = Object.keys(box).find((k) => k.startsWith('__reactFiber$'));
    let f = key ? ((box as unknown as Record<string, Fiber>)[key] ?? null) : null;
    while (f) {
      let h = f.memoizedState ?? null;
      while (h && typeof h === 'object') {
        if (h.memoizedState === shown && typeof h.queue?.dispatch === 'function') {
          h.queue.dispatch(target);
          return true;
        }
        h = h.next ?? null;
      }
      f = f.return ?? null;
    }
    return false;
  }, milli);
  await pause(150);
  const want = (milli / 1000).toFixed(2);
  const shown = await page.locator('[data-ui="modal"] .chip.on >> visible=true').first().innerText().catch(() => null);
  const button = await page.locator('[data-ui="modal"] [data-tour="counter"] >> visible=true').first().innerText().catch(() => null);
  return { shown: shown?.trim() ?? null, button: button?.trim() ?? null, matches: done && shown?.trim() === want && Boolean(button?.includes(want)) };
}

/** The card the haggle was about, from the trace's item ("1 standard bags of feed", "50 any eggs", "3 hens"). */
export function cardFor(h: Haggle): { kind: CardKind; qty: number; grade: string | null; tier: string | null } | null {
  const m = /^(\d+)\s+(?:(\w+)\s+)?(bags of feed|eggs|hens)$/.exec(h.item);
  if (!m) return null;
  const qty = Number(m[1]);
  const word = m[2] ?? null;
  if (m[3] === 'bags of feed') return { kind: 'feed-deal', qty, grade: null, tier: word ?? 'standard' };
  if (m[3] === 'hens') return { kind: 'buyout-offer', qty, grade: null, tier: null };
  return { kind: h.side === 'agent_buys' ? 'bulk-order' : 'premium-order', qty, grade: word ?? 'any', tier: null };
}

function run(cmd: string, argv: string[], env: Record<string, string> = {}): void {
  const r = spawnSync(cmd, argv, { cwd: REPO, stdio: ['ignore', 'ignore', 'inherit'], env: { ...process.env, ...env } });
  if (r.status !== 0) throw new Error(`${cmd} ${argv[0] ?? ''} failed (${r.status})`);
}

/** The newest backup restored into the local copy, the demo farms seeded on it. */
function prepare(dbUrl: string): void {
  const name = /\/([^/?]+)(\?|$)/.exec(dbUrl)?.[1] ?? '';
  const dir = join(homedir(), '.coys/backups');
  const dump = existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith('.dump')).sort().at(-1) : undefined;
  if (!dump) throw new Error('no backup in ~/.coys/backups to restore');
  console.log(`haggle: restoring ${dump} into the local copy ${name}`);
  spawnSync('dropdb', ['--if-exists', name], { stdio: 'ignore' });
  run('createdb', [name]);
  // the live database's roles and privileges do not apply to a local copy
  spawnSync('pg_restore', ['--no-owner', '--no-privileges', '-d', name, join(dir, dump)], { stdio: 'ignore' });
  run(process.execPath, ['node_modules/.bin/tsx', 'scripts/demo-video/seed.ts'], { DATABASE_URL: dbUrl });
}

function encodeFrames(dir: string, out: string, w: number, h: number): boolean {
  const clip = JSON.parse(readFileSync(join(dir, 'clip.json'), 'utf8')) as { frames: { file: string; t: number }[]; duration: number };
  if (clip.frames.length < 2) return false;
  const values = lumas(dir, clip.frames.map((f) => f.file));
  const frames = values ? settled(values).map((i) => clip.frames[i] as { file: string; t: number }) : clip.frames;
  const list = frames.map((f, i) => `file '${f.file}'\nduration ${Math.max(0.001, (frames[i + 1]?.t ?? clip.duration) - f.t).toFixed(4)}`).join('\n');
  writeFileSync(join(dir, 'frames.txt'), `${list}\nfile '${frames.at(-1)?.file}'\n`);
  const r = spawnSync('ffmpeg', ['-v', 'error', '-y', '-f', 'concat', '-safe', '0', '-i', 'frames.txt', '-vf', `fps=30,scale=${w}:${h}:flags=lanczos,format=yuv420p`, '-c:v', 'libx264', '-preset', 'medium', '-crf', '18', out], { cwd: dir, stdio: 'inherit' });
  return r.status === 0;
}

/** The open card, cut out and drawn bigger (whole pixels, nearest neighbour) over the footage from `from` seconds on. */
export function zoom(box: { x: number; y: number; w: number; h: number } | null, from: number): string {
  if (!box || box.w < 40 || box.h < 40) return '';
  const k = Math.max(1, Math.min(Math.floor(((HALF.w - 40) / box.w) * 4) / 4, Math.floor(((HALF.h - 220) / box.h) * 4) / 4));
  if (k <= 1) return '';
  const w = Math.round(box.w * k);
  const h = Math.round(box.h * k);
  const x = Math.round((HALF.w - w - 10) / 2);
  const y = Math.round(170 + (HALF.h - 170 - h - 10) / 2);
  return `,split[a][z];[z]crop=${box.w}:${box.h}:${box.x}:${box.y},scale=${w}:${h}:flags=neighbor,pad=${w + 10}:${h + 10}:5:5:color=0x2a160c[zz];[a][zz]overlay=${x}:${y}:enable='gte(t,${from.toFixed(2)})'`;
}

export async function haggleClip(h: Haggle, outFile: string, work: string): Promise<ClipResult> {
  const card = cardFor(h);
  if (!card) return { file: null, seconds: 0, flash: null, note: `the haggle's item (${h.item}) is not a card this clip can recreate`, timeline: [] };
  process.env.DEMO_DATABASE_URL = demoDatabase(process.env.CONTENT_DEMO_DATABASE_URL ?? `postgres://${process.env.USER ?? 'postgres'}@127.0.0.1:5432/coys_content_demo`);
  const dbUrl = process.env.DEMO_DATABASE_URL;
  prepare(dbUrl);
  const frames = join(work, 'haggle-frames');
  rmSync(frames, { recursive: true, force: true });
  mkdirSync(frames, { recursive: true });
  const server = await startLocal();
  const db = await openDb(dbUrl);
  const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROME_PATH || undefined });
  const timeline: { t: number; what: string }[] = [];
  let tArrive: number;
  let tCard: number;
  let duration = 0;
  let cardBox: { x: number; y: number; w: number; h: number } | null = null;
  let priceBox: ClipResult['priceBox'];
  try {
    const [agent] = await db.query("SELECT id, kind FROM agents WHERE name = $1 ORDER BY (status = 'open') DESC LIMIT 1", [h.run.agent]);
    const [farm] = await db.query('SELECT id FROM farms WHERE name = $1', [LATE_FARM]);
    if (!agent || !farm) return { file: null, seconds: 0, flash: null, note: `${h.run.agent} or the demo farm is not on the local copy`, timeline };
    const page = await browser.newPage({ viewport: { width: HALF.w, height: HALF.h }, deviceScaleFactor: 1 });
    await page.addInitScript(CURSOR);
    const rec = new Recorder(await page.context().newCDPSession(page), frames);
    await rec.start();
    const c = makeCtx(page, rec);
    await openFarm(c, server, LATE_FARM);
    await endTour(c);
    await c.page.keyboard.press('Escape').catch(() => undefined);
    // a day with time to spare, so the card is not swept away by a close mid-clip
    for (let i = 0; i < 120; i++) {
      const m = (await (await fetch(`${server.url}/api/market`)).json()) as { clock: { dayStartedAt: number; dayLengthMs: number; serverNow: number } };
      if (m.clock.dayStartedAt + m.clock.dayLengthMs - m.clock.serverNow > 70_000) break;
      await pause(2000);
    }
    const m = (await (await fetch(`${server.url}/api/market`)).json()) as { clock: { dayStartedAt: number; serverNow: number } };
    const health = (await (await fetch(`${server.url}/healthz`)).json()) as { day: number };
    const elapsed = m.clock.serverNow - m.clock.dayStartedAt;
    const countered = h.response === 'COUNTER';
    const unit = Math.round((countered ? h.price : h.opening) * 1000);
    const line = countered && h.line ? h.line : lineFor(agent.kind as AgentKind, card.kind, { qty: String(card.qty), price: (unit / 1000).toFixed(2), grade: card.grade ?? card.tier ?? '' });
    const round = Number((h.run.input as { round?: number } | null)?.round ?? 0) + (countered ? 1 : 0);
    rec.begin('haggle');
    await c.hold(1200);
    // the card, as it stood after the agent's answer: same agent, price and line, arriving by the game's own delivery
    await db.query(
      `INSERT INTO cards (id, farm_id, agent_id, kind, day, arrive_at_ms, offer_milli, reserve_milli, side, qty, grade, tier, line, round, notified)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $7, $8, $9, $10, $11, $12, $13, false)`,
      [newId(), farm.id, agent.id, card.kind, health.day, elapsed + 1500, unit, h.side, card.qty, card.grade, card.tier, line, round],
    );
    const word = new RegExp(h.run.agent.replace(/^The /, '').split(' ')[0] ?? h.run.agent, 'i');
    const t0 = Date.now();
    while (Date.now() - t0 < 20_000) {
      const side = await c.page.locator('[data-ui="side"]').first().innerText().catch(() => '');
      if (word.test(side)) break;
      await pause(250);
    }
    rec.act('arrived', h.run.agent);
    tArrive = (Date.now() - t0) / 1000 + 1.2;
    // the graph lights on the right while the card waits: four steps, then the card opens
    await c.hold(7200);
    if (!(await openCard(c, word))) return { file: null, seconds: 0, flash: null, note: 'the recreated card did not arrive on the local copy', timeline };
    // the player's real counter in the price box, before the zoom shows the card
    priceBox = await setPriceBox(c.page, Math.round(h.ask * 1000));
    tCard = tArrive + 7.2;
    await c.hold(500);
    // where the open card sits: the composite zooms it so its words read on a phone
    const box = await c.page.locator('[data-ui="modal"] >> visible=true').first().boundingBox();
    if (box) cardBox = { x: Math.max(0, Math.floor(box.x) - 4), y: Math.max(0, Math.floor(box.y) - 4), w: Math.min(HALF.w, Math.ceil(box.width) + 8), h: Math.min(HALF.h, Math.ceil(box.height) + 8) };
    await c.hold(4700);
    rec.end();
    const meta = JSON.parse(readFileSync(join(frames, 'haggle', 'clip.json'), 'utf8')) as { actions: { t: number; kind: string }[]; duration: number };
    tArrive = meta.actions.find((a) => a.kind === 'arrived')?.t ?? tArrive;
    tCard = meta.actions.find((a) => a.kind === 'card')?.t ?? tCard;
    duration = Math.min(20, meta.duration);
    await page.close();

    // the right half: one picture per step, timed from the card's arrival to its opening
    const steps = h.run.steps.length;
    const gap = Math.max(0.8, (tCard - 0.4 - (tArrive + 0.6)) / Math.max(1, steps));
    const title = `${h.run.agent}: ${h.item}. offer ${h.opening.toFixed(2)}, player counters ${h.ask.toFixed(2)}`;
    const states: { file: string; at: number; what: string }[] = [{ file: 'r-00.png', at: 0, what: 'a player counters' }];
    for (let k = 1; k <= steps; k++) states.push({ file: `r-${String(k).padStart(2, '0')}.png`, at: tArrive + 0.6 + (k - 1) * gap, what: h.run.steps[k - 1]?.node ?? '' });
    states.push({ file: 'r-done.png', at: tCard + 0.8, what: `${h.response} ${h.price.toFixed(2)}` });
    for (const [i, s] of states.entries()) {
      const lit = s.file === 'r-done.png' ? steps : i;
      await rasteriseAt(browser, hagglePanelHtml(h, lit, { title, done: s.file === 'r-done.png' }), HALF.w, HALF.h, join(frames, s.file));
      timeline.push({ t: Math.round(s.at * 100) / 100, what: s.what });
    }
    timeline.push({ t: Math.round(tCard * 100) / 100, what: 'the card opens' });
    const list = states.map((s, i) => `file '${s.file}'\nduration ${Math.max(0.05, (states[i + 1]?.at ?? duration) - s.at).toFixed(3)}`).join('\n');
    writeFileSync(join(frames, 'right.txt'), `${list}\nfile '${states.at(-1)?.file}'\n`);
    await rasteriseAt(browser, haggleBannerHtml(h), HALF.w, 150, join(frames, 'banner.png'), true);
  } finally {
    await browser.close();
    await db.close();
    await server.stop();
  }
  const left = join(frames, 'left.mp4');
  if (!encodeFrames(join(frames, 'haggle'), left, HALF.w, HALF.h)) return { file: null, seconds: 0, flash: null, note: 'the footage did not encode', timeline };
  const r = spawnSync(
    'ffmpeg',
    [
      '-v', 'error', '-y',
      '-i', left,
      '-f', 'concat', '-safe', '0', '-i', 'right.txt',
      '-loop', '1', '-i', 'banner.png',
      '-filter_complex', `[0:v]fps=30,scale=${HALF.w}:${HALF.h},setsar=1${zoom(cardBox, tCard + 0.35)}[l];[2:v]format=rgba[b];[l][b]overlay=0:0:shortest=1[lb];[1:v]fps=30,scale=${HALF.w}:${HALF.h},setsar=1[r];[lb][r]hstack=inputs=2,format=yuv420p[v]`,
      '-map', '[v]', '-t', duration.toFixed(2), '-r', '30', '-c:v', 'libx264', '-preset', 'medium', '-crf', '20', '-movflags', '+faststart', outFile,
    ],
    { cwd: frames, stdio: 'inherit' },
  );
  if (r.status !== 0) return { file: null, seconds: 0, flash: null, note: 'the split screen did not encode', timeline };
  const flash = flashCheck(outFile);
  if (!flash.pass) {
    rmSync(outFile, { force: true });
    return { file: null, seconds: duration, flash, note: 'the clip failed the flash check, so it is left out', timeline };
  }
  return {
    file: outFile,
    seconds: duration,
    flash,
    note: `recreated on the local copy; the price box ${priceBox?.matches ? `shows the player's counter ${h.ask.toFixed(2)}` : 'could not be set to the player\'s counter'}; the right half is the real trace`,
    timeline,
    priceBox,
  };
}
