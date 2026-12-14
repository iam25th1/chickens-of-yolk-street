// The sale moment's plan: the same length for every sale, whatever it pays. The crate settles (on
// the farm), a few coins hop from where the sale was made to the coin counter, the counter rolls up
// to the new total, a "+N COINS" label floats up a little and fades, and the cash register rings once
// with a small coin cascade (a large one at ECONOMY.market.bigSaleCoins and over). Nothing moves the
// screen, and nothing waits for it: the player can act again at once.
import { ECONOMY } from '@coys/shared';

/** How long the coin counter rolls to its new total, for every change. */
export const COUNTER_ROLL_MS = 600;
/** One coin's hop from the sale to the counter. */
const HOP_MS = 420;
/** The coins leave this long apart in all, however many there are. */
const SPREAD_MS = 160;
/** The label's float and fade. */
const LABEL_MS = 800;

export interface SalePlan {
  /** Coins that hop (3 for a normal sale, 5 for a big one). */
  coins: number;
  /** Each coin's start (ms from the sale). */
  delays: number[];
  hopMs: number;
  labelMs: number;
  /** The label's text. */
  label: string;
  /** When the cascade plays: as the first coin lands. */
  cascadeAt: number;
  cascade: '14-coins-small' | '14-coins-large';
  /** When the last of it is gone (ms from the sale): the same for every sale. */
  totalMs: number;
}

export function salePlan(coins: number): SalePlan {
  const big = coins >= ECONOMY.market.bigSaleCoins;
  const n = big ? 5 : 3;
  const delays = Array.from({ length: n }, (_, i) => Math.round((SPREAD_MS * i) / (n - 1)));
  return {
    coins: n,
    delays,
    hopMs: HOP_MS,
    labelMs: LABEL_MS,
    label: `+${coins.toFixed(2)} COINS`,
    cascadeAt: HOP_MS,
    cascade: big ? '14-coins-large' : '14-coins-small',
    totalMs: Math.max(SPREAD_MS + HOP_MS, LABEL_MS, COUNTER_ROLL_MS),
  };
}

/** Where the player last pressed a sell button on a page that covers the farm (the Market), in UI pixels. */
let origin: { x: number; y: number; at: number } | null = null;

/** A sell button on the Market page: the coins start from it, not from the crate under the page. */
export function markSaleOrigin(at: { x: number; y: number }): void {
  origin = { ...at, at: Date.now() };
}

/** The sale's start: a sell button pressed in the last few seconds, else where the caller says (the crate). */
export function takeSaleOrigin(fallback: { x: number; y: number }): { x: number; y: number } {
  const o = origin;
  origin = null;
  return o && Date.now() - o.at < 5000 ? { x: o.x, y: o.y } : fallback;
}
