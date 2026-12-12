// Shared by the clip makers (clips.ts, scripts/content/haggle.ts): each frame's brightness, the
// filter that leaves out frames Chrome sent half painted, and the flash check on a finished clip.
import { spawnSync } from 'node:child_process';
import { existsSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { REPO } from '../demo-video/local';

/** Each frame's mean luma (0 to 255), from one ffmpeg pass over the frames. */
export function lumas(dir: string, files: string[]): number[] | null {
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

export function flashCheck(mp4: string): { pass: boolean; detail: string } {
  const py = existsSync(join(homedir(), '.coys/demo/venv/bin/python')) ? join(homedir(), '.coys/demo/venv/bin/python') : 'python3';
  const r = spawnSync(py, [join(REPO, 'scripts/demo-video/flashcheck.py'), mp4], { encoding: 'utf8' });
  return { pass: r.status === 0, detail: `${r.stdout ?? ''}${r.stderr ?? ''}`.trim().split('\n').slice(-3).join(' ') };
}

