// brain-timelapse.mp4: the public HOW AGENTS THINK page (/brain on the live site) watched for an hour
// in a fresh browser that has never signed in (no cookies, no storage, nothing typed or clicked), one
// screenshot every few seconds, played back in about 20 seconds at 30 fps and checked with
// scripts/demo-video/flashcheck.py. The page only reads (GET /api/brain); nothing is written anywhere.
import { spawnSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import { flashCheck } from '../graph-media/frames';

export const BRAIN_URL = process.env.CONTENT_BRAIN_URL ?? 'https://yolkstreet.25th.dev/brain';
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

export interface TimelapseResult {
  file: string | null;
  frames: number;
  watchedMinutes: number;
  seconds: number;
  flash: { pass: boolean; detail: string } | null;
  note: string;
}

export async function brainTimelapse(outFile: string, work: string, o: { minutes?: number; seconds?: number } = {}): Promise<TimelapseResult> {
  const minutes = o.minutes ?? 60;
  const seconds = o.seconds ?? 20;
  const fps = 30;
  const shots = seconds * fps;
  const every = (minutes * 60_000) / shots;
  const dir = join(work, 'timelapse');
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROME_PATH || undefined });
  let n = 0;
  const started = Date.now();
  try {
    // a fresh context: never signed in, nothing stored
    const context = await browser.newContext({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 });
    const page = await context.newPage();
    await page.goto(BRAIN_URL, { waitUntil: 'domcontentloaded', timeout: 90_000 });
    await page.locator('[data-ui="brain-graphs"]').waitFor({ timeout: 90_000 });
    await pause(3000);
    console.log(`timelapse: watching ${BRAIN_URL} for ${minutes} minutes, a shot every ${(every / 1000).toFixed(1)} s`);
    for (let i = 0; i < shots; i++) {
      const due = started + 3000 + i * every;
      if (due > Date.now()) await pause(due - Date.now());
      await page.screenshot({ path: join(dir, `t-${String(i).padStart(4, '0')}.png`) }).then(
        () => n++,
        () => undefined,
      );
      if (i % 100 === 99) console.log(`timelapse: ${i + 1} of ${shots} shots`);
    }
    await context.close();
  } finally {
    await browser.close();
  }
  const watched = Math.round((Date.now() - started) / 60_000);
  if (n < fps * 5) return { file: null, frames: n, watchedMinutes: watched, seconds: 0, flash: null, note: 'too few screenshots of the page' };
  writeFileSync(join(dir, 'list.txt'), `${Array.from({ length: n }, (_, i) => `file 't-${String(i).padStart(4, '0')}.png'\nduration ${(1 / fps).toFixed(5)}`).join('\n')}\n`);
  const r = spawnSync('ffmpeg', ['-v', 'error', '-y', '-f', 'concat', '-safe', '0', '-i', 'list.txt', '-vf', `fps=${fps},scale=1920:1080:flags=lanczos,format=yuv420p`, '-c:v', 'libx264', '-preset', 'medium', '-crf', '20', '-movflags', '+faststart', outFile], { cwd: dir, stdio: 'inherit' });
  if (r.status !== 0) return { file: null, frames: n, watchedMinutes: watched, seconds: 0, flash: null, note: 'the timelapse did not encode' };
  const flash = flashCheck(outFile);
  if (!flash.pass) {
    rmSync(outFile, { force: true });
    return { file: null, frames: n, watchedMinutes: watched, seconds: n / fps, flash, note: 'the timelapse failed the flash check, so it is left out' };
  }
  return { file: outFile, frames: n, watchedMinutes: watched, seconds: Math.round((n / fps) * 10) / 10, flash, note: `the public /brain page, ${watched} minutes in a fresh browser, ${Math.round((minutes * 60) / seconds)}x speed` };
}
