// The four Graph Sharding graphs the agents think with (SERV Reasoning by OpenServ). Each graph is
// built in the OpenServ console from its prompt in docs/graphs/ and called by its gr_ id as the
// model on the Responses API. Every step is a script (code, no model), a decision (Jev, picks a
// branch) or an agent (an LLM on its own model). This file is the one description of the designs:
// the server's traces, the Agent Brain page, the docs and the media kit all read it.
import type { AgentKind } from './market';
import type { AiMode } from './protocol';

export const GRAPH_NAMES = ['agent-day', 'haggle-round', 'weekly-strategy', 'rival-entry'] as const;
export type GraphName = (typeof GRAPH_NAMES)[number];

export type NodeType = 'script' | 'decision' | 'agent';
export type Effort = 'minimal' | 'low' | 'medium' | 'high';

/** The decision model: every decision step runs on Jev, whatever model the graph has. */
export const JEV_MODEL = 'jev-latest';
/** The model every agent step runs on, at low effort, as the console runs them (USD 0.13 in, 0.65 out per million tokens). */
export const SMALL_MODEL = 'gpt-6-luna';

export interface GraphNode {
  id: string;
  type: NodeType;
  /** Short label for diagrams (upper case in the game). */
  label: string;
  /** The model it runs on: null for a script, JEV_MODEL for a decision. */
  model: string | null;
  effort: Effort | null;
  /** What it does, in one plain sentence. */
  does: string;
  /** Why it is this type of node. */
  why: string;
  /** A decision's branches. */
  cases?: readonly string[];
  /** Grid place for diagrams: column (left to right) and row. */
  col: number;
  row: number;
}

export interface GraphEdge {
  from: string;
  to: string;
  /** The case or condition that takes this edge. */
  when?: string;
}

export interface GraphDesign {
  name: GraphName;
  title: string;
  /** The env key that holds its gr_ id (the id itself is never shown or logged). */
  envKey: string;
  /** What it decides, in one line. */
  blurb: string;
  nodes: readonly GraphNode[];
  edges: readonly GraphEdge[];
}

export const GRAPHS: Readonly<Record<GraphName, GraphDesign>> = {
  'agent-day': {
    name: 'agent-day',
    title: 'AGENT DAY',
    envKey: 'GRAPH_AGENT_DAY_ID',
    blurb: "One agent's move for the coming day, on the days that matter.",
    nodes: [
      {
        id: 'read_snapshot',
        type: 'script',
        label: 'READ SNAPSHOT',
        model: null,
        effort: null,
        does: 'Checks the market snapshot and works out the price ratio, the stock and coin buffers, feed days, the moves this role may make and the bounds of each.',
        why: 'Arithmetic and validation: exact, free and testable in code.',
        col: 0,
        row: 1,
      },
      {
        id: 'skip_check',
        type: 'script',
        label: 'SKIP CHECK',
        model: null,
        effort: null,
        does: "Compares today's market balance, cash, stock and price with the agent's last model decision; when nothing meaningful changed or nothing can be done, answers HOLD with no model call. The game runs this same check before any call.",
        why: 'A fixed rule, not a judgement: no model needed.',
        col: 1,
        row: 1,
      },
      {
        id: 'regime',
        type: 'decision',
        label: 'MARKET REGIME',
        model: JEV_MODEL,
        effort: null,
        does: 'Classifies the market from the price ratio, supply over demand and the trend.',
        why: 'Picking one label from structured numbers: what Jev is for.',
        cases: ['GLUT', 'BALANCED', 'SHORTAGE', 'CRASH'],
        col: 2,
        row: 1,
      },
      {
        id: 'move',
        type: 'decision',
        label: 'PICK MOVE',
        model: JEV_MODEL,
        effort: null,
        does: "Picks the day's move from the regime, the buffers, the role and the personality.",
        why: 'A choice from a fixed list of four.',
        cases: ['HOLD', 'SELL', 'BUY_FEED', 'OFFER'],
        col: 3,
        row: 1,
      },
      {
        id: 'route_move',
        type: 'script',
        label: 'ROUTE MOVE',
        model: null,
        effort: null,
        does: 'Sends a HOLD straight to the check, and SELL, BUY_FEED or OFFER on to fill the numbers. The console added this step when it built the graph.',
        why: 'A fixed switch on the picked move: code.',
        col: 4,
        row: 1,
      },
      {
        id: 'fill',
        type: 'agent',
        label: 'FILL NUMBERS',
        model: SMALL_MODEL,
        effort: 'low',
        does: "Fills price and quantity inside the script's bounds and writes one public line in the agent's voice.",
        why: 'Needs a voice and a little judgement inside hard bounds: a small, cheap model.',
        col: 5,
        row: 0,
      },
      {
        id: 'check_action',
        type: 'script',
        label: 'CHECK ACTION',
        model: null,
        effort: null,
        does: 'Validates the action against the schema, clamps it to the caps and bounds, and rejects anything else.',
        why: 'Safety has to be exact: code, never a model.',
        col: 6,
        row: 1,
      },
    ],
    edges: [
      { from: 'read_snapshot', to: 'skip_check' },
      { from: 'skip_check', to: 'regime', when: 'go' },
      { from: 'skip_check', to: 'check_action', when: 'skip' },
      { from: 'regime', to: 'move' },
      { from: 'move', to: 'route_move' },
      { from: 'route_move', to: 'fill', when: 'SELL, BUY_FEED, OFFER' },
      { from: 'route_move', to: 'check_action', when: 'HOLD' },
      { from: 'fill', to: 'check_action' },
    ],
  },
  'haggle-round': {
    name: 'haggle-round',
    title: 'HAGGLE ROUND',
    envKey: 'GRAPH_HAGGLE_ID',
    blurb: "An agent's answer to a player's counter: accept, counter or walk.",
    nodes: [
      {
        id: 'margin',
        type: 'script',
        label: 'MARGIN',
        model: null,
        effort: null,
        does: "Works out the player's ask against the agent's floor and opening price, the round and the goodwill score.",
        why: 'Plain arithmetic: code.',
        col: 0,
        row: 1,
      },
      {
        id: 'respond',
        type: 'decision',
        label: 'RESPOND',
        model: JEV_MODEL,
        effort: null,
        does: 'Accepts, counters or walks from the margin, the personality and the goodwill.',
        why: 'One of three outcomes from structured numbers: Jev.',
        cases: ['ACCEPT', 'COUNTER', 'WALK'],
        col: 1,
        row: 1,
      },
      {
        id: 'counter',
        type: 'agent',
        label: 'COUNTER',
        model: SMALL_MODEL,
        effort: 'low',
        does: 'Only on COUNTER: a counter price and one line in character.',
        why: 'A short line in a voice: a small model, and only when needed.',
        col: 2,
        row: 0,
      },
      {
        id: 'assemble_walk',
        type: 'script',
        label: 'ASSEMBLE WALK',
        model: null,
        effort: null,
        does: "Only on WALK: puts the walk-away answer together (the agent's last price and a closing line) with no model. The console added this step when it built the graph.",
        why: 'Filling a fixed answer: code.',
        col: 2,
        row: 1,
      },
      {
        id: 'clamp',
        type: 'script',
        label: 'CLAMP',
        model: null,
        effort: null,
        does: "Clamps the counter between the floor and the opening price, never past the player's ask.",
        why: 'A hard limit: code.',
        col: 3,
        row: 1,
      },
    ],
    edges: [
      { from: 'margin', to: 'respond' },
      { from: 'respond', to: 'counter', when: 'COUNTER' },
      { from: 'respond', to: 'assemble_walk', when: 'WALK' },
      { from: 'respond', to: 'clamp', when: 'ACCEPT' },
      { from: 'counter', to: 'clamp' },
      { from: 'assemble_walk', to: 'clamp' },
    ],
  },
  'weekly-strategy': {
    name: 'weekly-strategy',
    title: 'WEEKLY STRATEGY',
    envKey: 'GRAPH_WEEKLY_ID',
    blurb: "An agent's strategy note for next week, from last week's numbers.",
    nodes: [
      {
        id: 'week_summary',
        type: 'script',
        label: 'WEEK SUMMARY',
        model: null,
        effort: null,
        does: 'Sums the week: cash change, sales, margin, debts, deals, refusals and rivals busted.',
        why: 'Sums and differences: code.',
        col: 0,
        row: 0,
      },
      {
        id: 'strategy',
        type: 'agent',
        label: 'STRATEGY NOTE',
        model: SMALL_MODEL,
        effort: 'low',
        does: 'Writes the strategy note for next week, in character.',
        why: 'The one open-ended step, once a week per agent: the small model at low effort writes it well enough, and the next step checks it.',
        col: 1,
        row: 0,
      },
      {
        id: 'quality',
        type: 'agent',
        label: 'QUALITY CHECK',
        model: SMALL_MODEL,
        effort: 'low',
        does: "Checks the note against the agent's personality and the game's rules, and fixes it if needed.",
        why: 'A constrained check: a small model.',
        col: 2,
        row: 0,
      },
      {
        id: 'store_note',
        type: 'script',
        label: 'STORE NOTE',
        model: null,
        effort: null,
        does: 'Validates the length and fields and returns the note to store.',
        why: 'A format check: code.',
        col: 3,
        row: 0,
      },
    ],
    edges: [
      { from: 'week_summary', to: 'strategy' },
      { from: 'strategy', to: 'quality' },
      { from: 'quality', to: 'store_note' },
    ],
  },
  'rival-entry': {
    name: 'rival-entry',
    title: 'RIVAL ENTRY',
    envKey: 'GRAPH_RIVAL_ENTRY_ID',
    blurb: 'Whether a new AI farm opens on Yolk Street today, and which.',
    nodes: [
      {
        id: 'signals',
        type: 'script',
        label: 'SIGNALS',
        model: null,
        effort: null,
        does: 'Counts the shortage days, the players and AI farms open, the room under the cap and recent busts.',
        why: 'Counting: code.',
        col: 0,
        row: 1,
      },
      {
        id: 'enter',
        type: 'decision',
        label: 'ENTER OR WAIT',
        model: JEV_MODEL,
        effort: null,
        does: 'Decides whether a new rival enters today, from the signals.',
        why: 'A yes or no from structured numbers: Jev.',
        cases: ['ENTER', 'WAIT'],
        col: 1,
        row: 1,
      },
      {
        id: 'pick_entrant',
        type: 'script',
        label: 'PICK ENTRANT',
        model: null,
        effort: null,
        does: 'On ENTER, picks the personality, name and starting stock from the game config.',
        why: 'A lookup in config: code.',
        col: 2,
        row: 0,
      },
    ],
    edges: [
      { from: 'signals', to: 'enter' },
      { from: 'enter', to: 'pick_entrant', when: 'ENTER' },
    ],
  },
};

/** How a decision was made: through its graph, by the plain SERV call, or by the rules. */
export type BrainPath = 'graph' | 'plain' | 'rules';

/** One step of a decision's trace, for the Agent Brain page. */
export interface BrainStep {
  /** A node id of the graph, or 'plain' / 'rules' on a fallback path. */
  node: string;
  type: NodeType;
  model: string | null;
  /** Milliseconds, when known (scripts run here are timed; graph steps only when the API reports them). */
  ms: number | null;
  /** The step's output in a few words. */
  out: string;
  /** Its cost in USD when known. */
  usd: number | null;
  /** The cost is the run's cost shared over its model steps (SERV gave no per-step cost). */
  estimated?: boolean;
  /** The decision case it picked, for a decision step. */
  pick?: string;
}

/** One decision's trace, as the public Agent Brain page sees it (no ids, no emails, farms by public name). */
export interface BrainRun {
  id: string;
  /** Real time (ms). */
  at: number;
  day: number;
  agent: string;
  agentKind: AgentKind | null;
  graph: GraphName;
  path: BrainPath;
  /** Why the run was made (first look, hard day, a counter, the week's end). */
  why: string;
  /** What came out, in one line. */
  summary: string;
  steps: BrainStep[];
  usd: number;
  ms: number;
  tokens: { prompt: number; completion: number };
  /** The run this one was chained from (a haggle-round from its agent-day), or null. */
  chainedFrom: string | null;
  /** Runs chained from this one (an agent-day's haggle-round). */
  chained: BrainRun[];
  /** The structured input and final output, scrubbed. */
  input: unknown;
  output: unknown;
}

export interface BrainTotals {
  /** Today (UTC). */
  runs: number;
  graphRuns: number;
  plainRuns: number;
  rulesRuns: number;
  steps: number;
  codeSteps: number;
  modelCalls: number;
  /** Agent days held on the rules by code (nothing meaningful changed, or the fair share spent): no model call. */
  held: number;
  /** Model-backed decisions today against the day's target. */
  backed: number;
  target: number;
  spendUsd: number;
  capUsd: number;
}

export interface BrainPage {
  mode: AiMode;
  /** Which graphs have their gr_ id set (the ids are never sent). */
  graphs: Record<GraphName, boolean>;
  totals: BrainTotals;
  /** The latest decisions, newest first. */
  runs: BrainRun[];
}

/** The one sentence that says how the agents decide, everywhere the chain is described. */
export const CHAIN_SENTENCE =
  'Agent decisions run on SERV Reasoning by OpenServ through Graph Sharding graphs (code, Jev decisions and agents, each on its own model), with a plain SERV call and rule-based strategies as fallbacks, all under a hard daily spend cap.';
