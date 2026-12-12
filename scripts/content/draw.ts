// The content pack's pictures, in the game's pico look (cream panels, barn-red stamps with straw
// titles, ink edges and blocky shadows, Silkscreen and Pixelify Sans, the logo), the same palette and
// step colours as HOW AGENTS THINK and the docs/graphs diagrams: script green, decision gold, agent
// blue. No gradients. Each picture is drawn as a page and rasterised with Playwright's Chromium at
// 1920x1080 and 1080x1350.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Browser } from 'playwright-core';
import { GRAPHS, type BrainRun, type BrainStep, type GraphName, type NodeType } from '@coys/shared';
import { C, FONTS, TYPE_COLOUR, TYPE_WORD, esc, graphSvg, textWidth, usdText, wrap } from '../graph-media/diagrams';
import { REPO } from '../demo-video/local';
import { CRASH_PRICE, NORMAL_PRICE, REGIMES, fillPrice, type CodeVsModel, type Flow, type Haggle, type Note, type PricePoint, type Regime, type RegimeCall, type Spend } from './period';

export type Size = 'wide' | 'tall';
export const SIZES: Record<Size, { w: number; h: number; suffix: string }> = { wide: { w: 1920, h: 1080, suffix: '1920x1080' }, tall: { w: 1080, h: 1350, suffix: '1080x1350' } };
const K = { ...C, barnDeep: '#7f2215', grassDeep: '#3d7426', terracotta: '#c8693f' };

const fontData = (file: string) => readFileSync(join(REPO, 'apps/client/public/fonts', file)).toString('base64');
/** 'Quote': Pixelify Sans for words, with Silkscreen's digits and $ (Pixelify's 5, 8 and 0 read as S, B and O at these sizes). */
const QUOTE_FONT = `@font-face{font-family:'Quote';src:url(data:font/ttf;base64,${fontData('pixelify-sans/PixelifySans-Variable.ttf')}) format('truetype')}
@font-face{font-family:'Quote';src:url(data:font/ttf;base64,${fontData('silkscreen/Silkscreen-Regular.ttf')}) format('truetype');unicode-range:U+0024,U+0030-0039}`;

const LOGO = `data:image/png;base64,${readFileSync(join(REPO, 'apps/client/public/assets/sprites/28-logo.png')).toString('base64')}`;
/** The logo's idle frame (1024x384 at 0,384 of its sheet), drawn at a width. */
const logo = (w: number) => {
  const k = w / 1024;
  return `<div class="logo" style="width:${w}px;height:${Math.round(384 * k)}px;background-size:${Math.round(4096 * k)}px auto;background-position:0 -${Math.round(384 * k)}px"></div>`;
};

export const hhmm = (ms: number): string => new Date(ms).toISOString().slice(11, 16);
export const coins = (x: number): string => x.toFixed(2);
export const money = (x: number): string => (x >= 0.1 ? `$${x.toFixed(2)}` : x >= 0.01 ? `$${x.toFixed(3)}` : `$${x.toFixed(4)}`);
const n = (x: number): string => x.toLocaleString('en-US');
const up = (s: string): string => esc(s.toUpperCase());

export interface Chrome {
  title: string;
  sub: string;
  /** the footer's right side: the pack and its period */
  stamp: string;
}

function page(size: Size, body: string, o: Chrome): string {
  const { w, h } = SIZES[size];
  const tall = size === 'tall';
  return `<!doctype html><html><head><meta charset="utf-8"><style>${FONTS}${QUOTE_FONT}
*{box-sizing:border-box;margin:0;padding:0}
body{width:${w}px;height:${h}px;background:${K.cream};color:${K.ink};font-family:'Silkscreen',monospace;overflow:hidden;position:relative}
.frame{position:absolute;inset:14px;border:8px solid ${K.ink};display:flex;flex-direction:column;padding:${tall ? '26px 30px 18px' : '24px 36px 18px'}}
.top{display:flex;align-items:center;justify-content:space-between;gap:24px;flex:none${tall ? ';flex-direction:column-reverse;align-items:flex-start;gap:14px' : ''}}
.logo{flex:none;background-image:url(${LOGO});background-repeat:no-repeat;image-rendering:pixelated}
.stamp{display:inline-block;background:${K.barn};color:${K.straw};font-family:'Pixelify Sans',monospace;font-weight:700;font-size:${tall ? 58 : 66}px;line-height:1;padding:12px 24px 18px;letter-spacing:2px;box-shadow:0 0 0 5px ${K.ink},inset 0 -8px 0 ${K.barnDeep},inset 0 4px 0 ${K.terracotta},9px 9px 0 5px ${K.ink};text-shadow:4px 4px 0 ${K.ink}}
.sub{font-size:${tall ? 19 : 21}px;font-weight:700;margin-top:${tall ? 16 : 20}px;line-height:1.45;flex:none}
.main{flex:1;min-height:0;margin-top:${tall ? 22 : 24}px;position:relative}
.panel{background:${K.cream};box-shadow:0 0 0 5px ${K.ink},8px 8px 0 5px ${K.ink}}
.foot{flex:none;display:flex;justify-content:space-between;gap:16px;font-size:${tall ? 13 : 15}px;font-weight:700;color:${K.wood};margin-top:14px${tall ? ';flex-direction:column;gap:4px' : ''}}
.big{font-family:'Quote','Pixelify Sans',monospace;font-weight:700;line-height:1}
.num{font-family:'Silkscreen',monospace;font-weight:700;line-height:1}
.chip{display:inline-block;width:22px;height:22px;box-shadow:0 0 0 3px ${K.ink};vertical-align:-4px;margin-right:10px;flex:none}
svg{display:block}
</style></head><body><div class="frame">
<div class="top"><div><div class="stamp">${up(o.title)}</div></div>${logo(tall ? 300 : 330)}</div>
<div class="sub">${up(o.sub)}</div>
<div class="main">${body}</div>
<div class="foot"><span>CHICKENS OF YOLK STREET | GRAPH SHARDING ON SERV REASONING</span><span>${up(o.stamp)}</span></div>
</div></body></html>`;
}

export async function rasterise(browser: Browser, html: string, size: Size, file: string): Promise<void> {
  const { w, h } = SIZES[size];
  const p = await browser.newPage({ viewport: { width: w, height: h }, deviceScaleFactor: 1 });
  try {
    await p.setContent(html);
    await p.evaluate(() => (globalThis as unknown as { document: { fonts: { ready: Promise<unknown> } } }).document.fonts.ready);
    await p.screenshot({ path: file, clip: { x: 0, y: 0, width: w, height: h } });
  } finally {
    await p.close();
  }
}

// ---- a small flow-chart kit: boxes on ranks and lanes, elbow edges (left to right, or top to bottom) --

export interface FlowBox {
  id: string;
  rank: number;
  lane: number;
  fill: string;
  stripe?: string;
  title: string;
  big?: string;
  sub?: string;
  /** lit (full colour), dim (unlit: cream-deep with its colour as a stripe) or current (a barn-red edge) */
  look?: 'lit' | 'dim' | 'current';
}
export interface FlowEdge {
  from: string;
  to: string;
  label?: string;
  lit?: boolean;
}

export function flowSvg(boxes: FlowBox[], edges: FlowEdge[], o: { across: boolean; w: number; h: number; boxW: number; boxH: number }): string {
  const ranks = Math.max(...boxes.map((b) => b.rank)) + 1;
  const lanes = Math.max(...boxes.map((b) => b.lane)) + 1;
  const pos = (b: FlowBox) => {
    const along = (o.across ? o.w : o.h) / ranks;
    const side = (o.across ? o.h : o.w) / lanes;
    const a = b.rank * along + (along - (o.across ? o.boxW : o.boxH)) / 2;
    const s = b.lane * side + (side - (o.across ? o.boxH : o.boxW)) / 2;
    return o.across ? { x: a, y: s } : { x: s, y: a };
  };
  const at = new Map(boxes.map((b) => [b.id, pos(b)]));
  let svg = '';
  for (const e of edges) {
    const a = at.get(e.from);
    const b = at.get(e.to);
    if (!a || !b) continue;
    const colour = e.lit === false ? K.unlitEdge : K.ink;
    const sw = e.lit === false ? 4 : 6;
    let pts: [number, number][];
    let head: string;
    if (o.across) {
      const ax = a.x + o.boxW;
      const ay = a.y + o.boxH / 2;
      const bx = b.x;
      const by = b.y + o.boxH / 2;
      const mx = (ax + bx) / 2;
      pts = [[ax, ay], [mx, ay], [mx, by], [bx - 12, by]];
      head = `<polygon points="${bx},${by} ${bx - 13},${by - 9} ${bx - 13},${by + 9}" fill="${colour}"/>`;
    } else {
      const ax = a.x + o.boxW / 2;
      const ay = a.y + o.boxH;
      const bx = b.x + o.boxW / 2;
      const by = b.y;
      const my = (ay + by) / 2;
      pts = [[ax, ay], [ax, my], [bx, my], [bx, by - 12]];
      head = `<polygon points="${bx},${by} ${bx - 9},${by - 13} ${bx + 9},${by - 13}" fill="${colour}"/>`;
    }
    svg += `<polyline points="${pts.map((p) => p.join(',')).join(' ')}" fill="none" stroke="${colour}" stroke-width="${sw}" stroke-linejoin="miter"/>${head}`;
    if (e.label) {
      const [lx, ly] = o.across ? [(pts[1]?.[0] ?? 0), ((pts[1]?.[1] ?? 0) + (pts[2]?.[1] ?? 0)) / 2] : [((pts[1]?.[0] ?? 0) + (pts[2]?.[0] ?? 0)) / 2, pts[1]?.[1] ?? 0];
      const lw = textWidth(e.label, 14, true) + 16;
      svg += `<rect x="${lx - lw / 2}" y="${ly - 14}" width="${lw}" height="26" fill="${K.cream}" stroke="${K.ink}" stroke-width="3"/><text x="${lx}" y="${ly + 5}" font-family="Silkscreen" font-weight="700" font-size="14" text-anchor="middle" fill="${K.ink}">${esc(e.label)}</text>`;
    }
  }
  for (const b of boxes) {
    const p = at.get(b.id) as { x: number; y: number };
    const look = b.look ?? 'lit';
    const fill = look === 'dim' ? K.creamDeep : b.fill;
    const stroke = look === 'current' ? K.barn : K.ink;
    const sw = look === 'current' ? 8 : 4;
    svg += `<rect x="${p.x + 8}" y="${p.y + 8}" width="${o.boxW}" height="${o.boxH}" fill="${K.ink}"/><rect x="${p.x}" y="${p.y}" width="${o.boxW}" height="${o.boxH}" fill="${fill}" stroke="${stroke}" stroke-width="${sw}"/>`;
    if (b.stripe || look === 'dim') svg += `<rect x="${p.x + 4}" y="${p.y + 4}" width="${o.boxW - 8}" height="10" fill="${b.stripe ?? b.fill}"/>`;
    const small = o.boxH < 100;
    const titleSize = o.boxH < 120 ? 14 : 16;
    const lines = wrap(b.title.toUpperCase(), titleSize, o.boxW - 22, small ? 1 : 2, true);
    lines.forEach((l, i) => {
      svg += `<text x="${p.x + o.boxW / 2}" y="${p.y + (small ? 28 : 34) + i * (titleSize + 6)}" font-family="Silkscreen" font-weight="700" font-size="${titleSize}" text-anchor="middle" fill="${K.ink}">${esc(l)}</text>`;
    });
    if (b.big) svg += `<text x="${p.x + o.boxW / 2}" y="${p.y + o.boxH - (b.sub ? (small ? 25 : 34) : small ? 14 : 18)}" font-family="Silkscreen" font-weight="700" font-size="${small ? 26 : o.boxH < 120 ? 30 : 36}" text-anchor="middle" fill="${K.ink}">${esc(b.big)}</text>`;
    if (b.sub) svg += `<text x="${p.x + o.boxW / 2}" y="${p.y + o.boxH - (small ? 8 : 13)}" font-family="Silkscreen" font-size="12" text-anchor="middle" fill="${K.ink}">${esc(b.sub.toUpperCase())}</text>`;
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${o.w + 16}" height="${o.h + 16}" viewBox="-4 -4 ${o.w + 16} ${o.h + 16}" shape-rendering="crispEdges">${svg}</svg>`;
}

// ---- 1. agent of the day ------------------------------------------------------------------------

const nodeLabel = (g: GraphName, id: string): string => GRAPHS[g].nodes.find((x) => x.id === id)?.label ?? id.toUpperCase();

const stepCost = (s: BrainStep): string => (s.type === 'script' ? 'FREE' : `${money(s.usd ?? 0)}${s.estimated ? '*' : ''}`);

function stepRows(run: BrainRun, size: Size): string {
  const tall = size === 'tall';
  const rows = run.steps
    .map(
      (s: BrainStep, i: number) => `<div style="display:flex;align-items:center;gap:14px;padding:${tall ? 7 : 6}px 16px;${i ? `border-top:3px solid ${K.creamDeep}` : ''}">
<span class="chip" style="background:${TYPE_COLOUR[s.type]}"></span>
<span style="flex:none;width:${tall ? 230 : 290}px;font-weight:700;font-size:${tall ? 14 : 16}px;line-height:1.3">${String(i + 1)}. ${esc(nodeLabel(run.graph, s.node))}<br><span style="font-weight:400;font-size:12px;color:${K.wood}">${esc(TYPE_WORD[s.type])}${s.model ? `, ${esc(s.model.toUpperCase())}` : ''}</span></span>
<span style="flex:1;min-width:0;font-size:${tall ? 13 : 15}px;line-height:1.35;overflow:hidden;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical">${up(s.out)}</span>
<span style="flex:none;width:${tall ? 96 : 120}px;text-align:right;font-weight:700;font-size:${tall ? 14 : 16}px">${esc(stepCost(s))}</span></div>`,
    )
    .join('');
  const shared = run.steps.some((s) => s.estimated) ? `<div style="padding:6px 16px 4px;font-size:12px;color:${K.wood};font-weight:700;border-top:3px solid ${K.creamDeep}">* SERV REPORTS ONE COST PER RUN: SHOWN SHARED OVER ITS MODEL STEPS</div>` : '';
  return `<div class="panel" style="padding:2px 0">${rows}${shared}</div>`;
}

export function agentOfTheDayHtml(run: BrainRun, line: string, size: Size, chrome: Omit<Chrome, 'title' | 'sub'>): string {
  const tall = size === 'tall';
  const lit = run.steps.map((s) => s.node);
  const graph = graphSvg(run.graph, { lit, current: null, bare: true }).replace('<svg ', '<svg width="100%" height="100%" preserveAspectRatio="xMidYMid meet" ');
  const quote = `<div class="panel" style="padding:18px 24px;display:flex;flex-direction:column;gap:12px;${tall ? '' : 'height:100%'}">
<div style="font-weight:700;font-size:17px;color:${K.wood}">${up(run.agent)} SAYS</div>
<div class="big" style="font-weight:500;font-size:${line.length > 110 ? (tall ? 27 : 30) : tall ? 32 : 36}px;line-height:1.25">&ldquo;${esc(line)}&rdquo;</div>
<div style="margin-top:auto;font-size:15px;font-weight:700">${up(run.summary)}</div></div>`;
  const cost = `${run.steps.length} STEPS, ${run.steps.filter((s) => s.type === 'script').length} PLAIN CODE. ${money(run.usd)}, ${(run.ms / 1000).toFixed(1)} S.`;
  const body = tall
    ? `<div style="display:flex;flex-direction:column;gap:22px;height:100%"><div style="height:250px">${graph}</div>${quote}${stepRows(run, size)}</div>`
    : `<div style="display:grid;grid-template-columns:1.5fr 1fr;grid-template-rows:300px auto;gap:22px 34px;height:100%"><div>${graph}</div><div>${quote}</div><div style="grid-column:1/3">${stepRows(run, size)}</div></div>`;
  return page(size, body, { ...chrome, title: 'AGENT OF THE DAY', sub: `${run.agent} | ${run.graph} graph | game day ${run.day} | ${hhmm(run.at)} UTC | ${cost}` });
}

// ---- 2. decision flow ---------------------------------------------------------------------------

export function decisionFlowHtml(f: Flow, size: Size, chrome: Omit<Chrome, 'title' | 'sub'>, period: string): string {
  const tall = size === 'tall';
  const went = f.graph + f.plain + f.rules;
  const boxes: FlowBox[] = [
    { id: 'days', rank: 0, lane: 1.5, fill: K.cream, title: 'agent days', big: n(f.days) },
    { id: 'skip', rank: 1, lane: 1.5, fill: TYPE_COLOUR.script, title: 'skip check', big: n(went), sub: 'went on' },
    { id: 'held', rank: 2, lane: 0, fill: K.creamDeep, stripe: TYPE_COLOUR.script, title: 'held, no model', big: n(f.held), sub: 'stopped by code' },
    { id: 'graph', rank: 2, lane: 1.5, fill: K.cream, stripe: K.ink, title: 'agent-day graph', big: n(f.graph) },
    { id: 'plain', rank: 2, lane: 3, fill: TYPE_COLOUR.agent, title: 'plain serv call', big: n(f.plain), sub: f.rules ? `+${n(f.rules)} on the rules` : 'one model call' },
    { id: 'jev', rank: 3, lane: 1.5, fill: TYPE_COLOUR.decision, title: "jev's move", sub: 'decision' },
    { id: 'HOLD', rank: 4, lane: 0, fill: K.cream, stripe: TYPE_COLOUR.decision, title: 'hold', big: n(f.moves.HOLD) },
    { id: 'SELL', rank: 4, lane: 1, fill: K.cream, stripe: TYPE_COLOUR.decision, title: 'sell', big: n(f.moves.SELL) },
    { id: 'BUY_FEED', rank: 4, lane: 2, fill: K.cream, stripe: TYPE_COLOUR.decision, title: 'buy feed', big: n(f.moves.BUY_FEED) },
    { id: 'OFFER', rank: 4, lane: 3, fill: K.cream, stripe: TYPE_COLOUR.decision, title: 'offer', big: n(f.moves.OFFER) },
    { id: 'fill', rank: 5, lane: 2, fill: TYPE_COLOUR.agent, title: 'model step', big: n(f.modelStep), sub: 'agent: fill details' },
    { id: 'check', rank: 6, lane: 1.5, fill: TYPE_COLOUR.script, title: 'check and format', big: n(f.valid), sub: 'valid' },
  ];
  const edges: FlowEdge[] = [
    { from: 'days', to: 'skip' },
    { from: 'skip', to: 'held' },
    { from: 'skip', to: 'graph' },
    { from: 'skip', to: 'plain' },
    { from: 'graph', to: 'jev' },
    ...(['HOLD', 'SELL', 'BUY_FEED', 'OFFER'] as const).map((m) => ({ from: 'jev', to: m })),
    { from: 'SELL', to: 'fill' },
    { from: 'BUY_FEED', to: 'fill' },
    { from: 'OFFER', to: 'fill' },
    { from: 'HOLD', to: 'check' },
    { from: 'fill', to: 'check' },
  ];
  const svg = flowSvg(boxes, edges, tall ? { across: false, w: 990, h: 800, boxW: 226, boxH: 88 } : { across: true, w: 1790, h: 640, boxW: 218, boxH: 128 });
  const legend = `<div style="display:flex;gap:30px;font-size:15px;font-weight:700;margin-top:${tall ? 6 : 10}px;flex-wrap:wrap">${(['script', 'decision', 'agent'] as NodeType[]).map((t) => `<span><span class="chip" style="background:${TYPE_COLOUR[t]}"></span>${t === 'script' ? 'CODE, NO MODEL' : t === 'decision' ? 'JEV DECISION' : 'AGENT MODEL STEP'}</span>`).join('')}</div>`;
  return page(size, `${svg}${legend}`, { ...chrome, title: 'DECISION FLOW', sub: `every agent day ${period}: ${n(f.held)} held by the skip check with no model call, ${n(f.graph)} through the agent-day graph, ${n(f.modelStep)} reached the model step.` });
}

// ---- 3. Jev vs the market -----------------------------------------------------------------------

export const REGIME_LOOK: Record<Regime, { colour: string; shape: 'down' | 'square' | 'up' | 'cross' }> = {
  GLUT: { colour: K.wood, shape: 'down' },
  BALANCED: { colour: K.grassDeep, shape: 'square' },
  SHORTAGE: { colour: K.strawDeep, shape: 'up' },
  CRASH: { colour: K.barn, shape: 'cross' },
};
function marker(x: number, y: number, r: Regime, s = 9): string {
  const { colour, shape } = REGIME_LOOK[r];
  const edge = `stroke="${K.ink}" stroke-width="2"`;
  if (shape === 'down') return `<polygon points="${x - s},${y - s} ${x + s},${y - s} ${x},${y + s}" fill="${colour}" ${edge}/>`;
  if (shape === 'up') return `<polygon points="${x - s},${y + s} ${x + s},${y + s} ${x},${y - s}" fill="${colour}" ${edge}/>`;
  if (shape === 'square') return `<rect x="${x - s * 0.8}" y="${y - s * 0.8}" width="${s * 1.6}" height="${s * 1.6}" fill="${colour}" ${edge}/>`;
  return `<path d="M${x - s} ${y - s}L${x + s} ${y + s}M${x + s} ${y - s}L${x - s} ${y + s}" stroke="${K.ink}" stroke-width="7"/><path d="M${x - s} ${y - s}L${x + s} ${y + s}M${x + s} ${y - s}L${x - s} ${y + s}" stroke="${colour}" stroke-width="3.5"/>`;
}

const axisHours = (from: number, to: number): number[] => {
  const span = (to - from) / 3_600_000;
  const step = span > 18 ? 3 : span > 8 ? 2 : 1;
  const out: number[] = [];
  const first = Math.ceil(from / 3_600_000) * 3_600_000;
  for (let t = first; t <= to; t += 3_600_000) if (new Date(t).getUTCHours() % step === 0) out.push(t);
  return out;
};

export function jevVsMarketHtml(points: PricePoint[], calls: RegimeCall[], period: { from: number; to: number }, size: Size, chrome: Omit<Chrome, 'title' | 'sub'>): string {
  const tall = size === 'tall';
  const W = tall ? 1000 : 1830;
  const H = tall ? 900 : 700;
  const m = { l: 96, r: tall ? 96 : 110, t: 26, b: 240 };
  const pw = W - m.l - m.r;
  const ph = H - m.t - m.b;
  const prices = points.map((p) => p.price);
  const lo = Math.min(CRASH_PRICE, ...prices) * 0.92;
  const hi = Math.max(NORMAL_PRICE, ...prices) * 1.06;
  const x = (t: number) => m.l + ((t - period.from) / Math.max(1, period.to - period.from)) * pw;
  const y = (v: number) => m.t + (1 - (v - lo) / (hi - lo)) * ph;
  const priceAt = (t: number) => [...points].reverse().find((p) => p.at <= t)?.price ?? points[0]?.price ?? NORMAL_PRICE;
  let svg = `<rect x="${m.l}" y="${m.t}" width="${pw}" height="${ph}" fill="${K.cream}" stroke="${K.ink}" stroke-width="4"/>`;
  let labels = '';
  // value lines: normal and the crash line
  for (const [v, label, colour] of [[NORMAL_PRICE, 'NORMAL', K.ink], [CRASH_PRICE, 'CRASH', K.barn]] as const) {
    svg += `<line x1="${m.l}" x2="${m.l + pw}" y1="${y(v)}" y2="${y(v)}" stroke="${colour}" stroke-width="3" stroke-dasharray="12 8"/>`;
    labels += `<text x="${m.l + pw + 8}" y="${y(v) + (label === 'NORMAL' ? -4 : 14)}" font-family="Silkscreen" font-weight="700" font-size="13" fill="${colour}">${label}</text>`;
  }
  for (let i = 0; i <= 4; i++) {
    const v = lo + ((hi - lo) * i) / 4;
    svg += `<text x="${m.l - 12}" y="${y(v) + 5}" font-family="Silkscreen" font-size="15" text-anchor="end" fill="${K.ink}">${coins(v)}</text>`;
  }
  for (const t of axisHours(period.from, period.to)) svg += `<line x1="${x(t)}" x2="${x(t)}" y1="${m.t + ph}" y2="${m.t + ph + 10}" stroke="${K.ink}" stroke-width="3"/><text x="${x(t)}" y="${m.t + ph + 30}" font-family="Silkscreen" font-size="14" text-anchor="middle" fill="${K.ink}">${hhmm(t)}</text>`;
  // the price, a blocky step line from close to close
  if (points.length) {
    const pts: string[] = [];
    points.forEach((p, i) => {
      const next = points[i + 1]?.at ?? period.to;
      pts.push(`${x(p.at)},${y(p.price)}`, `${x(next)},${y(p.price)}`);
    });
    svg += `<polyline points="${pts.join(' ')}" fill="none" stroke="${K.ink}" stroke-width="3" stroke-linejoin="miter"/>`;
  }
  for (const c of calls) svg += marker(x(c.at), y(priceAt(c.at)), c.regime, tall ? 8 : 9);
  // one lane per regime under the chart: a tick per call
  const laneTop = m.t + ph + 52;
  const laneH = 40;
  REGIMES.forEach((r, i) => {
    const ly = laneTop + i * laneH;
    const count = calls.filter((c) => c.regime === r).length;
    svg += `<rect x="${m.l}" y="${ly}" width="${pw}" height="${laneH - 8}" fill="${i % 2 ? K.cream : K.creamDeep}"/>${marker(m.l - 80, ly + 16, r, 9)}<text x="${m.l - 64}" y="${ly + 22}" font-family="Silkscreen" font-weight="700" font-size="14" fill="${K.ink}">${r === 'BALANCED' ? 'BAL.' : r === 'SHORTAGE' ? 'SHORT' : r}</text>`;
    for (const c of calls.filter((k) => k.regime === r)) svg += `<rect x="${x(c.at) - 2}" y="${ly + 4}" width="4" height="${laneH - 16}" fill="${REGIME_LOOK[r].colour}"/>`;
    svg += `<text x="${m.l + pw - 8}" y="${ly + 22}" font-family="Silkscreen" font-weight="700" font-size="14" text-anchor="end" fill="${K.ink}">${n(count)}</text>`;
  });
  const chart = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" shape-rendering="crispEdges">${svg}${labels}</svg>`;
  const first = points[0]?.price;
  const last = points.at(-1)?.price;
  const move = first !== undefined && last !== undefined ? `one white egg ${coins(first)} to ${coins(last)} coins over ${n(points.length)} market days` : 'no market day closed in this period';
  return page(size, chart, { ...chrome, title: 'JEV VS THE MARKET', sub: `${move}. ${n(calls.length)} market-regime calls by jev, a decision step in every agent-day graph run.` });
}

// ---- 5. spend vs cap ----------------------------------------------------------------------------

export function spendVsCapHtml(s: Spend, size: Size, chrome: Omit<Chrome, 'title' | 'sub'>): string {
  const tall = size === 'tall';
  const W = tall ? 1000 : 1240;
  const H = tall ? 540 : 690;
  const m = { l: 92, r: 20, t: 20, b: 48 };
  const pw = W - m.l - m.r;
  const split = Math.round((H - m.t - m.b) * 0.58);
  const top = { y: m.t, h: split - 30 };
  const bot = { y: m.t + split + 20, h: H - m.t - m.b - split - 20 };
  const slot = pw / 24;
  const x = (h: number) => m.l + h * slot;
  const cumMax = Math.max(s.capUsd, s.countedUsd, ...s.hours.map((h) => h.cumulative)) * 1.08;
  const yc = (v: number) => top.y + (1 - v / cumMax) * top.h;
  const barMax = Math.max(0.0001, ...s.hours.map((h) => h.usd)) * 1.15;
  const yb = (v: number) => bot.y + (1 - v / barMax) * bot.h;
  let svg = `<rect x="${m.l}" y="${top.y}" width="${pw}" height="${top.h}" fill="${K.cream}" stroke="${K.ink}" stroke-width="4"/><rect x="${m.l}" y="${bot.y}" width="${pw}" height="${bot.h}" fill="${K.cream}" stroke="${K.ink}" stroke-width="4"/>`;
  svg += `<line x1="${m.l}" x2="${m.l + pw}" y1="${yc(s.capUsd)}" y2="${yc(s.capUsd)}" stroke="${K.barn}" stroke-width="4" stroke-dasharray="14 8"/><text x="${m.l + pw - 12}" y="${yc(s.capUsd) + 24}" font-family="Silkscreen" font-weight="700" font-size="15" text-anchor="end" fill="${K.barn}">DAILY CAP ${money(s.capUsd)}</text>`;
  const pts = [`${x(0)},${yc(0)}`];
  for (const h of s.hours) pts.push(`${x(h.hour)},${yc(h.cumulative - h.usd)}`, `${x(h.hour + 1)},${yc(h.cumulative)}`);
  svg += `<polyline points="${pts.join(' ')}" fill="none" stroke="${K.ink}" stroke-width="5"/>`;
  const lastH = s.hours.at(-1);
  if (lastH) svg += `<rect x="${x(lastH.hour + 1) - 7}" y="${yc(lastH.cumulative) - 7}" width="14" height="14" fill="${K.straw}" stroke="${K.ink}" stroke-width="3"/><text x="${Math.min(x(lastH.hour + 1) + 14, m.l + pw - 150)}" y="${yc(lastH.cumulative) - 14}" font-family="Silkscreen" font-weight="700" font-size="15" fill="${K.ink}">TRACED ${money(lastH.cumulative)}</text>`;
  for (let i = 0; i <= 2; i++) svg += `<text x="${m.l - 10}" y="${yc((cumMax / 1.08) * (i / 2)) + 5}" font-family="Silkscreen" font-size="13" text-anchor="end" fill="${K.ink}">${i ? money((cumMax / 1.08) * (i / 2)) : '$0'}</text>`;
  svg += `<text x="${m.l - 10}" y="${bot.y + 14}" font-family="Silkscreen" font-size="13" text-anchor="end" fill="${K.ink}">${money(barMax / 1.15)}</text><text x="${m.l - 10}" y="${bot.y + bot.h}" font-family="Silkscreen" font-size="13" text-anchor="end" fill="${K.ink}">$0</text>`;
  for (const h of s.hours) {
    if (h.usd <= 0) continue;
    svg += `<rect x="${x(h.hour) + 4}" y="${yb(h.usd)}" width="${slot - 8}" height="${bot.y + bot.h - yb(h.usd)}" fill="${K.straw}" stroke="${K.ink}" stroke-width="3"/>`;
  }
  for (let h = 0; h <= 24; h += tall ? 6 : 3) svg += `<text x="${x(h)}" y="${H - 16}" font-family="Silkscreen" font-size="14" text-anchor="${h === 0 ? 'start' : h === 24 ? 'end' : 'middle'}" fill="${K.ink}">${String(h % 24).padStart(2, '0')}:00</text>`;
  svg += `<text x="${m.l + 12}" y="${yc(s.capUsd) + 24}" font-family="Silkscreen" font-weight="700" font-size="15" fill="${K.ink}">SPEND SO FAR</text><text x="${m.l + 12}" y="${bot.y + 26}" font-family="Silkscreen" font-weight="700" font-size="15" fill="${K.ink}">EACH HOUR (UTC)</text>`;
  const chart = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" shape-rendering="crispEdges">${svg}</svg>`;
  const share = s.capUsd ? Math.round((s.countedUsd / s.capUsd) * 100) : 0;
  const peak = [...s.hours].sort((a, b) => b.usd - a.usd)[0];
  const head = `<div class="panel" style="padding:24px 28px;display:flex;flex-direction:column;gap:${tall ? 8 : 16}px;${tall ? '' : 'width:440px;flex:none'}">
<div style="font-size:16px;font-weight:700;color:${K.wood}">TODAY, ${esc(s.utcDay)}</div>
<div class="num" style="font-size:${tall ? 80 : 96}px">${money(s.countedUsd)}</div>
<div style="font-size:20px;font-weight:700">OF THE ${money(s.capUsd)} DAILY CAP (${share}%)</div>
<div style="font-size:17px;line-height:1.5">${n(s.calls)} MODEL CALLS${peak && peak.usd > 0 ? `<br>BUSIEST HOUR ${String(peak.hour).padStart(2, '0')}:00 UTC, ${money(peak.usd)}` : ''}</div></div>`;
  const body = tall ? `<div style="display:flex;flex-direction:column;gap:28px">${head}${chart}</div>` : `<div style="display:flex;gap:40px;align-items:flex-start">${head}${chart}</div>`;
  return page(size, body, { ...chrome, title: 'SPEND VS CAP', sub: `model spend by the hour for the day so far, against the cap the game checks before every call.` });
}

// ---- 6. code vs model ---------------------------------------------------------------------------

export function codeVsModelHtml(c: CodeVsModel, size: Size, chrome: Omit<Chrome, 'title' | 'sub'>): string {
  const tall = size === 'tall';
  const total = c.steps.script + c.steps.decision + c.steps.agent;
  const tile = (t: NodeType, label: string) =>
    `<div class="panel" style="flex:1;min-width:0;padding:${tall ? '16px 16px' : '20px 22px'};display:flex;flex-direction:column;gap:10px;border-top:16px solid ${TYPE_COLOUR[t]}"><div class="num" style="font-size:${tall ? 44 : 72}px">${n(c.steps[t])}</div><div style="font-size:${tall ? 13 : 18}px;font-weight:700;line-height:1.35">${label}</div></div>`;
  const bar = total
    ? `<div style="display:flex;height:54px;box-shadow:0 0 0 5px ${K.ink},8px 8px 0 5px ${K.ink}">${(['script', 'decision', 'agent'] as NodeType[])
        .filter((t) => c.steps[t] > 0)
        .map((t) => `<div style="width:${(c.steps[t] / total) * 100}%;background:${TYPE_COLOUR[t]};display:flex;align-items:center;justify-content:center;font-weight:700;font-size:17px;${t !== 'script' ? `border-left:5px solid ${K.ink}` : ''}">${c.steps[t] / total >= 0.08 ? `${Math.round((c.steps[t] / total) * 100)}%` : ''}</div>`)
        .join('')}</div>`
    : '';
  const held = `<div class="panel" style="padding:24px 28px;display:flex;${tall ? 'flex-direction:column;gap:6px' : 'align-items:center;gap:36px'}"><div class="num" style="font-size:${tall ? 104 : 128}px;color:${K.barn};text-shadow:5px 5px 0 ${K.ink}">${n(c.held)}</div><div style="font-size:${tall ? 22 : 26}px;font-weight:700;line-height:1.4">AGENT DAYS SETTLED TODAY<br>WITH NO MODEL CALL AT ALL</div></div>`;
  const tiles = `<div style="display:flex;gap:${tall ? 22 : 30}px">${tile('script', 'GRAPH STEPS RAN AS PLAIN CODE: NO MODEL, NO COST')}${tile('decision', 'JEV DECISIONS: A CHOICE BETWEEN FIXED BRANCHES')}${tile('agent', "AGENT STEPS: THE AGENT'S OWN MODEL")}</div>`;
  const runs = `<div style="display:flex;gap:${tall ? 22 : 26}px;flex-wrap:wrap">${(Object.entries(c.byGraph) as [GraphName, number][])
    .map(([g, k]) => `<div class="panel" style="flex:1;min-width:${tall ? 400 : 0}px;padding:14px 18px"><div class="num" style="font-size:${tall ? 34 : 40}px">${n(k)}</div><div style="font-size:14px;font-weight:700;margin-top:8px">${up(g)} RUNS</div></div>`)
    .join('')}</div><div style="font-size:16px;font-weight:700">${n(c.graphRuns)} GRAPH RUNS AND ${n(c.calls)} MODEL CALLS TODAY.</div>`;
  const body = `<div style="display:flex;flex-direction:column;gap:${tall ? 24 : 28}px">${held}${tiles}${bar}${runs}</div>`;
  return page(size, body, { ...chrome, title: 'CODE VS MODEL', sub: `${c.codeShare === null ? 'no graph steps yet today' : `${Math.round(c.codeShare * 100)}% of today's graph steps ran as code`}: the graphs send a model only the steps that need judgement.` });
}

// ---- 7. strategy notes --------------------------------------------------------------------------

/** A note's type size: as large as its card allows (three cards side by side, or stacked when tall). */
const noteSize = (len: number, count: number, tall: boolean): number => {
  const room = tall ? 1500 / count : 3 / count;
  const base = tall ? (len < 200 ? 30 : len < 300 ? 26 : 22) : len < 200 ? 34 : len < 300 ? 30 : 26;
  return Math.round(Math.min(base * (tall ? Math.min(1.15, room / 500) : Math.min(1.2, room)), tall ? 34 : 40));
};

export function strategyNotesHtml(notes: Note[], size: Size, chrome: Omit<Chrome, 'title' | 'sub'>): string {
  const tall = size === 'tall';
  const card = (x: Note) => `<div class="panel" style="flex:1;min-width:0;padding:0;display:flex;flex-direction:column">
<div style="background:${K.barn};color:${K.straw};font-family:'Pixelify Sans';font-weight:700;font-size:${tall ? 28 : 30}px;padding:12px 20px 14px;box-shadow:inset 0 -6px 0 ${K.barnDeep};text-shadow:3px 3px 0 ${K.ink}">${up(x.agent)}</div>
<div class="big" style="font-weight:500;font-size:${noteSize(x.note.length, notes.length, tall)}px;line-height:1.3;padding:20px 22px;flex:1">&ldquo;${esc(x.note)}&rdquo;</div>
<div style="font-size:13px;font-weight:700;color:${K.wood};padding:0 22px 16px">${x.path === 'graph' ? 'WEEKLY-STRATEGY GRAPH' : 'PLAIN SERV CALL'} | ${hhmm(x.at)} UTC${x.manual ? ' | MANUAL BURST' : ''}</div></div>`;
  const body = `<div style="display:flex;gap:34px;height:100%;${tall ? 'flex-direction:column' : ''}">${notes.map(card).join('')}</div>`;
  return page(size, body, { ...chrome, title: 'STRATEGY NOTES', sub: `weekly notes the agents wrote for themselves: each one is read by that agent's next days.` });
}

// ---- the haggle clip's right half: haggle-round, step by step -----------------------------------

export const HALF = { w: 960, h: 1080 };

/** One frame of the haggle panel (960x1080): the graph top to bottom, the steps so far lit, the last one current. */
export function hagglePanelHtml(h: Haggle, lit: number, o: { title: string; done: boolean }): string {
  const design = GRAPHS['haggle-round'];
  const steps = h.run.steps.slice(0, lit);
  const litIds = new Set(steps.map((s) => s.node));
  const current = steps.at(-1)?.node ?? null;
  const boxes: FlowBox[] = design.nodes.map((nd) => ({
    id: nd.id,
    rank: nd.col,
    lane: nd.row === 1 ? (design.nodes.some((x) => x.col === nd.col && x.row !== 1) ? 1 : 0.5) : 0,
    fill: TYPE_COLOUR[nd.type],
    title: nd.label,
    sub: nd.type === 'script' ? 'code' : nd.type === 'decision' ? 'jev decision' : `agent, ${nd.model ?? ''}`,
    look: nd.id === current && !o.done ? 'current' : litIds.has(nd.id) ? 'lit' : 'dim',
  }));
  const order = steps.map((s) => s.node);
  const edges: FlowEdge[] = design.edges.map((e) => {
    const i = order.indexOf(e.from);
    return { from: e.from, to: e.to, label: e.when, lit: i >= 0 && order[i + 1] === e.to };
  });
  const svg = flowSvg(boxes, edges, { across: false, w: 800, h: 560, boxW: 300, boxH: 104 });
  const last = steps.at(-1);
  const out = last ? `${String(steps.length)}/${h.run.steps.length} ${nodeLabel('haggle-round', last.node)}: ${fillPrice(last.out, h.price)}` : `A PLAYER COUNTERS ${coins(h.ask)}`;
  const answer = o.done
    ? `<div class="stamp" style="font-size:44px;padding:10px 20px 14px">${up(h.response)}${h.response === 'WALK' ? '' : ` ${coins(h.price)}`}</div>`
    : '';
  return `<!doctype html><html><head><meta charset="utf-8"><style>${FONTS}${QUOTE_FONT}
*{box-sizing:border-box;margin:0;padding:0}
body{width:${HALF.w}px;height:${HALF.h}px;background:${K.cream};color:${K.ink};font-family:'Silkscreen';overflow:hidden}
.wrap{position:absolute;inset:0 0 0 0;border-left:8px solid ${K.ink};padding:30px 40px;display:flex;flex-direction:column;gap:18px}
.stamp{display:inline-block;background:${K.barn};color:${K.straw};font-family:'Quote','Pixelify Sans';font-weight:700;line-height:1;letter-spacing:2px;box-shadow:0 0 0 5px ${K.ink},inset 0 -7px 0 ${K.barnDeep},8px 8px 0 5px ${K.ink};text-shadow:4px 4px 0 ${K.ink}}
.panel{background:${K.cream};box-shadow:0 0 0 5px ${K.ink},8px 8px 0 5px ${K.ink}}
</style></head><body><div class="wrap">
<div><span class="stamp" style="font-size:50px;padding:10px 20px 14px">HAGGLE-ROUND</span></div>
<div style="font-size:18px;font-weight:700;line-height:1.5">${up(o.title)}</div>
<div style="display:flex;justify-content:center">${svg}</div>
<div class="panel" style="padding:16px 20px;min-height:120px;font-size:17px;line-height:1.45">${up(out)}${last ? `<br><span style="color:${K.wood};font-weight:700">${up(usdText(last))}</span>` : ''}</div>
<div style="min-height:80px">${answer}</div>
</div></body></html>`;
}

/** The banner over the clip's left half (the game footage): who, and the counter it answers. */
export function haggleBannerHtml(h: Haggle): string {
  return `<!doctype html><html><head><meta charset="utf-8"><style>${FONTS}
*{box-sizing:border-box;margin:0;padding:0}
body{width:${HALF.w}px;height:150px;background:transparent;font-family:'Silkscreen';color:${K.ink}}
.b{position:absolute;left:24px;right:24px;top:20px;background:${K.cream};box-shadow:0 0 0 5px ${K.ink},8px 8px 0 5px ${K.ink};padding:14px 20px;font-weight:700;font-size:18px;line-height:1.5}
</style></head><body><div class="b">HAGGLE OF THE DAY, ${hhmm(h.run.at)} UTC<br>A PLAYER COUNTERED ${up(h.run.agent)} AT ${coins(h.ask)} (OFFER ${coins(h.opening)})</div></body></html>`;
}

export async function rasteriseAt(browser: Browser, html: string, w: number, h: number, file: string, transparent = false): Promise<void> {
  const p = await browser.newPage({ viewport: { width: w, height: h }, deviceScaleFactor: 1 });
  try {
    await p.setContent(html);
    await p.evaluate(() => (globalThis as unknown as { document: { fonts: { ready: Promise<unknown> } } }).document.fonts.ready);
    await p.screenshot({ path: file, clip: { x: 0, y: 0, width: w, height: h }, omitBackground: transparent });
  } finally {
    await p.close();
  }
}
