// Decision traces (graph_runs): stored as each decision is made, read back for the public Agent Brain
// page (GET /api/brain) and the media kit, and dropped after RETAIN_DAYS. What is stored is already
// scrubbed (agents/graph-brain.ts scrub); the public view leaves out the agent id and the run id SERV
// returned, and scrubs once more.
import { GRAPH_NAMES, type AgentKind, type BrainPage, type BrainPath, type BrainRun, type BrainStep, type BrainTotals, type GraphName } from '@coys/shared';
import type { Db } from '../db/db';
import { num } from '../db/db';
import { scrub, type TraceDraft, type TraceSink } from '../agents/graph-brain';

/** Days of traces kept (at least 60). */
export const RETAIN_DAYS = 62;
/** Top-level decisions the Agent Brain page shows. */
export const BRAIN_RUNS = 36;

const json = (v: unknown): string | null => (v === undefined || v === null ? null : JSON.stringify(v));

export class DbTraceSink implements TraceSink {
  constructor(
    private readonly db: Db,
    private readonly now: () => number = Date.now,
  ) {}

  async record(t: TraceDraft): Promise<void> {
    const at = this.now();
    await this.db.query(
      `INSERT INTO graph_runs (id, at, utc_day, game_day, graph, path, why, agent_id, agent_name, agent_kind, steps, input, output, summary,
         prompt_tokens, completion_tokens, cost_micro_usd, ms, request_id, chain_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20)`,
      [
        t.id,
        at,
        new Date(at).toISOString().slice(0, 10),
        t.day,
        t.graph,
        t.path,
        t.why.slice(0, 300),
        t.agentId,
        t.agentName,
        t.agentKind,
        JSON.stringify(scrub(t.steps)),
        json(scrub(t.input)),
        json(scrub(t.output)),
        t.summary.slice(0, 200),
        Math.round(t.tokens.prompt),
        Math.round(t.tokens.completion),
        Math.round(t.usd * 1e6),
        Math.round(t.ms),
        t.requestId,
        t.chainId,
      ],
    );
  }
}

/** Drops traces older than RETAIN_DAYS. */
export async function pruneGraphRuns(db: Db, now: number): Promise<number> {
  const rows = await db.query('DELETE FROM graph_runs WHERE at < $1 RETURNING id', [now - RETAIN_DAYS * 86_400_000]);
  return rows.length;
}

const parse = (v: unknown): unknown => (typeof v === 'string' ? (JSON.parse(v) as unknown) : (v ?? null));

/** A stored row as the public sees it. */
export function toBrainRun(r: Record<string, unknown>): BrainRun {
  return {
    id: String(r.id),
    at: num(r.at),
    day: num(r.game_day),
    agent: String(r.agent_name),
    agentKind: (r.agent_kind as AgentKind | null) ?? null,
    graph: r.graph as GraphName,
    path: r.path as BrainPath,
    why: String(r.why ?? ''),
    summary: String(r.summary ?? ''),
    steps: (scrub(parse(r.steps)) as BrainStep[]) ?? [],
    usd: num(r.cost_micro_usd) / 1e6,
    ms: num(r.ms),
    tokens: { prompt: num(r.prompt_tokens), completion: num(r.completion_tokens) },
    chainedFrom: r.chain_id ? String(r.chain_id) : null,
    chained: [],
    input: scrub(parse(r.input)),
    output: scrub(parse(r.output)),
  };
}

const COLUMNS = 'id, at, game_day, graph, path, why, agent_name, agent_kind, steps, input, output, summary, prompt_tokens, completion_tokens, cost_micro_usd, ms, chain_id';

/** The latest decisions (newest first) with their chained runs, for the Agent Brain page. */
export async function latestRuns(db: Db, limit = BRAIN_RUNS): Promise<BrainRun[]> {
  const top = (await db.query(`SELECT ${COLUMNS} FROM graph_runs WHERE chain_id IS NULL ORDER BY at DESC LIMIT $1`, [limit])).map(toBrainRun);
  if (!top.length) return top;
  const kids = (await db.query(`SELECT ${COLUMNS} FROM graph_runs WHERE chain_id = ANY($1::text[]) ORDER BY at`, [top.map((r) => r.id)])).map(toBrainRun);
  for (const k of kids) top.find((t) => t.id === k.chainedFrom)?.chained.push(k);
  return top;
}

/** Today's (UTC) totals: runs by path, steps run as code, model calls, spend against the cap. */
export async function brainTotals(db: Db, now: number, capUsd: number, target: number): Promise<BrainTotals> {
  const day = new Date(now).toISOString().slice(0, 10);
  const [r] = await db.query(
    `SELECT count(*) AS runs,
            sum(CASE WHEN path = 'graph' THEN 1 ELSE 0 END) AS graph_runs,
            sum(CASE WHEN path = 'plain' THEN 1 ELSE 0 END) AS plain_runs,
            sum(CASE WHEN path = 'rules' THEN 1 ELSE 0 END) AS rules_runs,
            sum(jsonb_array_length(steps)) AS steps,
            sum((SELECT count(*) FROM jsonb_array_elements(steps) s WHERE s->>'type' = 'script')) AS code_steps,
            sum((SELECT count(*) FROM jsonb_array_elements(steps) s WHERE s->>'type' <> 'script')) AS model_calls
     FROM graph_runs WHERE utc_day = $1`,
    [day],
  );
  const [u] = await db.query('SELECT calls, failures, skipped, spend_micro_usd FROM inference_usage WHERE utc_day = $1', [day]);
  return {
    runs: num(r?.runs ?? 0),
    graphRuns: num(r?.graph_runs ?? 0),
    plainRuns: num(r?.plain_runs ?? 0),
    rulesRuns: num(r?.rules_runs ?? 0),
    steps: num(r?.steps ?? 0),
    codeSteps: num(r?.code_steps ?? 0),
    modelCalls: num(r?.model_calls ?? 0),
    held: num(u?.skipped ?? 0),
    backed: num(u?.calls ?? 0) + num(u?.failures ?? 0),
    target,
    spendUsd: num(u?.spend_micro_usd ?? 0) / 1e6,
    capUsd,
  };
}

export async function brainPage(db: Db, a: { now: number; capUsd: number; target: number; mode: BrainPage['mode']; configured: readonly GraphName[] }): Promise<BrainPage> {
  return {
    mode: a.mode,
    graphs: Object.fromEntries(GRAPH_NAMES.map((n) => [n, a.configured.includes(n)])) as Record<GraphName, boolean>,
    totals: await brainTotals(db, a.now, a.capUsd, a.target),
    runs: await latestRuns(db),
  };
}
