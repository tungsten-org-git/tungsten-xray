import { describe, expect, it } from 'vitest';
import {
  bps,
  formatPercent,
  formatTokenAmount,
  formatUsd,
  normalizeAddress,
  percent,
  round,
  shortAddress,
  taxBps,
  uniqueBy,
} from '../../src/utils/index.js';
import {
  buildLeg,
  combineErrors,
  emptySimulationFacts,
  roundTripLossBps,
} from '../../src/simulation/common.js';

describe('holder and liquidity math', () => {
  it('returns zero percent for a zero denominator', () => {
    expect(percent(10n, 0n)).toBe(0);
    expect(bps(10n, 0n)).toBe(0);
  });

  it('handles a part larger than the whole', () => {
    expect(percent(200n, 100n)).toBe(200);
    expect(bps(200n, 100n)).toBe(20_000);
  });

  it('keeps precision with huge supplies', () => {
    const total = 10n ** 27n;
    const part = total / 3n;
    expect(percent(part, total)).toBeCloseTo(33.3333, 3);
    expect(bps(part, total)).toBeCloseTo(3333.33, 1);
  });

  it('computes a tax in basis points', () => {
    expect(taxBps(1000n, 900n)).toBe(1000);
    expect(taxBps(1000n, 1000n)).toBe(0);
    expect(taxBps(1000n, 1200n)).toBe(0);
    expect(taxBps(0n, 0n)).toBe(0);
  });

  it('computes round-trip loss and clamps a profit to zero', () => {
    expect(roundTripLossBps(1000n, 900n)).toBe(1000);
    expect(roundTripLossBps(1000n, 1200n)).toBe(0);
    expect(roundTripLossBps(0n, 100n)).toBeNull();
  });

  it('formats token amounts without floating point loss', () => {
    expect(formatTokenAmount(1_234_567_890_000_000_000n, 18, 4)).toBe('1.2345');
    expect(formatTokenAmount(1_000_000n * 10n ** 6n, 6, 2)).toBe('1,000,000');
    expect(formatTokenAmount(5n, null)).toBe('5');
  });

  it('formats USD values across magnitudes', () => {
    expect(formatUsd(null)).toBe('unknown');
    expect(formatUsd(999)).toBe('$999');
    expect(formatUsd(1_500)).toBe('$1.5K');
    expect(formatUsd(2_400_000)).toBe('$2.4M');
    expect(formatUsd(3_000_000_000)).toBe('$3B');
  });

  it('rounds and formats percentages', () => {
    expect(round(1.23456, 3)).toBe(1.235);
    expect(round(Number.NaN)).toBe(0);
    expect(formatPercent(12.3456)).toBe('12.35%');
  });

  it('shortens addresses without losing the ends', () => {
    expect(shortAddress('0x1234567890abcdef1234567890abcdef12345678')).toBe('0x1234…5678');
    expect(shortAddress('0x1234')).toBe('0x1234');
  });

  it('rejects a malformed address', () => {
    expect(() => normalizeAddress('0x1234')).toThrow(/Invalid/);
    expect(normalizeAddress('0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48')).toBe(
      '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48',
    );
  });

  it('deduplicates by key and keeps the first item', () => {
    const values = [
      { id: 'a', rank: 1 },
      { id: 'b', rank: 1 },
      { id: 'a', rank: 2 },
    ];
    expect(uniqueBy(values, (value) => value.id)).toEqual([
      { id: 'a', rank: 1 },
      { id: 'b', rank: 1 },
    ]);
  });
});

describe('trade leg helpers', () => {
  it('computes tax from expected and actual output', () => {
    const leg = buildLeg({
      attempted: true,
      ok: true,
      amountIn: 1000n,
      expectedOut: 1000n,
      actualOut: 950n,
    });
    expect(leg.taxBps).toBe(500);
    expect(leg.amountIn).toBe('1000');
    expect(leg.expectedOut).toBe('1000');
    expect(leg.actualOut).toBe('950');
    expect(leg.gasUsed).toBeNull();
  });

  it('leaves tax null when the expectation is missing', () => {
    const leg = buildLeg({ attempted: true, ok: false, amountIn: 1n, expectedOut: null, actualOut: null });
    expect(leg.taxBps).toBeNull();
    expect(leg.error).toBeNull();
  });

  it('deduplicates combined errors', () => {
    expect(combineErrors('A', 'A', null, ' ', 'B')).toBe('A; B');
    expect(combineErrors(null, undefined)).toBeNull();
  });

  it('returns a valid empty simulation shape', () => {
    const facts = emptySimulationFacts();
    expect(facts.mode).toBe('NONE');
    expect(facts.status).toBe('UNAVAILABLE');
    expect(facts.dynamicTax.changed).toBe(false);
    expect(facts.limits.probes).toEqual([]);
  });
});
