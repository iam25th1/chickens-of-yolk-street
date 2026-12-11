import { describe, expect, it } from 'vitest';
import { ECONOMY } from '@coys/shared';
import { readConfig, readInferenceConfig } from '../src/env';

const prod = { NODE_ENV: 'production', DATABASE_URL: 'postgres://coys@db/coys', GAME_SEASON: 's1', SESSION_SECRET: 'x'.repeat(32) };

describe('configuration', () => {
  it('production needs a season, a session secret and real Postgres', () => {
    expect(readConfig(prod, '/repo')).toMatchObject({ production: true, season: 's1', databaseUrl: 'postgres://coys@db/coys' });
    expect(() => readConfig({ ...prod, GAME_SEASON: '' }, '/repo')).toThrow(/GAME_SEASON is required/);
    expect(() => readConfig({ ...prod, SESSION_SECRET: '' }, '/repo')).toThrow(/SESSION_SECRET is required/);
    expect(() => readConfig({ ...prod, DATABASE_URL: 'pglite://.data/coys' }, '/repo')).toThrow(/Postgres DATABASE_URL/);
    expect(() => readConfig({ ...prod, DATABASE_URL: '' }, '/repo')).toThrow(/Postgres DATABASE_URL/);
    // only to check a production build where no Postgres is reachable
    expect(readConfig({ ...prod, DATABASE_URL: 'memory://', ALLOW_PGLITE_IN_PRODUCTION: '1' }, '/repo').databaseUrl).toBe('memory://');
    expect(() => readConfig({ ...prod, GAME_SEASON: 'Season 1' }, '/repo')).toThrow(/a-z, 0-9/);
  });

  it('HOST picks the listen address; unset listens on every interface', () => {
    expect(readConfig({}, '/repo').host).toBeNull();
    expect(readConfig({ ...prod, HOST: '127.0.0.1' }, '/repo').host).toBe('127.0.0.1');
  });

  it('DEMO_DAY_SECONDS shortens the day locally; production ignores it unless DEMO_MODE=1', () => {
    expect(readConfig({}, '/repo').dayLengthMs).toBe(ECONOMY.day.lengthMs);
    expect(readConfig({}, '/repo').dayLengthMs).toBe(180_000);
    expect(readConfig({ DEMO_DAY_SECONDS: '45' }, '/repo')).toMatchObject({ dayLengthMs: 45_000, demoDayIgnored: false });
    expect(readConfig({ ...prod, DEMO_DAY_SECONDS: '45' }, '/repo')).toMatchObject({ dayLengthMs: 180_000, demoDayIgnored: true });
    expect(readConfig({ ...prod, DEMO_DAY_SECONDS: '45', DEMO_MODE: '1' }, '/repo')).toMatchObject({ dayLengthMs: 45_000, demoDayIgnored: false });
    expect(() => readConfig({ DEMO_DAY_SECONDS: '5' }, '/repo')).toThrow(/20 to 3600/);
    expect(() => readConfig({ DEMO_DAY_SECONDS: 'fast' }, '/repo')).toThrow(/20 to 3600/);
  });

  it('model caps: one shared cap for graphs and plain SERV calls, per-agent caps, prices, pacing, graph ids', () => {
    expect(readInferenceConfig({})).toEqual({
      capUsd: 1.5,
      capFrom: 'default',
      agentCap: { usd: 0.375, calls: 240 },
      servMainPrice: null,
      servCheapPrice: null,
      priceMove: 0.15,
      gapDays: 3,
      closeBudgetMs: 60_000,
      servReasoningEffort: 'none',
      graphIds: {},
      jevPrice: null,
      targetCallsPerDay: 300,
      noteHours: 168,
    });
    expect(readInferenceConfig({ LLM_TARGET_CALLS_PER_DAY: '150', LLM_NOTE_HOURS: '24' })).toMatchObject({ targetCallsPerDay: 150, noteHours: 24 });
    expect(() => readInferenceConfig({ LLM_TARGET_CALLS_PER_DAY: '1.5' })).toThrow(/whole number/);
    expect(readInferenceConfig({ LLM_DAILY_CAP_USD: '0.8' })).toMatchObject({ capUsd: 0.8, capFrom: 'LLM_DAILY_CAP_USD', agentCap: { usd: 0.2, calls: 240 } });
    const l = readInferenceConfig({ LLM_AGENT_DAILY_CAP_USD: '0.2', LLM_AGENT_DAILY_CALLS: '50', SERV_CHEAP_PRICE: '0.13,0.65', LLM_PRICE_MOVE: '0.2', LLM_DECISION_GAP_DAYS: '2', LLM_CLOSE_BUDGET_SECONDS: '30', SERV_REASONING_EFFORT: 'low' });
    expect(l).toMatchObject({ agentCap: { usd: 0.2, calls: 50 }, servCheapPrice: { input: 0.13, output: 0.65 }, priceMove: 0.2, gapDays: 2, closeBudgetMs: 30_000, servReasoningEffort: 'low' });
    // each graph only when its id is set; blank ones are unset
    const g = readInferenceConfig({ GRAPH_AGENT_DAY_ID: 'gr_test_day', GRAPH_HAGGLE_ID: ' ', GRAPH_RIVAL_ENTRY_ID: 'gr_test_entry', GRAPH_JEV_PRICE: '0.1,0.4' });
    expect(g.graphIds).toEqual({ 'agent-day': 'gr_test_day', 'rival-entry': 'gr_test_entry' });
    expect(g.jevPrice).toEqual({ input: 0.1, output: 0.4 });
    // the old NEAR AI names are gone: they set nothing
    expect(readInferenceConfig({ NEARAI_DAILY_SPEND_CAP_USD: '2' })).toMatchObject({ capUsd: 1.5, capFrom: 'default' });
    expect(() => readInferenceConfig({ LLM_AGENT_DAILY_CALLS: '2.5' })).toThrow(/LLM_AGENT_DAILY_CALLS must be a whole number/);
    expect(() => readInferenceConfig({ LLM_DAILY_CAP_USD: '-1' })).toThrow(/LLM_DAILY_CAP_USD must be a number of 0 or more/);
    expect(() => readInferenceConfig({ SERV_REASONING_EFFORT: 'max' })).toThrow(/none, low, medium, high/);
    expect(() => readInferenceConfig({ SERV_MAIN_PRICE: 'cheap' })).toThrow(/input,output/);
    expect(() => readInferenceConfig({ GRAPH_JEV_PRICE: 'cheap' })).toThrow(/input,output/);
  });

  it('LEAGUE_START (an ISO date and time with its zone) and LEAGUE_SEASON_DAYS (1 to 90) set the league; unset, the defaults', () => {
    expect(readConfig({}, '/repo').league).toEqual({ start: Date.UTC(2026, 10, 16), seasonDays: 14 });
    expect(readConfig({ LEAGUE_START: '2026-12-07T00:00:00Z', LEAGUE_SEASON_DAYS: '28' }, '/repo').league).toEqual({ start: Date.UTC(2026, 11, 7), seasonDays: 28 });
    expect(readConfig({ LEAGUE_START: '2026-12-07T01:00:00+01:00' }, '/repo').league.start).toBe(Date.UTC(2026, 11, 7));
    expect(() => readConfig({ LEAGUE_START: '2026-12-07' }, '/repo')).toThrow(/LEAGUE_START must be an ISO date and time/);
    expect(() => readConfig({ LEAGUE_START: 'next monday' }, '/repo')).toThrow(/LEAGUE_START/);
    for (const bad of ['0', '91', '7.5', 'two weeks']) expect(() => readConfig({ LEAGUE_SEASON_DAYS: bad }, '/repo')).toThrow(/LEAGUE_SEASON_DAYS must be a whole number from 1 to 90/);
  });
});
