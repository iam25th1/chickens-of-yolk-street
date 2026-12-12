// The media kit's VIDEO-BRIEF.md: everything a video editor needs in one page. The four graphs with
// their steps in order and how they chain; the headline numbers from data/summary.json and from the
// live /brain right now; the best real agent lines from graph runs; what every clip, recording and
// diagram sequence shows, with its length; and the honest caveats. No secrets, graph ids or emails
// (scan.ts checks). Run data.ts, diagrams.ts and the clips first.
//
//   npx tsx scripts/graph-media/brief.ts [--out ~/Documents/coys-graphs-media] [--brain https://yolkstreet.25th.dev/api/brain]
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { CHAIN_SENTENCE, GRAPH_NAMES, GRAPHS, type BrainPage, type BrainRun, type GraphName } from '@coys/shared';
import type { Summary } from './data';

const args = process.argv.slice(2);
const opt = (name: string, fallback: string) => (args.includes(name) ? (args[args.indexOf(name) + 1] ?? fallback) : fallback);
const OUT = opt('--out', join(homedir(), 'Documents/coys-graphs-media'));
const BRAIN = opt('--brain', 'https://yolkstreet.25th.dev/api/brain');

const read = <T>(p: string): T | null => (existsSync(p) ? (JSON.parse(readFileSync(p, 'utf8')) as T) : null);
const n = (x: number) => x.toLocaleString('en-US');
const pct = (x: number | null | undefined) => (x === null || x === undefined ? 'n/a' : `${Math.round(x * 100)}%`);
const usd = (x: number | null | undefined) => (x === null || x === undefined ? 'n/a' : `${x.toFixed(4)} USD`);
const secs = (x: number) => (x >= 60 ? `${Math.floor(x / 60)}:${String(Math.round(x % 60)).padStart(2, '0')}` : `${x.toFixed(1)} s`);
const size = (p: string) => `${(statSync(p).size / 1048576).toFixed(1)} MB`;
const duration = (p: string) => Number(spawnSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', p], { encoding: 'utf8' }).stdout.trim() || 0);
/** A long summary cut at a word, for tables. */
const short = (s: string, max = 80) => (s.length <= max ? s : `${s.slice(0, max).replace(/\s+\S*$/, '')}...`);
const manualOf = (r: BrainRun) => (r.why.startsWith('MANUAL REPLAY') ? 'manual replay, not applied' : r.why.startsWith('manual burst') ? 'manual burst, applied as normal' : 'live, on its own schedule');

const summary = read<Summary>(join(OUT, 'data/summary.json'));
const brain = await fetch(BRAIN, { signal: AbortSignal.timeout(15_000) })
  .then((r) => r.json() as Promise<BrainPage>)
  .catch(() => null);
const runsDir = join(OUT, 'data/runs');
const runs: BrainRun[] = existsSync(runsDir) ? readdirSync(runsDir).map((f) => JSON.parse(readFileSync(join(runsDir, f), 'utf8')) as BrainRun) : [];

// ---- the graphs ----
const effortOf = (m: string | null, e: string | null) => (m ? `${m}${e ? `, effort ${e}` : ''}` : 'no model');
const graphsMd = GRAPH_NAMES.map((g) => {
  const d = GRAPHS[g];
  const steps = d.nodes.map((s, i) => `${i + 1}. **${s.label}** (\`${s.id}\`): ${s.type === 'script' ? 'script' : s.type === 'decision' ? 'Jev decision' : 'agent'}, ${s.type === 'script' ? 'code, no model' : effortOf(s.model, s.effort)}${s.cases ? `; picks ${s.cases.join(', ')}` : ''}. ${s.does}`).join('\n');
  const branches = d.edges.filter((e) => e.when).map((e) => `${e.from} to ${e.to} on ${e.when}`).join('; ');
  return `### ${d.title} (\`${g}\`)\n\n${d.blurb} ${d.nodes.length} steps.\n\n${steps}\n\nBranches: ${branches || 'none (a straight line)'}.`;
}).join('\n\n');

// ---- the numbers ----
const t = brain?.totals;
const day = summary?.daily.at(-1);
const perGraph = summary
  ? GRAPH_NAMES.map((g) => {
      const p = summary.perGraph[g];
      return `| ${g} | ${n(p.runs.graph)} (${n(p.manual.burst)} burst, ${n(p.manual.replay)} replay) | ${n(p.runs.plain)} | ${n(p.runs.rules)} | ${p.avgNodesByType ? `${p.avgNodesByType.script} / ${p.avgNodesByType.decision} / ${p.avgNodesByType.agent}` : 'n/a'} | ${pct(p.codeShare)} | ${usd(p.avgCostUsd.graph)} | ${p.avgLatencyMs.graph === null ? 'n/a' : `${(p.avgLatencyMs.graph / 1000).toFixed(1)} s`} |`;
    }).join('\n')
  : '';

// ---- the lines: real graph runs, the agents' own words, varied moves and agents ----
interface Line {
  agent: string;
  graph: GraphName;
  decision: string;
  text: string;
  when: string;
  kind: string;
}
const lines: Line[] = [];
const out = (r: BrainRun) => (r.output ?? {}) as Record<string, unknown>;
const when = (r: BrainRun) => `${new Date(r.at).toISOString().slice(0, 16).replace('T', ' ')} UTC, ${manualOf(r)}`;
const real = runs.filter((r) => r.path === 'graph' && !r.why.startsWith('MANUAL REPLAY')).sort((a, b) => a.at - b.at);
const fill = (s: string, price: unknown) => s.replace('{price}', typeof price === 'number' ? price.toFixed(2) : String(price ?? ''));
for (const r of real) {
  const o = out(r);
  if (r.graph === 'haggle-round' && typeof o.line === 'string' && o.line) lines.push({ agent: r.agent, graph: r.graph, decision: r.summary, text: fill(o.line, o.price), when: when(r), kind: 'COUNTER' });
  if (r.graph === 'agent-day') {
    const move = String(o.move ?? r.summary.split(' ')[0]);
    if (typeof o.line === 'string' && o.line.length >= 30) lines.push({ agent: r.agent, graph: r.graph, decision: r.summary, text: o.line, when: when(r), kind: `${move} line` });
    else if (typeof o.reason === 'string' && o.reason.length >= 30 && !/^Holding today/.test(o.reason)) lines.push({ agent: r.agent, graph: r.graph, decision: r.summary, text: o.reason, when: when(r), kind: move });
  }
  if (r.graph === 'weekly-strategy' && typeof o.note === 'string') {
    const two = o.note.split(/(?<=[.!?])\s+/).slice(0, 2).join(' ');
    lines.push({ agent: r.agent, graph: r.graph, decision: 'weekly note', text: two, when: when(r), kind: 'note' });
  }
}
const picked: Line[] = [];
const take = (l: Line | undefined) => l && !picked.includes(l) && !picked.some((p) => p.agent === l.agent && p.kind === l.kind) && picked.length < 9 && picked.push(l);
// a live counter first, then a spread of moves (the lines to players read best), each from a new agent where possible
const byLen = (a: Line, b: Line) => Math.abs(a.text.length - 90) - Math.abs(b.text.length - 90);
take(lines.find((l) => l.kind === 'COUNTER' && l.when.includes('live')));
for (const kind of ['OFFER line', 'OFFER line', 'OFFER line', 'SELL', 'BUY_FEED', 'HOLD', 'note', 'OFFER line']) {
  take([...lines].filter((l) => l.kind === kind && !picked.some((p) => p.agent === l.agent)).sort(byLen)[0]);
}
const linesMd = picked.map((l) => `- **${l.agent}** (${l.graph}, ${l.decision}): "${l.text}" (${l.when})`).join('\n');

// ---- the files ----
const clipText: Record<string, string> = {
  'market-reasons': "The Market's prices and the AI traders' public reasons, one by one.",
  'day-close': 'A day closing on the Market: the agents act and their new public lines come in.',
  'rival-entry': "The Farms list as a bust rival's replacement opens (see the caveats for the set-up).",
  haggle: "A counter on an agent's card, met at its price: the SOLD stamp.",
  brain: 'HOW AGENTS THINK (/brain) replaying recorded decisions, each path lighting step by step.',
};
const clipsDir = join(OUT, 'clips');
const clipsMd = existsSync(clipsDir)
  ? readdirSync(clipsDir)
      .filter((f) => f.endsWith('.mp4'))
      .sort()
      .map((f) => {
        const side = read<{ seconds: number; flashCheck?: { pass: boolean }; actions: { t: number; kind: string; label: string }[]; traces: unknown[] }>(join(clipsDir, f.replace('.mp4', '.json')));
        const key = f.replace('.mp4', '');
        const marks = (side?.actions ?? []).filter((a) => !['step', 'click'].includes(a.kind)).map((a) => `${a.kind} at ${a.t.toFixed(1)} s`).slice(0, 6).join(', ');
        return `| \`clips/${f}\` | ${secs(side?.seconds ?? duration(join(clipsDir, f)))} | ${size(join(clipsDir, f))} | ${clipText[key] ?? ''}${marks ? ` Marks: ${marks}.` : ''} Flash check ${side?.flashCheck?.pass ? 'passed' : 'not run'}; ${side?.traces.length ?? 0} traces in its sidecar. |`;
      })
      .join('\n')
  : '';
const recDir = join(OUT, 'recordings');
const recNotes = read<Record<string, string>>(join(recDir, 'descriptions.json')) ?? {};
const recMd = existsSync(recDir)
  ? readdirSync(recDir)
      .filter((f) => f.endsWith('.mp4'))
      .sort()
      .map((f) => `| \`recordings/${f}\` | ${secs(duration(join(recDir, f)))} | ${size(join(recDir, f))} | ${recNotes[f] ?? '25TH\'s screen recording.'} |`)
      .join('\n')
  : '';
const hlDir = join(OUT, 'diagrams/highlight');
const hlMd = existsSync(hlDir)
  ? GRAPH_NAMES.flatMap((g) =>
      existsSync(join(hlDir, g))
        ? readdirSync(join(hlDir, g))
            .sort()
            .map((seq) => {
              const fr = read<{ run: { agent: string; summary: string; path: string; why: string; at: string }; frames: unknown[] }>(join(hlDir, g, seq, 'frames.json'));
              const tag = fr?.run.why.startsWith('MANUAL REPLAY') ? 'manual replay' : fr?.run.why.startsWith('manual burst') ? 'manual burst' : 'live';
              return `| \`diagrams/highlight/${g}/${seq}/\` | ${fr?.frames.length ?? 0} frames (${(fr?.frames.length ?? 0) * 2} s at 2 s a frame) | ${fr?.run.agent}: ${short(fr?.run.summary ?? '')} (${fr?.run.path}, ${tag}, ${fr?.run.at.slice(11, 16)} UTC) |`;
            })
        : [],
    ).join('\n')
  : '';
const buMd = GRAPH_NAMES.map((g) => `| \`diagrams/build-up/${g}/\` | ${GRAPHS[g].nodes.length} frames (${GRAPHS[g].nodes.length * 2} s at 2 s a frame) | ${GRAPHS[g].title}: the steps appearing in order |`).join('\n');

// ---- the caveats ----
const burst = runs.filter((r) => r.why.startsWith('manual burst'));
const replays = runs.filter((r) => r.why.startsWith('MANUAL REPLAY'));
const burstAt = burst.length ? new Date(Math.min(...burst.map((r) => r.at))).toISOString().slice(11, 16) : null;

const md = `# Graph Sharding in Chickens of Yolk Street: video brief

Made ${new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC from this kit's data, the live HOW AGENTS THINK page and the files beside this one. No keys, graph ids or emails are in this kit (\`scan.ts\` checks every file).

${CHAIN_SENTENCE}

## The four graphs

Built in the OpenServ console from the prompts in the game's \`docs/graphs/\`, called by id on SERV's Responses API. Script steps are code (no model, no cost), decision steps run on Jev and pick one value from a fixed list, agent steps are an LLM. Every agent step runs on \`gpt-6-luna\` at low effort.

${graphsMd}

### How they chain

- A **day close** runs agent-day for each agent with something meaningful to decide (the same skip check runs in the game first, so an ordinary day makes no call), and checks whether a new AI farm may enter (rival-entry, only when the street has room).
- An agent-day **OFFER** becomes a card on a player's farm that keeps the run's trace; when the player **counters**, haggle-round answers, and its run is recorded on that same decision (HOW AGENTS THINK shows the hand-off).
- **weekly-strategy** writes each agent's note once a real week; its next agent-day runs read it.
- If a graph fails, one **plain SERV call** decides; if that fails, the agent's **rules**. One hard cap covers all of it.

## Headline numbers

**Right now on HOW AGENTS THINK** (yolkstreet.25th.dev/brain, UTC day so far): ${t ? `${n(t.runs)} decisions (${n(t.graphRuns)} through a graph, ${n(t.plainRuns)} plain SERV, ${n(t.rulesRuns)} rules); ${pct(t.steps ? t.codeSteps / t.steps : null)} of ${n(t.steps)} steps ran as code; ${n(t.held)} agent days held by code with no call; ${n(t.modelCalls)} model calls; ${n(t.backed)} of the ${n(t.target)} model-backed decisions a day; ${t.spendUsd.toFixed(2)} USD of the ${t.capUsd.toFixed(2)} USD cap. The page's mode tag read "${brain?.mode}": it shows the latest model answer within the last 7 in-game days (about 21 real minutes), so between the fair share's releases, when every agent holds by code, it reads "rules".` : 'the page could not be read when this was made.'}

**From \`data/summary.json\`** (${summary ? `${summary.window.from?.slice(0, 16).replace('T', ' ')} to ${summary.window.to?.slice(0, 16).replace('T', ' ')} UTC` : 'not made'}): ${summary ? `${n(summary.runs)} decisions recorded, ${n(summary.overall.graphRuns)} through a graph; ${pct(summary.overall.codeShare)} of graph steps ran as code; ${n(summary.overall.modelCalls)} model calls.${day ? ` On ${day.utcDay}: ${day.spendUsd.toFixed(2)} USD spent, ${n(day.calls)} model calls, ${n(day.held)} agent days held by code, ${n(day.graphRuns)} graph runs, ${n(day.plainRuns)} plain, ${n(day.rulesRuns)} rules.` : ''}` : ''}

| Graph | Runs through the graph | Plain SERV | Rules | Avg steps (script / decision / agent) | Steps as code | Avg cost per graph run | Avg time |
|---|---|---|---|---|---|---|---|
${perGraph}

Costs are charged against the cap at each graph's top price, Jev assumed at 0.25 / 1.50 USD per million tokens (SERV does not report a run's cost); per-step costs on the page are a run's cost shared over its model steps. Before graphs, a simulated real day made 2,064 model calls; with the skip check and the fair share, about 270.

## The best lines (real graph runs)

${linesMd || '- none recorded yet'}

## What is in the kit

### Clips (the game on a local copy of the live data, 1920x1080, 30 fps)

| File | Length | Size | Shows |
|---|---|---|---|
${clipsMd}

### Recordings (25TH's console screen recordings, re-encoded to 1080p H.264; the graph id chip is covered)

| File | Length | Size | Shows |
|---|---|---|---|
${recMd || '| none | | | |'}

### Diagrams (pico style, \`diagrams/\`)

Stills: each graph and how the graphs chain, as SVG and PNG at 1920x1080 and 3840x2160 (\`<name>.svg\`, \`<name>-1920x1080.png\`, \`<name>-3840x2160.png\`, \`chain*\`).

| Sequence | Frames | Shows |
|---|---|---|
${buMd}
${hlMd}

Each highlight folder has \`frames.json\` with the run and each frame's step, output, model and cost. \`shots.md\` has a 110-second shot list; \`README.md\` says how every file is made.

## Caveats (say them plainly)

- **Manual burst:** ${burst.length} runs at about ${burstAt ?? 'n/a'} UTC were a manual burst for footage (\`npm run graph-burst\`): real graph runs on the live game, asked now instead of on the normal schedule. The agent-day decisions among them were applied by the next day close as normal decisions; the weekly notes were stored; the rival-entry check (WAIT) went to the close as normal. They are tagged "manual burst" in the data.
- **Manual replays:** ${replays.length} haggle-round runs replay past real player counters through the graph and were **never applied**; they are tagged MANUAL REPLAY on the page and in the data. All of them came back ACCEPT (those players had asked the agent's own price). The one haggle-round run that answered a live player counter is The Loyalist's COUNTER at 81.43 at 01:59 UTC. Two earlier replays that used a wrong ask were deleted from the trace table and are not in this kit.
- **Rival entry:** the rival-entry clip shows the game's bust replacement, not a rival-entry graph decision. On the local copy one rival's coins were set under the bust line first (the clip's sidecar marks it); the game then busted it and opened its replacement by its own rules. The rival-entry graph itself runs only when the street has room for another AI farm, which it did not today; its one run (WAIT) came from the manual burst.
- **Clips vs live:** the clips were recorded on a local copy of the live data (the demo session, no chain writes), with the agents deciding through the same graphs; the numbers above are the live game's.
- **The market moved:** the burst ran in a shortage (eggs near twice the base price), so its agent-day picks were SELL and OFFER; HOLD and BUY_FEED come from the live runs after the market turned to a crash.
`;

writeFileSync(join(OUT, 'VIDEO-BRIEF.md'), md);
console.log(`brief: VIDEO-BRIEF.md written (${picked.length} lines, ${brain ? 'live totals read' : 'live totals NOT read'})`);
