// The live graphs check every run's input against the input schema the OpenServ console generated
// from each graph's prompt (a mismatch answers 400 before the run starts). Those schemas, as the
// console returned them, are kept in fixtures/console-input/; every input the game builds must pass
// them. The checker covers the JSON Schema keywords the console uses (type with null, properties,
// required, additionalProperties false, items, enum).
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { AGENT_KINDS, GRAPH_NAMES, type GraphName } from '@coys/shared';
import type { WeekNumbers } from '../src/agents/decision';
import { agentDayInput, weeklyInput, type EntryInput, type HaggleInput } from '../src/agents/graph-steps';
import { sampleContext } from './recorded-model';

type Schema = { type?: string | string[]; properties?: Record<string, Schema>; required?: string[]; additionalProperties?: boolean; items?: Schema; enum?: unknown[] };

const consoleSchema = (name: GraphName): Schema => JSON.parse(readFileSync(new URL(`./fixtures/console-input/${name}.json`, import.meta.url), 'utf8')) as Schema;

const typeOf = (v: unknown): string => (v === null ? 'null' : Array.isArray(v) ? 'array' : Number.isInteger(v) ? 'integer' : typeof v);

/** The paths where `value` breaks `schema` (empty when it passes). */
function check(schema: Schema, value: unknown, path = '$'): string[] {
  const types = schema.type === undefined ? null : Array.isArray(schema.type) ? schema.type : [schema.type];
  const t = typeOf(value);
  if (types && !types.includes(t) && !(t === 'integer' && types.includes('number'))) return [`${path}: ${t}, wants ${types.join('|')}`];
  if (schema.enum && !schema.enum.includes(value)) return [`${path}: ${JSON.stringify(value)} not in enum`];
  if (t === 'object' && value) {
    const o = value as Record<string, unknown>;
    const props = schema.properties ?? {};
    const errs = (schema.required ?? []).filter((k) => !(k in o)).map((k) => `${path}.${k}: missing`);
    if (schema.additionalProperties === false) errs.push(...Object.keys(o).filter((k) => !(k in props)).map((k) => `${path}.${k}: not allowed`));
    for (const [k, s] of Object.entries(props)) if (k in o) errs.push(...check(s, o[k], `${path}.${k}`));
    return errs;
  }
  if (t === 'array' && schema.items) return (value as unknown[]).flatMap((v, i) => check(schema.items as Schema, v, `${path}[${i}]`));
  return [];
}

describe("the console's input schemas", () => {
  it('are kept for every graph', () => {
    for (const name of GRAPH_NAMES) expect(consoleSchema(name).type).toBe('object');
  });

  it('agent-day: every role and market the game builds passes', () => {
    const schema = consoleSchema('agent-day');
    for (const kind of AGENT_KINDS) {
      for (const situation of ['normal', 'glut', 'scarcity'] as const) {
        const ctx = sampleContext(kind, situation);
        expect(check(schema, agentDayInput(ctx, {})), `${kind} ${situation}, first look`).toEqual([]);
        const later = agentDayInput(ctx, { lastModelMultiplier: 1.1, lastModelDay: ctx.day - 5, lastModelState: { market: 'over', cash: 'ok', stock: 'full' } });
        expect(check(schema, later), `${kind} ${situation}, seen before`).toEqual([]);
      }
    }
  });

  it('agent-day: a farm under contract passes, the contract described', () => {
    const ctx = sampleContext('bakery', 'normal');
    const input = agentDayInput({ ...ctx, farms: ctx.farms.map((f, i) => ({ ...f, hasContractWithMe: i === 0 })) }, {});
    expect(input.targets.some((t) => typeof t.contract === 'string')).toBe(true);
    expect(check(consoleSchema('agent-day'), input)).toEqual([]);
  });

  it('weekly-strategy, haggle-round and rival-entry pass', () => {
    const week: WeekNumbers = { fromDay: 1, toDay: 8, cashStart: 500, cashNow: 440, deals: 2, refusals: 4, bustsSeen: 1, multiplierLow: 0.7, multiplierHigh: 1.1, glutDays: 2 };
    for (const kind of ['bakery', 'upstart', 'wholesaler'] as const) expect(check(consoleSchema('weekly-strategy'), weeklyInput(sampleContext(kind, 'glut'), week)), kind).toEqual([]);
    const haggle: HaggleInput = {
      agent: { name: 'Yolk Street Bakery', kind: 'bakery', persona: 'A busy baker.', concession: 0.4, pride: 0.5 },
      side: 'agent_buys',
      item: '20 brown eggs',
      opening: 1.2,
      floor: 1.5,
      ask: 1.7,
      round: 0,
      maxRounds: 3,
      maxAskStretch: 1.6,
      goodwill: { deals: 1, refusals: 0, hagglesWon: 0, hagglesLost: 1 },
    };
    expect(check(consoleSchema('haggle-round'), haggle)).toEqual([]);
    const entry: EntryInput = {
      day: 40,
      signals: { supplyOverDemand: [0.8, 0.85, 0.9], scarceDaysNeeded: 3, recentBust: null, aiFarmsOpen: 2, pending: 0, cap: 4, players: 2, minAiFarms: 2 },
      entrants: [{ key: 'pennywise', name: 'Pennywise Poultry', persona: 'p', cash: 160, hens: 30, feedKg: 60 }],
      taken: ['Sunny Side'],
      seed: 1,
    };
    expect(check(consoleSchema('rival-entry'), entry)).toEqual([]);
  });

  it('the checker itself catches the shapes the console refused', () => {
    const ctx = sampleContext('wholesaler', 'normal');
    const input = agentDayInput(ctx, {});
    const old = { ...input, agent: { ...input.agent, stock: { cheap: 28, standard: 45, premium: 20 } }, targets: input.targets.map((t) => ({ ...t, contract: false })) };
    const errs = check(consoleSchema('agent-day'), old);
    expect(errs.some((e) => /stock\.white: missing/.test(e))).toBe(true);
    expect(errs.some((e) => /contract: boolean/.test(e))).toBe(true);
    const week = weeklyInput(sampleContext('bakery', 'normal'), { fromDay: 1, toDay: 8, cashStart: 1, cashNow: 1, deals: 0, refusals: 0, bustsSeen: 0, multiplierLow: 1, multiplierHigh: 1, glutDays: 0 });
    expect(check(consoleSchema('weekly-strategy'), { ...week, trend: { ...week.trend, supplyOverDemand: [1.1, 1.2] } })).toEqual(['$.trend.supplyOverDemand: array, wants number']);
  });
});
