// HOW AGENTS THINK in a real browser (the built client and the real server, with a day of decision
// traces stored as the graph router stores them; a fresh headless browser each time, nothing kept).
// /brain opens without signing in at every sweep size: the four graphs drawn, the totals, the feed;
// nothing scrolls or is cut off, no two graph nodes overlap and no part covers another. Picking a
// chained decision lights its path through agent-day, node by node in the types' colours, then hands
// off to haggle-round. The Market's HOW AGENTS THINK and the guide's link open it too.
// SCREENSHOTS=1 saves it at 1920x1080 and 390x844 to docs/screenshots.
import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { chromium, type Browser, type Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { GRAPHS } from '@coys/shared';
import { overflowing } from './overflow';
import { sizes } from './sizes';
import { startTestServer, type TestServer } from './server';

const shotsDir = process.env.SHOTS_DIR ?? fileURLToPath(new URL('../docs/screenshots/', import.meta.url));
let server: TestServer;
let browser: Browser;

beforeAll(async () => {
  server = await startTestServer();
  await server.brainRuns();
  browser = await chromium.launch({ headless: true, executablePath: process.env.CHROME_PATH || undefined, args: ['--disable-sync', '--no-first-run', '--disable-extensions'] });
  if (process.env.SCREENSHOTS) mkdirSync(shotsDir, { recursive: true });
}, 120_000);

afterAll(async () => {
  await browser?.close();
  await server?.close();
});

/** Run in the page: graph nodes that overlap each other or leave their graph, and parts of the page that overlap. */
function overlaps(): string[] {
  const out: string[] = [];
  const hit = (a: DOMRect, b: DOMRect) => a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1;
  const graph = document.querySelector<HTMLElement>('[data-ui="brain-graph"]');
  const nodes = [...document.querySelectorAll<HTMLElement>('.brain-node')].map((n) => ({ id: n.dataset.node ?? '', r: n.getBoundingClientRect() }));
  for (let i = 0; i < nodes.length; i++) {
    for (let j = i + 1; j < nodes.length; j++) {
      const a = nodes[i];
      const b = nodes[j];
      if (a && b && hit(a.r, b.r)) out.push(`node ${a.id} overlaps ${b.id}`);
    }
  }
  const box = graph?.getBoundingClientRect();
  if (box) for (const n of nodes) if (n.r.left < box.left - 1 || n.r.right > box.right + 1 || n.r.top < box.top - 1 || n.r.bottom > box.bottom + 1) out.push(`node ${n.id} leaves its graph`);
  const page = document.querySelector('[data-ui="brain-page"]')?.getBoundingClientRect();
  if (page && (page.right > window.innerWidth + 1 || page.bottom > window.innerHeight + 1)) out.push('the page leaves the window');
  const parts = ['brain-line', 'brain-totals', 'brain-graphs', 'brain-graph', 'brain-feed', 'brain-steps', 'brain-chain', 'brain-tabs']
    .map((id) => ({ id, el: [...document.querySelectorAll<HTMLElement>(`[data-ui="${id}"]`)].find((e) => e.offsetParent !== null && getComputedStyle(e).visibility !== 'hidden') }))
    .filter((p): p is { id: string; el: HTMLElement } => Boolean(p.el))
    .map((p) => ({ id: p.id, r: p.el.getBoundingClientRect() }));
  for (let i = 0; i < parts.length; i++) {
    for (let j = i + 1; j < parts.length; j++) {
      const a = parts[i];
      const b = parts[j];
      if (a && b && hit(a.r, b.r)) out.push(`${a.id} overlaps ${b.id}`);
    }
  }
  return out;
}

const vis = (page: Page, sel: string) => page.locator(`${sel} >> visible=true`).first();

describe('HOW AGENTS THINK', () => {
  for (const [w, h, dpr] of sizes([
    [1920, 1080, 1],
    [390, 844, 3],
    [1280, 720, 1],
    [360, 640, 2],
    [768, 1024, 2],
    [1024, 768, 1],
  ] as const)) {
    it(`/brain at ${w}x${h}: graphs, totals and decisions fit, nothing overlaps; a chained decision lights its path and hands off`, async () => {
      const size = `${w}x${h}`;
      const ctx = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: dpr, isMobile: w < 600, hasTouch: w < 600 });
      const page = await ctx.newPage();
      const problems: string[] = [];
      const check = async (what: string) => {
        await page.waitForTimeout(250);
        for (const p of await page.evaluate(overflowing)) problems.push(`${size} ${what}: ${p}`);
        for (const p of await page.evaluate(overlaps)) problems.push(`${size} ${what}: ${p}`);
      };
      try {
        await page.goto(`${server.url}/brain`);
        await page.locator('[data-ui="brain-page"]').waitFor({ timeout: 60_000 });
        await vis(page, '[data-ui="brain-run"]').waitFor({ timeout: 15_000 });
        expect(await page.title()).toBe('How Agents Think: Chickens of Yolk Street (Beta)');
        expect(await page.locator('[data-ui="brain-line"]').innerText()).toMatch(/^AGENT DECISIONS RUN ON SERV REASONING BY OPENSERV THROUGH GRAPH SHARDING GRAPHS/);
        expect(await page.locator('[data-ui="brain-totals"]').innerText()).toMatch(/TODAY 7 DECISIONS \(5 GRAPH, 1 PLAIN, 1 RULES\)/);
        expect(await page.locator('[data-ui="brain-totals"]').innerText()).toMatch(/\d+% OF STEPS RAN AS CODE/);
        expect(await page.locator('.brain-node').count()).toBe(GRAPHS['agent-day'].nodes.length);
        await check('open');
        // each graph draws with no node over another
        for (const g of ['HAGGLE ROUND', 'WEEKLY STRATEGY', 'RIVAL ENTRY', 'AGENT DAY']) {
          await page.locator('[data-ui="brain-graphs"] button', { hasText: g }).click();
          await check(g);
        }
        if (process.env.SCREENSHOTS && (size === '1920x1080' || size === '390x844')) await page.screenshot({ path: `${shotsDir}brain-open-${size}.png`, scale: 'css' });
        // the bakery's OFFER: its path lights node by node in the types' colours, then haggle-round takes over
        await vis(page, '[data-ui="brain-run"]:has-text("YOLK STREET BAKERY"):has-text("THEN HAGGLE ROUND")').click();
        await page.waitForTimeout(300);
        const lit = async () =>
          page.evaluate(() =>
            [...document.querySelectorAll<HTMLElement>('.brain-node')].filter((n) => getComputedStyle(n).backgroundColor !== 'rgb(227, 204, 150)').map((n) => n.dataset.node),
          );
        await expect.poll(lit, { timeout: 5000 }).toEqual(['read_snapshot', 'skip_check', 'regime', 'move', 'route_move', 'fill', 'check_action']);
        expect(await page.evaluate(() => getComputedStyle(document.querySelector('[data-node="regime"]') as Element).backgroundColor)).toBe('rgb(242, 201, 76)');
        expect(await page.evaluate(() => getComputedStyle(document.querySelector('[data-node="fill"]') as Element).backgroundColor)).toBe('rgb(90, 167, 216)');
        // the hand-off: the haggle-round graph, lit along respond and counter
        await page.locator('[data-ui="brain-graph"][data-graph="haggle-round"]').waitFor({ timeout: 5000 });
        await expect.poll(lit, { timeout: 5000 }).toEqual(['margin', 'respond', 'counter', 'clamp']);
        expect(await vis(page, '[data-ui="brain-chain"]').innerText()).toMatch(/AGENT DAY\s+THEN HAGGLE ROUND/);
        await check('handed off');
        if (process.env.SCREENSHOTS && (size === '1920x1080' || size === '390x844')) await page.screenshot({ path: `${shotsDir}brain-handoff-${size}.png`, scale: 'css' });
        // every page of the steps and of the feed fits
        expect(await vis(page, '[data-ui="brain-steps"]').innerText()).toContain('PICKED COUNTER');
        for (const list of ['brain-steps', 'brain-feed']) {
          if (list === 'brain-feed' && w < h) await vis(page, '[data-ui="brain-tabs"] button:has-text("LATEST DECISIONS")').click();
          for (let i = 0; i < 6; i++) {
            const next = page.locator(`[data-ui="${list}"] [data-ui="page-next"]:not([disabled]) >> visible=true`).first();
            if (!(await next.count())) break;
            await next.click();
            await check(`${list} page ${i + 2}`);
          }
        }
        // TITLE leaves for the title
        await page.locator('[data-ui="brain-close"]').click();
        await page.getByText('PLAY', { exact: true }).waitFor({ timeout: 15_000 });
        expect(new URL(page.url()).pathname).toBe('/');
      } finally {
        await ctx.close();
      }
      expect(problems).toEqual([]);
    }, 180_000);
  }

  it('the Market and the guide open it from the farm', async () => {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1 });
    const page = await ctx.newPage();
    try {
      await page.goto(`${server.url}/`);
      await page.getByText('PLAY', { exact: true }).waitFor({ timeout: 60_000 });
      await page.waitForTimeout(800);
      await page.locator('[data-ui="title-sign-in"]').click({ force: true });
      const field = page.getByPlaceholder('FARMER NAME');
      await field.waitFor({ timeout: 15_000 });
      await field.fill('Brina Thinks');
      await field.press('Enter');
      await page.locator('[data-ui="topbar"]').waitFor({ timeout: 60_000 });
      await page.evaluate(() => (window as unknown as { __coysTour?: { end(): void } }).__coysTour?.end());
      await page.locator('[data-ui="market-button"]').click();
      await page.locator('[data-ui="market-page"]').waitFor();
      await page.locator('[data-ui="market-brain"]').click();
      await page.locator('[data-ui="brain-page"]').waitFor();
      expect(await page.locator('[data-ui="brain-close"]').innerText()).toBe('BACK TO THE FARM');
      expect(await page.evaluate(overflowing)).toEqual([]);
      await page.locator('[data-ui="brain-close"]').click();
      await page.locator('[data-ui="brain-page"]').waitFor({ state: 'detached' });
      // the guide's section has the link
      await page.locator('[data-tour="help"]').click();
      await page.locator('[data-ui="guide"]').waitFor();
      // the section list may be in pages: turn them until the section shows
      for (let i = 0; i < 4 && !(await page.locator('[data-tour="guide-agents"] >> visible=true').count()); i++) await vis(page, '[data-ui="guide-nav-pages"] [data-ui="page-next"]').click();
      await vis(page, '[data-tour="guide-agents"]').click();
      // the link sits at the section's end: turn its pages until it shows
      for (let i = 0; i < 4 && !(await page.locator('[data-ui="guide-brain"] >> visible=true').count()); i++) await vis(page, '[data-ui="guide-pages"] [data-ui="page-next"]').click();
      await vis(page, '[data-ui="guide-brain"]').click();
      await page.locator('[data-ui="brain-page"]').waitFor();
    } finally {
      await ctx.close();
    }
  }, 180_000);
});
