import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { scanToken } from '../../src/scanner.js';
import type { ScanReport } from '../../src/types.js';
import { DEFAULT_SUPPLY, buildMarket, startTestChain, type TestMarket } from './market.js';
import type { ForkSession } from '../../src/simulation/fork.js';

let session: ForkSession;
let market: TestMarket;
let report: ScanReport;

beforeAll(async () => {
  session = await startTestChain();
  market = await buildMarket(session, {
    token: 'SafeToken',
    args: ['Local Token', 'LOCAL', 18, DEFAULT_SUPPLY],
  });
  report = await scanToken({
    address: market.token,
    rpcUrls: [session.url],
    blockNumber: market.blockNumber,
    simulation: 'none',
    includeLiquidity: false,
    includeHolders: true,
    blockscoutUrl: '',
    sourcifyUrl: 'http://127.0.0.1:1',
    fourbyteUrl: 'http://127.0.0.1:1',
    logLevel: 'silent',
    timeoutMs: 150_000,
  });
}, 180_000);

afterAll(async () => {
  await session.close();
});

describe('end-to-end scan on a local chain', () => {
  it('reads metadata from the contract', () => {
    expect(report.schemaVersion).toBe('1.0');
    expect(report.token.address.toLowerCase()).toBe(market.token.toLowerCase());
    expect(report.token.name).toBe('Local Token');
    expect(report.token.symbol).toBe('LOCAL');
    expect(report.token.decimals).toBe(18);
    expect(report.token.totalSupply).toBe(DEFAULT_SUPPLY.toString());
  });

  it('produces a validated report with deterministic sections', () => {
    expect(report.blockNumber).toBe(market.blockNumber);
    expect(report.chainId).toBe(1);
    expect(report.contract.isContract).toBe(true);
    expect(report.contract.bytecode.codeSize).toBeGreaterThan(0);
    expect(report.findings.length).toBeGreaterThan(0);
    expect(report.summary.length).toBeGreaterThan(0);
    expect(report.riskScore).toBeGreaterThanOrEqual(0);
    expect(report.riskScore).toBeLessThanOrEqual(100);
    expect(report.generatedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(report.tool.name).toBe('erc20-token-scanner');
  });

  it('finds the deployer and the creation block', () => {
    expect(report.contract.creation.blockNumber).not.toBeNull();
    expect(report.contract.creation.deployer).not.toBeNull();
    expect(report.contract.creation.deployer?.toLowerCase()).toBe(session.account(0).address.toLowerCase());
  });

  it('detects holders from transfer logs without an indexer', () => {
    expect(report.holders.coverage).not.toBe('unavailable');
    expect(report.holders.holders.length).toBeGreaterThan(0);
    const pool = report.holders.holders.find(
      (holder) => holder.address.toLowerCase() === market.pair.toLowerCase(),
    );
    expect(pool?.kind).toBe('AMM_POOL');
    const deployer = report.holders.holders.find(
      (holder) => holder.address.toLowerCase() === session.account(0).address.toLowerCase(),
    );
    expect(deployer?.kind).toBe('EOA');
    expect(Number(report.holders.circulatingSupply)).toBeGreaterThan(0);
  });

  it('reports that liquidity analysis was disabled instead of inventing a pool', () => {
    expect(report.liquidity.pools).toEqual([]);
    expect(report.findings.some((finding) => finding.id === 'NO_LIQUIDITY')).toBe(false);
    expect(report.limitations.some((value) => /disabled by the caller/i.test(value))).toBe(true);
  });

  it('marks the simulation as intentionally skipped', () => {
    expect(report.simulation.mode).toBe('NONE');
    expect(report.simulation.status).toBe('UNAVAILABLE');
    expect(report.simulation.honeypot).toBeNull();
    expect(report.findings.some((finding) => finding.id === 'SIMULATION_UNAVAILABLE')).toBe(true);
  });

  it('does not report a honeypot for a plain ERC-20', () => {
    expect(report.findings.some((finding) => finding.id === 'HONEYPOT_CONFIRMED')).toBe(false);
    expect(report.verdict).not.toBe('DANGEROUS');
  });

  it('keeps every finding well structured', () => {
    for (const finding of report.findings) {
      expect(finding.id.length).toBeGreaterThan(0);
      expect(finding.title.length).toBeGreaterThan(0);
      expect(finding.description.length).toBeGreaterThan(0);
      expect(finding.recommendation.length).toBeGreaterThan(0);
      expect(Array.isArray(finding.evidence)).toBe(true);
    }
  });
});
