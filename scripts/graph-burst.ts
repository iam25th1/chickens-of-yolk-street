// A manual graph burst on the live game (for footage): asks the running yolkstreet server, on this
// machine only, to make real decisions now through the four graphs (Game.graphBurst):
//
//   agent-day        one decision for each of --decisions open agents (default 10), picked so the set can
//                    reach SELL, BUY_FEED, OFFER and HOLD; the next day close applies each as normal
//   weekly-strategy  a note for --notes agents (default 3) on their week so far, stored as their note
//   rival-entry      one check on the live signals; the next close's entry rule still decides
//   haggle-round     --replays (default 3) of the most recent real player counters from history, tagged
//                    MANUAL REPLAY on /brain and in the data, never applied
//
// Past the gate's timing and the fair share's release, under LLM_DAILY_CAP_USD and the day's decision
// target. Every run is stored as a normal trace. The admin key comes from SESSION_SECRET in Pier's env
// for yolkstreet and the port from its PORT; neither is printed.
//
//   npm run graph-burst [-- --decisions 10 --notes 3 --replays 3 --no-entry]
import { createHmac } from 'node:crypto';
import { pierEnv } from './lib/pier-env';

const args = process.argv.slice(2);
const opt = (name: string, fallback: number) => (args.includes(name) ? Number(args[args.indexOf(name) + 1]) : fallback);

interface Run {
  graph: string;
  agent: string;
  path: string;
  steps: { script: number; decision: number; agent: number };
  tokens: { prompt: number; completion: number };
  usd: number;
  ms: number;
  outcome: string;
  applied: string;
}

const env = await pierEnv();
if (!env.SESSION_SECRET) throw new Error('the yolkstreet project has no SESSION_SECRET in Pier');
const key = createHmac('sha256', env.SESSION_SECRET).update('coys-admin-graph-burst').digest('hex');
const port = env.PORT ?? '7570';
// start just after a day opens: the runs then finish before the close gathers its own decisions (about
// 70 s before the day ends) and never share that close's model time
const clockNow = async () => ((await (await fetch(`http://127.0.0.1:${port}/api/market`)).json()) as { clock: { dayStartedAt: number; dayLengthMs: number; serverNow: number } }).clock;
const c0 = await clockNow();
if (c0.serverNow - c0.dayStartedAt > 8_000) {
  const wait = c0.dayStartedAt + c0.dayLengthMs - c0.serverNow + 4_000;
  console.log(`graph burst: waiting ${Math.round(wait / 1000)} s for the next day to open`);
  await new Promise((r) => setTimeout(r, wait));
}
console.log(`graph burst: asking the live server on this machine (decisions ${opt('--decisions', 10)}, notes ${opt('--notes', 3)}, replays ${opt('--replays', 3)})...`);
const res = await fetch(`http://127.0.0.1:${port}/api/admin/graph-burst`, {
  method: 'POST',
  headers: { 'content-type': 'application/json', 'x-coys-admin': key },
  body: JSON.stringify({ decisions: opt('--decisions', 10), notes: opt('--notes', 3), replays: opt('--replays', 3), entry: !args.includes('--no-entry') }),
  signal: AbortSignal.timeout(15 * 60_000),
});
if (!res.ok) throw new Error(`the server answered ${res.status}`);
const report = (await res.json()) as { day: number; runs: Run[]; notes: string[]; usage: { callsBefore: number; callsAfter: number; target: number; spendBefore: number; spendAfter: number; capUsd: number } };
console.log(`day ${report.day}: ${report.runs.length} runs, ${report.runs.filter((r) => r.path === 'graph').length} through a graph`);
for (const r of report.runs) {
  console.log(
    `- ${r.graph.padEnd(15)} ${r.agent.slice(0, 26).padEnd(26)} ${r.path.padEnd(5)} steps ${r.steps.script} script / ${r.steps.decision} decision / ${r.steps.agent} agent, ${r.tokens.prompt}+${r.tokens.completion} tokens, ${r.usd.toFixed(4)} USD, ${(r.ms / 1000).toFixed(1)} s: ${r.outcome} (${r.applied})`,
  );
}
for (const n of report.notes) console.log(`  ${n}`);
const u = report.usage;
console.log(`model calls today ${u.callsBefore} -> ${u.callsAfter} of the ${u.target} target; spend ${u.spendBefore.toFixed(4)} -> ${u.spendAfter.toFixed(4)} of the ${u.capUsd.toFixed(2)} USD cap`);
