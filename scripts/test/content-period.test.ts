import { describe, expect, it } from 'vitest';
import type { BrainRun, BrainStep, GraphName } from '@coys/shared';
import {
  codeVsModel,
  decisionFlow,
  heldInPeriod,
  hourlySpend,
  inPeriod,
  lineOf,
  periodFor,
  pickAgentOfTheDay,
  pickHaggle,
  pickNotes,
  priceLine,
  regimeCalls,
  startOfUtcDay,
  type UsageDay,
} from '../content/period';
import { calendar, dueSlots, plan, type State } from '../content/schedule';
import { cardFor } from '../content/haggle';

const T = Date.parse('2026-12-12T15:00:00.000Z');
const H = 3_600_000;
const step = (node: string, type: BrainStep['type'], out: string, extra: Partial<BrainStep> = {}): BrainStep => ({ node, type, model: type === 'script' ? null : 'm', ms: null, out, usd: type === 'script' ? 0 : 0.001, ...extra });
let seq = 0;
function run(graph: GraphName, at: number, o: Partial<BrainRun> = {}): BrainRun {
  return { id: `r${++seq}`, at, day: 100, agent: 'The Loyalist', agentKind: 'loyalist', graph, path: 'graph', why: 'go', summary: '', steps: [], usd: 0.002, ms: 900, tokens: { prompt: 0, completion: 0 }, chainedFrom: null, chained: [], input: null, output: null, ...o } as BrainRun;
}
const day = (move: string, at: number, o: Partial<BrainRun> & { regime?: string; line?: string; reason?: string } = {}) =>
  run('agent-day', at, {
    output: { move, regime: o.regime ?? 'GLUT', line: o.line ?? '', reason: o.reason ?? 'Holding today.' },
    steps: [
      step('read_snapshot', 'script', 'ratio 1'),
      step('skip_check', 'script', 'go: x'),
      step('regime', 'decision', o.regime ?? 'GLUT', { pick: o.regime ?? 'GLUT' }),
      step('move', 'decision', move, { pick: move }),
      step('route_move', 'script', move === 'HOLD' ? 'HOLD: straight to check_action' : 'on'),
      ...(move === 'HOLD' ? [] : [step('fill', 'agent', `${move} x`)]),
      step('check_action', 'script', 'valid'),
    ],
    ...o,
  });

describe('content pack periods', () => {
  it('the first pack covers the UTC day so far; later ones start where the last ended', () => {
    expect(periodFor(null, T)).toEqual({ from: startOfUtcDay(T), to: T, first: true });
    expect(periodFor({ to: T - 6 * H, usage: { utcDay: '2026-12-12', calls: 0, failures: 0, skipped: 0, spendUsd: 0 } }, T)).toEqual({ from: T - 6 * H, to: T, first: false });
    const runs = [run('agent-day', T - 7 * H), run('agent-day', T - 6 * H), run('agent-day', T - 1)];
    expect(inPeriod(runs, { from: T - 6 * H, to: T, first: false }).map((r) => r.at)).toEqual([T - 6 * H, T - 1]);
  });

  it('counts held agent days from the per-day counter, across a UTC midnight', () => {
    const usage: UsageDay[] = [
      { utcDay: '2026-12-12', calls: 10, failures: 0, skipped: 900, spendUsd: 0.5 },
      { utcDay: '2026-12-13', calls: 2, failures: 0, skipped: 40, spendUsd: 0.01 },
    ];
    expect(heldInPeriod(usage, null, T)).toBe(900);
    const last = { to: T, usage: { utcDay: '2026-12-12', calls: 9, failures: 0, skipped: 850, spendUsd: 0.4 } };
    expect(heldInPeriod(usage, last, Date.parse('2026-12-13T01:00:00Z'))).toBe(50 + 40);
    expect(heldInPeriod(usage, last, T + H)).toBe(50);
  });
});

describe('content pack picks', () => {
  it('the agent of the day is a non-HOLD graph move with a strong line, an offer first, never a replay', () => {
    const hold = day('HOLD', T - 3 * H, { reason: 'We hold our eggs until the glut has properly cleared, friend.' });
    const sell = day('SELL', T - 2 * H, { reason: 'Shortage pays fairly; thrift says sell only half today.' });
    const offer = day('OFFER', T - 4 * H, { line: 'Clucky Ranch, your trough is bare. Buy ten cheap-feed bags at my price, or go hungry.' });
    const short = day('OFFER', T - H, { line: 'Buy now.' });
    const burst = day('OFFER', T - 30 * 60_000, { why: 'manual burst', line: 'A long and fine line from a manual burst for the footage, friend.' });
    expect(pickAgentOfTheDay([hold, sell, offer, short, burst])?.id).toBe(offer.id);
    expect(pickAgentOfTheDay([hold, burst])?.id).toBe(burst.id);
    expect(lineOf(offer)).toContain('Clucky Ranch');
  });

  it('the decision flow splits Jev moves and counts the model step', () => {
    const runs = [day('HOLD', T - 4), day('HOLD', T - 3), day('SELL', T - 2), day('OFFER', T - 1), run('agent-day', T, { path: 'plain' }), run('haggle-round', T)];
    const f = decisionFlow(runs, 100);
    expect(f).toMatchObject({ days: 105, held: 100, graph: 4, plain: 1, rules: 0, moves: { HOLD: 2, SELL: 1, BUY_FEED: 0, OFFER: 1 }, modelStep: 2, valid: 4 });
  });

  it('regime calls, the egg price line and the hourly spend', () => {
    const runs = [day('HOLD', T - 2 * H, { regime: 'CRASH' }), day('SELL', T - H, { regime: 'SHORTAGE' }), run('agent-day', T - H, { path: 'plain' })];
    expect(regimeCalls(runs).map((c) => c.regime)).toEqual(['CRASH', 'SHORTAGE']);
    const p = { from: T - 3 * H, to: T, first: false };
    const line = priceLine([{ day: 1, multiplier: 0.84, closedAt: T - 2 * H }, { day: 0, multiplier: 1.2, closedAt: T - 5 * H }], p);
    expect(line).toEqual([{ at: T - 2 * H, day: 1, price: 0.84 }]);
    const s = hourlySpend(runs, { utcDay: '2026-12-12', calls: 7, failures: 0, skipped: 3, spendUsd: 0.0071 }, T + 60_000, 1.5);
    expect(s.hours).toHaveLength(16);
    expect(s.hours[13]).toMatchObject({ hour: 13, usd: 0.002, runs: 1 });
    expect(s.hours[14]).toMatchObject({ hour: 14, usd: 0.004, cumulative: 0.006, runs: 2 });
    expect(s).toMatchObject({ tracedUsd: 0.006, countedUsd: 0.0071, capUsd: 1.5, calls: 7 });
  });

  it('code vs model counts today\'s graph steps by type and the held days', () => {
    const c = codeVsModel([day('HOLD', T - H), day('SELL', T - 2 * H), day('SELL', T - 30 * H)], { utcDay: '2026-12-12', calls: 3, failures: 0, skipped: 512, spendUsd: 0.1 }, T);
    expect(c.steps).toEqual({ script: 8, decision: 4, agent: 1 });
    expect(c.codeShare).toBe(0.62);
    expect(c).toMatchObject({ held: 512, graphRuns: 2, calls: 3 });
  });

  it('notes come from a model, one per agent, real runs before bursts', () => {
    const note = (agent: string, at: number, o: Partial<BrainRun> = {}) => run('weekly-strategy', at, { agent, output: { note: `${agent} wrote a long enough weekly note.` }, ...o });
    const picked = pickNotes([note('A', T - 1), note('A', T - 2), note('B', T - 3, { why: 'manual burst' }), note('C', T - 4, { path: 'rules' }), note('D', T - 5, { path: 'plain' })]);
    expect(picked.map((x) => [x.agent, x.manual])).toEqual([
      ['A', false],
      ['D', false],
      ['B', true],
    ]);
  });

  it('the haggle of the day is a real COUNTER with a line, its price filled in', () => {
    const h = (at: number, response: string, line: string, why = 'a counter') => run('haggle-round', at, { why, input: { ask: 76.5, opening: 85, item: '1 standard bags of feed', side: 'agent_sells', round: 0 }, output: { response, price: 81.43, line } });
    const pick = pickHaggle([h(T - 1, 'ACCEPT', ''), h(T - 2, 'COUNTER', 'Friend, I can make it {price} per bag.'), h(T, 'COUNTER', 'A replayed line {price}.', 'MANUAL REPLAY of a counter')]);
    expect(pick).toMatchObject({ response: 'COUNTER', price: 81.43, ask: 76.5, opening: 85, line: 'Friend, I can make it 81.43 per bag.' });
    expect(pickHaggle([h(T, 'COUNTER', 'x', 'MANUAL REPLAY')])).toBeNull();
    expect(cardFor(pick as NonNullable<typeof pick>)).toEqual({ kind: 'feed-deal', qty: 1, grade: null, tier: 'standard' });
  });
});

describe('content schedule', () => {
  it('plans 7 packs 6 hours apart after the first, and covers them with daily calendar entries', () => {
    const first = Date.parse('2026-12-12T15:40:30Z');
    const p = plan(first, 6, 8);
    expect(p).toHaveLength(7);
    expect(new Date(p[0] as number).toISOString()).toBe('2026-12-12T21:40:00.000Z');
    expect(new Date(p[6] as number).toISOString()).toBe('2026-12-14T09:40:00.000Z');
    expect(calendar(p)).toHaveLength(4);
    const s: State = { label: 'x', firstAt: first, everyHours: 6, packs: 8, planned: p, runs: [{ slot: 0, startedAt: 0, endedAt: 0, ok: true, timelapse: false }] };
    expect(dueSlots(s, p[0] as number)).toEqual([]);
    expect(dueSlots(s, (p[2] as number) + 60_000)).toEqual([1, 2]);
  });
});
