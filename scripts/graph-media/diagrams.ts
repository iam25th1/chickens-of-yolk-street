// The media kit's diagrams/ folder: each graph and one "how the graphs chain" diagram in the game's
// pico style (its palette and pixel fonts, cream panels, ink edges, blocky shadows; no gradients), as
// SVG and as PNG at 1920x1080 and 3840x2160; build-up frame sequences (one PNG per step, the nodes
// appearing in order); and highlight sequences that light up the path of up to 3 real recorded runs
// per graph (from data/runs/, written by data.ts), one PNG per step at 1920x1080, each sequence with a
// frames.json sidecar (run, step, output, model, cost) for syncing in an edit.
//
//   npx tsx scripts/graph-media/diagrams.ts [--out ~/Documents/coys-graphs-media]
//
// Designs come from packages/shared/src/graphs.ts, so a changed graph redraws itself. Rasterised with
// Playwright's Chromium (CHROME_PATH to use another).
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chromium, type Browser } from 'playwright-core';
import { CHAIN_SENTENCE, GRAPH_NAMES, GRAPHS, type BrainRun, type BrainStep, type GraphDesign, type GraphName, type GraphNode, type NodeType } from '@coys/shared';

const args = process.argv.slice(2);
const opt = (name: string, fallback: string) => (args.includes(name) ? (args[args.indexOf(name) + 1] ?? fallback) : fallback);
const OUT = opt('--out', join(homedir(), 'Documents/coys-graphs-media'));
const REPO = fileURLToPath(new URL('../../', import.meta.url));
const W = 1920;
const H = 1080;

// the game's palette (apps/client/src/styles.css)
export const C = { ink: '#2a160c', cream: '#f6e7c1', creamDeep: '#e3cc96', straw: '#f2c94c', strawDeep: '#d9a63a', barn: '#b8321f', sky: '#5aa7d8', grass: '#5c9e3a', wood: '#8b5a2b', unlitEdge: '#c4a876' };
export const TYPE_COLOUR: Record<NodeType, string> = { script: C.grass, decision: C.straw, agent: C.sky };
export const TYPE_WORD: Record<NodeType, string> = { script: 'CODE', decision: 'JEV DECISION', agent: 'AGENT' };
const PATH_WORD: Record<BrainRun['path'], string> = { graph: 'GRAPH', plain: 'PLAIN SERV', rules: 'RULES' };

const font = (file: string) => readFileSync(join(REPO, 'apps/client/public/fonts', file)).toString('base64');
export const FONTS = `@font-face{font-family:'Silkscreen';src:url(data:font/ttf;base64,${font('silkscreen/Silkscreen-Regular.ttf')}) format('truetype');font-weight:400}
@font-face{font-family:'Silkscreen';src:url(data:font/ttf;base64,${font('silkscreen/Silkscreen-Bold.ttf')}) format('truetype');font-weight:700}
@font-face{font-family:'Pixelify Sans';src:url(data:font/ttf;base64,${font('pixelify-sans/PixelifySans-Variable.ttf')}) format('truetype')}`;

export const esc = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
/** Silkscreen's capitals are about 0.8 of the size wide (a little wider in bold). */
export const textWidth = (s: string, size: number, bold = false): number => s.length * size * (bold ? 0.86 : 0.78);
export function wrap(s: string, size: number, maxW: number, maxLines: number, bold = false): string[] {
  const words = s.split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let cur = '';
  for (const w of words) {
    const next = cur ? `${cur} ${w}` : w;
    if (textWidth(next, size, bold) <= maxW || !cur) cur = next;
    else {
      lines.push(cur);
      cur = w;
    }
  }
  if (cur) lines.push(cur);
  if (lines.length > maxLines) {
    const kept = lines.slice(0, maxLines);
    let last = kept[maxLines - 1] ?? '';
    while (last && textWidth(`${last}...`, size, bold) > maxW) last = last.slice(0, -1);
    kept[maxLines - 1] = `${last.trimEnd()}...`;
    return kept;
  }
  return lines;
}
const text = (x: number, y: number, s: string, o: { size: number; bold?: boolean; fill?: string; anchor?: 'start' | 'middle' | 'end'; family?: 'body' | 'display' }) =>
  `<text x="${x}" y="${y}" font-family="${o.family === 'display' ? "'Pixelify Sans'" : "'Silkscreen'"}" font-size="${o.size}" font-weight="${o.bold ? 700 : 400}" fill="${o.fill ?? C.ink}" text-anchor="${o.anchor ?? 'start'}">${esc(s)}</text>`;

interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}
interface Placed extends Box {
  node: GraphNode;
}

/** Nodes on their grid inside a region: columns left to right, rows top to bottom (row 1 the main line). */
function place(g: GraphDesign, region: Box, scale = 1): Placed[] {
  const cols = Math.max(...g.nodes.map((n) => n.col)) + 1;
  const rows = [...new Set(g.nodes.map((n) => n.row))].sort();
  const rowSpan = Math.max(1, Math.max(...rows) - Math.min(...rows) + 1);
  const colW = region.w / cols;
  const nodeW = Math.min(250 * scale, colW * 0.8);
  const nodeH = 132 * scale;
  const rowH = Math.min(region.h / rowSpan, nodeH * 1.75);
  const top = region.y + (region.h - rowH * rowSpan) / 2;
  const minRow = Math.min(...rows);
  return g.nodes.map((node) => ({ node, w: nodeW, h: nodeH, x: region.x + node.col * colW + (colW - nodeW) / 2, y: top + (node.row - minRow) * rowH + (rowH - nodeH) / 2 }));
}

const arrowHead = (x: number, y: number, dir: 'right' | 'up' | 'down', colour: string, s = 12) => {
  const pts = dir === 'right' ? `${x},${y} ${x - s},${y - s * 0.7} ${x - s},${y + s * 0.7}` : dir === 'up' ? `${x},${y} ${x - s * 0.7},${y + s} ${x + s * 0.7},${y + s}` : `${x},${y} ${x - s * 0.7},${y - s} ${x + s * 0.7},${y - s}`;
  return `<polygon points="${pts}" fill="${colour}"/>`;
};

const label = (x: number, y: number, s: string, size = 14) => {
  const w = textWidth(s, size) + 16;
  return `<rect x="${x - w / 2}" y="${y - size}" width="${w}" height="${size + 12}" fill="${C.cream}" stroke="${C.ink}" stroke-width="3"/>${text(x, y + 2, s, { size, anchor: 'middle' })}`;
};

/** One edge, routed on the grid: straight along a row, an elbow between rows, or under the row when nodes stand between. */
function edge(placed: Placed[], from: string, to: string, when: string | undefined, o: { lit: boolean; scale: number }): string {
  const a = placed.find((p) => p.node.id === from);
  const b = placed.find((p) => p.node.id === to);
  if (!a || !b) return '';
  const colour = o.lit ? C.ink : C.unlitEdge;
  const sw = o.lit ? 6 * o.scale : 4 * o.scale;
  const line = (pts: [number, number][]) => `<polyline points="${pts.map((p) => p.join(',')).join(' ')}" fill="none" stroke="${colour}" stroke-width="${sw}" stroke-linejoin="miter"/>`;
  const ax = a.x + a.w;
  const ay = a.y + a.h / 2;
  const bx = b.x;
  const by = b.y + b.h / 2;
  const between = placed.some((p) => p !== a && p !== b && p.node.row === a.node.row && p.node.col > a.node.col && p.node.col < b.node.col);
  const size = Math.round(14 * Math.max(0.8, o.scale));
  if (a.node.row === b.node.row && between) {
    const laneY = Math.max(...placed.map((p) => p.y + p.h)) + 34 * o.scale;
    const sx = a.x + a.w / 2;
    const ex = b.x + b.w / 2;
    return line([[sx, a.y + a.h], [sx, laneY], [ex, laneY], [ex, b.y + b.h + 12 * o.scale]]) + arrowHead(ex, b.y + b.h, 'up', colour, 12 * o.scale) + (when ? label((sx + ex) / 2, laneY + 6, when.toUpperCase(), size) : '');
  }
  if (Math.abs(ay - by) < 1) return line([[ax, ay], [bx - 12 * o.scale, by]]) + arrowHead(bx, by, 'right', colour, 12 * o.scale) + (when ? label((ax + bx) / 2, ay - 18 * o.scale, when.toUpperCase(), size) : '');
  const mx = (ax + bx) / 2;
  return line([[ax, ay], [mx, ay], [mx, by], [bx - 12 * o.scale, by]]) + arrowHead(bx, by, 'right', colour, 12 * o.scale) + (when ? label(mx, (ay + by) / 2 + 4, when.toUpperCase(), size) : '');
}

type NodeLook = 'full' | 'unlit' | 'current' | 'hidden';

function nodeSvg(p: Placed, look: NodeLook, scale: number): string {
  if (look === 'hidden') return '';
  const n = p.node;
  const fill = look === 'unlit' ? C.creamDeep : TYPE_COLOUR[n.type];
  const s = scale;
  const shadow = `<rect x="${p.x + 8 * s}" y="${p.y + 8 * s}" width="${p.w}" height="${p.h}" fill="${C.ink}"/>`;
  const body = `<rect x="${p.x}" y="${p.y}" width="${p.w}" height="${p.h}" fill="${fill}" stroke="${look === 'current' ? C.barn : C.ink}" stroke-width="${(look === 'current' ? 8 : 4) * s}"/>`;
  const stripe = look === 'unlit' ? `<rect x="${p.x + 4 * s}" y="${p.y + 4 * s}" width="${p.w - 8 * s}" height="${10 * s}" fill="${TYPE_COLOUR[n.type]}"/>` : '';
  const labelSize = Math.round(20 * s);
  const lines = wrap(n.label, labelSize, p.w - 20 * s, 2, true);
  const labelY = p.y + 40 * s;
  const title = lines.map((l, i) => text(p.x + p.w / 2, labelY + i * (labelSize + 6 * s), l, { size: labelSize, bold: true, anchor: 'middle' })).join('');
  const small = Math.round(13 * s);
  const model = n.type === 'script' ? 'no model' : n.type === 'decision' ? (n.model ?? 'jev-latest') : `${n.model ?? ''}${n.effort ? `, ${n.effort}` : ''}`;
  const meta = text(p.x + p.w / 2, p.y + p.h - 34 * s, TYPE_WORD[n.type], { size: small, bold: true, anchor: 'middle' }) + text(p.x + p.w / 2, p.y + p.h - 14 * s, model, { size: small, anchor: 'middle' });
  return shadow + body + stripe + title + meta;
}

function frame(inner: string, o: { title: string; sub: string; legend?: boolean; caption?: string[] }): string {
  const legend = o.legend
    ? (() => {
        let x = 70;
        return (['script', 'decision', 'agent'] as NodeType[])
          .map((t) => {
            const words = t === 'script' ? 'SCRIPT: CODE, NO MODEL' : t === 'decision' ? 'DECISION: JEV' : 'AGENT: ITS OWN MODEL';
            const out = `<rect x="${x}" y="${H - 74}" width="34" height="34" fill="${TYPE_COLOUR[t]}" stroke="${C.ink}" stroke-width="4"/>${text(x + 48, H - 48, words, { size: 16, bold: true })}`;
            x += 48 + textWidth(words, 16, true) + 70;
            return out;
          })
          .join('');
      })()
    : '';
  const caption = o.caption?.length
    ? `<rect x="40" y="${H - 168}" width="${W - 80}" height="128" fill="${C.cream}" stroke="${C.ink}" stroke-width="5"/>` + o.caption.map((l, i) => text(66, H - 128 + i * 34, l, { size: i === 0 ? 22 : 20, bold: i === 0 })).join('')
    : '';
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" shape-rendering="crispEdges"><defs><style>${FONTS}</style></defs>
<rect width="${W}" height="${H}" fill="${C.cream}"/>
<rect x="12" y="12" width="${W - 24}" height="${H - 24}" fill="none" stroke="${C.ink}" stroke-width="8"/>
${text(60, 104, o.title, { size: 64, family: 'display', bold: true })}
${text(62, 146, o.sub, { size: 20 })}
${text(W - 60, 70, 'GRAPH SHARDING ON SERV REASONING', { size: 16, bold: true, anchor: 'end', fill: C.wood })}
${text(W - 60, 96, 'CHICKENS OF YOLK STREET', { size: 16, anchor: 'end', fill: C.wood })}
${inner}${legend}${caption}</svg>`;
}

export function graphSvg(name: GraphName, o: { visible?: Set<string>; lit?: string[]; current?: string | null; extra?: { id: string; label: string; type: NodeType; model: string; after: string | null } | null; caption?: string[]; bare?: boolean } = {}): string {
  const g = GRAPHS[name];
  const region: Box = o.caption ? { x: 70, y: o.extra ? 160 : 190, w: W - 140, h: o.extra ? 520 : 620 } : { x: 70, y: 200, w: W - 140, h: 700 };
  const placed = place(g, region);
  const lit = new Set(o.lit ?? []);
  const highlighting = Boolean(o.lit);
  const visible = (id: string) => !o.visible || o.visible.has(id);
  const litEdge = (from: string, to: string) => {
    if (!highlighting) return true;
    const order = o.lit ?? [];
    const i = order.indexOf(from);
    return i >= 0 && order[i + 1] === to;
  };
  const edges = g.edges
    .filter((e) => visible(e.from) && visible(e.to))
    .map((e) => edge(placed, e.from, e.to, e.when, { lit: litEdge(e.from, e.to), scale: 1 }))
    .join('');
  const nodes = placed
    .map((p) => {
      if (!visible(p.node.id)) return nodeSvg(p, 'hidden', 1);
      if (!highlighting) return nodeSvg(p, 'full', 1);
      return nodeSvg(p, p.node.id === o.current ? 'current' : lit.has(p.node.id) ? 'full' : 'unlit', 1);
    })
    .join('');
  // a plain SERV call or the rules, drawn beside the graph when a recorded run took that path
  let extra = '';
  if (o.extra) {
    const last = placed[placed.length - 1] as Placed;
    const below = Math.max(...placed.map((p) => p.y + p.h)) + 80;
    const box: Placed = { node: { id: o.extra.id, type: o.extra.type, label: o.extra.label, model: o.extra.model, effort: null, does: '', why: '', col: 0, row: 2 }, w: last.w, h: last.h, x: last.x, y: Math.min(below, H - 190 - last.h - 12) };
    const look: NodeLook = o.current === o.extra.id ? 'current' : lit.has(o.extra.id) ? 'full' : 'unlit';
    const from = placed.find((p) => p.node.id === o.extra?.after);
    const colour = lit.has(o.extra.id) ? C.ink : C.unlitEdge;
    if (from) extra += `<polyline points="${from.x + from.w / 2},${from.y + from.h} ${from.x + from.w / 2},${box.y + box.h / 2} ${box.x - 12},${box.y + box.h / 2}" fill="none" stroke="${colour}" stroke-width="6"/>${arrowHead(box.x, box.y + box.h / 2, 'right', colour)}${label((from.x + from.w / 2 + box.x) / 2, box.y + box.h / 2 - 18, o.extra.id === 'plain' ? 'FALLBACK: ONE PLAIN CALL' : 'FALLBACK: THE RULES')}`;
    extra += nodeSvg(box, look, 1);
  }
  // bare: the graph alone (no title, legend or frame), cropped to its nodes, for a layout of its own
  if (o.bare) {
    const top = Math.min(...placed.map((p) => p.y)) - 70;
    const bottom = Math.max(...placed.map((p) => p.y + p.h)) + 80;
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="40 ${top} ${W - 80} ${bottom - top}" shape-rendering="crispEdges"><defs><style>${FONTS}</style></defs>${edges + nodes}</svg>`;
  }
  const counts = (['script', 'decision', 'agent'] as NodeType[]).map((t) => `${g.nodes.filter((n) => n.type === t).length} ${t}`).join(', ');
  return frame(edges + nodes + extra, { title: g.title, sub: `${g.blurb.toUpperCase()}  ${g.nodes.length} STEPS: ${counts.toUpperCase()}.`, legend: !o.caption, caption: o.caption });
}

/** The four graphs in bands, with the hand-offs between them (no line crosses another or a band). */
function chainSvg(): string {
  const scale = 0.62;
  const bands: Record<GraphName, Box> = {
    'agent-day': { x: 280, y: 196, w: 1580, h: 240 },
    'haggle-round': { x: 1000, y: 494, w: 540, h: 200 },
    'weekly-strategy': { x: 70, y: 786, w: 820, h: 160 },
    'rival-entry': { x: 1270, y: 776, w: 590, h: 180 },
  };
  let inner = '';
  const placedBy = {} as Record<GraphName, Placed[]>;
  for (const g of GRAPH_NAMES) {
    const b = bands[g];
    inner += `<rect x="${b.x - 16}" y="${b.y - 10}" width="${b.w + 32}" height="${b.h + 16}" fill="none" stroke="${C.wood}" stroke-width="3" stroke-dasharray="10 8"/>${text(b.x - 6, b.y + 12, GRAPHS[g].title, { size: 16, bold: true, fill: C.wood })}`;
    placedBy[g] = place(GRAPHS[g], { x: b.x, y: b.y + 18, w: b.w, h: b.h - 18 }, scale);
    inner += GRAPHS[g].edges.map((e) => edge(placedBy[g], e.from, e.to, undefined, { lit: true, scale })).join('');
    inner += placedBy[g].map((p) => nodeSvg(p, 'full', scale)).join('');
  }
  const pillW = (s: string) => textWidth(s, 15, true) + 30;
  const pill = (x: number, y: number, s: string) => {
    const w = pillW(s);
    return `<rect x="${x + 6}" y="${y + 6}" width="${w}" height="40" fill="${C.ink}"/><rect x="${x}" y="${y}" width="${w}" height="40" fill="${C.cream}" stroke="${C.ink}" stroke-width="4"/>${text(x + w / 2, y + 27, s, { size: 15, bold: true, anchor: 'middle' })}`;
  };
  const at = (g: GraphName, id: string) => placedBy[g].find((p) => p.node.id === id) as Placed;
  /** A hand-off line; its last segment runs in `dir`, and the arrow head sits on the last point. */
  const route = (pts: [number, number][], dir: 'right' | 'up' | 'down') => {
    const last = pts[pts.length - 1] as [number, number];
    const end: [number, number] = dir === 'right' ? [last[0] - 12, last[1]] : dir === 'up' ? [last[0], last[1] + 12] : [last[0], last[1] - 12];
    return `<polyline points="${[...pts.slice(0, -1), end].map((p) => p.join(',')).join(' ')}" fill="none" stroke="${C.barn}" stroke-width="6"/>${arrowHead(last[0], last[1], dir, C.barn)}`;
  };
  const mid = (p: Placed) => p.y + p.h / 2;
  // the day close starts agent-day, and rival-entry
  const day0 = at('agent-day', 'read_snapshot');
  const ent0 = at('rival-entry', 'signals');
  inner += pill(52, mid(day0) - 20, 'DAY CLOSE');
  inner += route([[52 + pillW('DAY CLOSE'), mid(day0)], [day0.x, mid(day0)]], 'right');
  const close2 = ent0.x - pillW('DAY CLOSE') - 60;
  inner += pill(close2, mid(ent0) - 20, 'DAY CLOSE');
  inner += route([[close2 + pillW('DAY CLOSE'), mid(ent0)], [ent0.x, mid(ent0)]], 'right');
  // an OFFER becomes a card on a player's farm; the player's counter runs haggle-round
  const check = at('agent-day', 'check_action');
  const margin = at('haggle-round', 'margin');
  const cardText = 'OFFER BECOMES A CARD';
  const cx = Math.min(check.x + check.w / 2, W - 40 - pillW(cardText) / 2);
  const cardY = 540;
  inner += route([[check.x + check.w / 2, check.y + check.h], [check.x + check.w / 2, cardY - 30], [cx, cardY - 30], [cx, cardY]], 'down');
  inner += pill(cx - pillW(cardText) / 2, cardY, cardText);
  const laneY = 738;
  inner += route([[cx, cardY + 46], [cx, laneY], [margin.x - 36, laneY], [margin.x - 36, mid(margin)], [margin.x, mid(margin)]], 'right');
  inner += label((cx + margin.x) / 2, laneY + 6, 'A PLAYER COUNTERS', 15);
  // each agent's weekly note is read by its next days
  const note = at('weekly-strategy', 'store_note');
  const gapY = 466;
  inner += route([[note.x + note.w, mid(note)], [940, mid(note)], [940, gapY], [day0.x + day0.w / 2, gapY], [day0.x + day0.w / 2, day0.y + day0.h]], 'up');
  inner += label(640, gapY + 6, 'NOTE READ BY ITS NEXT DAYS', 15);
  const sentence = wrap(CHAIN_SENTENCE.toUpperCase(), 16, W - 140, 2);
  inner += sentence.map((l, i) => text(70, H - 66 + i * 26, l, { size: 16 })).join('');
  return frame(inner, { title: 'HOW THE GRAPHS CHAIN', sub: 'FOUR GRAPHS, ONE STREET: A DAY CLOSE, A CARD, A COUNTER, A WEEKLY NOTE.' });
}

async function rasterise(browser: Browser, svg: string, file: string, scale: 1 | 2): Promise<void> {
  const page = await browser.newPage({ viewport: { width: W, height: H }, deviceScaleFactor: scale });
  try {
    await page.setContent(`<!doctype html><html><body style="margin:0;background:${C.cream}">${svg}</body></html>`);
    await page.evaluate(() => (globalThis as unknown as { document: { fonts: { ready: Promise<unknown> } } }).document.fonts.ready);
    await page.screenshot({ path: file, clip: { x: 0, y: 0, width: W, height: H } });
  } finally {
    await page.close();
  }
}

/** Up to n recorded runs of a graph, newest first, preferring real runs through the graph, then manual ones, then plain SERV, then the rules; one per agent. */
function pickRuns(name: GraphName, n = 3): BrainRun[] {
  const dir = join(OUT, 'data', 'runs');
  if (!existsSync(dir)) return [];
  const all = readdirSync(dir)
    .filter((f) => f.endsWith('.json'))
    .map((f) => JSON.parse(readFileSync(join(dir, f), 'utf8')) as BrainRun)
    .filter((r) => r.graph === name && r.steps.length > 0)
    .sort((a, b) => b.at - a.at);
  const out: BrainRun[] = [];
  // real runs through the graph first, then manual ones (a burst, a replay), then plain SERV, then the rules
  const manual = (r: BrainRun) => r.why.startsWith('MANUAL REPLAY') || r.why.startsWith('manual burst');
  const tiers = [all.filter((x) => x.path === 'graph' && !manual(x)), all.filter((x) => x.path === 'graph' && manual(x)), all.filter((x) => x.path === 'plain'), all.filter((x) => x.path === 'rules')];
  for (const tier of tiers) {
    for (const r of tier) {
      if (out.length >= n) break;
      if (out.some((o) => o.agent === r.agent)) continue;
      out.push(r);
    }
  }
  return out;
}

export const usdText = (s: BrainStep): string => {
  const usd = s.usd ?? 0;
  return s.type === 'script' ? 'free' : usd === 0 ? '0 USD' : `${usd < 0.0001 ? '<0.0001' : usd.toFixed(4)} USD${s.estimated ? ' (share of the run)' : ''}`;
};

async function main(): Promise<void> {
  const dir = join(OUT, 'diagrams');
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROME_PATH || undefined });
  const made: string[] = [];
  try {
    // the stills
    const stills: [string, string][] = [...GRAPH_NAMES.map((g): [string, string] => [g, graphSvg(g)]), ['chain', chainSvg()]];
    for (const [name, svg] of stills) {
      writeFileSync(join(dir, `${name}.svg`), svg);
      await rasterise(browser, svg, join(dir, `${name}-1920x1080.png`), 1);
      await rasterise(browser, svg, join(dir, `${name}-3840x2160.png`), 2);
      made.push(`${name}.svg`, `${name}-1920x1080.png`, `${name}-3840x2160.png`);
    }
    // build-up: the nodes appearing in order
    for (const g of GRAPH_NAMES) {
      const seq = join(dir, 'build-up', g);
      mkdirSync(seq, { recursive: true });
      const ids = GRAPHS[g].nodes.map((n) => n.id);
      for (let k = 1; k <= ids.length; k++) await rasterise(browser, graphSvg(g, { visible: new Set(ids.slice(0, k)) }), join(seq, `${String(k).padStart(2, '0')}-${ids[k - 1]}.png`), 1);
      made.push(`build-up/${g}/ (${ids.length} frames)`);
    }
    // highlights: real recorded runs, step by step
    for (const g of GRAPH_NAMES) {
      const runs = pickRuns(g);
      for (const [i, run] of runs.entries()) {
        const seq = join(dir, 'highlight', g, `run-${i + 1}-${run.path}`);
        mkdirSync(seq, { recursive: true });
        const design = new Set(GRAPHS[g].nodes.map((n) => n.id));
        const outside = run.steps.find((s) => !design.has(s.node));
        const extra = outside
          ? { id: outside.node, label: outside.node === 'plain' ? 'PLAIN SERV CALL' : 'RULE STRATEGY', type: outside.type, model: outside.model ?? 'no model', after: [...run.steps].reverse().find((s) => design.has(s.node))?.node ?? null }
          : null;
        const head = `${g.toUpperCase()}  ${run.agent.toUpperCase()}  DAY ${run.day}  PATH ${PATH_WORD[run.path]}  ${run.ms ? `${(run.ms / 1000).toFixed(1)} S` : ''}  ${run.usd ? `${run.usd.toFixed(4)} USD` : ''}`.replace(/\s+/g, ' ').trim();
        const frames: { file: string; step: number; node: string | null; type: string | null; model: string | null; out: string | null; usd: number | null }[] = [];
        const lit: string[] = [];
        const f0 = '00-start.png';
        await rasterise(browser, graphSvg(g, { lit: [], current: null, extra, caption: [head, wrap(`WHY: ${run.why}`.toUpperCase(), 18, W - 140, 1)[0] ?? ''] }), join(seq, f0), 1);
        frames.push({ file: f0, step: 0, node: null, type: null, model: null, out: null, usd: null });
        for (const [k, s] of run.steps.entries()) {
          lit.push(s.node);
          const file = `${String(k + 1).padStart(2, '0')}-${s.node}.png`;
          const stepLine = `STEP ${k + 1}/${run.steps.length}  ${s.node.toUpperCase()}  ${TYPE_WORD[s.type]}${s.model ? `, ${s.model}` : ''}  ${usdText(s)}`;
          await rasterise(browser, graphSvg(g, { lit: [...lit], current: s.node, extra, caption: [head, ...wrap(`${stepLine}: ${s.out}`.toUpperCase(), 18, W - 140, 2)] }), join(seq, file), 1);
          frames.push({ file, step: k + 1, node: s.node, type: s.type, model: s.model, out: s.out, usd: s.usd });
        }
        writeFileSync(join(seq, 'frames.json'), `${JSON.stringify({ graph: g, run: { id: run.id, at: new Date(run.at).toISOString(), day: run.day, agent: run.agent, path: run.path, why: run.why, summary: run.summary, ms: run.ms, usd: run.usd, tokens: run.tokens, chainedFrom: run.chainedFrom }, frames }, null, 1)}\n`);
        made.push(`highlight/${g}/run-${i + 1}-${run.path}/ (${frames.length} frames)`);
      }
      if (!runs.length) made.push(`highlight/${g}/ none: no recorded run yet`);
    }
  } finally {
    await browser.close();
  }
  console.log(`diagrams: ${made.length} items in ${dir}\n  ${made.join('\n  ')}`);
}

// run as a script (the content packs import the drawing helpers above)
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
