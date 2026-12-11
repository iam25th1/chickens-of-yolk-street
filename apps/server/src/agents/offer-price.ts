// What an agent's offer is worth to a farm: its unit price in milli-coins, the quantity, and the side
// that haggles (the agent buys, the agent sells, or no haggle). Cards are priced with it at the day's
// open, and the haggle-round graph is sent the same numbers when an offer is made.
import { ECONOMY, eggPrice, toMilli, traderPrice, type EggGrade, type FeedTier } from '@coys/shared';
import type { Offer } from './decision';

export type Side = 'agent_buys' | 'agent_sells' | 'none';

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));

/** Prices an offer for a farm, in milli-coins per unit, with the side that haggles. */
export function offerTerms(o: Offer, m: number): { unit: number; qty: number; side: Side; grade: EggGrade | 'any' | null; tier: FeedTier | null; days: number | null } {
  const white = eggPrice('white', m, []);
  switch (o.kind) {
    case 'bulk-order':
      return { unit: toMilli(clamp(o.priceShare, 0.4, 1) * white), qty: o.qty, side: 'agent_buys', grade: 'any', tier: null, days: null };
    case 'premium-order': {
      const live = eggPrice(o.grade, m, []);
      const cap = ECONOMY.buyers.trader.resale[o.grade] * 0.95;
      return { unit: toMilli(Math.min(cap, clamp(o.priceShare, 1, 1.6) * live)), qty: o.qty, side: 'agent_buys', grade: o.grade, tier: null, days: null };
    }
    case 'standing-contract':
      return { unit: toMilli(clamp(o.priceShare, 0.8, 1.6) * white), qty: o.qtyPerDay, side: 'agent_buys', grade: 'any', tier: null, days: o.days };
    case 'feed-deal':
      return { unit: toMilli(clamp(o.priceShare, 0.8, 1.6) * ECONOMY.feed.tiers[o.tier].bagPrice), qty: o.bags, side: 'agent_sells', grade: null, tier: o.tier, days: null };
    case 'credit-terms':
      return {
        unit: toMilli(clamp(o.priceShare, 0.85, 1.4) * ECONOMY.feed.tiers[o.tier].bagPrice),
        qty: o.bags,
        side: 'agent_sells',
        grade: null,
        tier: o.tier,
        days: ECONOMY.suppliers.loyalist.creditDays,
      };
    case 'undercut':
      return { unit: toMilli(clamp(o.priceShare, 0.7, 1) * traderPrice(o.grade === 'golden' ? 'golden' : 'brown', m)), qty: o.qty, side: 'none', grade: o.grade, tier: null, days: null };
    case 'buyout-offer':
      return { unit: toMilli(clamp(o.priceShare, 0.5, 1.2) * ECONOMY.hen.price), qty: o.hens, side: 'agent_buys', grade: null, tier: null, days: null };
    case 'glut-warning':
      return { unit: 0, qty: 0, side: 'none', grade: null, tier: null, days: null };
  }
}
