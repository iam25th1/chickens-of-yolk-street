// The code side of the four graphs: what each graph is sent (its structured input), the same checks
// its script nodes run (mirrored here so the game can skip a call that would end in a skip, and so
// every answer is checked again before it touches the game), and how an answer becomes game actions.
// The console's script nodes and these functions follow the same rules (docs/graphs/*-graph-prompt.txt).
// Inputs carry farms by public name only, never an id, an email or a key.
import { z } from 'zod';
import { ECONOMY, EGG_GRADES, FEED_TIERS, feedGramsPerHenDay, type AgentRole, type EggGrade, type FeedTier } from '@coys/shared';
import { personaFor, personalityFor } from './cast';
import { cleanText, REASON_MAX, type AgentContext, type Decision, type FarmBrief, type Offer, type WeekNumbers } from './decision';

const r2 = (v: number): number => Math.round(v * 100) / 100;
const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));
const sum = (o: Record<string, number>): number => Object.values(o).reduce((a, b) => a + b, 0);

// ---- agent-day ---------------------------------------------------------------------------------

export const REGIMES = ['GLUT', 'BALANCED', 'SHORTAGE', 'CRASH'] as const;
export const MOVES = ['HOLD', 'SELL', 'BUY_FEED', 'OFFER'] as const;
export type Regime = (typeof REGIMES)[number];
export type Move = (typeof MOVES)[number];

/** Coins kept back for ten decision fees before anything is spent. */
export const COIN_RESERVE = 5;
/** Farms the graph sees at most: the ones an offer could go to first. */
export const GRAPH_TARGETS = 4;
/** agent.stock carries every feed tier and egg grade (null where it does not apply). */
export const STOCK_KEYS = [...FEED_TIERS, ...EGG_GRADES] as const;
export type StockKey = (typeof STOCK_KEYS)[number];
/** targets[].contract when the farm has a standing contract with this agent. */
export const CONTRACT_NOTE = 'standing contract with this agent';
/** In-game days without a model decision after which a day is never skipped (40: about two real hours). */
export const STALE_DAYS = 40;

/**
 * The coarse state the gate compares: the market's balance (over: a glut or a crash; under: a
 * shortage; even), the agent's cash (low: struggling; thin: under 20 coins spare; ok) and its stock
 * (short: a rival under 2 days of feed or a supplier under 30 bags; full: a rival with over 4 eggs a
 * hen in the crate; ok). A model is asked when one of them changed since its last model decision.
 */
export interface GateState {
  market: 'over' | 'even' | 'under';
  cash: 'low' | 'thin' | 'ok';
  stock: 'short' | 'full' | 'ok';
}

const OFFER_KINDS: Record<AgentRole, readonly Offer['kind'][]> = {
  rival: ['undercut', 'buyout-offer'],
  supplier: ['feed-deal', 'credit-terms'],
  buyer: ['bulk-order', 'premium-order', 'standing-contract', 'glut-warning'],
};

/** priceShare bounds by offer kind (the card pricing clamps the same way, game/cards.ts). */
const SHARE: Record<Offer['kind'], [number, number]> = {
  'bulk-order': [0.4, 1],
  'premium-order': [1, 1.6],
  'standing-contract': [0.8, 1.6],
  'feed-deal': [0.8, 1.6],
  'credit-terms': [0.85, 1.4],
  undercut: [0.7, 1],
  'buyout-offer': [0.5, 1.2],
  'glut-warning': [1, 1],
};

export interface AgentDayInput {
  day: number;
  /** stock: every feed tier and egg grade, null where it does not apply (the shape the console's graph takes). */
  agent: { name: string; kind: string; role: AgentRole; persona: string; concession: number; pride: number; cash: number; struggling: boolean; stock: Record<StockKey, number | null>; reasons: string[] };
  market: {
    multiplier: number;
    prices: Record<EggGrade, number>;
    reference: number;
    supplyYesterday: number;
    supplyOverDemand: number[];
    slope: number;
    crash: boolean;
    crashAt: number;
    aiFarms: number;
    playerFarms: number;
  };
  own: { hens: number; capacity: number; eggs: Record<EggGrade, number>; feedKg: number; feedTier: FeedTier; owes: number } | null;
  /** contract: a standing contract with this agent, described, or null. */
  targets: { farm: string; owner: 'player' | 'agent'; hens: number; eggsPerDay: number; feedDays: number; listed: number; contract: string | null }[];
  last: { multiplier: number | null; daysAgo: number | null; state: GateState | null };
  rules: { decisionFee: number; coinReserve: number; bagPrices: Record<FeedTier, number>; maxBags: number; maxQty: number; offerKinds: readonly string[] };
}

/** What the graph is sent for one agent's day: its own numbers, the market, and up to four farms it could make an offer to. */
export function agentDayInput(c: AgentContext, seen: { lastModelMultiplier?: number | null; lastModelDay?: number | null; lastModelState?: GateState | null }): AgentDayInput {
  const p = personalityFor(c.agent.kind, c.agent.entrant);
  const targets = [...c.farms]
    .sort((a, b) => (b.owner === 'player' ? 1 : 0) - (a.owner === 'player' ? 1 : 0) || b.dailyEggs - a.dailyEggs)
    .slice(0, GRAPH_TARGETS)
    .map((f) => ({
      farm: f.name,
      owner: f.owner,
      hens: f.hens,
      eggsPerDay: Math.round(f.dailyEggs),
      feedDays: r2(f.feedDays),
      listed: f.sells.reduce((n, o) => n + o.qty, 0),
      contract: f.hasContractWithMe ? CONTRACT_NOTE : null,
    }));
  const own = c.own;
  return {
    day: c.day,
    agent: {
      name: c.agent.name,
      kind: c.agent.kind,
      role: c.agent.role,
      persona: cleanText(personaFor(c.agent.kind, c.agent.entrant), 400),
      concession: p.concession,
      pride: p.pride,
      cash: Math.round(c.agent.cash * 10) / 10,
      struggling: c.agent.struggling,
      stock: Object.fromEntries(STOCK_KEYS.map((k) => [k, typeof c.agent.stock[k] === 'number' ? Math.round(c.agent.stock[k]) : null])) as Record<StockKey, number | null>,
      reasons: c.agent.reasons.slice(-2),
    },
    market: {
      multiplier: r2(c.market.multiplier),
      prices: Object.fromEntries(EGG_GRADES.map((g) => [g, r2(c.market.prices[g])])) as Record<EggGrade, number>,
      reference: Math.round(c.market.reference),
      supplyYesterday: Math.round(c.market.supplyYesterday),
      supplyOverDemand: c.market.trend.supplyOverDemand.map(r2),
      slope: r2(c.market.trend.slope),
      crash: c.market.crash,
      crashAt: ECONOMY.market.crashAt,
      aiFarms: c.market.open.aiFarms,
      playerFarms: c.market.open.playerFarms,
    },
    own: own
      ? {
          hens: own.hens,
          capacity: own.capacity,
          eggs: { ...own.crate },
          feedKg: Math.round(sum(own.feedGrams as unknown as Record<string, number>) / 1000),
          feedTier: own.feedTier,
          owes: r2(own.owes),
        }
      : null,
    targets,
    last: {
      multiplier: seen.lastModelMultiplier && seen.lastModelMultiplier > 0 ? r2(seen.lastModelMultiplier) : null,
      daysAgo: seen.lastModelDay === null || seen.lastModelDay === undefined ? null : c.day - seen.lastModelDay,
      state: seen.lastModelState ?? null,
    },
    rules: {
      decisionFee: 0.5,
      coinReserve: COIN_RESERVE,
      bagPrices: Object.fromEntries(FEED_TIERS.map((t) => [t, ECONOMY.feed.tiers[t].bagPrice])) as Record<FeedTier, number>,
      maxBags: 10,
      maxQty: 200,
      offerKinds: OFFER_KINDS[c.agent.role],
    },
  };
}

export interface Snapshot {
  /** The market multiplier: today's price against the base price. */
  priceRatio: number;
  /** Latest supply over demand (above 1 a glut). */
  supplyRatio: number;
  /** Rivals: eggs in the crate; suppliers: bags in stock; buyers: eggs in stock. */
  stock: number;
  /** Rivals: days of laying the crate holds. */
  stockDays: number;
  /** Cash above the reserve of ten decision fees. */
  coinBuffer: number;
  /** Rivals: days of feed left. */
  feedDays: number;
  /** Player farms an offer may go to, by public name. */
  offerTo: string[];
  allowed: Move[];
  bounds: {
    sellGrades: EggGrade[];
    sellQtyMax: number;
    sellShare: [number, number];
    feedBagsMax: Record<FeedTier, number>;
    markup: [number, number];
    offerKinds: Offer['kind'][];
  };
}

/** Node read_snapshot: the numbers every later step works from. */
export function readSnapshot(input: AgentDayInput): Snapshot {
  const role = input.agent.role;
  const own = input.own;
  const eggs = own ? sum(own.eggs) : 0;
  const stock = role === 'rival' ? eggs : Object.values(input.agent.stock).reduce<number>((n, v) => n + (v ?? 0), 0);
  const layPerDay = own ? Math.max(1, own.hens * 0.8) : 1;
  const coinBuffer = r2(input.agent.cash - COIN_RESERVE);
  const feedDays = own ? r2((own.feedKg * 1000) / Math.max(1, own.hens * feedGramsPerHenDay())) : 0;
  const supplyRatio = input.market.supplyOverDemand.at(-1) ?? (input.market.reference > 0 ? r2(input.market.supplyYesterday / input.market.reference) : 1);
  const offerTo = input.targets.filter((t) => t.owner === 'player').map((t) => t.farm);
  const feedBagsMax = Object.fromEntries(
    FEED_TIERS.map((t) => [t, role === 'supplier' ? 200 : Math.max(0, Math.min(10, Math.floor(Math.max(0, coinBuffer) / input.rules.bagPrices[t])))]),
  ) as Record<FeedTier, number>;
  const sellGrades = own ? EGG_GRADES.filter((g) => own.eggs[g] > 0) : [];
  const allowed: Move[] = ['HOLD'];
  if (role === 'rival' && eggs > 0) allowed.push('SELL');
  if (role === 'supplier') allowed.push('SELL');
  // a rival short of cash may still buy feed on the Loyalist's credit
  if ((role === 'rival' && (feedBagsMax.cheap > 0 || feedDays < 3)) || (role === 'supplier' && coinBuffer > 0)) allowed.push('BUY_FEED');
  if (offerTo.length > 0) allowed.push('OFFER');
  return {
    priceRatio: input.market.multiplier,
    supplyRatio: r2(supplyRatio),
    stock,
    stockDays: r2(eggs / layPerDay),
    coinBuffer,
    feedDays,
    offerTo,
    allowed,
    bounds: { sellGrades, sellQtyMax: Math.min(200, eggs), sellShare: [0.7, 1.3], feedBagsMax, markup: [0.8, 1.6], offerKinds: [...OFFER_KINDS[role]] },
  };
}

/**
 * The gate's state for today (see GateState). The market's balance has a margin, so supply hovering
 * at a line does not flip it day after day: from even it turns over past 1.15 x demand and under
 * below 0.85; once over (or under) it stays so until supply crosses back to demand (1.0). A crash
 * (or a price at the crash line) is over at once.
 */
export function gateState(input: AgentDayInput, s: Snapshot, before: GateState | null = input.last.state): GateState {
  const role = input.agent.role;
  const r = s.supplyRatio;
  const was = before?.market ?? 'even';
  const market =
    input.market.crash || s.priceRatio <= input.market.crashAt
      ? 'over'
      : was === 'over'
        ? r >= 1
          ? 'over'
          : r < 0.85
            ? 'under'
            : 'even'
        : was === 'under'
          ? r <= 1
            ? 'under'
            : r > 1.15
              ? 'over'
              : 'even'
          : r > 1.15
            ? 'over'
            : r < 0.85
              ? 'under'
              : 'even';
  const cash = input.agent.struggling ? 'low' : s.coinBuffer < 20 ? 'thin' : 'ok';
  const own = input.own;
  const stock =
    role === 'rival' && own
      ? s.feedDays < 2
        ? 'short'
        : s.stock > own.hens * 4
          ? 'full'
          : 'ok'
      : role === 'supplier' && s.stock < 30
        ? 'short'
        : 'ok';
  return { market, cash, stock };
}

export interface GateOptions {
  /** A move of the price ratio by this share since the last model decision is meaningful (LLM_PRICE_MOVE). */
  priceMove: number;
  /** In-game days a model decision stands at least (LLM_DECISION_GAP_DAYS). */
  gapDays: number;
  staleDays: number;
}

export const DEFAULT_GATE: GateOptions = { priceMove: 0.15, gapDays: 3, staleDays: STALE_DAYS };

/**
 * Node skip_check, and the gate the game runs before any model call (graph or plain): the day is
 * skipped (HOLD on the rules' routine, no model) when nothing can be done, when a model decided
 * within gapDays, or when nothing meaningful changed since its last model decision: the price ratio
 * moved less than priceMove and the market, cash and stock states are the same. A first look, or a
 * decision older than staleDays, is never skipped.
 */
export function skipCheck(input: AgentDayInput, s: Snapshot, when: GateOptions = DEFAULT_GATE): { skip: boolean; why: string } {
  if (s.allowed.length === 1) return { skip: true, why: 'nothing to act on' };
  const last = input.last;
  if (last.multiplier === null || last.daysAgo === null) return { skip: false, why: 'first look' };
  if (last.daysAgo < when.gapDays) return { skip: true, why: 'decided lately' };
  if (last.daysAgo >= when.staleDays) return { skip: false, why: `no model decision for ${last.daysAgo} days` };
  const changes: string[] = [];
  if (Math.abs(s.priceRatio / last.multiplier - 1) >= when.priceMove) changes.push(`price ${last.multiplier} to ${s.priceRatio}`);
  const now = gateState(input, s);
  const before = last.state;
  if (!before) changes.push('no earlier state');
  else for (const k of ['market', 'cash', 'stock'] as const) if (now[k] !== before[k]) changes.push(`${k} ${before[k]} to ${now[k]}`);
  return changes.length ? { skip: false, why: changes.join(', ') } : { skip: true, why: 'nothing meaningful changed' };
}

/** What an agent-day run may answer (fields it leaves out take these defaults). */
export const agentDayOutputSchema = z.object({
  skipped: z.boolean().default(false),
  regime: z.enum(REGIMES).nullable().default(null),
  move: z.enum(MOVES),
  grade: z.enum(EGG_GRADES).nullable().default(null),
  qty: z.number().int().min(0).max(10_000).default(0),
  priceShare: z.number().min(0).max(10).default(0),
  tier: z.enum(FEED_TIERS).nullable().default(null),
  bags: z.number().int().min(0).max(10_000).default(0),
  onCredit: z.boolean().default(false),
  markup: z.number().min(0).max(10).default(0),
  offerKind: z.string().nullable().default(null),
  target: z.string().nullable().default(null),
  line: z.string().default(''),
  reason: z.string().default(''),
});
export type AgentDayOutput = z.infer<typeof agentDayOutputSchema>;

export interface AgentDayAction extends AgentDayOutput {
  /** Fields the check had to clamp or replace. */
  clamped: string[];
}

/**
 * Node check_action: the answer against the schema and the snapshot's bounds. Numbers are clamped,
 * a grade, tier or target outside the allowed ones is replaced by the first allowed one, and a move
 * the role may not make today rejects the whole answer (null: the next fallback decides).
 */
export function checkAction(input: AgentDayInput, s: Snapshot, raw: unknown): AgentDayAction | null {
  const parsed = agentDayOutputSchema.safeParse(raw);
  if (!parsed.success) return null;
  const a: AgentDayAction = { ...parsed.data, clamped: [] };
  const fix = <K extends keyof AgentDayOutput>(k: K, v: AgentDayOutput[K]): void => {
    if (a[k] !== v) {
      (a as AgentDayOutput)[k] = v;
      a.clamped.push(k);
    }
  };
  a.reason = cleanText(a.reason, REASON_MAX);
  a.line = cleanText(a.line, 160);
  if (a.skipped) return { ...a, move: 'HOLD' };
  if (!s.allowed.includes(a.move)) return null;
  const role = input.agent.role;
  if (a.move === 'SELL' && role === 'rival') {
    fix('grade', a.grade && s.bounds.sellGrades.includes(a.grade) ? a.grade : (s.bounds.sellGrades[0] ?? null));
    if (!a.grade || !input.own) return null;
    fix('qty', Math.round(clamp(a.qty, 1, Math.min(s.bounds.sellQtyMax, input.own.eggs[a.grade]))));
    fix('priceShare', r2(clamp(a.priceShare || 1, ...s.bounds.sellShare)));
  } else if (a.move === 'SELL' && role === 'supplier') {
    fix('markup', r2(clamp(a.markup || 1, ...s.bounds.markup)));
  } else if (a.move === 'BUY_FEED') {
    const tier: FeedTier = a.tier ?? (input.own?.feedTier ?? 'standard');
    fix('tier', tier);
    const max = s.bounds.feedBagsMax[tier];
    const credit = role === 'rival' && (a.onCredit || max < 1);
    fix('onCredit', credit);
    fix('bags', Math.round(clamp(a.bags || 1, 1, role === 'supplier' ? 200 : credit ? 10 : Math.max(1, max))));
  } else if (a.move === 'OFFER') {
    const kind = (s.bounds.offerKinds as string[]).includes(a.offerKind ?? '') ? (a.offerKind as Offer['kind']) : s.bounds.offerKinds[0];
    if (!kind) return null;
    fix('offerKind', kind);
    fix('target', a.target && s.offerTo.includes(a.target) ? a.target : (s.offerTo[0] ?? null));
    if (!a.target) return null;
    fix('priceShare', r2(clamp(a.priceShare || 1, ...SHARE[kind])));
    if (kind === 'undercut') {
      fix('grade', a.grade && s.bounds.sellGrades.includes(a.grade) ? a.grade : (s.bounds.sellGrades[0] ?? 'white'));
      fix('qty', Math.round(clamp(a.qty || 1, 1, Math.max(1, s.bounds.sellQtyMax))));
    } else if (kind === 'premium-order') {
      fix('grade', a.grade === 'golden' ? 'golden' : 'brown');
      fix('qty', Math.round(clamp(a.qty || 1, 1, 200)));
    } else if (kind === 'buyout-offer') fix('qty', Math.round(clamp(a.qty || 1, 1, 10)));
    else if (kind === 'standing-contract') fix('qty', Math.round(clamp(a.qty || 1, 1, 30)));
    else if (kind === 'feed-deal' || kind === 'credit-terms') {
      fix('tier', a.tier ?? 'standard');
      fix('bags', Math.round(clamp(a.bags || 1, 1, 10)));
    } else if (kind === 'bulk-order') fix('qty', Math.round(clamp(a.qty || 1, 1, 200)));
  }
  return a;
}

/** The offer an OFFER action makes, with the target's farm id (null when the target is not in the context). */
export function actionOffer(c: AgentContext, a: AgentDayAction): Offer | null {
  if (a.move !== 'OFFER' || !a.target || !a.offerKind) return null;
  const farm = c.farms.find((f: FarmBrief) => f.name === a.target && f.owner === 'player');
  if (!farm) return null;
  const line = a.line;
  const priceShare = a.priceShare;
  switch (a.offerKind as Offer['kind']) {
    case 'undercut':
      return { kind: 'undercut', farmId: farm.farmId, grade: a.grade ?? 'white', qty: Math.max(1, a.qty), priceShare, line };
    case 'buyout-offer':
      return { kind: 'buyout-offer', farmId: farm.farmId, hens: clamp(a.qty, 1, 10), priceShare, line };
    case 'feed-deal':
      return { kind: 'feed-deal', farmId: farm.farmId, tier: a.tier ?? 'standard', bags: clamp(a.bags, 1, 10), priceShare, line };
    case 'credit-terms':
      return { kind: 'credit-terms', farmId: farm.farmId, tier: a.tier ?? 'standard', bags: clamp(a.bags, 1, 10), priceShare, line };
    case 'bulk-order':
      return { kind: 'bulk-order', farmId: farm.farmId, qty: clamp(a.qty, 1, 200), priceShare, line };
    case 'premium-order':
      return { kind: 'premium-order', farmId: farm.farmId, grade: a.grade === 'golden' ? 'golden' : 'brown', qty: clamp(a.qty, 1, 200), priceShare, line };
    case 'standing-contract':
      return { kind: 'standing-contract', farmId: farm.farmId, qtyPerDay: clamp(a.qty, 1, 30), days: 7, priceShare, line };
    case 'glut-warning':
      return { kind: 'glut-warning', farmId: farm.farmId, line };
  }
}

/**
 * The day's decision: the rule strategy's routine (feed, restock, buy orders) with the graph's move
 * in place of its own. HOLD keeps eggs back and makes no offer; SELL lists eggs (a rival) or sets the
 * list price (a supplier); BUY_FEED buys bags (a rival, on credit when short) or restocks (a
 * supplier); OFFER makes the one offer. A skipped day is the rules' own.
 */
export function composeDecision(c: AgentContext, rule: Decision, a: AgentDayAction): Decision {
  const d: Decision = structuredClone(rule);
  if (a.skipped) return d;
  d.note = cleanText(`graph agent-day: ${a.regime ?? '-'} ${a.move}`, 240);
  if (a.reason) d.reason = a.reason;
  const role = c.agent.role;
  const noSells = (): void => {
    d.sellOrders = [];
    d.farmActions = d.farmActions.filter((x) => x.t !== 'sell');
  };
  switch (a.move) {
    case 'HOLD':
      if (role === 'rival') noSells();
      d.offers = [];
      break;
    case 'SELL':
      if (role === 'rival' && a.grade) {
        noSells();
        d.sellOrders = [{ grade: a.grade, qty: a.qty, priceShare: a.priceShare }];
      } else if (role === 'supplier') d.markup = a.markup;
      break;
    case 'BUY_FEED':
      if (role === 'rival' && a.tier) {
        d.farmActions = d.farmActions.filter((x) => x.t !== 'buyFeed' && x.t !== 'buyFeedOnCredit');
        d.farmActions.push({ t: a.onCredit ? 'buyFeedOnCredit' : 'buyFeed', tier: a.tier, bags: clamp(a.bags, 1, 10) });
      } else if (role === 'supplier' && a.tier) d.restock = { ...d.restock, [a.tier]: clamp(a.bags, 0, 200) };
      break;
    case 'OFFER': {
      const offer = actionOffer(c, a);
      d.offers = offer ? [offer] : [];
      break;
    }
  }
  return d;
}

/** One line for traces and the Agent Brain page. */
export function actionSummary(a: AgentDayAction): string {
  if (a.skipped) return 'HOLD (skipped, no model)';
  switch (a.move) {
    case 'HOLD':
      return `HOLD in a ${a.regime ?? 'quiet'} market`;
    case 'SELL':
      return a.grade ? `SELL ${a.qty} ${a.grade} at ${a.priceShare.toFixed(2)}x` : `SELL at list ${a.markup.toFixed(2)}x`;
    case 'BUY_FEED':
      return `BUY_FEED ${a.bags} ${a.tier ?? ''} bags${a.onCredit ? ' on credit' : ''}`;
    case 'OFFER':
      return `OFFER ${a.offerKind ?? ''} to ${a.target ?? '?'} at ${a.priceShare.toFixed(2)}x`;
  }
}

// ---- haggle-round ------------------------------------------------------------------------------

export const RESPONSES = ['ACCEPT', 'COUNTER', 'WALK'] as const;
export type HaggleResponse = (typeof RESPONSES)[number];

export interface HaggleInput {
  agent: { name: string; kind: string; persona: string; concession: number; pride: number };
  side: 'agent_buys' | 'agent_sells';
  item: string;
  /** Coins per unit. */
  opening: number;
  /** The agent's walk-away price per unit. */
  floor: number;
  /** The player's ask per unit. */
  ask: number;
  round: number;
  maxRounds: number;
  maxAskStretch: number;
  goodwill: { deals: number; refusals: number; hagglesWon: number; hagglesLost: number };
}

export interface HaggleMargin {
  /** The ask's distance past the floor, as a share of the opening price (0 or more: acceptable). */
  margin: number;
  /** How far the ask moved from the opening price, as a share of it. */
  stretch: number;
  insulting: boolean;
  lastRound: boolean;
  /** Deals and lost haggles count for the player, refusals and won haggles against (-5 to 5). */
  goodwill: number;
}

/** Node margin. */
export function haggleMargin(i: HaggleInput): HaggleMargin {
  const buys = i.side === 'agent_buys';
  const margin = r2((buys ? i.floor - i.ask : i.ask - i.floor) / Math.max(0.01, i.opening));
  const stretch = r2(Math.abs(i.ask - i.opening) / Math.max(0.01, i.opening));
  const g = i.goodwill;
  return { margin, stretch, insulting: stretch > i.maxAskStretch, lastRound: i.round + 1 >= i.maxRounds, goodwill: clamp(g.deals - g.refusals + g.hagglesLost - g.hagglesWon, -5, 5) };
}

export const haggleOutputSchema = z.object({
  response: z.enum(RESPONSES),
  price: z.number().min(0).default(0),
  line: z.string().default(''),
});
export type HaggleOutput = z.infer<typeof haggleOutputSchema> & { clamped: string[] };

/**
 * Node clamp: a counter sits between the opening price and the floor and never past the player's
 * ask; an ACCEPT of an ask past the floor becomes a counter at the floor (the agent never loses
 * money on a haggle); WALK passes through.
 */
export function clampHaggle(i: HaggleInput, raw: unknown): HaggleOutput | null {
  const parsed = haggleOutputSchema.safeParse(raw);
  if (!parsed.success) return null;
  const out: HaggleOutput = { ...parsed.data, line: cleanText(parsed.data.line, 160), clamped: [] };
  const m = haggleMargin(i);
  const buys = i.side === 'agent_buys';
  if (out.response === 'ACCEPT') {
    if (m.margin >= 0) return { ...out, price: i.ask };
    out.response = 'COUNTER';
    out.price = i.floor;
    out.clamped.push('response');
  }
  if (out.response === 'COUNTER') {
    const lo = buys ? i.opening : Math.max(i.floor, i.ask);
    const hi = buys ? Math.min(i.floor, i.ask) : i.opening;
    const p = r2(clamp(out.price || i.floor, Math.min(lo, hi), Math.max(lo, hi)));
    if (p !== out.price) out.clamped.push('price');
    out.price = p;
  }
  if (out.response === 'WALK') out.price = 0;
  return out;
}

// ---- weekly-strategy ---------------------------------------------------------------------------

export interface WeeklyInput {
  agent: { name: string; kind: string; role: AgentRole; persona: string };
  week: WeekNumbers;
  lastNote: string | null;
  reasons: string[];
  /** supplyOverDemand: the mean of the last closed days (one number: the shape the console's graph takes). */
  trend: { supplyOverDemand: number; slope: number };
  rules: { minChars: number; maxChars: number };
}

export const weeklyInput = (c: AgentContext, week: WeekNumbers): WeeklyInput => ({
  agent: { name: c.agent.name, kind: c.agent.kind, role: c.agent.role, persona: cleanText(personaFor(c.agent.kind, c.agent.entrant), 400) },
  week,
  lastNote: c.agent.reflection,
  reasons: c.agent.reasons.slice(-3),
  trend: { supplyOverDemand: c.market.trend.supplyOverDemand.length ? r2(c.market.trend.supplyOverDemand.reduce((n, x) => n + x, 0) / c.market.trend.supplyOverDemand.length) : 1, slope: r2(c.market.trend.slope) },
  rules: { minChars: 20, maxChars: 400 },
});

/** Node week_summary. */
export function weekSummary(i: WeeklyInput): { cashChange: number; cashChangePct: number; dealRate: number; verdict: 'GOOD' | 'FLAT' | 'BAD'; bustsSeen: number; glutDays: number } {
  const w = i.week;
  const change = r2(w.cashNow - w.cashStart);
  const pct = w.cashStart > 0 ? r2(change / w.cashStart) : 0;
  return {
    cashChange: change,
    cashChangePct: pct,
    dealRate: w.deals + w.refusals > 0 ? r2(w.deals / (w.deals + w.refusals)) : 0,
    verdict: pct > 0.05 ? 'GOOD' : pct < -0.05 ? 'BAD' : 'FLAT',
    bustsSeen: w.bustsSeen,
    glutDays: w.glutDays,
  };
}

export const weeklyOutputSchema = z.object({ note: z.string(), verdict: z.enum(['PASS', 'FIX']).default('PASS') });

/** Node store_note: a plain note of 20 to 400 characters, or null. */
export function storeNote(raw: unknown): { note: string; verdict: 'PASS' | 'FIX' } | null {
  const parsed = weeklyOutputSchema.safeParse(raw);
  if (!parsed.success) return null;
  const note = cleanText(parsed.data.note.replace(/^["'`]+|["'`]+$/g, ''), 400);
  return note.length >= 20 ? { note, verdict: parsed.data.verdict } : null;
}

// ---- rival-entry -------------------------------------------------------------------------------

export interface EntryInput {
  day: number;
  signals: { supplyOverDemand: number[]; scarceDaysNeeded: number; recentBust: string | null; aiFarmsOpen: number; pending: number; cap: number; players: number; minAiFarms: number };
  entrants: { key: string; name: string; persona: string; cash: number; hens: number; feedKg: number }[];
  taken: string[];
  seed: number;
}

/** Node signals. */
export function entrySignals(i: EntryInput): { shortage: boolean; room: number; forced: boolean; bust: boolean } {
  const s = i.signals;
  return {
    shortage: s.supplyOverDemand.length >= s.scarceDaysNeeded && s.supplyOverDemand.slice(-s.scarceDaysNeeded).every((x) => x < 1),
    room: Math.max(0, s.cap - s.aiFarmsOpen - s.pending),
    forced: s.aiFarmsOpen < s.minAiFarms,
    bust: s.recentBust !== null,
  };
}

export const entryOutputSchema = z.object({
  decision: z.enum(['ENTER', 'WAIT']),
  entrant: z.string().nullable().default(null),
  name: z.string().nullable().default(null),
});

/** Node pick_entrant: on ENTER, the entrant at the seed's place among the free ones (its own config stock). */
export function pickEntrant(i: EntryInput): EntryInput['entrants'][number] | null {
  if (!i.entrants.length) return null;
  return i.entrants[Math.abs(Math.floor(i.seed)) % i.entrants.length] ?? null;
}
