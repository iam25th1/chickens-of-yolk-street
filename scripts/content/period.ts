// The content pack's numbers, from rows already read (query.ts): no database, no clock, no I/O here,
// so every number a visual or a caption shows can be tested. A pack covers the period since the last
// pack (the first pack: the UTC day so far), plus the UTC day so far for the day totals.
import { ECONOMY, eggPrice, type BrainRun, type GraphName, type NodeType } from '@coys/shared';

export const HOUR_MS = 3_600_000;

const EM_DASH = String.fromCharCode(0x2014);
const EN_DASH = String.fromCharCode(0x2013);
/** Agent text without em or en dashes (the house rule covers every file and caption a pack writes). */
export const noDashes = (s: string): string => s.replace(new RegExp(`\\s*${EM_DASH}\\s*`, 'g'), ', ').replace(new RegExp(`\\s*${EN_DASH}\\s*`, 'g'), '-');
/** The same, through every string of a value (a trace's steps, input and output). */
export function deepNoDashes<T>(v: T): T {
  if (typeof v === 'string') return noDashes(v) as T;
  if (Array.isArray(v)) return v.map(deepNoDashes) as T;
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, deepNoDashes(x)])) as T;
  return v;
}
export const utcDayOf = (ms: number): string => new Date(ms).toISOString().slice(0, 10);
export const startOfUtcDay = (ms: number): number => Date.parse(`${utcDayOf(ms)}T00:00:00.000Z`);

/** One UTC day's counters (inference_usage): model calls, failures, agent days held by code, spend. */
export interface UsageDay {
  utcDay: string;
  calls: number;
  failures: number;
  skipped: number;
  spendUsd: number;
}
export interface MarketDay {
  day: number;
  multiplier: number;
  closedAt: number;
}
/** What the last pack read, kept in its pack.json: where its period ended and the day's counters then. */
export interface Snapshot {
  to: number;
  usage: UsageDay;
}
export interface Period {
  from: number;
  to: number;
  /** the first pack: no earlier pack, so the period is the UTC day so far */
  first: boolean;
}

export function periodFor(last: Snapshot | null, now: number): Period {
  if (!last || !(last.to < now)) return { from: startOfUtcDay(now), to: now, first: true };
  return { from: last.to, to: now, first: false };
}

export const inPeriod = <T extends { at: number }>(rows: T[], p: Period): T[] => rows.filter((r) => r.at >= p.from && r.at < p.to);
export const onUtcDay = <T extends { at: number }>(rows: T[], day: string): T[] => rows.filter((r) => utcDayOf(r.at) === day);

/**
 * Agent days held by code in the period (no model call). The counter is per UTC day, so a period is
 * the difference from the last pack's reading of its day, plus every later day's count; the first
 * pack's period is the day so far, so it is that day's count.
 */
export function heldInPeriod(usage: UsageDay[], last: Snapshot | null, now: number): number {
  const today = utcDayOf(now);
  const count = (d: string) => usage.find((u) => u.utcDay === d)?.skipped ?? 0;
  if (!last) return count(today);
  let n = Math.max(0, count(last.usage.utcDay) - last.usage.skipped);
  for (const u of usage) if (u.utcDay > last.usage.utcDay && u.utcDay <= today) n += u.skipped;
  return n;
}

/** A run made on purpose for footage (scripts/graph-burst.ts): a burst decision, or a replay never applied. */
export const manualOf = (r: BrainRun): 'burst' | 'replay' | null => (r.why.startsWith('MANUAL REPLAY') ? 'replay' : r.why.startsWith('manual burst') ? 'burst' : null);

type Out = Record<string, unknown>;
const out = (r: BrainRun): Out => (r.output && typeof r.output === 'object' ? (r.output as Out) : {});
const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');

export const MOVES = ['HOLD', 'SELL', 'BUY_FEED', 'OFFER'] as const;
export type Move = (typeof MOVES)[number];
export const moveOf = (r: BrainRun): Move | null => {
  const m = str(out(r).move);
  return (MOVES as readonly string[]).includes(m) ? (m as Move) : null;
};

/** A haggle line's price, filled in the way the game shows it (cards.ts planReply). */
export const fillPrice = (line: string, price: number | null): string => (price === null ? line : line.replaceAll('{price}', price.toFixed(2)));

/** The line a run says in public: an offer's line to a player, else its one-line reason, a note, or a haggle answer. */
export function lineOf(r: BrainRun): string {
  const o = out(r);
  const price = typeof o.price === 'number' ? o.price : null;
  return fillPrice(str(o.line) || str(o.reason) || str(o.note), price);
}

/** How strong a line is for a post: a full sentence of 6 or more words, best between about 40 and 160 characters. */
export function lineScore(line: string): number {
  const words = line.split(/\s+/).filter(Boolean).length;
  if (words < 6) return 0;
  return Math.min(line.length, 160) / 40 + (line.length > 200 ? -1 : 0);
}

const MOVE_WEIGHT: Record<Move, number> = { OFFER: 3, SELL: 2, BUY_FEED: 1.5, HOLD: 0 };

/**
 * The agent of the day: the most interesting real graph run, a non-HOLD agent-day move with a strong
 * line (an offer to a player first). Runs made for footage come only when no other run qualifies;
 * failing all, any real graph run with a line. Ties go to the newest.
 */
export function pickAgentOfTheDay(runs: BrainRun[]): BrainRun | null {
  const graphRuns = runs.filter((r) => r.path === 'graph' && manualOf(r) !== 'replay');
  const score = (r: BrainRun) => MOVE_WEIGHT[moveOf(r) ?? 'HOLD'] + lineScore(lineOf(r));
  const best = (xs: BrainRun[]) => [...xs].sort((a, b) => score(b) - score(a) || b.at - a.at)[0] ?? null;
  const moves = graphRuns.filter((r) => r.graph === 'agent-day' && moveOf(r) && moveOf(r) !== 'HOLD' && lineScore(lineOf(r)) > 0);
  return best(moves.filter((r) => !manualOf(r))) ?? best(moves) ?? best(graphRuns.filter((r) => !manualOf(r) && lineScore(lineOf(r)) > 0));
}

export interface Flow {
  /** agent days in the period: held by code plus those that reached a model */
  days: number;
  /** stopped at the skip check: settled by code, no model call */
  held: number;
  /** reached a model: through the agent-day graph, the plain SERV call, or (if both failed) the rules */
  graph: number;
  plain: number;
  rules: number;
  /** Jev's move split on the graph runs */
  moves: Record<Move, number>;
  /** graph runs that went on to the model step (fill_action_details, the agent's own model) */
  modelStep: number;
  /** graph runs whose action passed check_and_format_action */
  valid: number;
}

export function decisionFlow(runs: BrainRun[], held: number): Flow {
  const day = runs.filter((r) => r.graph === 'agent-day');
  const graph = day.filter((r) => r.path === 'graph');
  const moves = Object.fromEntries(MOVES.map((m) => [m, graph.filter((r) => moveOf(r) === m).length])) as Record<Move, number>;
  return {
    days: held + day.length,
    held,
    graph: graph.length,
    plain: day.filter((r) => r.path === 'plain').length,
    rules: day.filter((r) => r.path === 'rules').length,
    moves,
    modelStep: graph.filter((r) => r.steps.some((s) => s.node === 'fill')).length,
    valid: graph.filter((r) => r.steps.some((s) => s.node === 'check_action' && /^valid|^HOLD/.test(s.out))).length,
  };
}

export const REGIMES = ['GLUT', 'BALANCED', 'SHORTAGE', 'CRASH'] as const;
export type Regime = (typeof REGIMES)[number];
export interface RegimeCall {
  at: number;
  day: number;
  agent: string;
  regime: Regime;
}

/** Jev's market-regime call on every agent-day graph run (its regime step). */
export function regimeCalls(runs: BrainRun[]): RegimeCall[] {
  const calls: RegimeCall[] = [];
  for (const r of runs) {
    if (r.graph !== 'agent-day' || r.path !== 'graph') continue;
    const step = r.steps.find((s) => s.node === 'regime');
    const pick = str(step?.pick ?? step?.out);
    if ((REGIMES as readonly string[]).includes(pick)) calls.push({ at: r.at, day: r.day, agent: r.agent, regime: pick as Regime });
  }
  return calls.sort((a, b) => a.at - b.at);
}

export interface PricePoint {
  at: number;
  day: number;
  /** one white egg, in coins, at the day's close (eggPrice with no unlocks) */
  price: number;
}

/** The real egg price, day by day, for the market days that closed in the period. */
export function priceLine(days: MarketDay[], p: Period): PricePoint[] {
  return days
    .filter((d) => d.closedAt >= p.from && d.closedAt < p.to)
    .sort((a, b) => a.closedAt - b.closedAt)
    .map((d) => ({ at: d.closedAt, day: d.day, price: Math.round(eggPrice('white', d.multiplier, []) * 1000) / 1000 }));
}
export const NORMAL_PRICE = eggPrice('white', 1, []);
export const CRASH_PRICE = eggPrice('white', ECONOMY.market.crashAt, []);

export interface SpendHour {
  /** the hour's start (UTC) */
  at: number;
  hour: number;
  usd: number;
  /** spend from the day's start to the end of this hour */
  cumulative: number;
  runs: number;
}
export interface Spend {
  utcDay: string;
  hours: SpendHour[];
  /** spend on the day's traces (graph_runs) */
  tracedUsd: number;
  /** the day's counted spend (inference_usage): the cap is checked against this one */
  countedUsd: number;
  capUsd: number;
  calls: number;
}

/** Model spend by UTC hour for the day so far, from the traces, against the daily cap. */
export function hourlySpend(runs: BrainRun[], usage: UsageDay | null, now: number, capUsd: number): Spend {
  const day = utcDayOf(now);
  const start = startOfUtcDay(now);
  const mine = onUtcDay(runs, day);
  const hours: SpendHour[] = [];
  let cumulative = 0;
  for (let h = 0; h <= new Date(now).getUTCHours(); h++) {
    const inHour = mine.filter((r) => r.at >= start + h * HOUR_MS && r.at < start + (h + 1) * HOUR_MS);
    const usd = inHour.reduce((n, r) => n + r.usd, 0);
    cumulative += usd;
    hours.push({ at: start + h * HOUR_MS, hour: h, usd: r6(usd), cumulative: r6(cumulative), runs: inHour.length });
  }
  return { utcDay: day, hours, tracedUsd: r6(cumulative), countedUsd: r6(usage?.spendUsd ?? cumulative), capUsd, calls: usage?.calls ?? 0 };
}

export interface CodeVsModel {
  utcDay: string;
  /** steps on today's graph runs, by type */
  steps: Record<NodeType, number>;
  codeShare: number | null;
  /** agent days settled by code with no model call (held), today */
  held: number;
  /** model calls today (inference_usage) */
  calls: number;
  graphRuns: number;
  byGraph: Record<GraphName, number>;
}

export function codeVsModel(runs: BrainRun[], usage: UsageDay | null, now: number): CodeVsModel {
  const day = utcDayOf(now);
  const graph = onUtcDay(runs, day).filter((r) => r.path === 'graph');
  const all = graph.flatMap((r) => r.steps);
  const steps = { script: 0, decision: 0, agent: 0 } as Record<NodeType, number>;
  for (const s of all) steps[s.type] += 1;
  const byGraph = { 'agent-day': 0, 'haggle-round': 0, 'weekly-strategy': 0, 'rival-entry': 0 } as Record<GraphName, number>;
  for (const r of graph) byGraph[r.graph] += 1;
  return { utcDay: day, steps, codeShare: all.length ? Math.round((steps.script / all.length) * 100) / 100 : null, held: usage?.skipped ?? 0, calls: usage?.calls ?? 0, graphRuns: graph.length, byGraph };
}

export interface Note {
  at: number;
  agent: string;
  note: string;
  path: BrainRun['path'];
  manual: boolean;
}

/** Up to n weekly-strategy notes from the period, one per agent, from a model (never the rules' template), real runs first, newest first. */
export function pickNotes(runs: BrainRun[], n = 3): Note[] {
  const notes = runs
    .filter((r) => r.graph === 'weekly-strategy' && r.path !== 'rules' && str(out(r).note).length > 20)
    .sort((a, b) => Number(Boolean(manualOf(a))) - Number(Boolean(manualOf(b))) || Number(b.path === 'graph') - Number(a.path === 'graph') || b.at - a.at);
  const picked: Note[] = [];
  for (const r of notes) {
    if (picked.length >= n) break;
    if (picked.some((p) => p.agent === r.agent)) continue;
    picked.push({ at: r.at, agent: r.agent, note: str(out(r).note), path: r.path, manual: Boolean(manualOf(r)) });
  }
  return picked;
}

export interface Haggle {
  run: BrainRun;
  response: 'ACCEPT' | 'COUNTER' | 'WALK';
  price: number;
  line: string;
  ask: number;
  opening: number;
  item: string;
  side: 'agent_buys' | 'agent_sells';
}

/** The best real haggle in the period: a COUNTER with a line first, then any answer; never a manual replay. Newest first. */
export function pickHaggle(runs: BrainRun[]): Haggle | null {
  const all: Haggle[] = [];
  for (const r of runs) {
    if (r.graph !== 'haggle-round' || r.path !== 'graph' || manualOf(r)) continue;
    const o = out(r);
    const i = (r.input && typeof r.input === 'object' ? r.input : {}) as Out;
    const response = str(o.response);
    if (response !== 'ACCEPT' && response !== 'COUNTER' && response !== 'WALK') continue;
    const price = typeof o.price === 'number' ? o.price : 0;
    all.push({
      run: r,
      response,
      price,
      line: fillPrice(str(o.line), price),
      ask: Number(i.ask ?? 0),
      opening: Number(i.opening ?? 0),
      item: str(i.item),
      side: i.side === 'agent_buys' ? 'agent_buys' : 'agent_sells',
    });
  }
  const rank = (h: Haggle) => (h.response === 'COUNTER' && h.line ? 2 : h.line ? 1 : 0);
  return all.sort((a, b) => rank(b) - rank(a) || b.run.at - a.run.at)[0] ?? null;
}

export interface Totals {
  runs: number;
  graph: number;
  plain: number;
  rules: number;
  usd: number;
  byGraph: Record<GraphName, number>;
  manual: number;
}

export function totals(runs: BrainRun[]): Totals {
  const byGraph = { 'agent-day': 0, 'haggle-round': 0, 'weekly-strategy': 0, 'rival-entry': 0 } as Record<GraphName, number>;
  for (const r of runs) byGraph[r.graph] += 1;
  return {
    runs: runs.length,
    graph: runs.filter((r) => r.path === 'graph').length,
    plain: runs.filter((r) => r.path === 'plain').length,
    rules: runs.filter((r) => r.path === 'rules').length,
    usd: r6(runs.reduce((n, r) => n + r.usd, 0)),
    byGraph,
    manual: runs.filter((r) => manualOf(r)).length,
  };
}

function r6(x: number): number {
  return Math.round(x * 1e6) / 1e6;
}
