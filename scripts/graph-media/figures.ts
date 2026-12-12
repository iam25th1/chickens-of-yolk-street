// Writes the README's "Live figures" paragraph from the media kit's data/summary.json (data.ts), between
// its markers. Run data.ts first; commit the README afterwards.
//
//   npx tsx scripts/graph-media/figures.ts [--out ~/Documents/coys-graphs-media]
import { readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { GRAPH_NAMES } from '@coys/shared';
import type { Summary } from './data';

const args = process.argv.slice(2);
const opt = (name: string, fallback: string) => (args.includes(name) ? (args[args.indexOf(name) + 1] ?? fallback) : fallback);
const OUT = opt('--out', join(homedir(), 'Documents/coys-graphs-media'));
const START = '<!-- live-figures:start (written by scripts/graph-media/figures.ts from the media kit) -->';
const END = '<!-- live-figures:end -->';

const s = JSON.parse(readFileSync(join(OUT, 'data/summary.json'), 'utf8')) as Summary;
const when = s.generatedAt.slice(0, 16).replace('T', ' ');
const n = (x: number) => x.toLocaleString('en-US');
const pct = (x: number | null) => (x === null ? null : `${Math.round(x * 100)}%`);
const day = s.daily.at(-1);
const per = GRAPH_NAMES.map((g) => {
  const r = s.perGraph[g].runs;
  return `${g} ${n(r.total)} (graph ${n(r.graph)}, plain ${n(r.plain)}, rules ${n(r.rules)})`;
}).join('; ');
const viaGraph = s.overall.graphRuns
  ? `${n(s.overall.graphRuns)} went through a graph, and ${pct(s.overall.codeShare)} of their steps ran as code (no model, no cost); average cost and time per graph run: ${GRAPH_NAMES.filter((g) => s.perGraph[g].runs.graph)
      .map((g) => `${g} ${s.perGraph[g].avgCostUsd.graph?.toFixed(4)} USD in ${((s.perGraph[g].avgLatencyMs.graph ?? 0) / 1000).toFixed(1)} s`)
      .join(', ')}.`
  : 'None has gone through a graph yet: SERV checks before each run that the balance covers the graph\'s estimated maximum cost (about 10.25 USD for agent-day and haggle-round, 22.18 USD for weekly-strategy), and answers 402 below it, so until the balance is above that the plain SERV call decides.';
const block = `**Live figures** (from the media kit's \`summary.json\`, ${when} UTC, ${s.window.days} UTC day${s.window.days === 1 ? '' : 's'} of traces). ${n(s.runs)} decisions recorded: ${per}. ${viaGraph}${
  day ? ` On ${day.utcDay}: ${day.spendUsd.toFixed(2)} USD of the ${s.capUsd.toFixed(2)} USD cap, ${n(day.calls)} model calls against the target of ${n(s.target)}, ${n(day.held)} decisions held by code with no call.` : ''
} The graphs, prompts and schemas are in [docs/graphs/](docs/graphs/).`;

const path = new URL('../../README.md', import.meta.url);
const readme = readFileSync(path, 'utf8');
const a = readme.indexOf(START);
const b = readme.indexOf(END);
if (a < 0 || b < a) throw new Error('README.md has no live-figures markers');
writeFileSync(path, `${readme.slice(0, a + START.length)}\n${block}\n${readme.slice(b)}`);
console.log(`figures: README live figures written (${s.runs} runs, ${s.overall.graphRuns} through a graph)`);
