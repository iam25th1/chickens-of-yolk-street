// The media kit's README.md (what every file is, its size, and how to make it again) and shots.md (a
// shot list for a 90 to 120 second Graph Sharding video: which clip, diagram sequence and data figure,
// in what order, with timestamps and a suggested voiceover line each, plus the console shots 25TH
// captures). Figures come from data/summary.json, so run data.ts first.
//
//   npx tsx scripts/graph-media/kit.ts [--out ~/Documents/coys-graphs-media]
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, relative } from 'node:path';
import { CHAIN_SENTENCE, GRAPH_NAMES, GRAPHS } from '@coys/shared';
import type { Summary } from './data';

const args = process.argv.slice(2);
const opt = (name: string, fallback: string) => (args.includes(name) ? (args[args.indexOf(name) + 1] ?? fallback) : fallback);
const OUT = opt('--out', join(homedir(), 'Documents/coys-graphs-media'));

const size = (bytes: number): string => (bytes >= 1e6 ? `${(bytes / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1e3))} KB`);
function walk(dir: string): { files: number; bytes: number } {
  if (!existsSync(dir)) return { files: 0, bytes: 0 };
  let files = 0;
  let bytes = 0;
  for (const name of readdirSync(dir)) {
    if (name.startsWith('.')) continue;
    const p = join(dir, name);
    const st = statSync(p);
    if (st.isDirectory()) {
      const w = walk(p);
      files += w.files;
      bytes += w.bytes;
    } else {
      files++;
      bytes += st.size;
    }
  }
  return { files, bytes };
}
const entry = (path: string): string => {
  const p = join(OUT, path);
  if (!existsSync(p)) return `\`${path}\` (not made yet)`;
  const st = statSync(p);
  if (st.isDirectory()) {
    const w = walk(p);
    return `\`${path}/\` (${w.files} files, ${size(w.bytes)})`;
  }
  return `\`${path}\` (${size(st.size)})`;
};
const pct = (x: number | null): string => (x === null ? 'n/a' : `${Math.round(x * 100)}%`);

const summary = existsSync(join(OUT, 'data/summary.json')) ? (JSON.parse(readFileSync(join(OUT, 'data/summary.json'), 'utf8')) as Summary) : null;
const today = summary?.daily.at(-1);
const highlightDirs = (g: string): string[] => {
  const d = join(OUT, 'diagrams/highlight', g);
  return existsSync(d) ? readdirSync(d).filter((x) => !x.startsWith('.')) : [];
};
const clip = (name: string): { seconds: number; actions: { t: number; kind: string; label: string }[]; traces: unknown[]; flashCheck?: { pass: boolean } } | null => {
  const f = join(OUT, 'clips', `${name}.json`);
  return existsSync(f) ? JSON.parse(readFileSync(f, 'utf8')) : null;
};
const at = (name: string, kind: string): string => {
  const c = clip(name);
  const a = c?.actions.find((x) => x.kind === kind);
  return a ? `from ${a.t.toFixed(1)} s` : 'from the start';
};

const designs = GRAPH_NAMES.map((g) => {
  const n = GRAPHS[g].nodes;
  const t = (k: string) => n.filter((x) => x.type === k).length;
  return `- **${g}**: ${n.length} steps (${t('script')} script, ${t('decision')} Jev decision, ${t('agent')} agent); models ${[...new Set(n.map((x) => x.model).filter(Boolean))].join(', ') || 'none'}`;
}).join('\n');

const readme = `# Chickens of Yolk Street: Graph Sharding media kit

Everything for the X post and a later Graph Sharding video, made by the generators in the game's repo
(\`scripts/graph-media/\`). Nothing here holds a key, a graph id, an email or a session token: \`scan.ts\`
checks every file. Media is never committed to the repo; only the generators and \`docs/graphs/\` are.

${CHAIN_SENTENCE}

Made ${new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC.${summary ? ` Data window: ${summary.window.from?.slice(0, 16).replace('T', ' ') ?? 'none'} to ${summary.window.to?.slice(0, 16).replace('T', ' ') ?? 'none'} UTC, ${summary.runs} recorded decisions, ${summary.overall.graphRuns} of them through a graph.` : ''}

## The graphs

${designs}

## What every file is

### data/ (from the live database, read only)

- ${entry('data/runs')}: every recorded decision (\`graph_runs\`) as one JSON file: its graph, path (graph, plain
  SERV or rules), why it ran, each step (node, type, model, output, cost, time), the input and output
  (scrubbed: farms by public name, no ids, keys or emails), tokens, cost and the run it was chained from.
- ${entry('data/graph_runs.csv')}: the same runs, one row each, with step counts by type and model calls.
- ${entry('data/summary.json')}: runs per graph and path, average nodes by type, the share of steps that ran as
  code, model calls, average cost and latency per graph, and spend, calls, held decisions and fallbacks
  per UTC day.

### diagrams/ (pico style, from \`packages/shared/src/graphs.ts\`)

- ${entry('diagrams/agent-day.svg')}, ${entry('diagrams/haggle-round.svg')}, ${entry('diagrams/weekly-strategy.svg')}, ${entry('diagrams/rival-entry.svg')}, ${entry('diagrams/chain.svg')}: each graph and
  how the graphs chain, as SVG (fonts embedded), plus \`<name>-1920x1080.png\` and \`<name>-3840x2160.png\`.
- ${entry('diagrams/build-up')}: per graph, one PNG per step at 1920x1080, the nodes appearing in order.
- ${entry('diagrams/highlight')}: per graph, up to 3 real recorded runs lit step by step (one PNG per step at
  1920x1080, with the step's output, model and cost in the caption) and \`frames.json\` beside each
  sequence (the run and each frame's step). Runs through a graph are picked first, then plain SERV,
  then the rules. ${GRAPH_NAMES.filter((g) => !highlightDirs(g).length).map((g) => `\`${g}\``).join(', ') || 'Every graph'}${GRAPH_NAMES.some((g) => !highlightDirs(g).length) ? ' had no recorded run yet: run the generators again once it has.' : ' has its sequences.'}

### clips/ (the local copy: demo session, restored database copy, chain writes off)

- ${entry('clips')}: 30 fps screencasts at 1920x1080, each \`<scene>.mp4\` with \`<scene>.json\` beside it (the action
  timestamps from the clip's first frame, its wall clock start, the flash check's result, and the
  traces the local copy recorded while it ran, to sync footage with the diagrams and data):
  \`market-reasons\` (the AI traders' public reasons), \`day-close\` (a day closing, the agents' new moves
  coming in), \`rival-entry\` (the Farms list as a bust rival's replacement opens: on the local copy a rival's
  coins are first set under the bust line, its sidecar says so; the game then busts it and opens the new
  rival by its own rules), \`haggle\` (a counter on an
  agent's card met at its price: the SOLD stamp), \`brain\` (HOW AGENTS THINK replaying those decisions).
  Made this time: ${['market-reasons', 'day-close', 'rival-entry', 'haggle', 'brain'].map((n) => `${n} ${clip(n) ? `(${clip(n)?.seconds.toFixed(1)} s, flash check ${clip(n)?.flashCheck?.pass ? 'pass' : 'FAIL'}, ${clip(n)?.traces.length} traces)` : '(not captured)'}`).join(', ')}.${clip('rival-entry') ? '' : ' A new AI farm enters only after a rival goes bust or eggs run short for 3 days; none did on the local copy while it was recorded (60 short days), so run `clips.ts --models --only rival-entry --bust-rival` again for it.'}

### recordings/ (25TH's console screen recordings)

- ${entry('recordings')}: his screen recordings from 11 and 12 December 2026, re-encoded to 1080p H.264 (the originals are
  untouched). The console's graph id chip is covered wherever it is on screen, checked by reading every
  half second of each file. \`descriptions.json\` says what each one shows.

### console/ (25TH's captures of the OpenServ console)

- ${entry('console')}: each graph's node view, one step's Details (model and effort), the saved graphs list
  (ids hidden), a run's step trail and cost in the Runs panel, the cost heatmap, and screen recordings
  of a graph being generated and of a run opened step by step.

### shots.md

- ${entry('shots.md')}: the shot list for a 90 to 120 second video.

### VIDEO-BRIEF.md

- ${entry('VIDEO-BRIEF.md')}: everything an editor needs on one page (graphs, numbers, lines, files, caveats).

## Make it again

From the game's repo (\`~/.coys/work\`), with the built server (\`npm run build\`) for the clips:

\`\`\`sh
# data: the live database, opened read only (its address from yolkstreet's env in Pier, never printed)
npx tsx scripts/graph-media/data.ts
# diagrams: the designs, plus highlights of the runs in data/
npx tsx scripts/graph-media/diagrams.ts
# clips: a fresh local copy (newest backup, seeded, warmed up), the agents on the graphs or plain SERV
set -a; . ~/coys.env; set +a; npx tsx scripts/graph-media/clips.ts --prepare --models --bust-rival
# this README, shots.md and VIDEO-BRIEF.md, then the scan, then the zip
npx tsx scripts/graph-media/kit.ts
npx tsx scripts/graph-media/brief.ts
npm run graph-media:zip -- --secrets-env ~/coys.env
\`\`\`

Every generator takes \`--out <folder>\` (default \`~/Documents/coys-graphs-media\`). The clips use a local
database whose name contains "demo" (\`DEMO_DATABASE_URL\`, default \`coys_graphs_demo\`) and never the
live one; \`--models\` gives the local server the SERV key and graph ids under a cap of its own
(\`LLM_DAILY_CAP_USD\`, default 0.25), never printed.
`;

const fig = summary
  ? {
      before: '2,064',
      after: '270',
      runs: summary.runs,
      graphRuns: summary.overall.graphRuns,
      codeShare: pct(summary.overall.codeShare),
      spend: today ? `${today.spendUsd.toFixed(2)} USD` : 'n/a',
      held: today?.held ?? 0,
      cap: summary.capUsd.toFixed(2),
    }
  : null;
const hl = (g: string) => highlightDirs(g)[0];
const shots = `# Shot list: Graph Sharding in Chickens of Yolk Street (about 110 s)

Footage from \`clips/\`, diagrams from \`diagrams/\`, figures from \`data/summary.json\`, console captures
from \`console/\`. Times are the cut's; "from N s" points into a clip (its \`.json\` sidecar has every action).
Voiceover lines are suggestions, in plain words. No purple, no gradients, no screen shake.

| # | Time | Picture | Source | Voiceover |
|---|---|---|---|---|
| 1 | 0:00 to 0:08 | The street at a day close: the agents' new lines coming in | \`clips/day-close.mp4\` ${at('day-close', 'day-close')} | "Every AI farm, supplier and buyer on Yolk Street decides its own day." |
| 2 | 0:08 to 0:16 | Figure card: model calls a real day, before and after | \`data/summary.json\` and docs/agents.md: ${fig?.before ?? '2,064'} before, ${fig?.after ?? '270'} after | "They used to send one big prompt for every decision. Now most days never reach a model." |
| 3 | 0:16 to 0:30 | agent-day building up, step by step | \`diagrams/build-up/agent-day/\` (one frame every 2 s) | "Each decision is split into steps of the right kind: code for the sums, Jev to pick, a small model only for words." |
| 4 | 0:30 to 0:40 | The OpenServ console: agent-day's node view, then the graph being generated | \`console/agent-day-nodes.png\`, \`console/build-agent-day.mov\` | "Each graph is built in the OpenServ console from one prompt, and called by its id on SERV." |
| 5 | 0:40 to 0:52 | A real run lit through agent-day, then the same decision on HOW AGENTS THINK | \`diagrams/highlight/agent-day/${hl('agent-day') ?? '<run>'}/\`, \`clips/brain.mp4\` ${at('brain', 'run')} | "Every decision is recorded step by step, and the game's own page lights the exact path it took." |
| 6 | 0:52 to 1:05 | A counter on an agent's card, the SOLD stamp; haggle-round in the chain | \`clips/haggle.mp4\` ${at('haggle', 'counter')}, \`diagrams/chain-1920x1080.png\` | "Counter an agent's offer and haggle-round answers: the margin in code, Jev picks accept, counter or walk." |
| 7 | 1:05 to 1:14 | A new AI farm enters the street; rival-entry's graph | ${clip('rival-entry') ? `\`clips/rival-entry.mp4\` ${at('rival-entry', 'rival-entry')}, ` : '(no entry captured yet: `clips.ts --models --only rival-entry --bust-rival`) '}\`diagrams/build-up/rival-entry/\`, \`diagrams/rival-entry-1920x1080.png\` | "When a rival goes bust a new one opens; when the street has room for more, rival-entry decides whether another farm enters." |
| 8 | 1:14 to 1:22 | weekly-strategy: the note written, then checked, on gpt-6-luna | \`diagrams/weekly-strategy-1920x1080.png\`, \`diagrams/highlight/weekly-strategy/${hl('weekly-strategy') ?? '<run>'}/\` | "Once a week each agent writes a strategy note for the next, and a second step checks it." |
| 9 | 1:22 to 1:32 | A run's step trail and cost in the console; figure card: share of steps that ran as code, today's spend against the cap | \`console/agent-day-run.png\`, \`console/heatmap-cost.png\`; ${fig ? `${fig.codeShare} of steps as code, ${fig.spend} today, cap ${fig.cap} USD` : 'summary.json'} | "Most steps are code, so they cost nothing. One hard cap covers the whole street." |
| 10 | 1:32 to 1:42 | A fallback lit: plain SERV, then the rules | \`diagrams/highlight/agent-day/\` (a plain or rules run) | "If a graph fails, one plain SERV call decides; if that fails, the agent's own rules." |
| 11 | 1:42 to 1:50 | How the graphs chain; the page's address | \`diagrams/chain-3840x2160.png\` (slow push in), yolkstreet.25th.dev/brain | "Four graphs, one street. Watch them think at yolkstreet.25th.dev/brain." |

## Console shots 25TH captures (into \`console/\`)

- \`agent-day-nodes.png\`, \`haggle-round-nodes.png\`, \`weekly-strategy-nodes.png\`, \`rival-entry-nodes.png\`: each graph's node view.
- \`<name>-step-details.png\`: one step's Details panel per graph (its model and effort).
- \`graphs-list.png\`: the saved graphs list, ids hidden.
- \`agent-day-run.png\`, \`haggle-round-run.png\`: a run's step trail with times and cost (Runs panel).
- \`heatmap-cost.png\`: the node heatmap by cost.
- \`build-agent-day.mov\` (10 to 20 s): agent-day being generated, the canvas filling in.
- \`run-trail.mov\` (10 to 20 s): a run opened and stepped through.

## Figures (data/summary.json)

${
  summary
    ? `- Recorded decisions: ${summary.runs} (${summary.overall.graphRuns} through a graph), per graph: ${GRAPH_NAMES.map((g) => `${g} ${summary.perGraph[g].runs.total} (graph ${summary.perGraph[g].runs.graph}, plain ${summary.perGraph[g].runs.plain}, rules ${summary.perGraph[g].runs.rules})`).join('; ')}.
- Share of graph steps that ran as code: ${pct(summary.overall.codeShare)}; model calls: ${summary.overall.modelCalls}.
- Average cost and latency through a graph: ${GRAPH_NAMES.map((g) => `${g} ${summary.perGraph[g].avgCostUsd.graph === null ? 'n/a' : `${summary.perGraph[g].avgCostUsd.graph} USD, ${summary.perGraph[g].avgLatencyMs.graph} ms`}`).join('; ')}.
- Per UTC day: ${summary.daily.map((d) => `${d.utcDay}: ${d.spendUsd.toFixed(4)} USD, ${d.calls} calls, ${d.held} held by code, ${d.graphRuns} graph runs`).join('; ')}.
- Target ${summary.target} model-backed decisions a day; cap ${summary.capUsd.toFixed(2)} USD a day.`
    : '- Run data.ts first.'
}
`;

writeFileSync(join(OUT, 'README.md'), readme);
writeFileSync(join(OUT, 'shots.md'), shots);
console.log(`kit: README.md and shots.md written to ${OUT} (${relative(homedir(), OUT)})`);
