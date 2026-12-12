// The media kit's data/ folder, from a game database opened READ ONLY: every graph_runs row as one
// JSON file (runs/<id>.json), all of them in one CSV (graph_runs.csv), and summary.json (runs per graph
// and path, average nodes by type, the share of steps that ran as code, model calls, average cost and
// latency per graph, and spend per UTC day). Everything is scrubbed again on the way out (no ids of
// agents or SERV runs, keys, emails, tokens or gr_ ids). Re-run it to refresh the kit before editing.
//
//   npx tsx scripts/graph-media/data.ts [--out ~/Documents/coys-graphs-media]
//
// The database is DATABASE_URL when set, else yolkstreet's in Pier's env on this machine (never printed).
// The connection is opened with default_transaction_read_only=on and only SELECT statements are sent.
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { GRAPH_NAMES, GRAPHS, type BrainRun, type BrainStep, type GraphName, type NodeType } from '@coys/shared';
import { openDb } from '../../apps/server/src/db/db';
import { scrub } from '../../apps/server/src/agents/graph-brain';
import { toBrainRun } from '../../apps/server/src/game/graph-runs';
import { TARGET_CALLS_PER_DAY } from '../../apps/server/src/agents/brain';
import { gameDatabaseUrl } from '../lib/pier-env';

const args = process.argv.slice(2);
const opt = (name: string, fallback: string) => (args.includes(name) ? (args[args.indexOf(name) + 1] ?? fallback) : fallback);
const OUT = opt('--out', join(homedir(), 'Documents/coys-graphs-media'));
const CAP_USD = Number(process.env.LLM_DAILY_CAP_USD ?? '1.5');

function readOnly(url: string): string {
  if (!/^postgres(ql)?:\/\//.test(url)) throw new Error('DATABASE_URL must be a postgres:// URL');
  return `${url}${url.includes('?') ? '&' : '?'}options=${encodeURIComponent('-c default_transaction_read_only=on')}`;
}

const r6 = (x: number): number => Math.round(x * 1e6) / 1e6;
const r2 = (x: number): number => Math.round(x * 100) / 100;
const mean = (xs: number[]): number | null => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
const csvCell = (v: unknown): string => {
  const s = v === null || v === undefined ? '' : String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

const typeCount = (steps: BrainStep[], t: NodeType): number => steps.filter((s) => s.type === t).length;
/** A manual run (scripts/graph-burst.ts): a burst decision, or a replay of a past counter that was never applied. */
const manualOf = (r: BrainRun): string => (r.why.startsWith('MANUAL REPLAY') ? 'replay' : r.why.startsWith('manual burst') ? 'burst' : '');
/** Steps that called a model: decision and agent steps (a plain run's one call is its agent step). */
const modelCalls = (steps: BrainStep[]): number => steps.filter((s) => s.type !== 'script').length;

export interface Summary {
  generatedAt: string;
  source: string;
  window: { from: string | null; to: string | null; days: number };
  runs: number;
  target: number;
  capUsd: number;
  designs: Record<GraphName, { nodes: number; script: number; decision: number; agent: number; models: string[] }>;
  perGraph: Record<
    GraphName,
    {
      runs: { graph: number; plain: number; rules: number; total: number };
      avgNodesByType: { script: number; decision: number; agent: number } | null;
      codeShare: number | null;
      modelCalls: number;
      avgCostUsd: { graph: number | null; plain: number | null };
      avgLatencyMs: { graph: number | null; plain: number | null };
      chained: number;
      manual: { burst: number; replay: number };
    }
  >;
  overall: { graphRuns: number; steps: number; codeSteps: number; codeShare: number | null; modelCalls: number; spendUsd: number };
  daily: { utcDay: string; spendUsd: number; calls: number; failures: number; fallbacks: number; held: number; graphRuns: number; plainRuns: number; rulesRuns: number; graphSpendUsd: number; servSpendUsd: number }[];
}

async function main(): Promise<void> {
  // DATABASE_URL if set, else the yolkstreet project's in Pier's env (never printed)
  const db = await openDb(readOnly(await gameDatabaseUrl()));
  const q = (sql: string, params: unknown[] = []) => {
    if (!/^\s*(SELECT|WITH)\b/i.test(sql)) throw new Error('read only: SELECT statements only');
    return db.query(sql, params);
  };
  try {
    const rows = await q(
      'SELECT id, at, utc_day, game_day, graph, path, why, agent_name, agent_kind, steps, input, output, summary, prompt_tokens, completion_tokens, cost_micro_usd, ms, chain_id FROM graph_runs ORDER BY at',
    );
    const runs: (BrainRun & { utcDay: string })[] = rows.map((r) => ({ ...toBrainRun(r), utcDay: String(r.utc_day) }));
    const data = join(OUT, 'data');
    rmSync(join(data, 'runs'), { recursive: true, force: true });
    mkdirSync(join(data, 'runs'), { recursive: true });
    for (const r of runs) writeFileSync(join(data, 'runs', `${r.id}.json`), `${JSON.stringify(scrub(r), null, 1)}\n`);

    const header = ['id', 'at', 'utc_day', 'game_day', 'graph', 'path', 'manual', 'agent', 'agent_kind', 'steps', 'script_steps', 'decision_steps', 'agent_steps', 'model_calls', 'prompt_tokens', 'completion_tokens', 'cost_usd', 'ms', 'chained_from', 'summary', 'why'];
    const lines = runs.map((r) =>
      [
        r.id,
        new Date(r.at).toISOString(),
        r.utcDay,
        r.day,
        r.graph,
        r.path,
        manualOf(r),
        r.agent,
        r.agentKind ?? '',
        r.steps.length,
        typeCount(r.steps, 'script'),
        typeCount(r.steps, 'decision'),
        typeCount(r.steps, 'agent'),
        r.path === 'rules' ? 0 : modelCalls(r.steps),
        r.tokens.prompt,
        r.tokens.completion,
        r6(r.usd),
        r.ms,
        r.chainedFrom ?? '',
        String(scrub(r.summary)),
        String(scrub(r.why)),
      ]
        .map(csvCell)
        .join(','),
    );
    writeFileSync(join(data, 'graph_runs.csv'), `${[header.join(','), ...lines].join('\n')}\n`);

    const perGraph = {} as Summary['perGraph'];
    for (const g of GRAPH_NAMES) {
      const mine = runs.filter((r) => r.graph === g);
      const viaGraph = mine.filter((r) => r.path === 'graph');
      const plain = mine.filter((r) => r.path === 'plain');
      const steps = viaGraph.flatMap((r) => r.steps);
      perGraph[g] = {
        runs: { graph: viaGraph.length, plain: plain.length, rules: mine.filter((r) => r.path === 'rules').length, total: mine.length },
        avgNodesByType: viaGraph.length
          ? { script: r2(typeCount(steps, 'script') / viaGraph.length), decision: r2(typeCount(steps, 'decision') / viaGraph.length), agent: r2(typeCount(steps, 'agent') / viaGraph.length) }
          : null,
        codeShare: steps.length ? r2(typeCount(steps, 'script') / steps.length) : null,
        modelCalls: modelCalls(steps) + plain.length,
        avgCostUsd: { graph: viaGraph.length ? r6(mean(viaGraph.map((r) => r.usd)) ?? 0) : null, plain: plain.length ? r6(mean(plain.map((r) => r.usd)) ?? 0) : null },
        avgLatencyMs: { graph: viaGraph.length ? Math.round(mean(viaGraph.map((r) => r.ms)) ?? 0) : null, plain: plain.length ? Math.round(mean(plain.map((r) => r.ms)) ?? 0) : null },
        chained: mine.filter((r) => r.chainedFrom).length,
        manual: { burst: mine.filter((r) => manualOf(r) === 'burst').length, replay: mine.filter((r) => manualOf(r) === 'replay').length },
      };
    }
    const graphSteps = runs.filter((r) => r.path === 'graph').flatMap((r) => r.steps);
    const usage = await q('SELECT utc_day, calls, failures, fallbacks, skipped, spend_micro_usd FROM inference_usage ORDER BY utc_day');
    const byProvider = await q('SELECT utc_day, provider, spend_micro_usd FROM provider_usage ORDER BY utc_day');
    const days = [...new Set([...usage.map((u) => String(u.utc_day)), ...runs.map((r) => r.utcDay)])].sort();
    const firstRun = runs[0]?.utcDay ?? null;
    const daily = days
      .filter((d) => !firstRun || d >= firstRun)
      .map((d) => {
        const u = usage.find((x) => String(x.utc_day) === d);
        const spend = (p: string) => Number(byProvider.find((x) => String(x.utc_day) === d && x.provider === p)?.spend_micro_usd ?? 0) / 1e6;
        const onDay = runs.filter((r) => r.utcDay === d);
        return {
          utcDay: d,
          spendUsd: r6(Number(u?.spend_micro_usd ?? 0) / 1e6),
          calls: Number(u?.calls ?? 0),
          failures: Number(u?.failures ?? 0),
          fallbacks: Number(u?.fallbacks ?? 0),
          held: Number(u?.skipped ?? 0),
          graphRuns: onDay.filter((r) => r.path === 'graph').length,
          plainRuns: onDay.filter((r) => r.path === 'plain').length,
          rulesRuns: onDay.filter((r) => r.path === 'rules').length,
          graphSpendUsd: r6(spend('graph')),
          servSpendUsd: r6(spend('serv')),
        };
      });
    const designs = {} as Summary['designs'];
    for (const g of GRAPH_NAMES) {
      const n = GRAPHS[g].nodes;
      designs[g] = { nodes: n.length, script: n.filter((x) => x.type === 'script').length, decision: n.filter((x) => x.type === 'decision').length, agent: n.filter((x) => x.type === 'agent').length, models: [...new Set(n.map((x) => x.model).filter((m): m is string => Boolean(m)))] };
    }
    const last = runs.at(-1);
    const summary: Summary = {
      generatedAt: new Date().toISOString(),
      source: 'graph_runs, inference_usage and provider_usage, read only',
      window: { from: runs[0] ? new Date(runs[0].at).toISOString() : null, to: last ? new Date(last.at).toISOString() : null, days: daily.length },
      runs: runs.length,
      target: TARGET_CALLS_PER_DAY,
      capUsd: CAP_USD,
      designs,
      perGraph,
      overall: {
        graphRuns: runs.filter((r) => r.path === 'graph').length,
        steps: graphSteps.length,
        codeSteps: typeCount(graphSteps, 'script'),
        codeShare: graphSteps.length ? r2(typeCount(graphSteps, 'script') / graphSteps.length) : null,
        modelCalls: GRAPH_NAMES.reduce((n, g) => n + perGraph[g].modelCalls, 0),
        spendUsd: r6(daily.reduce((n, d) => n + d.spendUsd, 0)),
      },
      daily,
    };
    writeFileSync(join(data, 'summary.json'), `${JSON.stringify(summary, null, 2)}\n`);
    console.log(`data: ${runs.length} runs (${summary.overall.graphRuns} through a graph), ${daily.length} days, written to ${data}`);
  } finally {
    await db.close();
  }
}

await main();
