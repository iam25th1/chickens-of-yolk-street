// The four graphs' input and output contracts, as zod schemas. The game builds every input to its
// input schema (tested) and checks every answer against its output schema (graph-steps.ts, more
// leniently, with defaults); scripts/graph-media/docs.ts writes both as JSON Schema to docs/graphs/,
// where the output schema is the one pasted into the console as the graph's Custom output schema.
import { z } from 'zod';
import { EGG_GRADES, FEED_TIERS, type GraphName } from '@coys/shared';
import { MOVES, REGIMES, RESPONSES } from './graph-steps';

const grade = z.enum(EGG_GRADES);
const tier = z.enum(FEED_TIERS);
const num = z.number();
const int = z.number().int();

export const agentDayIn = z.strictObject({
  day: int,
  agent: z.strictObject({
    name: z.string(),
    kind: z.string(),
    role: z.enum(['rival', 'supplier', 'buyer']),
    persona: z.string(),
    concession: num,
    pride: num,
    cash: num,
    struggling: z.boolean(),
    stock: z.strictObject({ cheap: int.nullable(), standard: int.nullable(), premium: int.nullable(), white: int.nullable(), cream: int.nullable(), brown: int.nullable(), golden: int.nullable() }),
    reasons: z.array(z.string()),
  }),
  market: z.strictObject({
    multiplier: num,
    prices: z.strictObject({ white: num, cream: num, brown: num, golden: num }),
    reference: num,
    supplyYesterday: num,
    supplyOverDemand: z.array(num),
    slope: num,
    crash: z.boolean(),
    crashAt: num,
    aiFarms: int,
    playerFarms: int,
  }),
  own: z
    .strictObject({
      hens: int,
      capacity: int,
      eggs: z.strictObject({ white: int, cream: int, brown: int, golden: int }),
      feedKg: num,
      feedTier: tier,
      owes: num,
    })
    .nullable(),
  targets: z.array(z.strictObject({ farm: z.string(), owner: z.enum(['player', 'agent']), hens: int, eggsPerDay: int, feedDays: num, listed: int, contract: z.string().nullable() })).max(4),
  last: z.strictObject({
    multiplier: num.nullable(),
    daysAgo: int.nullable(),
    state: z.strictObject({ market: z.enum(['over', 'even', 'under']), cash: z.enum(['low', 'thin', 'ok']), stock: z.enum(['short', 'full', 'ok']) }).nullable(),
  }),
  rules: z.strictObject({
    decisionFee: num,
    coinReserve: num,
    bagPrices: z.strictObject({ cheap: num, standard: num, premium: num }),
    maxBags: int,
    maxQty: int,
    offerKinds: z.array(z.string()),
  }),
});

/** The strict answer of agent-day (every field present; null where it does not apply). */
export const agentDayOut = z.strictObject({
  skipped: z.boolean(),
  regime: z.enum(REGIMES).nullable(),
  move: z.enum(MOVES),
  grade: grade.nullable(),
  qty: int,
  priceShare: num,
  tier: tier.nullable(),
  bags: int,
  onCredit: z.boolean(),
  markup: num,
  offerKind: z.enum(['undercut', 'buyout-offer', 'feed-deal', 'credit-terms', 'bulk-order', 'premium-order', 'standing-contract', 'glut-warning']).nullable(),
  target: z.string().nullable(),
  line: z.string().max(160),
  reason: z.string().max(80),
});

export const haggleIn = z.strictObject({
  agent: z.strictObject({ name: z.string(), kind: z.string(), persona: z.string(), concession: num, pride: num }),
  side: z.enum(['agent_buys', 'agent_sells']),
  item: z.string(),
  opening: num,
  floor: num,
  ask: num,
  round: int,
  maxRounds: int,
  maxAskStretch: num,
  goodwill: z.strictObject({ deals: int, refusals: int, hagglesWon: int, hagglesLost: int }),
});

export const haggleOut = z.strictObject({ response: z.enum(RESPONSES), price: num, line: z.string().max(160) });

export const weeklyIn = z.strictObject({
  agent: z.strictObject({ name: z.string(), kind: z.string(), role: z.enum(['rival', 'supplier', 'buyer']), persona: z.string() }),
  week: z.strictObject({ fromDay: int, toDay: int, cashStart: num, cashNow: num, deals: int, refusals: int, bustsSeen: int, multiplierLow: num, multiplierHigh: num, glutDays: int }),
  lastNote: z.string().nullable(),
  reasons: z.array(z.string()),
  trend: z.strictObject({ supplyOverDemand: num, slope: num }),
  rules: z.strictObject({ minChars: int, maxChars: int }),
});

export const weeklyOut = z.strictObject({ note: z.string().max(400), verdict: z.enum(['PASS', 'FIX']) });

export const entryIn = z.strictObject({
  day: int,
  signals: z.strictObject({
    supplyOverDemand: z.array(num),
    scarceDaysNeeded: int,
    recentBust: z.string().nullable(),
    aiFarmsOpen: int,
    pending: int,
    cap: int,
    players: int,
    minAiFarms: int,
  }),
  entrants: z.array(z.strictObject({ key: z.string(), name: z.string(), persona: z.string(), cash: num, hens: int, feedKg: num })),
  taken: z.array(z.string()),
  seed: int,
});

export const entryOut = z.strictObject({ decision: z.enum(['ENTER', 'WAIT']), entrant: z.string().nullable(), name: z.string().nullable() });

export const GRAPH_SCHEMAS: Record<GraphName, { input: z.ZodType; output: z.ZodType }> = {
  'agent-day': { input: agentDayIn, output: agentDayOut },
  'haggle-round': { input: haggleIn, output: haggleOut },
  'weekly-strategy': { input: weeklyIn, output: weeklyOut },
  'rival-entry': { input: entryIn, output: entryOut },
};
