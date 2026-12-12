import { describe, expect, it } from 'vitest';
import { POST_LIMIT, TAGS, captionsFor, captionsMarkdown, fill, post, postLength, shorten, usd, type CaptionInput } from '../content/captions';

const EM = String.fromCharCode(0x2014);
const input: CaptionInput = {
  period: 'today so far',
  agentOfTheDay: { agent: 'Pinch Feed Co.', move: 'OFFER', time: '13:05', line: 'Clucky Ranch, your trough is bare. Buy ten cheap-feed bags at my price, or go hungry.', steps: 7, codeSteps: 4, usd: 0.0034 },
  flow: { days: 5216, held: 5025, graph: 160, plain: 31, rules: 0, moves: { HOLD: 120, SELL: 25, BUY_FEED: 9, OFFER: 6 }, modelStep: 40, valid: 160 },
  market: { calls: 160, counts: { GLUT: 20, BALANCED: 30, SHORTAGE: 10, CRASH: 100 }, from: 0.92, to: 0.84, low: 0.61, high: 1.31, days: 300 },
  haggle: { agent: 'The Loyalist', response: 'COUNTER', price: 81.43, ask: 76.5, line: 'Friend, I can make it 81.43 per bag and keep your farm supplied.', time: '01:59' },
  spend: { countedUsd: 0.529959, capUsd: 1.5, calls: 200, peakHour: 2, peakUsd: 0.061 },
  code: { script: 1013, decision: 334, agent: 52, codeShare: 0.72, held: 5025 },
  notes: [{ agent: 'Coopersmith and Sons', note: `A poor week: cash fell 254.17 to 145.83 ${EM} and we made no deals. ${'We shall hold eggs and preserve our cushion. '.repeat(8)}` }],
  timelapse: true,
};

describe('content captions', () => {
  it('fills every slot from the numbers, and refuses a missing one', () => {
    expect(fill('{a} of {b}', { a: 1200, b: 'x' })).toBe('1,200 of x');
    expect(() => fill('{a} {missing}', { a: 1 })).toThrow(/missing/);
    expect(() => fill('{a}', { a: Number.NaN })).toThrow();
    expect(usd(0.529959)).toBe('$0.53');
    expect(usd(0.0034)).toBe('$0.0034');
  });

  it('shortens a long quote at a word so the post fits under 280 characters', () => {
    expect(shorten('one two three four five', 14)).toBe('one two...');
    const p = post('{agent}: "{quote}" {tags}', { agent: 'A', quote: 'word '.repeat(100), tags: TAGS });
    expect(postLength(p)).toBeLessThanOrEqual(POST_LIMIT);
    expect(p.endsWith(TAGS)).toBe(true);
    expect(() => post('{x}', { x: 'y'.repeat(300) })).toThrow(/280/);
  });

  it('writes one post per visual with the pack numbers, the tags and no em dash', () => {
    const { captions, long } = captionsFor(input);
    expect(captions.map((c) => c.file)).toEqual(['agent-of-the-day.png', 'decision-flow.png', 'jev-vs-market.png', 'haggle-of-the-day.mp4', 'spend-vs-cap.png', 'code-vs-model.png', 'strategy-notes.png', 'brain-timelapse.mp4']);
    for (const c of captions) {
      expect(postLength(c.post)).toBeLessThan(POST_LIMIT + 1);
      expect(c.post).toContain('@openservai');
      expect(c.post).toContain('#SERVHackathon');
      expect(c.post + c.alt).not.toContain(EM);
      expect(c.alt.length).toBeGreaterThan(40);
    }
    const by = (f: string) => captions.find((c) => c.file === f)?.post ?? '';
    expect(by('decision-flow.png')).toContain('5,216 agent days');
    expect(by('decision-flow.png')).toContain('5,025 stopped at the skip check');
    expect(by('decision-flow.png')).toContain('OFFER 6');
    expect(by('jev-vs-market.png')).toContain('CRASH 100');
    expect(by('jev-vs-market.png')).toContain('0.92 to 0.84');
    expect(by('haggle-of-the-day.mp4')).toContain('came back with 81.43');
    expect(by('spend-vs-cap.png')).toContain('$0.53 of the $1.50 daily cap');
    expect(by('spend-vs-cap.png')).toContain('02:00 UTC');
    expect(by('code-vs-model.png')).toContain('1,013 graph steps ran as plain code (72%');
    expect(by('strategy-notes.png')).toContain('...');
    expect(long).toContain('Pinch Feed Co.');
    expect(long).not.toContain(EM);
    const md = captionsMarkdown('2026-12-12-1540-UTC', { captions, long }, ['strategy-notes: none']);
    expect(md).toContain('agent-of-the-day-1920x1080.png, agent-of-the-day-1080x1350.png');
    expect(md).toContain('Not in this pack: strategy-notes: none');
    expect(md).not.toContain(EM);
  });

  it('leaves out what a pack does not have', () => {
    const { captions } = captionsFor({ ...input, agentOfTheDay: null, haggle: null, notes: [], market: null, timelapse: false });
    expect(captions.map((c) => c.file)).toEqual(['decision-flow.png', 'spend-vs-cap.png', 'code-vs-model.png']);
  });
});
