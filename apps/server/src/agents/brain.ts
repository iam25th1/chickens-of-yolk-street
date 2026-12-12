// Agent decisions: the rule strategy on routine days, and SERV Reasoning on the days that matter:
// first the agent's Graph Sharding graph (when its gr_ id is set), then one plain SERV call, then the
// rules (graph-brain.ts runs the graphs; graph-steps.ts holds their code side). A model call is made only
// on an agent's first look (no model decision yet, such as a new AI farm's first day), for its weekly
// reflection (the week's strategy), and, at most once in LLM_DECISION_GAP_DAYS in-game days, on a hard
// day (a crash or glut, or its cash under its struggle line) or a price move past LLM_PRICE_MOVE since
// its last model decision. The observation is
// trimmed (the most relevant farms, rounded numbers), replies are capped, and the same prompt to the
// same model within a UTC day reuses its validated decision. Every model reply is structured JSON
// validated against the decision schema; anything unusable (an error, a timeout, a reply that does
// not match) falls back to the rules and is logged. One shared daily cap (UTC day) switches every
// agent to rules until the next day, and per-agent caps (calls, failed ones too, and spend) do the
// same for one agent. Struggling agents sit out every other day to save their decision fee.
import { createHash } from 'node:crypto';
import type { AiMode, GraphName } from '@coys/shared';
import type { Db } from '../db/db';
import { num } from '../db/db';
import type { BrainPath, BrainStep } from '@coys/shared';
import { CALL_TIMEOUT_MS, MIN_CALL_MS, type ProviderChain } from '../ai/chain';
import type { GraphClient } from '../ai/graph-client';
import { asProviderError, type ChatMessage, type InferenceProvider, type Pricing, type ProviderName } from '../ai/provider';
import { SERV_PRICES } from '../ai/serv';
import { brokeLine, personaFor, personalityFor } from './cast';
import { REASON_MAX, cleanText, decisionJsonSchema, emptyDecision, validateDecision, type AgentContext, type Decision, type FarmBrief, type WeekNumbers } from './decision';
import { callGraph, graphSteps, newTraceId, scrub, type TraceDraft, type TraceSink } from './graph-brain';
import {
  actionSummary,
  agentDayInput,
  checkAction,
  clampHaggle,
  composeDecision,
  DEFAULT_GATE,
  entryOutputSchema,
  entrySignals,
  gateState,
  haggleMargin,
  pickEntrant,
  readSnapshot,
  skipCheck,
  STALE_DAYS,
  storeNote,
  weeklyInput,
  weekSummary,
  type AgentDayInput,
  type EntryInput,
  type GateOptions,
  type GateState,
  type HaggleInput,
  type HaggleResponse,
  type Snapshot,
} from './graph-steps';
import { ruleDecision, ruleReflection } from './rules';

/** Where model spend is booked: a graph run, or a plain SERV call. */
export type SpendSource = 'graph' | ProviderName;

export type { Pricing } from '../ai/provider';

export interface DecisionResult {
  decision: Decision;
  /** Who decided: the rules, the agent's graph, the plain SERV call, or nobody (a struggling agent sitting the day out). */
  brain: 'rules' | SpendSource | 'skipped';
  model: string | null;
  fallback: boolean;
  /** The model call made and the tokens it used, when one was made (also when its reply was unusable). */
  tokens?: Tokens;
  /** The decision's trace (graph_runs), when it went through the router. */
  trace?: string;
  /** The gate's state at a model-backed decision, kept on the agent for the next gate. */
  gate?: GateState;
}

export interface ReflectionResult {
  text: string;
  brain: 'rules' | SpendSource;
  model: string | null;
  fallback: boolean;
  tokens?: Tokens;
}

export interface Tokens {
  provider: SpendSource;
  model: string;
  tier: 'main' | 'cheap';
  prompt: number;
  completion: number;
}

/** Prices the server charges each model when nothing else says (USD per million tokens): SERV's published prices (ai/serv.ts). */
export const ASSUMED_PRICING: Readonly<Record<string, Pricing>> = { ...SERV_PRICES };

/** A model with no known price is priced high, so a cap is never crossed by surprise. */
export const UNKNOWN_PRICING: Pricing = { input: 1, output: 5 };

export const priceOf = (pricing: Map<string, Pricing>, model: string): Pricing => pricing.get(model) ?? ASSUMED_PRICING[model] ?? UNKNOWN_PRICING;

/** Characters a token, as the estimates count them (the providers' own counts are recorded when they answer). */
export const CHARS_PER_TOKEN = 4;
/** A call reserves its prompt at half as much again as the estimate, and a full reply, so the caps hold. */
export const RESERVE_MARGIN = 1.5;

/** Most tokens a decision and a reflection may answer with (a live SERV decision took 258, a reflection 55). */
export const DECISION_MAX_TOKENS = 400;
export const REFLECTION_MAX_TOKENS = 200;

/** Real hours between two model-written weekly notes of one agent (LLM_NOTE_HOURS): a real week. */
export const NOTE_HOURS = 168;
/** A model decision is due once the multiplier moved this share since the agent's last one (LLM_PRICE_MOVE). */
export const PRICE_MOVE = 0.15;
/** An agent asks a model at most once in this many in-game days, its first look and weekly reflection aside (LLM_DECISION_GAP_DAYS). */
export const DECISION_GAP_DAYS = 3;
/** Farms an observation lists at most: the most relevant to the agent. */
export const OBSERVED_FARMS = 6;
/** The agents' mode is the provider that answered within this many in-game days (one strategy week). */
export const MODE_WINDOW_DAYS = 7;

/** The decision schema as a strict response format; oneOf becomes anyOf, which strict modes accept (the branches never overlap). */
export const decisionFormat = (): Record<string, unknown> => ({ type: 'json_schema', json_schema: { name: 'decision', strict: true, schema: strictSchema(decisionJsonSchema()) } });

function strictSchema(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(strictSchema);
  if (!node || typeof node !== 'object') return node;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(node)) {
    if (k === '$schema') continue;
    out[k === 'oneOf' ? 'anyOf' : k] = strictSchema(v);
  }
  return out;
}

/** Prompt tokens a call is expected to take: its messages and its response format, and the provider's own overhead. */
export function promptTokens(messages: readonly ChatMessage[], responseFormat: Record<string, unknown> | undefined, overheadTokens: number): number {
  const chars = messages.reduce((n, m) => n + m.content.length, 0) + (responseFormat ? JSON.stringify(responseFormat).length : 0);
  return Math.ceil(chars / CHARS_PER_TOKEN) + overheadTokens;
}

const chargeFor = (price: Pricing, prompt: number, completion: number): number => (prompt * price.input + completion * price.output) / 1e6;

/** What a call reserves under the caps before it is made: the prompt with its margin, and a full reply. */
export const reserveUsd = (price: Pricing, prompt: number, maxTokens: number): number => chargeFor(price, Math.ceil(prompt * RESERVE_MARGIN), maxTokens);

export interface AgentCap {
  /** Model calls one agent may make per UTC day, failed ones included. */
  calls: number;
  /** USD one agent may spend per UTC day. */
  usd: number;
}

/**
 * Calls one agent may make per UTC day by default, failed ones included: the most the days that
 * matter allow (a decision every LLM_DECISION_GAP_DAYS and a weekly reflection, 480 in-game days a
 * real day, about 230), so it binds only on failed calls and changed settings.
 */
export const AGENT_DAILY_CALLS = 240;

export interface ProviderUsage {
  calls: number;
  failures: number;
  promptTokens: number;
  completionTokens: number;
  spendUsd: number;
}

/** Model-backed decisions (graph runs and plain calls, failed ones too) a real day across every agent (LLM_TARGET_CALLS_PER_DAY). */
export const TARGET_CALLS_PER_DAY = 300;
/** The part of the target shared out to the agents' own decisions and notes; the rest is headroom for counters and entries. */
export const PLANNED_SHARE = 0.9;

export class InferenceBudget {
  readonly agentCap: AgentCap;
  /** Agents open now (and the street, for rival entry): the target is shared among them. */
  private agents = 1;

  constructor(
    private readonly db: Db,
    readonly capUsd: number,
    private readonly now: () => number = Date.now,
    /** Per agent; by default a quarter of the shared cap and AGENT_DAILY_CALLS calls. */
    agentCap: Partial<AgentCap> = {},
    /** Model-backed decisions a real day across every agent. */
    readonly target: number = TARGET_CALLS_PER_DAY,
  ) {
    this.agentCap = { calls: agentCap.calls ?? AGENT_DAILY_CALLS, usd: agentCap.usd ?? capUsd / 4 };
  }

  /** Real time, as the budget counts it. */
  nowMs(): number {
    return this.now();
  }

  /** How many share the target (the open agents, and one for the street). */
  setAgents(n: number): void {
    this.agents = Math.max(1, Math.floor(n));
  }

  /**
   * One agent's fair share of today's target, and how much of it the time of day has released so far.
   * The shares come from 90% of the target (PLANNED_SHARE): the rest is kept for players' real
   * counters and rival entry, and nothing passes the target itself.
   */
  allowance(): { perAgent: number; released: number } {
    const perAgent = Math.max(1, Math.floor((this.target * PLANNED_SHARE) / this.agents));
    const day = Date.parse(`${this.today()}T00:00:00Z`);
    const frac = Math.min(1, Math.max(0, (this.now() - day) / 86_400_000));
    // spread across the day: a share opens a little at a time (one in hand), never all at once
    return { perAgent, released: Math.min(perAgent, Math.floor(perAgent * frac) + 1) };
  }

  /**
   * True while one more model-backed decision may be made now. An agent's own decision or note
   * ('own'): under its fair share as released so far today, and the day's own decisions under
   * PLANNED_SHARE of the target (agents that bust and reopen get new ids, so the shares alone could
   * pass it). A player's counter or a rival entry ('headroom'): the day under the target itself.
   */
  async withinShare(agentId: string, kind: 'own' | 'headroom' = 'own'): Promise<boolean> {
    const all = await this.usage();
    const used = all.calls + all.failures;
    if (kind === 'headroom') return used < this.target;
    if (used >= Math.floor(this.target * PLANNED_SHARE)) return false;
    const { released } = this.allowance();
    const u = await this.agentUsage(agentId);
    return u.calls + u.failures < released;
  }

  /** Today's UTC day, as the caps count days. */
  today(): string {
    return new Date(this.now()).toISOString().slice(0, 10);
  }

  async usage(): Promise<{ calls: number; failures: number; fallbacks: number; skipped: number; spendUsd: number }> {
    const [r] = await this.db.query('SELECT calls, failures, fallbacks, skipped, spend_micro_usd FROM inference_usage WHERE utc_day = $1', [this.today()]);
    return { calls: num(r?.calls ?? 0), failures: num(r?.failures ?? 0), fallbacks: num(r?.fallbacks ?? 0), skipped: num(r?.skipped ?? 0), spendUsd: num(r?.spend_micro_usd ?? 0) / 1e6 };
  }

  async agentUsage(agentId: string): Promise<{ calls: number; failures: number; fallbacks: number; spendUsd: number }> {
    const [r] = await this.db.query('SELECT calls, failures, fallbacks, spend_micro_usd FROM agent_inference_usage WHERE agent_id = $1 AND utc_day = $2', [agentId, this.today()]);
    return { calls: num(r?.calls ?? 0), failures: num(r?.failures ?? 0), fallbacks: num(r?.fallbacks ?? 0), spendUsd: num(r?.spend_micro_usd ?? 0) / 1e6 };
  }

  /** Today's calls, failures, tokens and spend by source: graph runs and plain SERV calls. */
  async providerUsage(): Promise<Record<SpendSource, ProviderUsage>> {
    const zero = (): ProviderUsage => ({ calls: 0, failures: 0, promptTokens: 0, completionTokens: 0, spendUsd: 0 });
    const out: Record<SpendSource, ProviderUsage> = { graph: zero(), serv: zero() };
    for (const r of await this.db.query('SELECT * FROM provider_usage WHERE utc_day = $1', [this.today()])) {
      if (r.provider !== 'graph' && r.provider !== 'serv') continue;
      out[r.provider] = { calls: num(r.calls), failures: num(r.failures), promptTokens: num(r.prompt_tokens), completionTokens: num(r.completion_tokens), spendUsd: num(r.spend_micro_usd) / 1e6 };
    }
    return out;
  }

  /** True while one more call (at its reserve) still fits under the shared cap. */
  async canSpend(estimateUsd = 0): Promise<boolean> {
    return (await this.usage()).spendUsd + estimateUsd <= this.capUsd;
  }

  /** True while one more call by this agent fits under both of its own daily caps (failed calls count). */
  async canAgentSpend(agentId: string, estimateUsd = 0): Promise<boolean> {
    const u = await this.agentUsage(agentId);
    return u.calls + u.failures + 1 <= this.agentCap.calls && u.spendUsd + estimateUsd <= this.agentCap.usd;
  }

  async record(field: 'calls' | 'fallbacks' | 'skipped', spendUsd = 0, agentId?: string): Promise<void> {
    const micro = Math.round(spendUsd * 1e6);
    await this.db.query(
      `INSERT INTO inference_usage (utc_day, ${field}, spend_micro_usd) VALUES ($1, 1, $2)
       ON CONFLICT (utc_day) DO UPDATE SET ${field} = inference_usage.${field} + 1, spend_micro_usd = inference_usage.spend_micro_usd + $2`,
      [this.today(), micro],
    );
    if (!agentId || field === 'skipped') return;
    await this.db.query(
      `INSERT INTO agent_inference_usage (agent_id, utc_day, ${field}, spend_micro_usd) VALUES ($1, $2, 1, $3)
       ON CONFLICT (agent_id, utc_day) DO UPDATE SET ${field} = agent_inference_usage.${field} + 1, spend_micro_usd = agent_inference_usage.spend_micro_usd + $3`,
      [agentId, this.today(), micro],
    );
  }

  /** One model call or graph run, answered or failed: for the shared cap, the agent's caps and its source's row. */
  async recordCall(r: { provider: SpendSource; agentId: string; ok: boolean; prompt: number; completion: number; spendUsd: number }): Promise<void> {
    const field = r.ok ? 'calls' : 'failures';
    const micro = Math.round(r.spendUsd * 1e6);
    const day = this.today();
    await this.db.query(
      `INSERT INTO inference_usage (utc_day, ${field}, spend_micro_usd) VALUES ($1, 1, $2)
       ON CONFLICT (utc_day) DO UPDATE SET ${field} = inference_usage.${field} + 1, spend_micro_usd = inference_usage.spend_micro_usd + $2`,
      [day, micro],
    );
    await this.db.query(
      `INSERT INTO agent_inference_usage (agent_id, utc_day, ${field}, spend_micro_usd) VALUES ($1, $2, 1, $3)
       ON CONFLICT (agent_id, utc_day) DO UPDATE SET ${field} = agent_inference_usage.${field} + 1, spend_micro_usd = agent_inference_usage.spend_micro_usd + $3`,
      [r.agentId, day, micro],
    );
    await this.db.query(
      `INSERT INTO provider_usage (utc_day, provider, ${field}, prompt_tokens, completion_tokens, spend_micro_usd) VALUES ($1, $2, 1, $3, $4, $5)
       ON CONFLICT (utc_day, provider) DO UPDATE SET ${field} = provider_usage.${field} + 1, prompt_tokens = provider_usage.prompt_tokens + $3,
         completion_tokens = provider_usage.completion_tokens + $4, spend_micro_usd = provider_usage.spend_micro_usd + $5`,
      [day, r.provider, r.prompt, r.completion, micro],
    );
  }
}

/**
 * Validated decisions (and reflections) by prompt, for one UTC day: the same trimmed observation for
 * the same role to the same model is not paid for twice (a day close that is run again, for one).
 */
export class DecisionCache {
  private day = '';
  private readonly map = new Map<string, Decision | string>();
  constructor(private readonly max = 500) {}

  static key(model: string, role: string, messages: readonly ChatMessage[]): string {
    return createHash('sha256').update(JSON.stringify([model, role, messages.map((m) => m.content)])).digest('hex');
  }

  get(key: string, day: string): Decision | string | null {
    if (day !== this.day) return null;
    return this.map.get(key) ?? null;
  }

  set(key: string, decision: Decision | string, day: string): void {
    if (day !== this.day) {
      this.map.clear();
      this.day = day;
    }
    if (this.map.size >= this.max) this.map.delete(this.map.keys().next().value ?? '');
    this.map.set(key, decision);
  }
}

export interface BrainOptions {
  chain: ProviderChain;
  /** The agents' graphs; each is used only when its gr_ id is set. */
  graphs?: GraphClient;
  /** Where decision traces go (graph_runs). */
  traces?: TraceSink;
  budget: InferenceBudget;
  pricing: Map<string, Pricing>;
  log: (line: string) => void;
  /** LLM_PRICE_MOVE (default PRICE_MOVE). */
  priceMove?: number;
  /** LLM_DECISION_GAP_DAYS (default DECISION_GAP_DAYS). */
  gapDays?: number;
  /** In-game days after which a model decision is due anyway (default STALE_DAYS). */
  staleDays?: number;
  /** LLM_NOTE_HOURS: real hours between two model-written weekly notes of one agent (default NOTE_HOURS). */
  noteHours?: number;
  cache?: DecisionCache;
}

/** The system prompt for a decision: who the agent is, how the market works, what it may do. */
export const SYSTEM = (c: AgentContext): string => {
  const p = personalityFor(c.agent.kind, c.agent.entrant);
  return [
    `You are ${c.agent.name}, a ${c.agent.role} (${c.agent.kind}) in Yolk Street, a shared egg market of players and AI agents.`,
    `Persona: ${personaFor(c.agent.kind, c.agent.entrant)}`,
    `Haggling: concession ${p.concession}, pride ${p.pride}.`,
    'Each decision costs you 0.50 coins. Below 0 cash you go bust and close.',
    'Egg prices = base price (white 1.00, cream 1.20, brown 1.50, golden 6.00) times one market multiplier that falls as total daily supply rises: clamp((reference / supply) ^ 0.8, 0.40, 2.50), where reference (market.reference) is demand, which grows with the number of active farms.',
    'market.trend: the last three closed days, supply over demand (above 1 a glut, below 1 scarcity) and the multiplier change per day. market.busts: who went bust lately. market.open: AI farms and player farms open. agent.reflection: your own note on last week; agent.reasons: what you said lately.',
    'Rivals may buy feed on the Loyalist credit (buyFeedOnCredit); it falls due with interest in a few days and an agent always pays in full, even into the red.',
    'Decide for the coming day. Prices you set are shares of the live price (priceShare). Offers become decision cards for players, who may accept, decline or haggle.',
    'Rivals use farmActions and may offer undercut or buyout-offer; suppliers set markup, restock and offer feed-deal or credit-terms; buyers post buyOrders, fill sell orders, and offer standing-contract, premium-order, bulk-order or glut-warning.',
    `Only offer to farmIds listed and fill orderIds listed. Keep lines in character, under 160 characters, and the reply short: three offers at most, note under ten words. Leave arrays empty when not your role. reason: one public line in character, under ${REASON_MAX} characters, saying why you did what you did today; players read it on the Market page.`,
  ].join('\n');
};

/** The system prompt for a weekly reflection. */
export const REFLECT_SYSTEM = (c: AgentContext): string =>
  [
    `You are ${c.agent.name}, a ${c.agent.role} (${c.agent.kind}) in Yolk Street, a shared egg market. Persona: ${personaFor(c.agent.kind, c.agent.entrant)}`,
    'Write your weekly reflection from the numbers given: what went well or badly last week, and what you will change. Plain text, in character, two or three sentences, under 400 characters.',
  ].join('\n');

const r2 = (v: number): number => Math.round(v * 100) / 100;

/** How much a farm matters to an agent of this role: players it can make offers to first. */
const relevance = (f: FarmBrief, role: AgentContext['agent']['role']): number =>
  (f.owner === 'player' ? 4 : 0) +
  (f.hasContractWithMe ? 3 : 0) +
  (f.owesMe > 0 ? 2 : 0) +
  (role === 'buyer' && f.sells.length > 0 ? 3 : 0) +
  (role === 'supplier' ? 2 / (1 + Math.max(0, f.feedDays)) : 0) +
  Math.min(1, f.dailyEggs / 100);

/**
 * What the model sees: the agent's context trimmed to the OBSERVED_FARMS most relevant farms (four sell
 * orders each), five days of history, its last two reasons and three busts, numbers rounded. Same
 * shape as the context, so a decision against it validates against the whole one.
 */
export function observe(c: AgentContext): AgentContext {
  const farms = c.farms
    .map((f, i) => ({ f, i, score: relevance(f, c.agent.role) }))
    .sort((a, b) => b.score - a.score || a.i - b.i)
    .slice(0, OBSERVED_FARMS)
    .map(({ f }) => ({ ...f, cash: Math.round(f.cash), quality: r2(f.quality), owesMe: r2(f.owesMe), sells: f.sells.slice(0, 4).map((o) => ({ ...o, price: r2(o.price) })) }));
  return {
    ...c,
    agent: { ...c.agent, cash: Math.round(c.agent.cash * 10) / 10, reasons: c.agent.reasons.slice(-2) },
    market: {
      ...c.market,
      multiplier: r2(c.market.multiplier),
      prices: Object.fromEntries(Object.entries(c.market.prices).map(([g, p]) => [g, r2(p)])) as AgentContext['market']['prices'],
      history: c.market.history.slice(-5).map((h) => ({ ...h, multiplier: r2(h.multiplier) })),
      busts: c.market.busts.slice(0, 3),
    },
    farms,
  };
}

/** The two messages of a decision call. */
export const decisionMessages = (c: AgentContext): ChatMessage[] => [
  { role: 'system', content: SYSTEM(c) },
  { role: 'user', content: JSON.stringify(observe(c)) },
];

/**
 * Why today's decision should go to a model, or null when nothing meaningful changed (the rules
 * decide, no call): agent-day's own first two steps, the snapshot and the skip check (graph-steps.ts),
 * run here before any graph or plain call. A first look, a state change since the last model decision
 * (market balance, cash, stock), a price move of `priceMove` or more, or a decision older than
 * `staleDays` is meaningful; nothing is within `gapDays` of the last one.
 */
export function modelMoment(c: AgentContext, seen: DecideSeen, when: Partial<GateOptions> = {}): string | null {
  const input = agentDayInput(c, seen);
  const g = skipCheck(input, readSnapshot(input), { ...DEFAULT_GATE, ...when });
  return g.skip ? null : g.why;
}

export interface DecideSeen {
  /** The multiplier at the agent's last model decision; null or absent when it has had none. */
  lastModelMultiplier?: number | null;
  /** The in-game day of its last model answer (a decision or a reflection); null or absent when none. */
  lastModelDay?: number | null;
  /** The gate's state at its last model decision. */
  lastModelState?: GateState | null;
  /** When (real ms) its last weekly note was written by a model. */
  lastNoteAt?: number | null;
  /**
   * A manual burst (scripts/graph-burst.ts): the model is asked now, past the gate's timing and the
   * fair share's release through the day, still under the daily cap and the day's decision target.
   */
  burst?: boolean;
}

/** The day's model-backed decisions have reached the target (a burst never goes past it). */
async function atTarget(opts: BrainOptions): Promise<boolean> {
  return (await opts.budget.usage()).calls >= opts.budget.target;
}

const BURST_WHY = 'manual burst';

interface Ask {
  what: 'decision' | 'reflection';
  /** Why it is asked, for the log. */
  why: string;
  tier: 'main' | 'cheap';
  messages: ChatMessage[];
  maxTokens: number;
  responseFormat?: Record<string, unknown>;
}

type Answer = { provider: InferenceProvider; model: string; key: string | null } & ({ content: string; tokens: Tokens } | { cached: Decision | string });

/**
 * One model answer through the chain: each provider that is not paused, in order, under the shared
 * cap and the agent's own (each call first reserves its prompt with a margin and a full reply), its
 * pacing and the day close's time budget. Every call is logged and recorded by provider; a failure
 * moves its provider's breaker and goes on to the next. Null when no provider answered.
 */
async function ask(c: AgentContext, opts: BrainOptions, a: Ask): Promise<Answer | null> {
  const { chain, budget, log } = opts;
  const today = budget.today();
  // once a reserve did not fit today, nothing more is called until 00:00 UTC (graphs and plain calls alike)
  if (chain.capReachedOn === today) return null;
  for (const p of chain.ready()) {
    const tier = a.tier;
    const model = tier === 'main' ? p.model : p.cheapModel;
    const key = opts.cache ? DecisionCache.key(model, `${c.agent.role} ${a.what}`, a.messages) : null;
    const cached = key ? opts.cache?.get(key, today) : null;
    if (key && cached) {
      log(`[ai] ${p.name} ${model} ${c.agent.name} ${a.what} (${a.why}): the same prompt today, its ${a.what} reused (no call)`);
      return { provider: p, model, key, cached };
    }
    const outOfTime = (): null => {
      const line = chain.outOfTime();
      if (line) log(line);
      return null;
    };
    if (chain.timeLeft() < MIN_CALL_MS) return outOfTime();
    const price = priceOf(opts.pricing, model);
    const prompt = promptTokens(a.messages, a.responseFormat, p.overheadTokens);
    const reserve = reserveUsd(price, prompt, a.maxTokens);
    if (!(await budget.canSpend(reserve))) {
      if (chain.capReachedOn !== today) log(`[ai] today's AI spend cap (${budget.capUsd.toFixed(2)} USD) is reached: every agent uses its rules until 00:00 UTC`);
      chain.capReachedOn = today;
      return null;
    }
    if (!(await budget.canAgentSpend(c.agent.id, reserve))) return null;
    await chain.pace(p);
    if (chain.timeLeft() < MIN_CALL_MS) return outOfTime();
    const timeoutMs = Math.min(CALL_TIMEOUT_MS, chain.timeLeft());
    try {
      const reply = await p.chat(a.messages, { model, maxTokens: a.maxTokens, timeoutMs, ...(a.responseFormat ? { responseFormat: a.responseFormat } : {}) });
      // no usage in the answer: charge the reserve
      const tokens: Tokens = { provider: p.name, model, tier, prompt: reply.usage?.prompt_tokens ?? Math.ceil(prompt * RESERVE_MARGIN), completion: reply.usage?.completion_tokens ?? a.maxTokens };
      const usd = chargeFor(price, tokens.prompt, tokens.completion);
      await budget.recordCall({ provider: p.name, agentId: c.agent.id, ok: true, prompt: tokens.prompt, completion: tokens.completion, spendUsd: usd });
      log(`[ai] ${p.name} ${model} ${c.agent.name} ${a.what} (${a.why}): ${tokens.prompt}+${tokens.completion} tokens, ${usd.toFixed(6)} USD, answered`);
      const line = chain.succeeded(p);
      if (line) log(line);
      return { provider: p, model, key, content: reply.content, tokens };
    } catch (err) {
      const e = asProviderError(p.name, err);
      // a timed-out call may still have run on the provider's side: charge its prompt
      const usd = e.status === null ? chargeFor(price, prompt, 0) : 0;
      await budget.recordCall({ provider: p.name, agentId: c.agent.id, ok: false, prompt: 0, completion: 0, spendUsd: usd });
      log(`[ai] ${p.name} ${model} ${c.agent.name} ${a.what} (${a.why}): 0+0 tokens, ${usd.toFixed(6)} USD, failed (${e.message})`);
      const line = chain.failed(p, e);
      if (line) log(line);
    }
  }
  return null;
}

/** The rule decision, through the same validation as a model's. */
export const ruleResult = (c: AgentContext, fallback = false): DecisionResult => ({
  decision: validateDecision(ruleDecision(c), c) ?? emptyDecision('rules', ''),
  brain: 'rules',
  model: null,
  fallback,
});

/** A decision in a few words, for traces. */
export function decisionSummary(d: Decision): string {
  const parts: string[] = [];
  const sells = d.sellOrders.length + d.farmActions.filter((a) => a.t === 'sell').length;
  if (sells) parts.push(`${sells} sale${sells === 1 ? '' : 's'}`);
  const feed = d.farmActions.filter((a) => a.t === 'buyFeed' || a.t === 'buyFeedOnCredit').length;
  if (feed) parts.push('feed');
  if (d.offers.length) parts.push(`${d.offers.length} offer${d.offers.length === 1 ? '' : 's'}`);
  if (d.buyOrders.length || d.fills.length) parts.push(`${d.buyOrders.length + d.fills.length} buys`);
  const restock = d.restock.cheap + d.restock.standard + d.restock.premium;
  if (restock) parts.push(`restock ${restock}`);
  return parts.length ? parts.join(', ') : 'no move';
}

/** Stores a trace; a storage failure is logged, never thrown into a day close. */
async function keep(opts: BrainOptions, draft: TraceDraft): Promise<string> {
  if (!opts.traces) return draft.id;
  try {
    await opts.traces.record(draft);
  } catch (err) {
    opts.log(`[agents] trace not stored: ${err instanceof Error ? err.message : String(err)}`);
  }
  return draft.id;
}

const ruleStep = (out: string): BrainStep => ({ node: 'rules', type: 'script', model: null, ms: 0, out, usd: 0 });

type TraceBase = Pick<TraceDraft, 'agentId' | 'agentName' | 'agentKind' | 'day'>;
const traceBase = (c: AgentContext): TraceBase => ({ agentId: c.agent.id, agentName: c.agent.name, agentKind: c.agent.kind, day: c.day });
const farmNames = (c: AgentContext): Map<string, string> => new Map(c.farms.map((f) => [f.farmId, f.name]));
const draft = (c: TraceBase, d: Omit<TraceDraft, 'id' | keyof TraceBase | 'requestId' | 'chainId'> & Partial<Pick<TraceDraft, 'id' | 'requestId' | 'chainId'>>): TraceDraft => ({
  id: d.id ?? newTraceId(),
  requestId: d.requestId ?? null,
  chainId: d.chainId ?? null,
  ...c,
  ...d,
});

/**
 * agent-day through its graph (the gate, its first two steps, has already passed in decide): the run,
 * its answer checked again (check_action) and laid over the rules' routine.
 */
async function decideByGraph(c: AgentContext, opts: BrainOptions, input: AgentDayInput, snap: Snapshot, gate: { why: string }, why: string): Promise<{ result: DecisionResult } | { why: string }> {
  const snapOut = `ratio ${snap.priceRatio}, stock ${snap.stock}, coins ${snap.coinBuffer}, moves ${snap.allowed.join('/')}`;
  const call = await callGraph('agent-day', input, opts, c.agent);
  if (!call.ok) return { why: call.why };
  const action = checkAction(input, snap, call.run.output);
  if (!action) {
    opts.log(`[agents] ${c.agent.name}: agent-day answer failed check_action; falling back`);
    return { why: 'graph answer failed check_action' };
  }
  const rule = validateDecision(ruleDecision(c), c) ?? emptyDecision('rules', '');
  const decision = validateDecision(composeDecision(c, rule, action), c, (what) => opts.log(`[agents] ${c.agent.name}: dropped ${what}`));
  if (!decision) return { why: 'graph decision failed validation' };
  const path: { node: string; out: string; pick?: string }[] = [
    { node: 'read_snapshot', out: snapOut },
    { node: 'skip_check', out: `go: ${gate.why}` },
  ];
  if (action.skipped) path.push({ node: 'check_action', out: 'HOLD (skipped in the graph)' });
  else {
    if (action.regime) path.push({ node: 'regime', out: action.regime, pick: action.regime });
    path.push({ node: 'move', out: action.move, pick: action.move });
    path.push({ node: 'route_move', out: action.move === 'HOLD' ? 'HOLD: straight to check_action' : `${action.move}: to fill` });
    if (action.move !== 'HOLD') path.push({ node: 'fill', out: `${actionSummary(action)}${action.reason ? `: "${action.reason}"` : ''}` });
    path.push({ node: 'check_action', out: action.clamped.length ? `valid, clamped ${action.clamped.join(', ')}` : 'valid' });
  }
  const run = call.run;
  const tokens = run.usage ?? { prompt: 0, completion: 0 };
  const id = await keep(
    opts,
    draft(traceBase(c), {
      graph: 'agent-day',
      path: 'graph',
      why,
      steps: graphSteps('agent-day', path, run, call.usd),
      input,
      output: scrub(run.output),
      summary: actionSummary(action),
      tokens,
      usd: call.usd,
      ms: run.ms,
      requestId: run.requestId,
    }),
  );
  return {
    result: { decision, brain: 'graph', model: 'agent-day', fallback: false, tokens: { provider: 'graph', model: 'agent-day', tier: 'cheap', prompt: tokens.prompt, completion: tokens.completion }, trace: id },
  };
}

/** A player's real counter on an agent's card, for haggle-round. */
export interface CounterAsk {
  agent: { id: string; name: string; kind: AgentContext['agent']['kind']; entrant: string | null };
  day: number;
  /** The trace of the decision that made the offer (the haggle-round run is chained to it). */
  decisionTrace: string | null;
  input: HaggleInput;
}

/** Most a player waits for the agent's answer to a counter before the rules answer instead. */
export const COUNTER_TIMEOUT_MS = 8000;

/**
 * haggle-round on a real counter, only where the rules cannot answer alone (the caller has already let
 * code accept an ask on the agent's side of its floor and walk from an insult): margin, Jev's ACCEPT,
 * COUNTER or WALK, the counter line, the clamp. Under the agent's fair share and the caps, chained to
 * the decision that made the offer. Null when the graph is unset or the run fails: the rules answer.
 */
/** Tag on a haggle-round run that replays a past counter: shown on /brain and in the data, never applied. */
export const REPLAY_TAG = 'MANUAL REPLAY';

export async function haggleCounter(ask: CounterAsk, opts: BrainOptions, replay: { fromDay: number } | null = null): Promise<{ response: HaggleResponse; price: number; line: string } | null> {
  if (!opts.graphs?.configured('haggle-round')) return null;
  if (replay ? await atTarget(opts) : !(await opts.budget.withinShare(ask.agent.id, 'headroom'))) return null;
  const input = ask.input;
  const m = haggleMargin(input);
  const marginOut = `margin ${m.margin}, stretch ${m.stretch}, goodwill ${m.goodwill}`;
  const base = { agentId: ask.agent.id, agentName: ask.agent.name, agentKind: ask.agent.kind, day: ask.day, chainId: replay ? null : ask.decisionTrace };
  const counterWhy = `a player's counter at ${input.ask} on ${input.item}, round ${input.round + 1}`;
  const why = replay ? `${REPLAY_TAG} of ${counterWhy} on day ${replay.fromDay}; not applied to the game` : counterWhy;
  const tag = (summary: string) => (replay ? `${REPLAY_TAG}: ${summary}` : summary);
  // a replay has no player waiting on it: the graph's own timeout
  const call = await callGraph('haggle-round', input, opts, ask.agent, replay ? undefined : COUNTER_TIMEOUT_MS);
  const out = call.ok ? clampHaggle(input, call.run.output) : null;
  if (!call.ok || !out) {
    await keep(
      opts,
      draft(base, {
        graph: 'haggle-round',
        path: 'rules',
        why: `${why}; ${call.ok ? 'answer failed the clamp' : call.why}`,
        steps: [{ node: 'margin', type: 'script', model: null, ms: 0, out: marginOut, usd: 0 }, ruleStep('the rules answer the counter')],
        input,
        output: null,
        summary: tag('the rules answer the counter'),
        tokens: { prompt: 0, completion: 0 },
        usd: call.ok ? call.usd : 0,
        ms: call.ok ? call.run.ms : 0,
      }),
    );
    return null;
  }
  const path: { node: string; out: string; pick?: string }[] = [
    { node: 'margin', out: marginOut },
    { node: 'respond', out: out.response, pick: out.response },
  ];
  if (out.response === 'COUNTER') path.push({ node: 'counter', out: `${out.price.toFixed(2)}${out.line ? `: "${out.line}"` : ''}` });
  if (out.response === 'WALK') path.push({ node: 'assemble_walk', out: 'the walk-away answer: price 0, no line' });
  path.push({ node: 'clamp', out: out.clamped.length ? `clamped ${out.clamped.join(', ')}` : 'within bounds' });
  await keep(
    opts,
    draft(base, {
      graph: 'haggle-round',
      path: 'graph',
      why,
      steps: graphSteps('haggle-round', path, call.run, call.usd),
      input,
      output: { response: out.response, price: out.price, line: out.line },
      summary: tag(out.response === 'COUNTER' ? `COUNTER at ${out.price.toFixed(2)}` : out.response),
      tokens: call.run.usage ?? { prompt: 0, completion: 0 },
      usd: call.usd,
      ms: call.run.ms,
      requestId: call.run.requestId,
    }),
  );
  return { response: out.response, price: out.price, line: out.line };
}

/**
 * One agent's decision. First the gate (agent-day's snapshot and skip check, in code): when nothing
 * meaningful changed the rules' routine stands and no model is called. Then the agent's fair share of
 * the day's target. Then its graph, a plain SERV call, the rules.
 */
/** A model could be asked now: today's cap not reached, model time left in this close, and the graph or plain SERV not paused. */
function modelPathOpen(opts: BrainOptions, graph: GraphName): boolean {
  if (opts.chain.capReachedOn === opts.budget.today()) return false;
  if (opts.chain.timeLeft() < MIN_CALL_MS) {
    const line = opts.chain.outOfTime();
    if (line) opts.log(line);
    return false;
  }
  return (opts.graphs?.ready(graph) ?? false) || (opts.chain.configured && opts.chain.ready().length > 0);
}

export async function decide(c: AgentContext, opts: BrainOptions, seen: DecideSeen = {}): Promise<DecisionResult> {
  if (!seen.burst && c.agent.struggling && c.day % 2 === 1) {
    await opts.budget.record('skipped');
    return { decision: emptyDecision('too broke to pay for a decision today', brokeLine(c.agent.kind)), brain: 'skipped', model: null, fallback: false };
  }
  const graphOn = opts.graphs?.configured('agent-day') ?? false;
  if (!opts.chain.configured && !graphOn) return ruleResult(c);
  const input = agentDayInput(c, seen);
  const snap = readSnapshot(input);
  const gate = skipCheck(input, snap, { priceMove: opts.priceMove ?? PRICE_MOVE, gapDays: opts.gapDays ?? DECISION_GAP_DAYS, staleDays: opts.staleDays ?? STALE_DAYS });
  const state = gateState(input, snap);
  if (gate.skip && !seen.burst) {
    // held by code: the rules' routine, no model
    await opts.budget.record('skipped');
    return ruleResult(c);
  }
  if (!modelPathOpen(opts, 'agent-day')) {
    // no model path can run now (the graph and plain SERV paused, the cap reached or the close's model
    // time spent): held on the rules with no call and no trace, as a gated day is
    await opts.budget.record('skipped');
    return ruleResult(c);
  }
  if (seen.burst ? await atTarget(opts) : !(await opts.budget.withinShare(c.agent.id))) {
    await opts.budget.record('skipped');
    return ruleResult(c);
  }
  const why = seen.burst ? `${BURST_WHY}; ${gate.skip ? 'nothing changed' : gate.why}` : gate.why;
  let reason: string = why;
  if (graphOn) {
    const g = await decideByGraph(c, opts, input, snap, gate, why);
    if ('result' in g) return { ...g.result, gate: state };
    reason = `${why}; ${g.why}`;
  }
  const t0 = Date.now();
  const plain = await decidePlain(c, opts, why);
  const ms = Date.now() - t0;
  const res = plain.result;
  const usd = plain.usd;
  const id = await keep(
    opts,
    draft(traceBase(c), {
      graph: 'agent-day',
      path: plain.path,
      why: plain.path === 'plain' ? reason : `${reason}; ${plain.why}`,
      steps:
        plain.path === 'plain'
          ? [
              { node: 'read_snapshot', type: 'script', model: null, ms: null, out: `ratio ${snap.priceRatio}, stock ${snap.stock}, coins ${snap.coinBuffer}`, usd: 0 },
              { node: 'skip_check', type: 'script', model: null, ms: null, out: `go: ${gate.why}`, usd: 0 },
              { node: 'plain', type: 'agent', model: res.model, ms, out: `${decisionSummary(res.decision)}: "${res.decision.reason}"`, usd },
            ]
          : [
              { node: 'read_snapshot', type: 'script', model: null, ms: null, out: `ratio ${snap.priceRatio}, stock ${snap.stock}, coins ${snap.coinBuffer}`, usd: 0 },
              { node: 'skip_check', type: 'script', model: null, ms: null, out: `go: ${gate.why}`, usd: 0 },
              ruleStep(`${decisionSummary(res.decision)}${res.decision.reason ? `: "${res.decision.reason}"` : ''}`),
            ],
      input: { day: c.day, multiplier: r2(c.market.multiplier), cash: Math.round(c.agent.cash), struggling: c.agent.struggling, crash: c.market.crash },
      output: scrub({ reason: res.decision.reason, offers: res.decision.offers.map((o) => ({ kind: o.kind, farmId: o.farmId })), summary: decisionSummary(res.decision) }, farmNames(c)),
      summary: decisionSummary(res.decision),
      tokens: res.tokens ? { prompt: res.tokens.prompt, completion: res.tokens.completion } : { prompt: 0, completion: 0 },
      usd,
      ms,
    }),
  );
  return { ...res, trace: id, ...(plain.path === 'plain' ? { gate: state } : {}) };
}

/** The plain SERV call (the old single-prompt decision), falling back to the rules. */
async function decidePlain(c: AgentContext, opts: BrainOptions, why: string): Promise<{ result: DecisionResult; path: BrainPath; why: string; usd: number }> {
  if (!opts.chain.configured) {
    await opts.budget.record('fallbacks', 0, c.agent.id);
    return { result: ruleResult(c, true), path: 'rules', why: 'no plain SERV key', usd: 0 };
  }
  const answer = await ask(c, opts, { what: 'decision', why, tier: 'cheap', messages: decisionMessages(c), maxTokens: DECISION_MAX_TOKENS, responseFormat: decisionFormat() });
  if (!answer) {
    await opts.budget.record('fallbacks', 0, c.agent.id);
    return { result: ruleResult(c, true), path: 'rules', why: 'plain SERV unavailable, capped or out of time', usd: 0 };
  }
  const brain = answer.provider.name;
  if ('cached' in answer) {
    const again = typeof answer.cached === 'string' ? null : validateDecision(answer.cached, c);
    if (again) return { result: { decision: again, brain, model: answer.model, fallback: false }, path: 'plain', why: 'same prompt today, reused', usd: 0 };
    return { result: ruleResult(c, true), path: 'rules', why: 'cached answer no longer valid', usd: 0 };
  }
  const usd = (answer.tokens.prompt * priceOf(opts.pricing, answer.model).input + answer.tokens.completion * priceOf(opts.pricing, answer.model).output) / 1e6;
  const decision = validateDecision(answer.content, c, (what) => opts.log(`[agents] ${c.agent.name}: dropped ${what}`));
  if (decision) {
    if (answer.key) opts.cache?.set(answer.key, decision, opts.budget.today());
    return { result: { decision, brain, model: answer.model, fallback: false, tokens: answer.tokens }, path: 'plain', why: '', usd };
  }
  opts.log(`[agents] ${c.agent.name}: model reply did not match the decision schema; using rules`);
  await opts.budget.record('fallbacks', 0, c.agent.id);
  return { result: { ...ruleResult(c, true), tokens: answer.tokens }, path: 'rules', why: 'plain answer did not match the schema', usd };
}

/** The weekly reflection (the week's strategy): its graph, then a plain SERV call on the main model, then the rule template. */
export async function reflect(c: AgentContext, week: WeekNumbers, opts: BrainOptions, seen: DecideSeen = {}): Promise<ReflectionResult> {
  const rules = (fallback: boolean): ReflectionResult => ({ text: ruleReflection(c, week), brain: 'rules', model: null, fallback });
  const graphOn = opts.graphs?.configured('weekly-strategy') ?? false;
  if (!opts.chain.configured && !graphOn) return rules(false);
  // a model writes an agent's note once a real week (LLM_NOTE_HOURS); the in-game weeks between use the template
  const lastNote = seen.lastNoteAt;
  if (!seen.burst && lastNote !== null && lastNote !== undefined && opts.budget.nowMs() - lastNote < (opts.noteHours ?? NOTE_HOURS) * 3_600_000) {
    await opts.budget.record('skipped');
    return rules(false);
  }
  if (seen.burst ? await atTarget(opts) : !(await opts.budget.withinShare(c.agent.id))) {
    await opts.budget.record('skipped');
    return rules(false);
  }
  const why = seen.burst ? `${BURST_WHY}; the week so far` : 'the week is up';
  let reason = why;
  if (graphOn) {
    const input = weeklyInput(c, week);
    const s = weekSummary(input);
    const call = await callGraph('weekly-strategy', input, opts, c.agent);
    const stored = call.ok ? storeNote(call.run.output) : null;
    if (call.ok && stored) {
      const path = [
        { node: 'week_summary', out: `cash ${s.cashChange >= 0 ? '+' : ''}${s.cashChange} (${s.verdict}), deal rate ${s.dealRate}` },
        { node: 'strategy', out: `"${cleanText(stored.note, 90)}"` },
        { node: 'quality', out: stored.verdict, pick: stored.verdict },
        { node: 'store_note', out: `${stored.note.length} chars` },
      ];
      const tokens = call.run.usage ?? { prompt: 0, completion: 0 };
      await keep(
        opts,
        draft(traceBase(c), {
          graph: 'weekly-strategy',
          path: 'graph',
          why,
          steps: graphSteps('weekly-strategy', path, call.run, call.usd),
          input,
          output: { note: stored.note, verdict: stored.verdict },
          summary: cleanText(stored.note, 100),
          tokens,
          usd: call.usd,
          ms: call.run.ms,
          requestId: call.run.requestId,
        }),
      );
      return { text: stored.note, brain: 'graph', model: 'weekly-strategy', fallback: false, tokens: { provider: 'graph', model: 'weekly-strategy', tier: 'main', ...tokens } };
    }
    reason = `${why}; ${call.ok ? 'note failed store_note' : call.why}`;
  }
  const t0 = Date.now();
  const result = await reflectPlain(c, week, opts, rules);
  const ms = Date.now() - t0;
  const usd = result.tokens ? (result.tokens.prompt * priceOf(opts.pricing, result.tokens.model).input + result.tokens.completion * priceOf(opts.pricing, result.tokens.model).output) / 1e6 : 0;
  await keep(
    opts,
    draft(traceBase(c), {
      graph: 'weekly-strategy',
      path: result.brain === 'rules' ? 'rules' : 'plain',
      why: reason,
      steps: result.brain === 'rules' ? [ruleStep('the weekly template')] : [{ node: 'plain', type: 'agent', model: result.model, ms, out: `"${cleanText(result.text, 90)}"`, usd }],
      input: { week },
      output: { note: result.text },
      summary: cleanText(result.text, 100),
      tokens: result.tokens ? { prompt: result.tokens.prompt, completion: result.tokens.completion } : { prompt: 0, completion: 0 },
      usd,
      ms,
    }),
  );
  return result;
}

async function reflectPlain(c: AgentContext, week: WeekNumbers, opts: BrainOptions, rules: (fallback: boolean) => ReflectionResult): Promise<ReflectionResult> {
  if (!opts.chain.configured) return rules(true);
  const answer = await ask(c, opts, {
    what: 'reflection',
    why: 'weekly strategy',
    tier: 'main',
    messages: [
      { role: 'system', content: REFLECT_SYSTEM(c) },
      { role: 'user', content: JSON.stringify({ week, cash: c.agent.cash, lastReflection: c.agent.reflection, reasons: c.agent.reasons, trend: c.market.trend }) },
    ],
    maxTokens: REFLECTION_MAX_TOKENS,
  });
  if (answer && 'cached' in answer && typeof answer.cached === 'string') return { text: answer.cached, brain: answer.provider.name, model: answer.model, fallback: false };
  if (!answer || 'cached' in answer) {
    await opts.budget.record('fallbacks', 0, c.agent.id);
    return rules(true);
  }
  const text = cleanText(answer.content.replace(/^["'`]+|["'`]+$/g, ''), 400);
  if (text.length >= 20) {
    if (answer.key) opts.cache?.set(answer.key, text, opts.budget.today());
    return { text, brain: answer.provider.name, model: answer.model, fallback: false, tokens: answer.tokens };
  }
  opts.log(`[agents] ${c.agent.name}: model reflection was empty; using the template`);
  await opts.budget.record('fallbacks', 0, c.agent.id);
  return { ...rules(true), tokens: answer.tokens };
}

export interface EntryVerdict {
  enter: boolean;
  /** The entrant registry key picked (one of the free ones). */
  entrant: string | null;
  trace: string;
}

/**
 * rival-entry through its graph, when a new AI farm could enter today (the rule's own conditions
 * hold and the floor is met): ENTER or WAIT, and which entrant. Null when the graph is unset or the
 * run fails: the rule's coin flip decides then.
 */
export async function entryVerdict(input: EntryInput, opts: BrainOptions, burst = false): Promise<EntryVerdict | null> {
  if (!opts.graphs?.configured('rival-entry')) return null;
  if (burst ? await atTarget(opts) : !(await opts.budget.withinShare('street', 'headroom'))) return null;
  const s = entrySignals(input);
  const signalsOut = `shortage ${s.shortage ? 'yes' : 'no'}, bust ${s.bust ? 'yes' : 'no'}, room ${s.room}, players ${input.signals.players}`;
  const base: TraceBase = { agentId: null, agentName: 'Yolk Street', agentKind: null, day: input.day };
  const signal = s.shortage ? 'eggs ran short' : s.bust ? 'a rival went bust' : 'no shortage or bust: the entry rule would not open a farm';
  const why = burst ? `${BURST_WHY}; ${signal}` : signal;
  const call = await callGraph('rival-entry', input, opts, { id: 'street', name: 'Yolk Street' });
  const parsed = call.ok ? entryOutputSchema.safeParse(call.run.output) : null;
  if (!call.ok || !parsed?.success) {
    await keep(
      opts,
      draft(base, {
        graph: 'rival-entry',
        path: 'rules',
        why: `${why}; ${call.ok ? 'answer did not match' : call.why}`,
        steps: [{ node: 'signals', type: 'script', model: null, ms: 0, out: signalsOut, usd: 0 }, ruleStep('the entry chance decides')],
        input,
        output: null,
        summary: 'the rule decides (a coin flip)',
        tokens: { prompt: 0, completion: 0 },
        usd: call.ok ? call.usd : 0,
        ms: call.ok ? call.run.ms : 0,
      }),
    );
    return null;
  }
  const out = parsed.data;
  const enter = out.decision === 'ENTER' && s.room > 0;
  const picked = enter ? (input.entrants.find((e) => e.key === out.entrant) ?? pickEntrant(input)) : null;
  const path: { node: string; out: string; pick?: string }[] = [
    { node: 'signals', out: signalsOut },
    { node: 'enter', out: out.decision, pick: out.decision },
  ];
  if (out.decision === 'ENTER') path.push({ node: 'pick_entrant', out: picked ? `${picked.name}: ${picked.hens} hens, ${picked.cash} coins` : 'no free entrant' });
  const id = await keep(
    opts,
    draft(base, {
      graph: 'rival-entry',
      path: 'graph',
      why,
      steps: graphSteps('rival-entry', path, call.run, call.usd),
      input,
      output: { decision: out.decision, entrant: picked?.key ?? null, name: picked?.name ?? null },
      summary: enter && picked ? `ENTER: ${picked.name}` : 'WAIT',
      tokens: call.run.usage ?? { prompt: 0, completion: 0 },
      usd: call.usd,
      ms: call.run.ms,
      requestId: call.run.requestId,
    }),
  );
  return { enter: enter && picked !== null, entrant: picked?.key ?? null, trace: id };
}

/** The daily AI spend line: graph runs and plain SERV calls today, against the shared cap. */
export async function spendLine(budget: InferenceBudget): Promise<string> {
  const u = await budget.providerUsage();
  const part = (n: SpendSource, label: string): string => `${label} ${u[n].calls} ${n === 'graph' ? 'runs' : 'calls'}${u[n].failures ? ` (${u[n].failures} failed)` : ''} ${u[n].spendUsd.toFixed(4)} USD`;
  const all = await budget.usage();
  const { perAgent, released } = budget.allowance();
  const day = Date.parse(`${budget.today()}T00:00:00Z`);
  const expected = Math.round(budget.target * Math.min(1, (budget.nowMs() - day) / 86_400_000));
  return `[ai] today: ${part('graph', 'graphs')}, ${part('serv', 'plain SERV')}; model-backed decisions ${all.calls + all.failures} of the ${budget.target} target (${expected} by now; ${released} of ${perAgent} an agent released), ${all.skipped} held by code; cap ${budget.capUsd.toFixed(2)} USD`;
}

/**
 * The agents' mode: the source whose answer is the latest within MODE_WINDOW_DAYS in-game days (rows
 * of each agent's latest model answer: source and day), unless it has been refused since (a bad key,
 * a missing graph or no credits) or the shared cap is spent today; else the rules.
 */
export function aiModeOf(answers: readonly Record<string, unknown>[], today: number, chain: ProviderChain, capReached: boolean, graphs?: GraphClient): AiMode {
  if (capReached) return 'rules';
  let best: { provider: 'graph' | 'serv'; day: number } | null = null;
  for (const a of answers) {
    const provider = a.provider;
    if ((provider !== 'graph' && provider !== 'serv') || a.day === null || a.day === undefined) continue;
    const day = num(a.day);
    if (day < today - MODE_WINDOW_DAYS) continue;
    if (provider === 'serv' && !chain.usable('serv')) continue;
    if (provider === 'graph' && !graphs?.usable('agent-day') && !graphs?.usable('weekly-strategy')) continue;
    if (!best || day > best.day) best = { provider, day };
  }
  return best?.provider ?? 'rules';
}
