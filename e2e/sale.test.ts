// Selling never moves or freezes the screen: a small crate and a large one sold from the crate's card,
// watched every frame. It fails only if the whole screen or the camera moves (the coop, which keeps the
// same box at rest, the canvas and the page must stay on the same pixel every frame) or freezes (the
// farm's moving things, its hens, crate and signs, all holding still, or the coins in flight stopping
// mid-arc, for longer than a frame and a half: left alone, neither ever holds still for more than one
// frame). The sale itself (its stamp, coins, sounds and timing) is not checked here. The built client
// and the real server, in a fresh headless browser with nothing kept.
import { chromium, type Browser, type Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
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
  /** every other farm thing's box (hens, crate, signs, farmhouse): one of them changes every frame */
  world: string;
  /** where each coin in flight is */
  coins: string;
}

/** Watches every frame for ms in the page (started before the sale, read after). */
async function watch(page: Page, ms: number): Promise<void> {
  await page.evaluate((ms) => {
    const w = window as unknown as { __saleSamples: Sample[]; __coysFarm: { targets(): { kind: string; x: number; y: number; w: number; h: number }[] } };
    w.__saleSamples = [];
    const t0 = performance.now();
    const frame = () => {
      const t = performance.now() - t0;
      const all = w.__coysFarm.targets();
      const coop = all.find((x) => x.kind === 'coop');
      const c = document.querySelector('canvas')?.getBoundingClientRect();
      w.__saleSamples.push({
        t,
        still: coop ? { x: coop.x, y: coop.y, w: coop.w, h: coop.h } : null,
        canvas: { x: c?.x ?? 0, y: c?.y ?? 0 },
        scroll: { x: window.scrollX + (document.scrollingElement?.scrollLeft ?? 0), y: window.scrollY + (document.scrollingElement?.scrollTop ?? 0) },
        world: all
          .filter((x) => x.kind !== 'coop')
          .map((x) => `${x.x},${x.y},${x.w},${x.h}`)
          .join('|'),
        coins: [...document.querySelectorAll<HTMLElement>('.sprite.fx')].map((e) => e.style.transform).join('|'),
      });
      if (t < ms) requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
  }, ms);
}

const samples = (page: Page) => page.evaluate(() => (window as unknown as { __saleSamples: Sample[] }).__saleSamples);

/** The longest time a value held still across consecutive frames (ms), and when that began. */
function longestStill(s: { t: number; v: string }[]): { ms: number; at: number } {
  let best = { ms: 0, at: 0 };
  let start = s[0]?.t ?? 0;
  for (let i = 1; i < s.length; i++) {
    const cur = s[i] as { t: number; v: string };
    if (cur.v !== (s[i - 1] as { v: string }).v) start = cur.t;
    else if (cur.t - start > best.ms) best = { ms: Math.round(cur.t - start), at: Math.round(start) };
  }
  return best;
}

describe('selling and the screen', () => {
  for (const [w, h, dpr] of sizes([
    [1280, 720, 1],
    [390, 844, 3],
  ] as const)) {
    it(`at ${w}x${h}: a small and a large sale never move or freeze the screen`, async () => {
      const ctx = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: dpr, isMobile: w < 600, hasTouch: w < 600 });
      const page = await ctx.newPage();
      const name = `Sale ${w}x${h}`;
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

        for (const [size, eggs] of [
          ['small', { white: 3 }],
          ['large', { white: 40, golden: 10 }],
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

          // nothing moves the screen or the camera: the coop, the canvas and the page stay put on every frame
          const base = s[0] as Sample;
          expect(base.still, 'the coop is on the farm').toBeTruthy();
          const moved = s.filter((x) => JSON.stringify(x.still) !== JSON.stringify(base.still) || x.canvas.x !== base.canvas.x || x.canvas.y !== base.canvas.y || x.scroll.x !== base.scroll.x || x.scroll.y !== base.scroll.y);
          expect(moved.length, `${size}: frames where the farm, the canvas or the page moved (first at ${moved[0]?.t.toFixed(0)} ms)`).toBe(0);

          // nothing freezes the screen: longer than a frame and a half with nothing moving is a freeze
          const gaps = s.slice(1).map((x, i) => x.t - (s[i] as Sample).t).sort((a, b) => a - b);
          const limit = Math.max(45, 1.5 * (gaps[Math.floor(gaps.length / 2)] ?? 17));
          const world = longestStill(s.map((x) => ({ t: x.t, v: x.world })));
          expect(world.ms, `${size}: the farm held still ${world.ms} ms from ${world.at} ms (limit ${Math.round(limit)} ms)`).toBeLessThan(limit);
          // the coins mid-arc: from 80 ms after the first leaves until 450 ms after (the first lands after 560 ms)
          const first = s.find((x) => x.coins)?.t;
          if (first !== undefined) {
            const flight = longestStill(s.filter((x) => x.coins && x.t >= first + 80 && x.t <= first + 450).map((x) => ({ t: x.t, v: x.coins })));
            expect(flight.ms, `${size}: the coins in flight held still ${flight.ms} ms from ${flight.at} ms (limit ${Math.round(limit)} ms)`).toBeLessThan(limit);
          }
          console.log(`sale ${w}x${h} ${size}: nothing moved; longest still: farm ${world.ms} ms, coins ${first === undefined ? 'none' : 'checked'} (limit ${Math.round(limit)} ms)`);
        }
      } finally {
        server.hold(false);
        await ctx.close();
      }
    }, 300_000);
  }
});
