// The sale moment: a small crate and a large one sold from the crate's card. Nothing moves the screen
// (the coop, which keeps the same box at rest, stays on the same pixel every frame, and so do the
// canvas and the page), the whole moment (coins in flight, the "+N COINS" label, the coin counter rolling)
// is over within a second, the same for both, and nothing in flight takes a click. Both sales are
// captured and pass the flash check (scripts/demo-video/flashcheck.py) where ffmpeg and Python with
// numpy are on hand; elsewhere that part says it was skipped. The built client and the real server,
// in a fresh headless browser with nothing kept.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { flashCheck } from '../scripts/graph-media/frames';
import { sizes } from './sizes';
import { startTestServer, type TestServer } from './server';

let server: TestServer;
let browser: Browser;

beforeAll(async () => {
  server = await startTestServer();
  browser = await chromium.launch({ headless: true, executablePath: process.env.CHROME_PATH || undefined, args: ['--disable-sync', '--no-first-run', '--disable-extensions'] });
}, 120_000);

afterAll(async () => {
  await browser?.close();
  await server?.close();
});

interface Sample {
  t: number;
  /** the coop's box (the one farm thing that keeps its box at rest: the others animate) */
  still: { x: number; y: number; w: number; h: number } | null;
  canvas: { x: number; y: number };
  scroll: { x: number; y: number };
  cash: string;
  /** coins and labels in flight */
  fx: number;
  coins: number;
  label: boolean;
  /** things in flight that would take a click */
  clickable: number;
}

/** Watches every frame for ms in the page (started before the sale, read after). */
async function watch(page: Page, ms: number): Promise<void> {
  await page.evaluate((ms) => {
    const w = window as unknown as { __saleSamples: Sample[]; __coysFarm: { targets(): { kind: string; x: number; y: number; w: number; h: number }[] } };
    w.__saleSamples = [];
    const t0 = performance.now();
    const frame = () => {
      const t = performance.now() - t0;
      const coop = w.__coysFarm.targets().find((x) => x.kind === 'coop');
      const c = document.querySelector('canvas')?.getBoundingClientRect();
      const fx = [...document.querySelectorAll('.fx')];
      w.__saleSamples.push({
        t,
        still: coop ? { x: coop.x, y: coop.y, w: coop.w, h: coop.h } : null,
        canvas: { x: c?.x ?? 0, y: c?.y ?? 0 },
        scroll: { x: window.scrollX + (document.scrollingElement?.scrollLeft ?? 0), y: window.scrollY + (document.scrollingElement?.scrollTop ?? 0) },
        cash: document.getElementById('cash-counter')?.textContent ?? '',
        fx: fx.length,
        coins: document.querySelectorAll('[data-ui="sale-coin"]').length,
        label: !!document.querySelector('[data-ui="sale-label"]'),
        clickable: fx.filter((e) => getComputedStyle(e).pointerEvents !== 'none').length,
      });
      if (t < ms) requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
  }, ms);
}

const samples = (page: Page) => page.evaluate(() => (window as unknown as { __saleSamples: Sample[] }).__saleSamples);

/** Python with numpy (for flashcheck.py) and ffmpeg, or why not. */
function flashTools(): { ok: true } | { ok: false; why: string } {
  if (spawnSync('ffmpeg', ['-version'], { stdio: 'ignore' }).status !== 0) return { ok: false, why: 'no ffmpeg' };
  const venv = join(homedir(), '.coys/demo/venv/bin/python');
  const py = existsSync(venv) ? venv : 'python3';
  if (spawnSync(py, ['-c', 'import numpy'], { stdio: 'ignore' }).status !== 0) return { ok: false, why: 'no Python with numpy' };
  return { ok: true };
}

describe('the sale moment', () => {
  for (const [w, h, dpr] of sizes([
    [1280, 720, 1],
    [390, 844, 3],
  ] as const)) {
    it(`at ${w}x${h}: a small and a large sale never move the screen, each is over within a second, and the capture has no flash`, async () => {
      const ctx = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: dpr, isMobile: w < 600, hasTouch: w < 600 });
      const page = await ctx.newPage();
      const name = `Sale ${w}x${h}`;
      const dir = mkdtempSync(join(tmpdir(), 'coys-sale-'));
      const frames: { file: string; t: number }[] = [];
      const cdp = await ctx.newCDPSession(page);
      let recording = false;
      cdp.on('Page.screencastFrame', (f: { data: string; sessionId: number; metadata: { timestamp?: number } }) => {
        void cdp.send('Page.screencastFrameAck', { sessionId: f.sessionId }).catch(() => undefined);
        if (!recording) return;
        const file = `f-${String(frames.length + 1).padStart(5, '0')}.jpg`;
        writeFileSync(join(dir, file), Buffer.from(f.data, 'base64'));
        frames.push({ file, t: f.metadata.timestamp ?? Date.now() / 1000 });
      });
      try {
        server.hold(true);
        await page.goto(`${server.url}/`);
        await page.locator('[data-ui="title-sign-in"]').waitFor({ timeout: 60_000 });
        await page.waitForTimeout(800);
        await page.locator('[data-ui="title-sign-in"]').click({ force: true });
        await page.getByPlaceholder('FARMER NAME').fill(name);
        await page.getByPlaceholder('FARMER NAME').press('Enter');
        await page.locator('[data-ui="topbar"]').waitFor({ timeout: 60_000 });
        await page.evaluate(() => (window as unknown as { __coysTour?: { end(): void } }).__coysTour?.end());
        await page.waitForTimeout(1500);
        await cdp.send('Page.startScreencast', { format: 'jpeg', quality: 90, maxWidth: 1280, maxHeight: 1280, everyNthFrame: 1 });
        recording = true;

        const durations: Record<string, number> = {};
        for (const [size, eggs, coinsInFlight] of [
          ['small', { white: 3 }, 3],
          ['large', { white: 40, golden: 10 }, 5],
        ] as const) {
          await server.crate(name, eggs);
          const sell = page.locator('[data-tour="sell"]:not([disabled])');
          await sell.waitFor({ timeout: 10_000 });
          await page.waitForTimeout(700);
          await watch(page, 2400);
          await page.waitForTimeout(300);
          const before = (await server.farmNow(name)).cashMilli;
          await sell.click();
          await page.waitForTimeout(2400);
          const s = await samples(page);
          expect((await server.farmNow(name)).cashMilli, `${size}: the sale went through`).toBeGreaterThan(before);
          expect(s.length, `${size}: frames watched`).toBeGreaterThan(20);

          // nothing moves the screen: the coop, the canvas and the page stay put on every frame
          const base = s[0] as Sample;
          expect(base.still, 'the coop is on the farm').toBeTruthy();
          const moved = s.filter((x) => JSON.stringify(x.still) !== JSON.stringify(base.still) || x.canvas.x !== base.canvas.x || x.canvas.y !== base.canvas.y || x.scroll.x !== base.scroll.x || x.scroll.y !== base.scroll.y);
          expect(moved.length, `${size}: frames where the farm, the canvas or the page moved (first at ${moved[0]?.t.toFixed(0)} ms)`).toBe(0);

          // the moment: from the first sign of it to the last, coins and label gone and the counter on its new total
          const settled = (s.at(-1) as Sample).cash;
          const busy = s.filter((x) => x.fx > 0 || x.cash !== base.cash);
          const active = (x: Sample) => x.fx > 0 || (x.cash !== base.cash && x.cash !== settled);
          expect(busy.length, `${size}: the sale played`).toBeGreaterThan(0);
          const start = (busy[0] as Sample).t;
          const last = [...s].reverse().find(active) ?? (busy[0] as Sample);
          const end = s.find((x) => x.t > last.t)?.t ?? last.t;
          durations[size] = Math.round(end - start);
          expect(durations[size], `${size}: the moment's length (ms)`).toBeLessThan(1000);
          expect(settled).not.toBe(base.cash);
          // its parts: the label, the coins (3, or 5 for a big sale), nothing in flight that takes a click
          expect(s.some((x) => x.label), `${size}: the +N COINS label`).toBe(true);
          expect(Math.max(...s.map((x) => x.coins)), `${size}: coins in flight`).toBe(coinsInFlight);
          expect(Math.max(...s.map((x) => x.clickable)), `${size}: things in flight that take a click`).toBe(0);
        }
        // the same moment whatever the sale paid
        expect(Math.abs((durations.small ?? 0) - (durations.large ?? 0)), `small ${durations.small} ms, large ${durations.large} ms`).toBeLessThan(150);

        // the flash check on the capture of both sales
        recording = false;
        await cdp.send('Page.stopScreencast');
        const tools = flashTools();
        if (!tools.ok) {
          console.warn(`sale ${w}x${h}: flash check skipped (${tools.why}); ${frames.length} frames captured`);
        } else {
          expect(frames.length, 'frames captured').toBeGreaterThan(30);
          const list = frames.map((f, i) => `file '${f.file}'\nduration ${Math.max(0.001, ((frames[i + 1]?.t ?? f.t + 1 / 30) - f.t)).toFixed(4)}`).join('\n');
          writeFileSync(join(dir, 'frames.txt'), `${list}\nfile '${(frames.at(-1) as { file: string }).file}'\n`);
          const mp4 = join(dir, 'sales.mp4');
          const enc = spawnSync('ffmpeg', ['-v', 'error', '-y', '-f', 'concat', '-safe', '0', '-i', 'frames.txt', '-vf', 'fps=30,scale=trunc(iw/2)*2:trunc(ih/2)*2', '-pix_fmt', 'yuv420p', mp4], { cwd: dir, encoding: 'utf8' });
          expect(enc.status, `encoding the capture: ${enc.stderr}`).toBe(0);
          const flash = flashCheck(mp4);
          expect(flash.pass, `flash check: ${flash.detail}`).toBe(true);
          console.log(`sale ${w}x${h}: flash check passed on ${frames.length} frames of both sales`);
        }
        console.log(`sale ${w}x${h}: small sale ${durations.small} ms, large sale ${durations.large} ms, nothing moved`);
      } finally {
        recording = false;
        await cdp.send('Page.stopScreencast').catch(() => undefined);
        server.hold(false);
        rmSync(dir, { recursive: true, force: true });
        await ctx.close();
      }
    }, 300_000);
  }
});
