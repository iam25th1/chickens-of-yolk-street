// Drafted X posts and alt text for a content pack, filled from the pack's own numbers (pack.json).
// Nothing here posts anything: captions.md is a draft for 25TH to edit and post by hand.
// Every post is under 280 characters (a quoted agent line is shortened to fit), tags @openservai with
// #SERVHackathon, and has no em dash.
import { noDashes, type Flow, type Regime } from './period';

export const TAGS = '@openservai #SERVHackathon';
export const POST_LIMIT = 280;
const EM_DASH = String.fromCharCode(0x2014);

export interface CaptionInput {
  /** the period, in words: "today so far" or "in the last 6 hours" */
  period: string;
  agentOfTheDay: { agent: string; move: string; time: string; line: string; steps: number; codeSteps: number; usd: number } | null;
  flow: Flow;
  market: { calls: number; counts: Record<Regime, number>; from: number; to: number; low: number; high: number; days: number } | null;
  haggle: { agent: string; response: string; price: number; ask: number; line: string; time: string } | null;
  spend: { countedUsd: number; capUsd: number; calls: number; peakHour: number | null; peakUsd: number };
  code: { script: number; decision: number; agent: number; codeShare: number | null; held: number };
  notes: { agent: string; note: string }[];
  timelapse: boolean;
}

export interface Caption {
  file: string;
  post: string;
  alt: string;
}

/** X counts characters by code point (no links here, so no 23-character URLs). */
export const postLength = (s: string): number => [...s].length;

const n = (x: number): string => x.toLocaleString('en-US');
export const usd = (x: number): string => (x >= 0.1 ? `$${x.toFixed(2)}` : x >= 0.01 ? `$${x.toFixed(3)}` : `$${x.toFixed(4)}`);
const coins = (x: number): string => x.toFixed(2);
const pct = (x: number | null): string => (x === null ? 'none' : `${Math.round(x * 100)}%`);
const hourText = (h: number): string => `${String(h).padStart(2, '0')}:00`;

/** Fills {name} slots from values; a slot with no value is an error (a caption never shows a blank). */
export function fill(template: string, values: Record<string, string | number>): string {
  return template.replace(/\{(\w+)\}/g, (_, k: string) => {
    const v = values[k];
    if (v === undefined || v === null || (typeof v === 'number' && !Number.isFinite(v))) throw new Error(`caption: no value for {${k}}`);
    return typeof v === 'number' ? n(v) : noDashes(v);
  });
}

/** Cuts a quote at a word, with an ellipsis, to at most max characters. */
export function shorten(s: string, max: number): string {
  const chars = [...s];
  if (chars.length <= max) return s;
  if (max < 4) return '';
  let cut = chars.slice(0, max - 3).join('');
  const space = cut.lastIndexOf(' ');
  if (space > 0) cut = cut.slice(0, space);
  return `${cut.replace(/[\s,;:.]+$/, '')}...`;
}

/** A post from a template: the {quote} slot (if any) is shortened until the whole post fits. */
export function post(template: string, values: Record<string, string | number>): string {
  const v = Object.fromEntries(Object.entries(values).map(([k, x]) => [k, typeof x === 'string' ? noDashes(x).replace(/\s+/g, ' ').trim() : x]));
  let text = fill(template, v);
  if (postLength(text) > POST_LIMIT && typeof v.quote === 'string') {
    const room = POST_LIMIT - postLength(fill(template, { ...v, quote: '' }));
    text = fill(template, { ...v, quote: shorten(v.quote, Math.max(0, room)) });
  }
  if (postLength(text) > POST_LIMIT) throw new Error(`caption over ${POST_LIMIT} characters: ${postLength(text)}`);
  if (text.includes(EM_DASH)) throw new Error('caption has an em dash');
  return text;
}

export function captionsFor(c: CaptionInput): { captions: Caption[]; long: string } {
  const out: Caption[] = [];
  const a = c.agentOfTheDay;
  if (a) {
    out.push({
      file: 'agent-of-the-day.png',
      post: post('Agent of the day on Yolk Street: {agent} chose {move} through the agent-day graph at {time} UTC. "{quote}" {steps} steps, {code} of them plain code, {usd} in model cost. {tags}', {
        agent: a.agent,
        move: a.move,
        time: a.time,
        quote: a.line,
        steps: a.steps,
        code: a.codeSteps,
        usd: usd(a.usd),
        tags: TAGS,
      }),
      alt: fill('A graph diagram of agent-day in the game\'s pixel style with the path {agent} took lit up step by step, each step\'s output and cost listed beside it. The move: {move}. The line: "{line}"', { agent: a.agent, move: a.move, line: a.line }),
    });
  }
  const f = c.flow;
  out.push({
    file: 'decision-flow.png',
    post: post('{days} agent days on Yolk Street {period}. {held} stopped at the skip check, no model call. {graph} went through the agent-day graph: Jev picked HOLD {hold}, SELL {sell}, BUY_FEED {buy}, OFFER {offer}. {model} needed the model step. {tags}', {
      days: f.days,
      period: c.period,
      held: f.held,
      graph: f.graph,
      hold: f.moves.HOLD,
      sell: f.moves.SELL,
      buy: f.moves.BUY_FEED,
      offer: f.moves.OFFER,
      model: f.modelStep,
      tags: TAGS,
    }),
    alt: fill('A flow chart of {days} agent days: {held} stopped at the skip check with no model call; {graph} went through the agent-day graph, where Jev picked HOLD {hold}, SELL {sell}, BUY_FEED {buy} and OFFER {offer}; {model} reached the model step. {plain} went to the plain SERV call and {rules} to the rules.', {
      days: f.days,
      held: f.held,
      graph: f.graph,
      hold: f.moves.HOLD,
      sell: f.moves.SELL,
      buy: f.moves.BUY_FEED,
      offer: f.moves.OFFER,
      model: f.modelStep,
      plain: f.plain,
      rules: f.rules,
    }),
  });
  const m = c.market;
  if (m) {
    const list = (Object.entries(m.counts) as [Regime, number][])
      .filter(([, k]) => k > 0)
      .map(([r, k]) => `${r} ${n(k)}`)
      .join(', ');
    out.push({
      file: 'jev-vs-market.png',
      post: post('Jev read the egg market {calls} times {period}: {list}. One white egg went from {from} to {to} coins over {days} market days (low {low}, high {high}). Every call is a decision step inside the agent-day graph. {tags}', {
        calls: m.calls,
        period: c.period,
        list: list || 'no calls',
        from: coins(m.from),
        to: coins(m.to),
        days: m.days,
        low: coins(m.low),
        high: coins(m.high),
        tags: TAGS,
      }),
      alt: fill('A line chart of the price of one white egg over {days} market days, from {from} to {to} coins, with each of Jev\'s {calls} market-regime calls marked on it: {list}.', { days: m.days, from: coins(m.from), to: coins(m.to), calls: m.calls, list: list || 'none' }),
    });
  }
  const h = c.haggle;
  if (h) {
    const verb = h.response === 'COUNTER' ? `came back with ${coins(h.price)}` : h.response === 'ACCEPT' ? `took the deal at ${coins(h.price)}` : 'walked away';
    out.push({
      file: 'haggle-of-the-day.mp4',
      post: post(h.line ? 'A player countered {agent} at {ask}. The haggle-round graph {verb}: "{quote}" Code checked the margin and clamped the price, Jev picked the answer, the agent wrote the line. {tags}' : 'A player countered {agent} at {ask}. The haggle-round graph {verb}. Code checked the margin and clamped the price, Jev picked the answer. {tags}', {
        agent: h.agent,
        ask: coins(h.ask),
        verb,
        quote: h.line,
        tags: TAGS,
      }),
      alt: fill('A split-screen clip: on the left, the offer card from {agent} in the game; on the right, the haggle-round graph lighting up step by step as it answers a counter of {ask} with {response} at {price}.', { agent: h.agent, ask: coins(h.ask), response: h.response, price: coins(h.price) }),
    });
  }
  const s = c.spend;
  out.push({
    file: 'spend-vs-cap.png',
    post: post('Model spend on Yolk Street today: {spent} of the {cap} daily cap, over {calls} model calls. {peak} Four graphs, most steps plain code, one small budget. {tags}', {
      spent: usd(s.countedUsd),
      cap: usd(s.capUsd),
      calls: s.calls,
      peak: s.peakHour === null ? 'No spend yet today.' : `Busiest hour: ${hourText(s.peakHour)} UTC at ${usd(s.peakUsd)}.`,
      tags: TAGS,
    }),
    alt: fill('A bar chart of model spend by UTC hour today, with a line for the running total against the {cap} daily cap. The day so far: {spent}.', { cap: usd(s.capUsd), spent: usd(s.countedUsd) }),
  });
  const k = c.code;
  out.push({
    file: 'code-vs-model.png',
    post: post('Today on Yolk Street {script} graph steps ran as plain code ({share} of all steps), {decision} were Jev decisions and {agent} were agent model steps. {held} agent days settled with no model call at all. {tags}', {
      script: k.script,
      share: pct(k.codeShare),
      decision: k.decision,
      agent: k.agent,
      held: k.held,
      tags: TAGS,
    }),
    alt: fill('Big numbers: {script} graph steps ran as code today, {decision} as Jev decisions and {agent} as agent model steps; {held} agent days settled with no model call.', { script: k.script, decision: k.decision, agent: k.agent, held: k.held }),
  });
  if (c.notes.length) {
    const first = c.notes[0] as { agent: string; note: string };
    out.push({
      file: 'strategy-notes.png',
      post: post('The agents write themselves a weekly note through the weekly-strategy graph, and read it on the days after. {agent}: "{quote}" {tags}', { agent: first.agent, quote: first.note, tags: TAGS }),
      alt: fill('{count} quote cards of weekly notes written by the agents themselves: {who}.', { count: c.notes.length, who: c.notes.map((x) => `${x.agent}: "${x.note}"`).join(' ') }),
    });
  }
  if (c.timelapse) {
    out.push({
      file: 'brain-timelapse.mp4',
      post: post('An hour of the public How Agents Think page on Yolk Street in 20 seconds: every decision the AI farms and traders made, live, each with the graph path it took. {tags}', { tags: TAGS }),
      alt: 'A sped-up screen recording of the How Agents Think page: new decisions arrive in the list over an hour, each showing its graph, its path and its cost.',
    });
  }
  const long = noDashes([
    `What the agents of Yolk Street did ${c.period}, through four OpenServ graphs on SERV Reasoning.`,
    a ? `Agent of the day: ${a.agent} chose ${a.move} at ${a.time} UTC: "${a.line}"` : '',
    `${n(f.days)} agent days: ${n(f.held)} stopped at the skip check with no model call, ${n(f.graph)} went through the agent-day graph (HOLD ${n(f.moves.HOLD)}, SELL ${n(f.moves.SELL)}, BUY_FEED ${n(f.moves.BUY_FEED)}, OFFER ${n(f.moves.OFFER)}), and ${n(f.modelStep)} needed the model step.`,
    m ? `Jev made ${n(m.calls)} market-regime calls while one white egg moved from ${coins(m.from)} to ${coins(m.to)} coins.` : '',
    h ? `Haggle of the day: a player countered ${h.agent} at ${coins(h.ask)} and haggle-round answered ${h.response}${h.response === 'WALK' ? '' : ` at ${coins(h.price)}`}${h.line ? `: "${h.line}"` : '.'}` : '',
    `Today so far: ${n(k.script)} graph steps ran as code (${pct(k.codeShare)}), ${n(k.held)} agent days settled with no model call, and model spend is ${usd(s.countedUsd)} of the ${usd(s.capUsd)} daily cap.`,
    c.notes.length ? `From the weekly notes: ${c.notes.map((x) => `${x.agent}: "${x.note}"`).join(' ')}` : '',
    TAGS,
  ]
    .filter(Boolean)
    .join('\n\n'));
  return { captions: out, long };
}

/** captions.md: every post with its length and alt text, then the long post. */
export function captionsMarkdown(pack: string, c: { captions: Caption[]; long: string }, skipped: string[]): string {
  const parts = [`# Captions: content pack ${pack}`, '', 'Drafts only: nothing here has been posted. Every number comes from this pack\'s pack.json.', ''];
  for (const x of c.captions) {
    const files = x.file.endsWith('.png') ? ['1920x1080', '1080x1350'].map((k) => x.file.replace(/\.png$/, `-${k}.png`)).join(', ') : x.file;
    parts.push(`## ${x.file.replace(/\.(png|mp4)$/, '')} (${files})`, '', `Post (${postLength(x.post)} characters):`, '', ...x.post.split('\n').map((l) => `> ${l}`), '', `Alt text: ${x.alt}`, '');
  }
  for (const s of skipped) parts.push(`Not in this pack: ${s}`, '');
  parts.push('## Long post (the whole pack)', '', ...c.long.split('\n').map((l) => (l ? `> ${l}` : '>')), '');
  return parts.join('\n');
}
