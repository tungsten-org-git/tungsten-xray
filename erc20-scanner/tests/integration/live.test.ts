import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { scanToken } from '../../src/scanner.js';
import type { ScanReport } from '../../src/types.js';

function anvilAvailable(): boolean {
  return [
    process.env.ANVIL_PATH,
    path.join(homedir(), '.foundry', 'bin', 'anvil'),
    '/usr/local/bin/anvil',
    '/usr/bin/anvil',
  ].some((candidate) => Boolean(candidate) && existsSync(candidate as string));
}

/**
 * False-positive benchmarks against well-known mainnet tokens.
 *
 * These tests need network access and take a few minutes, so they are opt-in:
 *   LIVE_SCAN=1 npm run test:live
 *
 * Set ETH_RPC_URLS to a provider with archive access for the most reliable run.
 */
const LIVE = process.env.LIVE_SCAN === '1';
const ANVIL = anvilAvailable();

const BENCHMARKS = [
  {
    symbol: 'USDC',
    address: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48' as const,
    maxScore: 55,
  },
  {
    symbol: 'UNI',
    address: '0x1f9840a85d5aF5bf1D1762F925BDADdC4201F984' as const,
    maxScore: 55,
  },
  {
    symbol: 'PEPE',
    address: '0x6982508145454Ce325dDbE47a25d4ec3d2311933' as const,
    maxScore: 60,
  },
  {
    symbol: 'FLOKI',
    address: '0xcf0C122c6b73ff809C693DB761e7BaeBe62b6a2E' as const,
    maxScore: 70,
  },
] as const;

describe.skipIf(!LIVE)('mainnet false-positive benchmarks', () => {
  // The fork path used to report a false honeypot when the payout address had
  // EIP-7702 delegation code that forwarded the received ETH. Keep one live
  // fork benchmark so that regression cannot return unnoticed.
  it.skipIf(!ANVIL)(
    'pays out a real USDC sell on an Anvil fork',
    async () => {
      const report = await scanToken({
        address: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48',
        simulation: 'fork',
        deepProbes: false,
        includeHolders: false,
        includeLiquidity: true,
        logLevel: 'error',
        timeoutMs: 300_000,
      });
      expect(report.simulation.mode).toBe('FORK');
      expect(report.simulation.canBuy).toBe(true);
      expect(report.simulation.canSell).toBe(true);
      expect(report.simulation.sell.ok).toBe(true);
      expect(report.findings.some((finding) => finding.id === 'HONEYPOT_CONFIRMED')).toBe(false);
    },
    360_000,
  );

  for (const benchmark of BENCHMARKS) {
    it(
      `does not call ${benchmark.symbol} a honeypot`,
      async () => {
        const report: ScanReport = await scanToken({
          address: benchmark.address,
          simulation: 'atomic',
          deepProbes: true,
          includeHolders: true,
          includeLiquidity: true,
          logLevel: 'error',
          timeoutMs: 300_000,
        });

        expect(report.token.address.toLowerCase()).toBe(benchmark.address.toLowerCase());
        expect(report.findings.some((finding) => finding.id === 'HONEYPOT_CONFIRMED')).toBe(false);
        expect(report.simulation.honeypot).not.toBe(true);
        expect(report.verdict).not.toBe('DANGEROUS');
        expect(report.riskScore).toBeLessThanOrEqual(benchmark.maxScore);
        expect(report.contract.isContract).toBe(true);
        expect(report.liquidity.pools.length).toBeGreaterThan(0);

        // The scanner must be able to buy and sell this token in the simulation.
        expect(report.simulation.canBuy).toBe(true);
        expect(report.simulation.canSell).toBe(true);
      },
      360_000,
    );
  }
});
