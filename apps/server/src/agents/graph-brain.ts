// Running one of the agents' graphs under the same controls as every model call: the shared daily
// cap and the agent's own (a run first reserves its worst case), the day close's time budget, the
// graph's own breaker, and the cost log (provider_usage row 'graph'). Every decision that reaches the
// graph router leaves a trace (graph_runs): which path it took (graph, plain SERV or the rules), each
// step in order with its node type, model, time, output and cost, the input and output (scrubbed: no
// ids, keys, emails or tokens, farms by public name), tokens and cost, and the run it was chained from.
import { randomUUID } from 'node:crypto';
import { GRAPHS, JEV_MODEL, type AgentKind, type BrainPath, type BrainStep, type GraphName, type NodeType } from '@coys/shared';
import { MIN_CALL_MS } from '../ai/chain';
import { GRAPH_TIMEOUT_MS, type GraphClient, type GraphRunResult } from '../ai/graph-client';
import { asProviderError, type Pricing } from '../ai/provider';
import type { BrainOptions } from './brain';
import { RESERVE_MARGIN, priceOf } from './brain';

export interface TraceDraft {
  id: string;
  graph: GraphName;
  path: BrainPath;
  why: string;
  agentId: string | null;
  agentName: string;
  agentKind: AgentKind | null;
  day: number;
  steps: BrainStep[];
  input: unknown;
  output: unknown;
  summary: string;
  tokens: { prompt: number; completion: number };
  usd: number;
  ms: number;
  requestId: string | null;
  chainId: string | null;
}

export interface TraceSink {
  record(t: TraceDraft): Promise<void>;
}

export const newTraceId = (): string => randomUUID();

/** Jev's price when nothing says otherwise (USD per million tokens; GRAPH_JEV_PRICE overrides it). The console shows the real one on a decision step. */
export const JEV_ASSUMED_PRICE: Pricing = { input: 0.25, output: 1.5 };

/** Model steps each graph runs at most, and the most each may answer with, for the worst-case reserve. */
const MODEL_STEPS: Record<GraphName, number> = { 'agent-day': 3, 'haggle-round': 2, 'weekly-strategy': 2, 'rival-entry': 1 };
const STEP_OUT_TOKENS = 300;
/**
 * Prompt tokens a model step adds of its own (its goal, its share of the graph's prompt and schema) on
 * top of the fields wired into it, per graph. From the first runs of the graphs as the console built
 * them (2026-12-12, every agent step on gpt-6-luna at low effort): agent-day 13,404 prompt tokens over
 * its 3 model steps and the reply (about 2,830 each above the input), haggle-round 3,458 (about 980),
 * weekly-strategy 3,447 (about 950), rival-entry 1,437 (about 320).
 */
const STEP_PROMPT_TOKENS: Record<GraphName, number> = { 'agent-day': 2900, 'haggle-round': 1000, 'weekly-strategy': 1000, 'rival-entry': 400 };

/** The most expensive model a graph may run on: every token of a run is charged at its price. */
export function graphPrice(name: GraphName, pricing: Map<string, Pricing>): Pricing {
  const models = GRAPHS[name].nodes.flatMap((n) => (n.model ? [n.model] : []));
  // a run may add one reply-writing call on the graph's own model (gpt-6-luna by default)
  models.push('gpt-6-luna');
  let best: Pricing = { input: 0, output: 0 };
  for (const m of models) {
    const p = m === JEV_MODEL ? (pricing.get(JEV_MODEL) ?? JEV_ASSUMED_PRICE) : priceOf(pricing, m);
    best = { input: Math.max(best.input, p.input), output: Math.max(best.output, p.output) };
  }
  return best;
}

/** What a run reserves under the caps before it is made: every model step at the graph's top price, its input and a full answer each, plus one extra call. */
export function graphReserveUsd(name: GraphName, input: unknown, pricing: Map<string, Pricing>): number {
  const price = graphPrice(name, pricing);
  const calls = MODEL_STEPS[name] + 1;
  const prompt = Math.ceil((JSON.stringify(input).length / 4 + STEP_PROMPT_TOKENS[name]) * calls * RESERVE_MARGIN);
  return (prompt * price.input + calls * STEP_OUT_TOKENS * price.output) / 1e6;
}

export type GraphCall = { ok: true; run: GraphRunResult; usd: number } | { ok: false; why: string };

/**
 * One graph run for one agent (or the street, for rival entry): ready, under both caps at its
 * worst case, with time left in the close's budget. Records the call (answered or failed) by
 * the 'graph' cost row and moves the graph's breaker.
 */
export async function callGraph(name: GraphName, input: unknown, opts: BrainOptions, agent: { id: string; name: string }, maxMs: number = GRAPH_TIMEOUT_MS): Promise<GraphCall> {
  const graphs = opts.graphs as GraphClient;
  const { chain, budget, log } = opts;
  if (!graphs.ready(name)) return { ok: false, why: 'graph paused' };
  // once a reserve did not fit today, nothing more is called until 00:00 UTC (graphs and plain calls alike)
  if (chain.capReachedOn === budget.today()) return { ok: false, why: 'daily cap reached' };
  if (chain.timeLeft() < MIN_CALL_MS) {
    const line = chain.outOfTime();
    if (line) log(line);
    return { ok: false, why: 'out of model time' };
  }
  const reserve = graphReserveUsd(name, input, opts.pricing);
  if (!(await budget.canSpend(reserve))) {
    const today = budget.today();
    if (chain.capReachedOn !== today) log(`[ai] today's AI spend cap (${budget.capUsd.toFixed(2)} USD) is reached: every agent uses its rules until 00:00 UTC`);
    chain.capReachedOn = today;
    return { ok: false, why: 'daily cap reached' };
  }
  if (!(await budget.canAgentSpend(agent.id, reserve))) return { ok: false, why: "agent's own cap reached" };
  const timeoutMs = Math.min(maxMs, chain.timeLeft());
  try {
    const run = await graphs.run(name, input, { timeoutMs });
    const price = graphPrice(name, opts.pricing);
    const usd = run.costUsd ?? (run.usage ? (run.usage.prompt * price.input + run.usage.completion * price.output) / 1e6 : reserve);
    await budget.recordCall({ provider: 'graph', agentId: agent.id, ok: true, prompt: run.usage?.prompt ?? 0, completion: run.usage?.completion ?? 0, spendUsd: usd });
    log(`[ai] graph ${name} ${agent.name}: ${run.usage?.prompt ?? '?'}+${run.usage?.completion ?? '?'} tokens, ${usd.toFixed(6)} USD, ${run.ms} ms, answered`);
    const line = graphs.succeeded(name);
    if (line) log(line);
    return { ok: true, run, usd };
  } catch (err) {
    const e = asProviderError('serv', err);
    // a timed-out run may still have run on SERV's side: charge its worst case
    const usd = e.status === null ? reserve : 0;
    await budget.recordCall({ provider: 'graph', agentId: agent.id, ok: false, prompt: 0, completion: 0, spendUsd: usd });
    log(`[ai] graph ${name} ${agent.name}: ${usd.toFixed(6)} USD, failed (${e.message})`);
    const line = graphs.failed(name, e);
    if (line) log(line);
    return { ok: false, why: e.kind === 'unusable' ? 'graph answer unusable' : e.status ? `graph ${e.status}` : 'graph down or slow' };
  }
}

/**
 * A graph run's steps in order: the step trail SERV returned when there is one, else the path the
 * design takes for this answer (the picks are in the answer). Script steps cost nothing; the run's
 * cost is shared over its model steps (marked as an estimate) when SERV gives no per-step cost.
 */
export function graphSteps(name: GraphName, path: { node: string; out: string; pick?: string }[], run: GraphRunResult, usd: number): BrainStep[] {
  const design = new Map(GRAPHS[name].nodes.map((n) => [n.id, n]));
  const reported = new Map((run.steps ?? []).map((s) => [s.id, s]));
  const modelSteps = path.filter((p) => design.get(p.node)?.type !== 'script').length;
  return path.map((p): BrainStep => {
    const node = design.get(p.node);
    const type: NodeType = node?.type ?? 'script';
    const r = reported.get(p.node);
    const split = type === 'script' ? 0 : modelSteps > 0 ? usd / modelSteps : 0;
    return {
      node: p.node,
      type,
      model: r?.model ?? node?.model ?? null,
      ms: r?.ms ?? null,
      out: p.out,
      usd: r?.usd ?? split,
      ...(r?.usd === null || r?.usd === undefined ? (type === 'script' ? {} : { estimated: true }) : {}),
      ...(p.pick ? { pick: r?.pick ?? p.pick } : {}),
    } as BrainStep;
  });
}

const SECRET_KEY = /(email|session|token|secret|password|apikey|api_key|privatekey|private_key|wallet|account|requestid|request_id|orderid|order_id|agentid|playerid|^id$)/i;
const EMAIL = /[^\s@"]+@[^\s@"]+\.[^\s@"]+/g;
const GRAPH_ID = /gr_[A-Za-z0-9_-]+/g;

/** A copy safe to store and show: no ids, keys, emails, tokens or gr_ ids; farm ids become their public names. */
export function scrub(value: unknown, names: ReadonlyMap<string, string> = new Map(), depth = 0): unknown {
  if (depth > 8) return null;
  if (typeof value === 'string') return value.replace(EMAIL, '[email]').replace(GRAPH_ID, '[graph]');
  if (Array.isArray(value)) return value.slice(0, 50).map((v) => scrub(v, names, depth + 1));
  if (!value || typeof value !== 'object') return value;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (k === 'farmId') {
      out.farm = typeof v === 'string' ? (names.get(v) ?? 'a farm') : null;
      continue;
    }
    if (SECRET_KEY.test(k)) continue;
    out[k] = scrub(v, names, depth + 1);
  }
  return out;
}
