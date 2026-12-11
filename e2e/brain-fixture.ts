// A day of agent decision traces for the browser checks of HOW AGENTS THINK: an agent-day OFFER
// chained into a haggle-round, a SELL and a BUY_FEED through the graph, a plain SERV decision, a rules
// fallback, a skipped day, a weekly note and a rival entry. Made-up numbers in the shapes the graph
// router stores (agents/graph-brain.ts); no ids, keys or emails.
import type { BrainStep } from '@coys/shared';
import type { TraceDraft } from '../apps/server/src/agents/graph-brain';

const s = (node: string, type: BrainStep['type'], out: string, extra: Partial<BrainStep> = {}): BrainStep => ({
  node,
  type,
  model: type === 'script' ? null : type === 'decision' ? 'jev-latest' : 'gpt-6-luna',
  ms: type === 'script' ? null : null,
  out,
  usd: type === 'script' ? 0 : 0.00012,
  ...(type === 'script' ? {} : { estimated: true }),
  ...extra,
});

const base = (day: number, n: number, agentName: string, agentKind: TraceDraft['agentKind']): Pick<TraceDraft, 'id' | 'agentId' | 'agentName' | 'agentKind' | 'day' | 'requestId' | 'chainId'> => ({
  id: `fixture-${n}`,
  agentId: null,
  agentName,
  agentKind,
  day,
  requestId: null,
  chainId: null,
});

export function brainFixture(day: number): TraceDraft[] {
  const tokens = { prompt: 1840, completion: 120 };
  return [
    {
      ...base(day, 1, 'Yolk Street Bakery', 'bakery'),
      graph: 'agent-day',
      path: 'graph',
      why: 'price move',
      steps: [
        s('read_snapshot', 'script', 'ratio 1.24, stock 40, coins 312.5, moves HOLD/OFFER'),
        s('skip_check', 'script', 'go: changed'),
        s('regime', 'decision', 'SHORTAGE', { pick: 'SHORTAGE' }),
        s('move', 'decision', 'OFFER', { pick: 'OFFER' }),
        s('fill', 'agent', 'OFFER bulk-order to Sunny Side Farm at 0.92x: "Ovens are hungry, eggs are short."'),
        s('check_action', 'script', 'valid, clamped qty'),
      ],
      input: { day, agent: { name: 'Yolk Street Bakery', role: 'buyer' }, market: { multiplier: 1.24 } },
      output: { regime: 'SHORTAGE', move: 'OFFER', offerKind: 'bulk-order', target: 'Sunny Side Farm', qty: 24, priceShare: 0.92, reason: 'Ovens are hungry, eggs are short.' },
      summary: 'OFFER bulk-order to Sunny Side Farm at 0.92x',
      tokens,
      usd: 0.00036,
      ms: 4200,
    },
    {
      ...base(day, 2, 'Yolk Street Bakery', 'bakery'),
      chainId: 'fixture-1',
      graph: 'haggle-round',
      path: 'graph',
      why: 'chained from agent-day: bulk-order to Sunny Side Farm, prepared for a counter at 1.15',
      steps: [
        s('margin', 'script', 'margin -0.13, stretch 0.25, goodwill 2'),
        s('respond', 'decision', 'COUNTER', { pick: 'COUNTER' }),
        s('counter', 'agent', '0.98: "For a good neighbour, {price} a dozen."'),
        s('clamp', 'script', 'within bounds'),
      ],
      input: { side: 'agent_buys', opening: 0.92, floor: 1.01, ask: 1.15 },
      output: { response: 'COUNTER', price: 0.98, concede: 0.67 },
      summary: 'COUNTER at 0.98 (67% of the way to its floor)',
      tokens: { prompt: 900, completion: 60 },
      usd: 0.00018,
      ms: 2600,
    },
    {
      ...base(day, 3, 'Upstart Eggs', 'upstart'),
      graph: 'agent-day',
      path: 'graph',
      why: 'hard day',
      steps: [
        s('read_snapshot', 'script', 'ratio 0.78, stock 96, coins 41.2, moves HOLD/SELL/BUY_FEED'),
        s('skip_check', 'script', 'go: changed'),
        s('regime', 'decision', 'GLUT', { pick: 'GLUT' }),
        s('move', 'decision', 'SELL', { pick: 'SELL' }),
        s('fill', 'agent', 'SELL 60 white at 0.85x: "Clearing the crates before they crack."'),
        s('check_action', 'script', 'valid'),
      ],
      input: { day, agent: { name: 'Upstart Eggs', role: 'rival' } },
      output: { regime: 'GLUT', move: 'SELL', grade: 'white', qty: 60, priceShare: 0.85 },
      summary: 'SELL 60 white at 0.85x',
      tokens,
      usd: 0.00035,
      ms: 5100,
    },
    {
      ...base(day, 4, 'The Loyalist', 'loyalist'),
      graph: 'agent-day',
      path: 'plain',
      why: 'first look; graph 502',
      steps: [s('plain', 'agent', 'restock 40: "Steady prices for steady friends."', { estimated: false, usd: 0.00048 })],
      input: { day, multiplier: 1.02 },
      output: { reason: 'Steady prices for steady friends.' },
      summary: 'restock 40',
      tokens: { prompt: 3100, completion: 140 },
      usd: 0.00048,
      ms: 3300,
    },
    {
      ...base(day, 5, 'Old Money Farms', 'old-money'),
      graph: 'agent-day',
      path: 'rules',
      why: 'hard day; skip check: nothing to act on',
      steps: [
        s('read_snapshot', 'script', 'ratio 0.81, stock 0, coins -2.1, moves HOLD'),
        s('skip_check', 'script', 'skip: nothing to act on'),
        { node: 'rules', type: 'script', model: null, ms: 0, out: 'HOLD, routine by the rules: feed', usd: 0 },
      ],
      input: { day },
      output: { skipped: true, move: 'HOLD' },
      summary: 'HOLD (skipped, no model): nothing to act on',
      tokens: { prompt: 0, completion: 0 },
      usd: 0,
      ms: 0,
    },
    {
      ...base(day, 6, 'The Wholesaler', 'wholesaler'),
      graph: 'weekly-strategy',
      path: 'graph',
      why: 'the week is up',
      steps: [
        s('week_summary', 'script', 'cash -38 (BAD), deal rate 0.4'),
        s('strategy', 'agent', '"A glutted week cost us. Next week we bid lower on whites and fill only big orders."', { model: 'gpt-5.4-mini', usd: 0.0009 }),
        s('quality', 'agent', 'PASS', { pick: 'PASS' }),
        s('store_note', 'script', '86 chars'),
      ],
      input: { week: { fromDay: day - 7, toDay: day } },
      output: { note: 'A glutted week cost us. Next week we bid lower on whites and fill only big orders.', verdict: 'PASS' },
      summary: 'A glutted week cost us. Next week we bid lower on whites and fill only big orders.',
      tokens: { prompt: 1300, completion: 110 },
      usd: 0.001,
      ms: 6800,
    },
    {
      ...base(day, 7, 'Yolk Street', null),
      graph: 'rival-entry',
      path: 'graph',
      why: 'eggs ran short',
      steps: [s('signals', 'script', 'shortage yes, bust no, room 2, players 3'), s('enter', 'decision', 'ENTER', { pick: 'ENTER' }), s('pick_entrant', 'script', 'Early Bird Eggs: 14 hens, 50 coins')],
      input: { signals: { supplyOverDemand: [0.82, 0.88, 0.9] } },
      output: { decision: 'ENTER', entrant: 'early-bird', name: 'Early Bird Eggs' },
      summary: 'ENTER: Early Bird Eggs',
      tokens: { prompt: 600, completion: 20 },
      usd: 0.0001,
      ms: 1900,
    },
  ];
}
