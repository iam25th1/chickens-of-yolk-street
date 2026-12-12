// Reads what a content pack needs from the live game database, READ ONLY: the connection is opened
// with default_transaction_read_only=on and only SELECT statements are sent. The address is
// DATABASE_URL when set, else yolkstreet's in Pier's env on this machine; it is never printed.
// Every trace comes back scrubbed (no ids of agents or SERV runs, emails or graph ids).
import type { BrainRun } from '@coys/shared';
import { openDb } from '../../apps/server/src/db/db';
import { scrub } from '../../apps/server/src/agents/graph-brain';
import { toBrainRun } from '../../apps/server/src/game/graph-runs';
import { gameDatabaseUrl } from '../lib/pier-env';
import { deepNoDashes, type MarketDay, type UsageDay } from './period';

export interface Live {
  /** the database's clock when read (ms) */
  now: number;
  runs: BrainRun[];
  market: MarketDay[];
  usage: UsageDay[];
}

export function readOnlyUrl(url: string): string {
  if (!/^postgres(ql)?:\/\//.test(url)) throw new Error('DATABASE_URL must be a postgres:// URL');
  return `${url}${url.includes('?') ? '&' : '?'}options=${encodeURIComponent('-c default_transaction_read_only=on')}`;
}

const num = (v: unknown): number => Number(v ?? 0);

/** Traces, closed market days and usage counters from `since` (ms) on. */
export async function readLive(since: number): Promise<Live> {
  const db = await openDb(readOnlyUrl(await gameDatabaseUrl()));
  const q = (sql: string, params: unknown[] = []) => {
    if (!/^\s*(SELECT|WITH)\b/i.test(sql)) throw new Error('read only: SELECT statements only');
    return db.query(sql, params);
  };
  try {
    const [clock] = await q('SELECT (extract(epoch FROM clock_timestamp()) * 1000)::bigint AS now');
    const now = num(clock?.now);
    const sinceDay = new Date(since).toISOString().slice(0, 10);
    const rows = await q(
      'SELECT id, at, utc_day, game_day, graph, path, why, agent_name, agent_kind, steps, input, output, summary, prompt_tokens, completion_tokens, cost_micro_usd, ms, chain_id FROM graph_runs WHERE at >= $1 AND at < $2 ORDER BY at',
      [since, now],
    );
    const runs = rows.map((r) => deepNoDashes(scrub(toBrainRun(r)) as BrainRun));
    const market = (await q('SELECT day, multiplier, closed_at FROM market_days WHERE closed_at >= $1 AND closed_at < $2 ORDER BY closed_at', [since, now])).map((r) => ({
      day: num(r.day),
      multiplier: num(r.multiplier),
      closedAt: num(r.closed_at),
    }));
    const usage = (await q('SELECT utc_day, calls, failures, skipped, spend_micro_usd FROM inference_usage WHERE utc_day >= $1 ORDER BY utc_day', [sinceDay])).map((r) => ({
      utcDay: String(r.utc_day),
      calls: num(r.calls),
      failures: num(r.failures),
      skipped: num(r.skipped),
      spendUsd: num(r.spend_micro_usd) / 1e6,
    }));
    return { now, runs, market, usage };
  } finally {
    await db.close();
  }
}
