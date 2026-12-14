import { describe, expect, it } from 'vitest';
import { ECONOMY } from '@coys/shared';
import { COUNTER_ROLL_MS, markSaleOrigin, salePlan, takeSaleOrigin } from '../src/ui/sale';

describe('the sale moment', () => {
  it('lasts the same, under a second, for a small sale and a huge one', () => {
    const small = salePlan(1.2);
    const big = salePlan(ECONOMY.market.bigSaleCoins);
    const huge = salePlan(9_999.99);
    for (const p of [small, big, huge]) {
      expect(p.totalMs).toBeLessThan(1000);
      expect(p.totalMs).toBe(small.totalMs);
      expect(Math.max(...p.delays) + p.hopMs).toBeLessThanOrEqual(p.totalMs);
      expect(p.labelMs).toBeLessThanOrEqual(p.totalMs);
      expect(p.coins).toBeGreaterThanOrEqual(3);
      expect(p.coins).toBeLessThanOrEqual(5);
    }
    expect(COUNTER_ROLL_MS).toBe(600);
    expect(huge.hopMs).toBe(small.hopMs);
    expect(huge.delays.at(-1)).toBe(small.delays.at(-1));
  });

  it('plays the large cascade only from the economy threshold up', () => {
    expect(salePlan(ECONOMY.market.bigSaleCoins - 0.01).cascade).toBe('14-coins-small');
    expect(salePlan(ECONOMY.market.bigSaleCoins).cascade).toBe('14-coins-large');
    expect(salePlan(12.5).label).toBe('+12.50 COINS');
  });

  it('starts from a sell button pressed on the Market page, once, else from the crate', () => {
    const crate = { x: 200, y: 180 };
    expect(takeSaleOrigin(crate)).toEqual(crate);
    markSaleOrigin({ x: 40, y: 60 });
    expect(takeSaleOrigin(crate)).toEqual({ x: 40, y: 60 });
    expect(takeSaleOrigin(crate)).toEqual(crate);
  });
});
