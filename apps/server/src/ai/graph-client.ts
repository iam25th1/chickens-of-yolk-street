// The Graph Sharding client: calls one of the agents' graphs on SERV Reasoning's Responses API
// (POST {base}/responses) with its gr_ id as the model and the structured input, as JSON, in
// `instructions` (the console's own example; user messages are ignored and streaming is refused).
// It reads the answer (output_text, or the output_text parts of `output`), the run id from the
// response header, the token usage, and a step trail, per-step timing and cost when the response
// carries them (the public docs show them only in the console's Runs panel). Anything but a finished
// run with a JSON object as its answer throws a ProviderError, so the brain falls back to the plain
// SERV call and then the rules. Each graph has its own breaker. Server-side only: the key and the
// gr_ ids never leave here and are never logged.
import { GRAPH_NAMES, type GraphName } from '@coys/shared';
import { Breaker, type ProviderStatus } from './chain';
import { ProviderError, failureKind } from './provider';

export interface GraphStepReport {
  id: string;
  kind: string | null;
  model: string | null;
  ms: number | null;
  status: string | null;
  pick: string | null;
  usd: number | null;
  output: unknown;
}

export interface GraphRunResult {
  output: Record<string, unknown>;
  /** The run id (x-openserv-request-id), for finding the run in the console. */
  requestId: string | null;
  usage: { prompt: number; completion: number } | null;
  /** Wall time of the call, in ms. */
  ms: number;
  /** The step trail, when the response carries one. */
  steps: GraphStepReport[] | null;
  /** The run's cost in USD, when the response carries it. */
  costUsd: number | null;
}

export interface GraphClientConfig {
  apiKey: string;
  baseUrl?: string;
  /** gr_ ids by graph; a graph is used only when its id is set. */
  ids: Partial<Record<GraphName, string>>;
  fetchImpl?: typeof fetch;
  clock?: () => number;
}

export const GRAPH_TIMEOUT_MS = 25_000;

const LABEL = (name: GraphName): string => `SERV graph ${name}`;

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v)) ? Number(v) : null);
const str = (v: unknown): string | null => (typeof v === 'string' && v ? v : null);
const obj = (v: unknown): Record<string, unknown> | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null);

/** The answer's text: output_text, else the output_text parts of the output items. */
export function answerText(body: Record<string, unknown>): string | null {
  if (typeof body.output_text === 'string' && body.output_text.trim()) return body.output_text;
  const parts: string[] = [];
  for (const item of Array.isArray(body.output) ? body.output : []) {
    const content = obj(item)?.content;
    for (const c of Array.isArray(content) ? content : []) {
      const part = obj(c);
      if (part && (part.type === 'output_text' || part.type === 'text') && typeof part.text === 'string') parts.push(part.text);
    }
  }
  return parts.length ? parts.join('') : null;
}

/** A step trail, if the response carries one under any of the names seen in the wild. */
export function stepTrail(body: Record<string, unknown>): GraphStepReport[] | null {
  const meta = obj(body.metadata);
  const graph = obj(body.graph);
  const list = [body.steps, body.graph_steps, body.visits, meta?.steps, meta?.visits, graph?.steps].find(Array.isArray) as unknown[] | undefined;
  if (!list?.length) return null;
  return list.flatMap((raw): GraphStepReport[] => {
    const s = obj(raw);
    if (!s) return [];
    const id = str(s.stepId) ?? str(s.step_id) ?? str(s.id) ?? str(s.name);
    if (!id) return [];
    const cents = num(s.costCents) ?? num(s.cost_cents);
    return [
      {
        id,
        kind: str(s.kind) ?? str(s.type),
        model: str(s.model),
        ms: num(s.durationMs) ?? num(s.duration_ms) ?? num(s.ms),
        status: str(s.status),
        pick: str(s.case) ?? str(s.decision),
        usd: cents !== null ? cents / 100 : (num(s.costUsd) ?? num(s.cost_usd) ?? num(s.cost)),
        output: s.output ?? null,
      },
    ];
  });
}

function costOf(body: Record<string, unknown>): number | null {
  const usage = obj(body.usage);
  const cost = obj(body.cost);
  const cents = num(body.costCents) ?? num(body.cost_cents) ?? num(usage?.cost_cents) ?? num(cost?.cents);
  if (cents !== null) return cents / 100;
  return num(body.cost_usd) ?? num(body.costUsd) ?? num(usage?.cost_usd) ?? num(cost?.usd) ?? num(usage?.cost);
}

export class GraphClient {
  private readonly baseUrl: string;
  private readonly fetchImpl: typeof fetch;
  private readonly clock: () => number;
  private readonly breakers = new Map<GraphName, Breaker>();

  constructor(private readonly cfg: GraphClientConfig) {
    this.baseUrl = (cfg.baseUrl || 'https://inference-api.openserv.ai/v1').replace(/\/$/, '');
    this.fetchImpl = cfg.fetchImpl ?? fetch;
    this.clock = cfg.clock ?? Date.now;
    for (const name of GRAPH_NAMES) this.breakers.set(name, new Breaker());
  }

  /** The graph's gr_ id is set. */
  configured(name: GraphName): boolean {
    return Boolean(this.cfg.ids[name]);
  }

  /** Every graph with its id set. */
  configuredNames(): GraphName[] {
    return GRAPH_NAMES.filter((n) => this.configured(n));
  }

  /** Set and not paused. */
  ready(name: GraphName): boolean {
    return this.configured(name) && !this.breakers.get(name)?.isOpen(this.clock());
  }

  /** Not refused (a bad key, a missing graph or no credits) since it last answered. */
  usable(name: GraphName): boolean {
    return this.configured(name) && !this.breakers.get(name)?.refused();
  }

  succeeded(name: GraphName): string | null {
    return this.breakers.get(name)?.succeed(LABEL(name)) ?? null;
  }

  failed(name: GraphName, err: ProviderError): string | null {
    return this.breakers.get(name)?.fail(LABEL(name), err, this.clock()) ?? null;
  }

  status(): Record<GraphName, ProviderStatus> {
    const now = this.clock();
    const out = {} as Record<GraphName, ProviderStatus>;
    for (const n of GRAPH_NAMES) out[n] = this.configured(n) ? (this.breakers.get(n)?.status(now) ?? { state: 'ready' }) : { state: 'off' };
    return out;
  }

  /** One run of a graph. Throws a ProviderError (provider 'serv') on anything but a finished run with a JSON object answer. */
  async run(name: GraphName, input: unknown, opts: { timeoutMs?: number } = {}): Promise<GraphRunResult> {
    const id = this.cfg.ids[name];
    if (!id) throw new ProviderError('serv', 'bad-request', null, `${LABEL(name)} has no id`);
    const timeoutMs = opts.timeoutMs ?? GRAPH_TIMEOUT_MS;
    const t0 = this.clock();
    let res: Response;
    try {
      res = await this.fetchImpl(`${this.baseUrl}/responses`, {
        method: 'POST',
        headers: { authorization: `Bearer ${this.cfg.apiKey}`, 'content-type': 'application/json' },
        body: JSON.stringify({ model: id, instructions: JSON.stringify(input) }),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (err) {
      const timedOut = err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError');
      throw new ProviderError('serv', 'down', null, `${LABEL(name)} ${timedOut ? `timed out after ${Math.round(timeoutMs / 1000)} s` : 'could not be reached'}`);
    }
    const requestId = res.headers.get('x-openserv-request-id') ?? res.headers.get('x-request-id');
    // a missing or archived graph (404) is a refusal: skip it for a while, as a bad key is
    if (!res.ok) throw new ProviderError('serv', res.status === 404 ? 'refused' : failureKind(res.status), res.status, `${LABEL(name)} ${res.status}`);
    let body: Record<string, unknown>;
    try {
      body = (await res.json()) as Record<string, unknown>;
    } catch {
      throw new ProviderError('serv', 'unusable', res.status, `${LABEL(name)} answered with no JSON`);
    }
    const status = str(body.status);
    if (status && status !== 'completed') throw new ProviderError('serv', 'unusable', res.status, `${LABEL(name)} run ended ${status}`);
    if ((Array.isArray(body.output) ? body.output : []).some((o) => obj(o)?.type === 'function_call')) throw new ProviderError('serv', 'unusable', res.status, `${LABEL(name)} paused for a tool`);
    const text = answerText(body);
    if (!text) throw new ProviderError('serv', 'unusable', res.status, `${LABEL(name)} returned no answer`);
    let output: Record<string, unknown> | null;
    try {
      output = obj(JSON.parse(text.trim().replace(/^```(?:json)?\s*|\s*```$/g, '')));
    } catch {
      output = null;
    }
    if (!output) throw new ProviderError('serv', 'unusable', res.status, `${LABEL(name)} answer is not a JSON object`);
    const usage = obj(body.usage);
    const prompt = num(usage?.input_tokens) ?? num(usage?.prompt_tokens);
    const completion = num(usage?.output_tokens) ?? num(usage?.completion_tokens);
    return {
      output,
      requestId,
      usage: prompt !== null || completion !== null ? { prompt: prompt ?? 0, completion: completion ?? 0 } : null,
      ms: this.clock() - t0,
      steps: stepTrail(body),
      costUsd: costOf(body),
    };
  }
}
