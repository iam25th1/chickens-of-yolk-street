# X post draft: Graph Sharding

Draft only: nothing is posted from here; 25TH posts. Figures in brackets are filled from the media
kit's `summary.json` before posting (`~/Documents/coys-graphs-media/data/summary.json`; the share of
steps run as code needs live graph runs, so refresh the kit with `npm run graph-media` first).

## Post (under 280 characters)

> The AI traders in Chickens of Yolk Street now think in graphs on @openservai SERV.
>
> Code does the sums, Jev picks the move, a small model writes the line. 4 graphs, [N]% of steps run as code, about $[X] a day.
>
> Watch them decide: yolkstreet.25th.dev/brain

## Thread

> 1/ Every AI farm, supplier and buyer used to send one big prompt per decision. Now each decision is split into steps of the right kind: scripts for the arithmetic and the checks, Jev decisions for picking from a fixed list, and a small model only where a step needs words.

> 2/ agent-day: read the snapshot (code), skip if nothing changed (code), market regime (Jev), pick the move (Jev), route it (code: a HOLD skips the model), fill price and quantity inside the bounds the code set (gpt-6-luna), check the action (code). Seven steps, four of them code.

> 3/ When you counter an agent's offer, haggle-round answers: margin (code), accept, counter or walk (Jev), the counter line (gpt-6-luna, only on COUNTER) or the walk put together in code, clamp (code). It is recorded on the decision that made the offer.

> 3b/ And most days never reach a model at all: the graph's own skip check runs in the game first, so an agent whose market, cash and stock did not change holds on its rules. Under 300 model-backed decisions a real day across every agent.

> 4/ weekly-strategy writes each agent's note for next week and checks it, both on gpt-6-luna at low effort; rival-entry decides when a new AI farm opens. Every run is recorded step by step, and the page lights up the exact path each decision took.

> 5/ If a graph fails, a plain SERV call decides; if that fails, the agent's own rules. One hard cap covers it all: [cap] USD a day. Graph designs and prompts: [REPO LINK]/tree/main/docs/graphs

## Screenshots and clips to attach

1. The console's node view of agent-day (25TH, `console/agent-day-nodes.png`).
2. A run's step trail and cost in the console's Runs panel (`console/agent-day-run.png`).
3. HOW AGENTS THINK with a chained decision lit into haggle-round (`diagrams/` or a capture of `/brain`).
4. The "how the graphs chain" diagram (`diagrams/chain-1920x1080.png`).
5. Optional video: the 90 to 120 second cut from `shots.md`.
