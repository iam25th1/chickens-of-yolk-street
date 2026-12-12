// The Graph Sharding path with fakes only (no network): a graph answering (agent-day, weekly-strategy,
// rival-entry), an answer that fails its checks, a graph failing (plain SERV, then the rules), the
// chain from an agent-day OFFER into haggle-round and the prepared counter on the card, the shared
// cap holding across graph runs and plain calls, and every trace stored and scrubbed.
import { describe, expect, it } from 'vitest';
import { ECONOMY, GRAPHS } from '@coys/shared';
import { ProviderChain } from '../src/ai/chain';
import { GraphClient } from '../src/ai/graph-client';
import { ServClient } from '../src/ai/serv';
import { InferenceBudget, REPLAY_TAG, decide, entryVerdict, haggleCounter, reflect, type BrainOptions } from '../src/agents/brain';
import type { AgentContext, WeekNumbers } from '../src/agents/decision';
import { graphPrice, graphReserveUsd, scrub } from '../src/agents/graph-brain';
import { GRAPH_SCHEMAS } from '../src/agents/graph-schemas';
import { agentDayInput, checkAction, readSnapshot, skipCheck, weeklyInput, type EntryInput } from '../src/agents/graph-steps';
import { ruleDecision } from '../src/agents/rules';
import { openDb, type Db } from '../src/db/db';
import { migrate } from '../src/db/migrations';
import { DbTraceSink, latestRuns } from '../src/game/graph-runs';
import { planReply } from '../src/game/cards';
import { makeGame } from './helpers';
import { sampleContext } from './recorded-model';

const IDS = { 'agent-day': 'gr_test_day', 'haggle-round': 'gr_test_haggle', 'weekly-strategy': 'gr_test_weekly', 'rival-entry': 'gr_test_entry' } as const;
type Answer = (input: Record<string, unknown>) => number | Record<string, unknown> | string;

/** A Responses API fake: routes by the gr_ id in `model`, answers a status or a run whose answer is `answer(input)`. */
function graphFetch(answers: Partial<Record<keyof typeof IDS, Answer>>, seen: { graph: string; body: Record<string, unknown> }[]): typeof fetch {
  return (async (_url: string, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    const graph = (Object.keys(IDS) as (keyof typeof IDS)[]).find((g) => IDS[g] === body.model) ?? 'unknown';
    seen.push({ graph, body });
    const a = answers[graph as keyof typeof IDS]?.(JSON.parse(String(body.instructions)) as Record<string, unknown>) ?? 404;
    if (typeof a === 'number') return new Response(JSON.stringify({ error: { message: 'Graph run failed' } }), { status: a });
    const text = typeof a === 'string' ? a : JSON.stringify(a);
    return new Response(JSON.stringify({ id: 'resp_1', status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text }] }], usage: { input_tokens: 1200, output_tokens: 90 } }), {
      headers: { 'x-openserv-request-id': 'run-test-1' },
    });
  }) as typeof fetch;
}

/** The plain SERV fake: the rules' own decision for the context shown, or a status. */
function servFetch(answer: () => number | null, seen: unknown[]): typeof fetch {
  return (async (_url: string, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as { messages: { content: string }[]; response_format?: unknown };
    seen.push(body);
    const status = answer();
    if (status) return new Response('{}', { status });
    const content = body.response_format ? JSON.stringify(ruleDecision(JSON.parse(body.messages[1]?.content ?? '{}') as AgentContext)) : 'A fair week. Next week I keep more cash for feed and bid a little less.';
    return new Response(JSON.stringify({ choices: [{ message: { content } }], usage: { prompt_tokens: 3000, completion_tokens: 140 } }));
  }) as typeof fetch;
}

interface Setup {
  db: Db;
  opts: BrainOptions;
  logs: string[];
  graphCalls: { graph: string; body: Record<string, unknown> }[];
  servCalls: unknown[];
}

async function setup(o: { answers: Partial<Record<keyof typeof IDS, Answer>>; serv?: () => number | null; capUsd?: number; ids?: Partial<Record<keyof typeof IDS, string>> }): Promise<Setup> {
  const db = await openDb('memory://');
  await migrate(db);
  const graphCalls: Setup['graphCalls'] = [];
  const servCalls: unknown[] = [];
  const logs: string[] = [];
  let tick = 0;
  const graphs = new GraphClient({ apiKey: 'serv-test-key', ids: o.ids ?? IDS, fetchImpl: graphFetch(o.answers, graphCalls) });
  const serv = new ServClient({ apiKey: 'serv-test-key', minGapMs: 0, fetchImpl: servFetch(o.serv ?? (() => null), servCalls) });
  const opts: BrainOptions = {
    chain: new ProviderChain([serv], { sleep: async () => undefined }),
    graphs,
    // a clock that ticks a millisecond per trace, so rows keep the order they were made in
    traces: new DbTraceSink(db, () => Date.UTC(2026, 11, 11, 12) + tick++),
    budget: new InferenceBudget(db, o.capUsd ?? 1.5, () => Date.UTC(2026, 11, 11, 12), { usd: 1 }),
    pricing: new Map(),
    log: (l) => logs.push(l),
  };
  return { db, opts, logs, graphCalls, servCalls };
}

/** A buyer with two player farms in view, under their own public names. */
const bakery = (): AgentContext => {
  const c = sampleContext('bakery', 'normal');
  return { ...c, farms: c.farms.map((f) => ({ ...f, name: f.owner === 'player' ? `Farm ${f.farmId.toUpperCase()}` : `Rival ${f.farmId}` })) };
};
const firstPlayer = (c: AgentContext): string => c.farms.find((f) => f.owner === 'player')?.name ?? '';

const offerAnswer = (input: Record<string, unknown>) => {
  const targets = input.targets as { farm: string; owner: string }[];
  return {
    skipped: false,
    regime: 'SHORTAGE',
    move: 'OFFER',
    offerKind: 'bulk-order',
    target: targets.find((t) => t.owner === 'player')?.farm ?? null,
    qty: 500,
    priceShare: 0.2,
    line: 'Fresh eggs wanted for the morning ovens.',
    reason: 'Short on eggs, buying ahead.',
  };
};
const counterAnswer = (input: Record<string, unknown>) => ({ response: 'COUNTER', price: ((input.opening as number) + (input.floor as number)) / 2, line: 'Meet me at {price}, neighbour.' });

const rows = async (db: Db) => db.query('SELECT * FROM graph_runs ORDER BY at, id');

describe('agent-day through its graph', () => {
  it('a run that answers decides: the move laid over the rules, numbers clamped, the trace stored with its path', async () => {
    const s = await setup({ answers: { 'agent-day': offerAnswer } });
    const c = bakery();
    const r = await decide(c, s.opts);
    expect(r).toMatchObject({ brain: 'graph', model: 'agent-day', fallback: false, tokens: { provider: 'graph', prompt: 1200, completion: 90 } });
    expect(r.decision.reason).toBe('Short on eggs, buying ahead.');
    // check_action clamped the quantity and the price share to the bulk-order bounds; the target is the farm's id again
    expect(r.decision.offers).toEqual([{ kind: 'bulk-order', farmId: 'player-1', qty: 200, priceShare: 0.4, line: 'Fresh eggs wanted for the morning ovens.' }]);
    // the routine is the rules': the buyer's buy orders stay
    expect(r.decision.buyOrders).toEqual(ruleDecision(c).buyOrders);
    // the call: the gr_ id as the model, the input as JSON in instructions, no farm ids in it
    const call = s.graphCalls[0];
    expect(call?.body.model).toBe('gr_test_day');
    expect(JSON.stringify(call?.body.instructions)).not.toMatch(/player-[01]|farmId/);
    // spend is booked under graphs
    expect((await s.opts.budget.providerUsage()).graph).toMatchObject({ calls: 1, promptTokens: 1200, completionTokens: 90 });
    const [row] = await rows(s.db);
    expect(row).toMatchObject({ graph: 'agent-day', path: 'graph', agent_name: c.agent.name, request_id: 'run-test-1', chain_id: null });
    const steps = (typeof row?.steps === 'string' ? JSON.parse(row.steps) : row?.steps) as { node: string; type: string; pick?: string }[];
    expect(steps.map((x) => x.node)).toEqual(['read_snapshot', 'skip_check', 'regime', 'move', 'route_move', 'fill', 'check_action']);
    expect(steps.map((x) => x.type)).toEqual(GRAPHS['agent-day'].nodes.map((n) => n.type));
    expect(steps.find((x) => x.node === 'move')?.pick).toBe('OFFER');
    expect(steps.find((x) => x.node === 'check_action')).toMatchObject({ out: expect.stringMatching(/clamped .*qty.*priceShare|clamped .*priceShare/) });
    await s.db.close();
  });

  it('an answer that fails check_action goes to the plain SERV call; the trace says why', async () => {
    // a buyer may not SELL
    const s = await setup({ answers: { 'agent-day': () => ({ move: 'SELL', grade: 'white', qty: 5, priceShare: 1, reason: 'x' }) } });
    const r = await decide(bakery(), s.opts);
    expect(r).toMatchObject({ brain: 'serv', fallback: false });
    expect(s.servCalls).toHaveLength(1);
    const [row] = await rows(s.db);
    expect(row).toMatchObject({ graph: 'agent-day', path: 'plain', why: expect.stringContaining('failed check_action') });
    // not JSON at all: the same
    const t = await setup({ answers: { 'agent-day': () => 'I would hold today.' } });
    expect(await decide(bakery(), t.opts)).toMatchObject({ brain: 'serv' });
    expect((await rows(t.db))[0]).toMatchObject({ path: 'plain', why: expect.stringContaining('graph answer unusable') });
    await s.db.close();
    await t.db.close();
  });

  it('a failing graph (502) pauses it and falls to plain SERV; with SERV down too, the rules', async () => {
    const s = await setup({ answers: { 'agent-day': () => 502 }, serv: () => 503 });
    const r = await decide(bakery(), s.opts);
    expect(r).toMatchObject({ brain: 'rules', fallback: true });
    expect(r.decision).toEqual(ruleDecision(bakery()));
    expect(s.opts.graphs?.status()['agent-day']).toMatchObject({ state: 'paused', lastStatus: 502 });
    expect((await rows(s.db))[0]).toMatchObject({ path: 'rules', why: expect.stringMatching(/graph 502; plain SERV unavailable/) });
    // the next decision tries neither (both paused): held on the rules at once, no request, no trace
    const held = (await s.opts.budget.usage()).skipped;
    await decide(bakery(), s.opts);
    expect([s.graphCalls.length, s.servCalls.length]).toEqual([1, 1]);
    expect(await rows(s.db)).toHaveLength(1);
    expect((await s.opts.budget.usage()).skipped).toBe(held + 1);
    expect((await s.opts.budget.providerUsage()).graph).toMatchObject({ calls: 0, failures: 1 });
    await s.db.close();
  });

  it('a day with nothing to act on is held by code: no graph call, no plain call, no trace', async () => {
    const s = await setup({ answers: { 'agent-day': offerAnswer } });
    const c = bakery();
    const lonely = { ...c, farms: c.farms.filter((f) => f.owner !== 'player') };
    const input = agentDayInput(lonely, {});
    expect(skipCheck(input, readSnapshot(input))).toEqual({ skip: true, why: 'nothing to act on' });
    expect(await decide(lonely, s.opts)).toMatchObject({ brain: 'rules', fallback: false });
    expect([s.graphCalls.length, s.servCalls.length]).toEqual([0, 0]);
    expect(await rows(s.db)).toHaveLength(0);
    expect((await s.opts.budget.usage()).skipped).toBe(1);
    await s.db.close();
  });
});

describe('chained graphs', () => {
  it('an OFFER makes no haggle run; a real counter runs haggle-round, chained to the decision that made the offer', async () => {
    const s = await setup({ answers: { 'agent-day': offerAnswer, 'haggle-round': counterAnswer } });
    const r = await decide(bakery(), s.opts);
    expect(s.graphCalls.map((c) => c.graph)).toEqual(['agent-day']);
    expect(r.gate).toEqual({ market: 'even', cash: 'ok', stock: 'ok' });
    const c = bakery();
    const out = await haggleCounter(
      {
        agent: { id: c.agent.id, name: c.agent.name, kind: c.agent.kind, entrant: null },
        day: c.day,
        decisionTrace: r.trace ?? null,
        input: {
          agent: { name: c.agent.name, kind: c.agent.kind, persona: 'p', concession: 0.4, pride: 0.3 },
          side: 'agent_buys',
          item: '20 any eggs',
          opening: 0.9,
          floor: 1.0,
          ask: 1.2,
          round: 0,
          maxRounds: 3,
          maxAskStretch: 0.8,
          goodwill: { deals: 2, refusals: 0, hagglesWon: 0, hagglesLost: 1 },
        },
      },
      s.opts,
    );
    expect(out).toEqual({ response: 'COUNTER', price: 0.95, line: 'Meet me at {price}, neighbour.' });
    const all = await rows(s.db);
    expect(all.map((x) => [x.graph, x.path])).toEqual([
      ['agent-day', 'graph'],
      ['haggle-round', 'graph'],
    ]);
    expect(all[1]?.chain_id).toBe(all[0]?.id);
    const [top] = await latestRuns(s.db);
    expect(top?.chained.map((k) => k.graph)).toEqual(['haggle-round']);
    expect(planReply('Meet me at {price}, neighbour.', '1.10')).toBe('Meet me at 1.10, neighbour.');
    expect(planReply('Fine, a little more', '1.10')).toBe('Fine, a little more. 1.10 each.');
    await s.db.close();
  });

  it('in a game: a real counter on the card is answered by haggle-round; an ask code can accept makes no call', async () => {
    const graphCalls: { graph: string; body: Record<string, unknown> }[] = [];
    const graphs = new GraphClient({
      apiKey: 'serv-test-key',
      ids: { 'agent-day': IDS['agent-day'], 'haggle-round': IDS['haggle-round'] },
      fetchImpl: graphFetch(
        {
          'agent-day': (input) =>
            (input.agent as { role: string }).role === 'buyer' && (input.targets as { owner: string }[]).some((t) => t.owner === 'player')
              ? { ...offerAnswer(input), qty: 3, priceShare: 0.9 }
              : { skipped: false, regime: 'BALANCED', move: 'HOLD', reason: 'Waiting on the market.' },
          'haggle-round': counterAnswer,
        },
        graphCalls,
      ),
    });
    const t = await makeGame({ cast: true, seed: 5, graphs });
    const { playerId, farmId } = await t.game.ensurePlayer('dev', 'device-graph', 'Gina');
    t.clock.t = t.game.getClock().dayStartedAt + ECONOMY.day.lengthMs;
    await t.game.endDay();
    expect(graphCalls.some((c) => c.graph === 'haggle-round')).toBe(false);
    const traced = await t.db.query("SELECT id, decision_trace FROM cards WHERE farm_id = $1 AND decision_trace IS NOT NULL AND side <> 'none'", [farmId]);
    expect(traced.length).toBeGreaterThan(0);
    // every card has arrived by the day's end
    t.clock.t = t.game.getClock().dayStartedAt + Math.floor(ECONOMY.day.lengthMs * 0.95);
    await t.game.tick();
    const card = (await t.game.getFarmState(farmId)).cards.find((c) => c.id === traced[0]?.id);
    expect(card?.status).toBe('open');
    if (!card) return;
    const ask = (card.offerMilli * 1.2) / 1000;
    expect(await t.game.act(playerId, { t: 'respondCard', rid: 'g1', cardId: card.id, choice: 'counter', ask })).toMatchObject({ ok: true });
    expect(graphCalls.filter((c) => c.graph === 'haggle-round')).toHaveLength(1);
    const after = (await t.game.getFarmState(farmId)).cards.find((c) => c.id === card.id);
    expect(after?.round).toBe(1);
    expect(after?.line).toMatch(/^Meet me at \d+\.\d\d, neighbour\.$/);
    expect(after?.offerMilli).toBeGreaterThan(card.offerMilli);
    const [h] = await t.db.query("SELECT chain_id, path FROM graph_runs WHERE graph = 'haggle-round'");
    expect(h).toMatchObject({ chain_id: traced[0]?.decision_trace, path: 'graph' });
    // the AI tag follows the live mode: the graphs answered
    expect((await t.game.getMarketState()).aiMode).toBe('graph');
    const page = await t.game.brainPage();
    expect(page.mode).toBe('graph');
    expect(page.graphs).toEqual({ 'agent-day': true, 'haggle-round': true, 'weekly-strategy': false, 'rival-entry': false });
    expect(page.totals.graphRuns).toBeGreaterThan(0);
    expect(page.totals.codeSteps).toBeGreaterThan(0);
    expect(page.totals.target).toBe(300);
    expect(page.runs.some((r) => r.chained.some((k) => k.graph === 'haggle-round'))).toBe(true);
    expect(JSON.stringify(page)).not.toMatch(/gr_test|serv-test-key|farmId|request_id|run-test-1|@/);
    await t.db.close();
  }, 60_000);
});

describe('a manual graph burst', () => {
  it('decides now for the picked agents through the graph, past the gate; the next close applies them with no second call', async () => {
    const graphCalls: { graph: string; body: Record<string, unknown> }[] = [];
    const graphs = new GraphClient({
      apiKey: 'serv-test-key',
      ids: { 'agent-day': IDS['agent-day'], 'weekly-strategy': IDS['weekly-strategy'] },
      fetchImpl: graphFetch(
        {
          'agent-day': () => ({ skipped: false, regime: 'GLUT', move: 'HOLD', reason: 'Waiting on the market.' }),
          'weekly-strategy': () => ({ note: 'A slow week of gluts. Next week I keep more coins back and buy only what I can sell.', verdict: 'PASS' }),
        },
        graphCalls,
      ),
    });
    const t = await makeGame({ cast: true, seed: 5, graphs });
    // a first close: every agent has its week started and a model decision behind it (so the gate would hold them)
    t.clock.t = t.game.getClock().dayStartedAt + ECONOMY.day.lengthMs;
    await t.game.endDay();
    t.clock.t += 60_000;
    const before = graphCalls.filter((c) => c.graph === 'agent-day').length;
    const report = await t.game.graphBurst({ decisions: 3, notes: 1, replays: 0 });
    const days = report.runs.filter((r) => r.graph === 'agent-day');
    expect(days).toHaveLength(3);
    expect(days.every((r) => r.path === 'graph' && r.steps.script >= 3 && r.applied.startsWith('applied by the next close'))).toBe(true);
    expect(graphCalls.filter((c) => c.graph === 'agent-day').length - before).toBe(3);
    expect(report.runs.filter((r) => r.graph === 'weekly-strategy')).toMatchObject([{ path: 'graph', applied: "stored as the agent's note" }]);
    const noted = await t.db.query("SELECT reflection FROM agents WHERE reflection LIKE 'A slow week of gluts%'");
    expect(noted).toHaveLength(1);
    const burst = await t.db.query("SELECT agent_name FROM graph_runs WHERE graph = 'agent-day' AND why LIKE 'manual burst%'");
    expect(burst).toHaveLength(3);
    // the next close applies those three as their decisions: no second agent-day call for them
    const callsBeforeClose = graphCalls.length;
    t.clock.t = t.game.getClock().dayStartedAt + ECONOMY.day.lengthMs;
    await t.game.endDay();
    const names = burst.map((r) => String(r.agent_name));
    const again = graphCalls.slice(callsBeforeClose).filter((c) => c.graph === 'agent-day' && names.some((n) => String(c.body.instructions).includes(`"name":"${n}"`)));
    expect(again).toHaveLength(0);
    const rows = await t.db.query('SELECT last_brain FROM agents WHERE name = ANY($1::text[])', [names]);
    expect(rows.every((r) => r.last_brain === 'graph')).toBe(true);
    await t.db.close();
  }, 60_000);

  it('a replayed counter is tagged MANUAL REPLAY, chained to nothing and never applied', async () => {
    const s = await setup({ answers: { 'haggle-round': counterAnswer } });
    const input = { agent: { name: 'The Loyalist', kind: 'loyalist', persona: 'p', concession: 0.4, pride: 0.5 }, side: 'agent_sells' as const, item: '20 bags of feed', opening: 80, floor: 70, ask: 72, round: 0, maxRounds: 3, maxAskStretch: 1.6, goodwill: { deals: 0, refusals: 0, hagglesWon: 0, hagglesLost: 0 } };
    const out = await haggleCounter({ agent: { id: 'a1', name: 'The Loyalist', kind: 'loyalist', entrant: null }, day: 2991, decisionTrace: 'trace-1', input }, s.opts, { fromDay: 2991 });
    expect(out?.response).toBe('COUNTER');
    const [row] = await rows(s.db);
    expect(String(row?.why)).toMatch(new RegExp(`^${REPLAY_TAG} of a player's counter at 72 .* on day 2991; not applied to the game$`));
    expect(String(row?.summary)).toMatch(/^MANUAL REPLAY: COUNTER at /);
    expect(row?.chain_id).toBeNull();
    await s.db.close();
  });

  it('a replay sends the per-unit ask the player made, from the won deal\'s total', async () => {
    const graphCalls: { graph: string; body: Record<string, unknown> }[] = [];
    const graphs = new GraphClient({ apiKey: 'serv-test-key', ids: { 'haggle-round': IDS['haggle-round'] }, fetchImpl: graphFetch({ 'haggle-round': counterAnswer }, graphCalls) });
    const t = await makeGame({ cast: true, seed: 5, graphs });
    const { farmId } = await t.game.ensurePlayer('dev', 'device-replay', 'Rita');
    const [agent] = await t.db.query("SELECT id FROM agents WHERE role = 'buyer' AND status = 'open' LIMIT 1");
    // a standing contract won at 2.375 a unit, 20 a day for 7 days: 332.5 coins in all
    await t.db.query(
      `INSERT INTO cards (id, farm_id, agent_id, kind, day, arrive_at_ms, status, round, offer_milli, reserve_milli, side, qty, grade, days, line, outcome_milli)
       VALUES ('won-1', $1, $2, 'standing-contract', 1, 0, 'won', 1, 2300, 2400, 'agent_buys', 20, 'any', 7, '', 332500)`,
      [farmId, agent?.id],
    );
    const report = await t.game.graphBurst({ decisions: 0, notes: 0, replays: 3, entry: false });
    expect(report.runs).toMatchObject([{ graph: 'haggle-round', path: 'graph', applied: 'not applied (manual replay)' }]);
    const sent = JSON.parse(String(graphCalls.find((c) => c.graph === 'haggle-round')?.body.instructions)) as { ask: number; opening: number; round: number };
    expect(sent).toMatchObject({ ask: 2.38, opening: 2.3, round: 0 });
    // the card itself is untouched
    expect((await t.db.query("SELECT status, offer_milli FROM cards WHERE id = 'won-1'"))[0]).toMatchObject({ status: 'won' });
    await t.db.close();
  }, 60_000);

  it('a burst stays under the day\'s decision target', async () => {
    const s = await setup({ answers: { 'agent-day': offerAnswer } });
    const budget = new InferenceBudget(s.db, 1.5, () => Date.UTC(2026, 11, 11, 12), { usd: 1 }, 1);
    const opts = { ...s.opts, budget };
    expect(await decide(bakery(), opts, { burst: true })).toMatchObject({ brain: 'graph' });
    expect(await decide({ ...bakery(), agent: { ...bakery().agent, id: 'other' } }, opts, { burst: true })).toMatchObject({ brain: 'rules', fallback: false });
    expect(s.graphCalls).toHaveLength(1);
    await s.db.close();
  });
});

describe('weekly-strategy and rival-entry', () => {
  const week: WeekNumbers = { fromDay: 1, toDay: 8, cashStart: 500, cashNow: 440, deals: 2, refusals: 4, bustsSeen: 1, multiplierLow: 0.7, multiplierHigh: 1.1, glutDays: 2 };

  it('the weekly note comes from its graph; a note store_note refuses goes to plain SERV', async () => {
    const s = await setup({ answers: { 'weekly-strategy': () => ({ note: 'A rough week of gluts. Next week I bid lower on whites and keep a bigger cash cushion.', verdict: 'FIX' }) } });
    expect(await reflect(bakery(), week, s.opts)).toMatchObject({ brain: 'graph', model: 'weekly-strategy', text: expect.stringMatching(/^A rough week/) });
    const [row] = await rows(s.db);
    const steps = (typeof row?.steps === 'string' ? JSON.parse(row.steps) : row?.steps) as { node: string }[];
    expect(steps.map((x) => x.node)).toEqual(['week_summary', 'strategy', 'quality', 'store_note']);
    // a model writes an agent's note once a real week: an hour after the last, the template, no call
    const calls = s.graphCalls.length;
    expect(await reflect(bakery(), week, s.opts, { lastNoteAt: Date.UTC(2026, 11, 11, 11) })).toMatchObject({ brain: 'rules', fallback: false });
    expect(s.graphCalls).toHaveLength(calls);
    expect(await reflect(bakery(), week, s.opts, { lastNoteAt: Date.UTC(2026, 11, 4, 11) })).toMatchObject({ brain: 'graph' });
    const t = await setup({ answers: { 'weekly-strategy': () => ({ note: 'ok' }) } });
    expect(await reflect(bakery(), week, t.opts)).toMatchObject({ brain: 'serv' });
    expect((await rows(t.db))[0]).toMatchObject({ path: 'plain', why: expect.stringContaining('store_note') });
    await s.db.close();
    await t.db.close();
  });

  it('rival-entry: ENTER picks a free entrant from config; WAIT says no; a failure leaves it to the rule', async () => {
    const input: EntryInput = {
      day: 40,
      signals: { supplyOverDemand: [0.8, 0.85, 0.9], scarceDaysNeeded: 3, recentBust: null, aiFarmsOpen: 2, pending: 0, cap: 4, players: 2, minAiFarms: 2 },
      entrants: [
        { key: 'early-bird', name: 'Early Bird Eggs', persona: 'p', cash: 50, hens: 14, feedKg: 40 },
        { key: 'pennywise', name: 'Pennywise Poultry', persona: 'p', cash: 160, hens: 30, feedKg: 60 },
      ],
      taken: [],
      seed: 1,
    };
    const s = await setup({ answers: { 'rival-entry': () => ({ decision: 'ENTER', entrant: 'pennywise' }) } });
    expect(await entryVerdict(input, s.opts)).toMatchObject({ enter: true, entrant: 'pennywise' });
    const t = await setup({ answers: { 'rival-entry': () => ({ decision: 'ENTER', entrant: 'not-a-key' }) } });
    // an unknown key: the pick_entrant script's own pick (the seed's place)
    expect(await entryVerdict(input, t.opts)).toMatchObject({ enter: true, entrant: 'pennywise' });
    const w = await setup({ answers: { 'rival-entry': () => ({ decision: 'WAIT' }) } });
    expect(await entryVerdict(input, w.opts)).toMatchObject({ enter: false, entrant: null });
    const f = await setup({ answers: { 'rival-entry': () => 502 } });
    expect(await entryVerdict(input, f.opts)).toBeNull();
    expect((await rows(f.db))[0]).toMatchObject({ graph: 'rival-entry', path: 'rules', agent_name: 'Yolk Street' });
    for (const x of [s, t, w, f]) await x.db.close();
  });
});

describe('cost control and privacy', () => {
  it("a run's reserve covers what the graphs as built really used (first live runs, 2026-12-12)", () => {
    const week: WeekNumbers = { fromDay: 1, toDay: 8, cashStart: 500, cashNow: 440, deals: 2, refusals: 4, bustsSeen: 1, multiplierLow: 0.7, multiplierHigh: 1.1, glutDays: 2 };
    const entry: EntryInput = {
      day: 40,
      signals: { supplyOverDemand: [1.2, 1.3, 1.25], scarceDaysNeeded: 3, recentBust: null, aiFarmsOpen: 7, pending: 0, cap: 96, players: 64, minAiFarms: 2 },
      entrants: [{ key: 'pennywise', name: 'Pennywise Poultry', persona: 'A careful farmer who counts every coin.', cash: 160, hens: 30, feedKg: 60 }],
      taken: [],
      seed: 1,
    };
    const haggle = { agent: { name: 'The Loyalist', kind: 'loyalist', persona: 'A feed seller who values steady customers.', concession: 0.4, pride: 0.5 }, side: 'agent_sells' as const, item: '20 standard bags of feed', opening: 80, floor: 70, ask: 72, round: 0, maxRounds: 3, maxAskStretch: 1.6, goodwill: { deals: 0, refusals: 0, hagglesWon: 0, hagglesLost: 0 } };
    // measured prompt and output tokens per run, charged at the graph's top price
    const used = { 'agent-day': [13404, 503], 'haggle-round': [3458, 262], 'weekly-strategy': [3447, 401], 'rival-entry': [1437, 31] } as const;
    const inputs = { 'agent-day': agentDayInput(sampleContext('upstart', 'scarcity'), {}), 'haggle-round': haggle, 'weekly-strategy': weeklyInput(sampleContext('bakery', 'normal'), week), 'rival-entry': entry };
    for (const name of Object.keys(used) as (keyof typeof used)[]) {
      const price = graphPrice(name, new Map());
      const [prompt, completion] = used[name];
      const cost = (prompt * price.input + completion * price.output) / 1e6;
      expect(graphReserveUsd(name, inputs[name], new Map()), name).toBeGreaterThan(cost);
    }
  });

  it('the daily cap holds across graph runs and plain calls: past it, neither is called', async () => {
    // room for one graph run's worst case and nothing more
    const capUsd = graphReserveUsd('agent-day', agentDayInput(bakery(), {}), new Map());
    const s = await setup({ answers: { 'agent-day': offerAnswer }, capUsd, ids: { 'agent-day': IDS['agent-day'] } });
    await decide(bakery(), s.opts);
    const second = await decide({ ...bakery(), agent: { ...bakery().agent, id: 'other-bakery' } }, s.opts);
    expect(s.graphCalls).toHaveLength(1);
    expect(s.servCalls).toHaveLength(0);
    expect(second).toMatchObject({ brain: 'rules', fallback: true });
    expect((await s.opts.budget.usage()).spendUsd).toBeLessThanOrEqual(capUsd);
    expect(s.logs.filter((l) => l.includes(`AI spend cap (${capUsd.toFixed(2)} USD) is reached`))).toHaveLength(1);
    const last = (await rows(s.db)).at(-1);
    expect(last).toMatchObject({ path: 'rules', why: expect.stringContaining('daily cap reached') });
    await s.db.close();
  });

  it('a graph with no id is never called; the log never names a key or a gr_ id', async () => {
    const s = await setup({ answers: { 'agent-day': offerAnswer }, ids: {} });
    expect(await decide(bakery(), s.opts)).toMatchObject({ brain: 'serv' });
    expect(s.graphCalls).toHaveLength(0);
    const t = await setup({ answers: { 'agent-day': offerAnswer } });
    await decide(bakery(), t.opts);
    expect([...s.logs, ...t.logs].join('\n')).not.toMatch(/gr_test|serv-test-key/);
    await s.db.close();
    await t.db.close();
  });

  it('traces are scrubbed: no farm ids, keys, emails, tokens or gr_ ids; farms by public name', async () => {
    const names = new Map([['f-123', 'Sunny Side Farm']]);
    expect(scrub({ farmId: 'f-123', apiKey: 'k', email: 'a@b.co', note: 'mail me at a@b.co about gr_abc123', nested: [{ sessionToken: 't', orderId: 'o', qty: 2 }] }, names)).toEqual({
      farm: 'Sunny Side Farm',
      note: 'mail me at [email] about [graph]',
      nested: [{ qty: 2 }],
    });
    const s = await setup({ answers: { 'agent-day': offerAnswer, 'haggle-round': counterAnswer }, serv: () => null });
    await decide(bakery(), s.opts);
    await decide({ ...bakery(), agent: { ...bakery().agent, id: 'plain-one' } }, { ...s.opts, graphs: new GraphClient({ apiKey: 'serv-test-key', ids: {} }) });
    const stored = JSON.stringify(await rows(s.db));
    expect(stored).not.toMatch(/"farmId"|player-0|player-1|gr_test|serv-test-key|@/);
    expect(stored).toContain(firstPlayer(bakery()));
    await s.db.close();
  });
});

describe('the graphs\' contracts', () => {
  it('every input the game builds matches its graph\'s input schema; a strict answer passes the checks', async () => {
    for (const kind of ['bakery', 'upstart', 'loyalist'] as const) {
      for (const situation of ['normal', 'glut', 'scarcity'] as const) {
        const input = agentDayInput(sampleContext(kind, situation), { lastModelMultiplier: 1.1, lastModelDay: 3 });
        expect(GRAPH_SCHEMAS['agent-day'].input.safeParse(input).success, `${kind} ${situation}`).toBe(true);
      }
    }
    const week: WeekNumbers = { fromDay: 1, toDay: 8, cashStart: 500, cashNow: 520, deals: 3, refusals: 1, bustsSeen: 0, multiplierLow: 0.9, multiplierHigh: 1.1, glutDays: 0 };
    expect(GRAPH_SCHEMAS['weekly-strategy'].input.safeParse(weeklyInput(bakery(), week)).success).toBe(true);
    const strict = { skipped: false, regime: 'SHORTAGE', move: 'OFFER', grade: null, qty: 20, priceShare: 0.9, tier: null, bags: 0, onCredit: false, markup: 0, offerKind: 'bulk-order', target: firstPlayer(bakery()), line: 'Eggs wanted.', reason: 'Buying ahead.' };
    expect(GRAPH_SCHEMAS['agent-day'].output.safeParse(strict).success).toBe(true);
    const input = agentDayInput(bakery(), {});
    expect(checkAction(input, readSnapshot(input), strict)).toMatchObject({ move: 'OFFER', clamped: [] });
  });
});
