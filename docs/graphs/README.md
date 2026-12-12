# The agents' Graph Sharding graphs

Agent decisions run on SERV Reasoning by OpenServ through Graph Sharding graphs (code, Jev decisions and agents, each on its own model), with a plain SERV call and rule-based strategies as fallbacks, all under a hard daily spend cap.

Four graphs, each built in the OpenServ console from its prompt here and called by its `gr_` id as the
model on SERV's Responses API (`POST https://inference-api.openserv.ai/v1/responses`, the run input as
JSON in `instructions`). The game uses a graph only once its id is set in the server's environment.

| Graph | Prompt | Output schema (paste as Custom) | Input schema | Diagram | Node table | Env key |
|---|---|---|---|---|---|---|
| agent-day | [agent-day-graph-prompt.txt](agent-day-graph-prompt.txt) | [agent-day.output.schema.json](agent-day.output.schema.json) | [agent-day.input.schema.json](agent-day.input.schema.json) | [agent-day.mmd](agent-day.mmd) | [agent-day.nodes.md](agent-day.nodes.md) | `GRAPH_AGENT_DAY_ID` |
| haggle-round | [haggle-round-graph-prompt.txt](haggle-round-graph-prompt.txt) | [haggle-round.output.schema.json](haggle-round.output.schema.json) | [haggle-round.input.schema.json](haggle-round.input.schema.json) | [haggle-round.mmd](haggle-round.mmd) | [haggle-round.nodes.md](haggle-round.nodes.md) | `GRAPH_HAGGLE_ID` |
| weekly-strategy | [weekly-strategy-graph-prompt.txt](weekly-strategy-graph-prompt.txt) | [weekly-strategy.output.schema.json](weekly-strategy.output.schema.json) | [weekly-strategy.input.schema.json](weekly-strategy.input.schema.json) | [weekly-strategy.mmd](weekly-strategy.mmd) | [weekly-strategy.nodes.md](weekly-strategy.nodes.md) | `GRAPH_WEEKLY_ID` |
| rival-entry | [rival-entry-graph-prompt.txt](rival-entry-graph-prompt.txt) | [rival-entry.output.schema.json](rival-entry.output.schema.json) | [rival-entry.input.schema.json](rival-entry.input.schema.json) | [rival-entry.mmd](rival-entry.mmd) | [rival-entry.nodes.md](rival-entry.nodes.md) | `GRAPH_RIVAL_ENTRY_ID` |

How the graphs chain: [chain.mmd](chain.mmd). An agent-day OFFER becomes a card that keeps the run's
trace; when the player counters, haggle-round answers it and is recorded on that same decision. The
game runs agent-day's skip check before any call, so an ordinary day never reaches a model.

## How the work is split

| | Script | Decision (Jev) | Agent |
|---|---|---|---|
| What it is | generated JavaScript in a sandbox: no network, no model, no cost | picks a branch: answers only with booleans and string enums | an LLM step on its own model and reasoning effort |
| Used here for | the snapshot, bounds, margins, sums, counts, clamps, checks, picks from config | market regime, the day's move, accept/counter/walk, enter/wait | the numbers and the public line inside hard bounds, the counter line, the weekly note and its check: every one on `gpt-6-luna` at low effort |
| Nodes | 11 of 19 | 4 of 19 | 4 of 19 |

Every script step is mirrored in the game's code (`apps/server/src/agents/graph-steps.ts`): agent-day's
snapshot and skip check run before the call (a day that would be skipped costs nothing), and every
answer is checked again before it touches the game. The designs themselves (nodes, types, models,
edges) live in `packages/shared/src/graphs.ts`; `npm run graph-docs` writes the `.mmd`, schema and
node-table files here from it.

## Build them in the console

1. Open console.openserv.ai and sign in. Open **Graphs**, then **New graph**.
2. Paste the whole of `<name>-graph-prompt.txt` as the system prompt, as it is.
3. Add the output schema: paste `<name>.output.schema.json` under **Output schema** (it is then marked
   Custom). The game does not send a schema of its own. The files carry no `$schema` or `$id` line: the
   console refuses a schema that has one (`npm run graph-docs` leaves them out).
4. Leave the agent model at **`gpt-6-luna`**. Decision steps run on Jev whatever model is picked.
5. Name it as the graph (`agent-day`, `haggle-round`, `weekly-strategy`, `rival-entry`) and press
   **Generate**. Generation takes a few minutes.
6. When the canvas fills in, check each step's type against the graph's node table (script, decision
   or agent, in that order). Then open every agent step's **Details** and set **`gpt-6-luna`**, effort
   **low**: the console may pick other models for some steps (it chose `gpt-5.4-mini` at medium effort,
   and once `gpt-6-sol`, for some of them), and those raise a run's estimated maximum cost.
7. Copy the graph's `gr_` id from the settings button beside its name. A regenerated graph gets a new
   id, and the old one answers 404.
8. Put the four ids in the server's environment as `GRAPH_AGENT_DAY_ID`, `GRAPH_HAGGLE_ID`,
   `GRAPH_WEEKLY_ID` and `GRAPH_RIVAL_ENTRY_ID`, and restart the server.

## What the console added when it built them

- **agent-day has seven steps, not six.** The console put a script step, `route_move`, between the move
  decision and the fill step: it sends a HOLD straight to the check and the other moves on to the fill.
  It is in the design, the node table, the diagrams and the trace the game stores. The console names the
  steps around it `choose_move`, `fill_action_details` and `check_and_format_action`; the game keeps its
  own short names (`move`, `fill`, `check_action`).
- **haggle-round has five steps, not four.** The console put a script step, `assemble_walk`, on the WALK
  branch: it puts the walk-away answer together (price 0, no line) before the clamp, with no model. It is
  in the design, the node table, the diagrams, the prompt and the trace the game stores.
- **Each graph checks its input against an input schema the console wrote from the prompt**, and answers
  400 before the run starts when the input does not match. Two of them read the prompt more strictly
  than the game first sent: agent-day wants every stock key (`cheap`, `standard`, `premium`, `white`,
  `cream`, `brown`, `golden`, null where it does not apply) and a target's `contract` as a string or null;
  weekly-strategy wants `trend.supplyOverDemand` as one number (the mean of the last closed days). The
  game now sends exactly those shapes, the prompts here say so, and the console's four schemas are kept
  in `apps/server/test/fixtures/console-input/`, where a test holds every input the game builds to them.
- **A run needs credits above its estimated maximum cost, not its real cost.** Before a run SERV checks
  that the balance covers the graph's worst case (a 402 otherwise, and the game falls back to the plain
  SERV call). With the models the console first picked for some agent steps (`gpt-5.4-mini` at medium
  effort, once `gpt-6-sol`) the estimates were agent-day 10.25 USD, haggle-round 10.24 USD and
  weekly-strategy 22.18 USD, over a balance of 9.83 USD (rival-entry, with no agent step, ran).
  `max_output_tokens` on the request does not lower the estimate; the step models do. With every agent
  step on `gpt-6-luna` at low effort (2026-12-12) all four run on that balance. SERV states the estimate
  only when it refuses a run. Measured runs: agent-day 13,404 prompt and 503 output tokens in 6.7 s
  (about 0.004 USD at the graph's top price), haggle-round 3,458 and 262 in 3.5 s, weekly-strategy 3,447
  and 401 in 4.2 s, rival-entry 1,437 and 31 in 0.6 s.

If the console makes a step a different type than its node table says (for example a decision where
the table has a script), note which, and adjust the prompt's wording for that step: "choose exactly one
of ..." makes a decision, "compute", "check" and "format" make a script.

## What a run looks like

The game sends one JSON object (the input schema) and reads the answer from `output_text` (or the
`output_text` parts of `output`), the run id from the `x-openserv-request-id` header, and the token
usage. Any failure, a pause for a tool, or an answer that does not match the output schema or fails the
game's checks falls back to the plain SERV call, then to the rules. Each graph run is recorded in
`graph_runs` with its path, steps, cost and the run it was chained from; the public page
**HOW AGENTS THINK** (`/brain`) shows the latest ones.
