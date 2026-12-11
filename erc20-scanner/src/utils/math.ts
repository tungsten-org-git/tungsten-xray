import { formatUnits } from 'viem';

export function sum(values: Iterable<bigint>): bigint {
  let total = 0n;
  for (const value of values) total += value;
  return total;
}

export function percent(part: bigint, whole: bigint): number {
  if (whole <= 0n) return 0;
  const scaled = (part * 1_000_000n) / whole;
  return Number(scaled) / 10_000;
}

export function bps(part: bigint, whole: bigint): number {
  if (whole <= 0n) return 0;
  const scaled = (part * 1_000_000n) / whole;
  return Number(scaled) / 100;
}

export function taxBps(expected: bigint, actual: bigint): number {
  if (expected <= 0n) return 0;
  if (actual >= expected) return 0;
  return bps(expected - actual, expected);
}

export function round(value: number, decimals = 2): number {
  if (!Number.isFinite(value)) return 0;
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

export function formatTokenAmount(value: bigint, decimals: number | null, maxFraction = 4): string {
  if (decimals === null) return value.toString();
  const raw = formatUnits(value, decimals);
  const [whole, fraction = ''] = raw.split('.');
  const trimmed = fraction.slice(0, maxFraction).replace(/0+$/, '');
  const withThousands = (whole ?? '0').replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return trimmed.length > 0 ? `${withThousands}.${trimmed}` : withThousands;
}

export function formatPercent(value: number, decimals = 2): string {
  return `${round(value, decimals).toFixed(decimals)}%`;
}

export function formatUsd(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return 'unknown';
  if (value >= 1_000_000_000) return `$${round(value / 1_000_000_000, 2)}B`;
  if (value >= 1_000_000) return `$${round(value / 1_000_000, 2)}M`;
  if (value >= 1_000) return `$${round(value / 1_000, 2)}K`;
  return `$${round(value, 2)}`;
}

export function maxOf(values: Array<number | null>): number | null {
  const usable = values.filter((value): value is number => value !== null && Number.isFinite(value));
  return usable.length > 0 ? Math.max(...usable) : null;
}
