import { describe, expect, it } from 'vitest';
import { buildFindings, sortFindings } from '../../src/scoring/rules.js';
import { scoreFindings } from '../../src/scoring/score.js';
import { buildReport } from '../../src/report/builder.js';
import { capabilities, cleanContract, cleanHolders, makeFacts } from './fixtures.js';
import type { SourceFacts } from '../../src/types.js';

function findingsFor(facts: ReturnType<typeof makeFacts>, id: string) {
  return buildFindings(facts).find((finding) => finding.id === id);
}

function sourceFacts(overrides: Partial<SourceFacts>): SourceFacts {
  return {
    parsed: true,
    contractNames: ['MockToken'],
    inheritedContracts: ['ERC20'],
    fileCount: 1,
    compilerVersion: '0.8.26',
    stateVariables: ['owner'],
    sensitiveVariables: ['owner'],
    writes: [],
    unguardedPrivilegedFunctions: [],
    ownerWriteFunctions: [],
    ownerRestoreFunctions: [],
    mintFunctions: [],
    dangerousCalls: [],
    transferGuards: [],
    taxMutations: [],
    maxFeeLiteralBps: null,
    hasBlacklistLogic: false,
    hasCooldownLogic: false,
    hasTradingGate: false,
    notes: [],
    ...overrides,
  };
}

describe('finding rules', () => {
  it('rates a clean token as low risk with no critical findings', () => {
    const facts = makeFacts();
    const findings = buildFindings(facts);
    const score = scoreFindings(findings, facts);

    expect(findings.some((finding) => finding.severity === 'CRITICAL')).toBe(false);
    expect(score.verdict).toBe('LOW_RISK');
    expect(score.grade).toBe('A');
    expect(score.summary.length).toBeGreaterThan(2);
  });

  it('reports a concentration percentage that excludes pools, lockers and burns', () => {
    const base = cleanHolders();
    const facts = makeFacts({
      holders: {
        concentration: {
          ...base.concentration,
          top10PercentOfCirculating: 124.78,
          top10ExcludingPoolsAndBurnsPercent: 41.5,
        },
      },
    });
    const summary = scoreFindings(buildFindings(facts), facts).summary.join(' ');
    expect(summary).toContain('41.50%');
    expect(summary).not.toContain('124.78%');
  });

  it('caps a confirmed honeypot at the maximum score', () => {
    const facts = makeFacts({
      simulation: {
        honeypot: true,
        canSell: false,
        sell: {
          attempted: true,
          ok: false,
          amountIn: '990000000000000000000',
          expectedOut: null,
          actualOut: null,
          taxBps: null,
          gasUsed: null,
          error: 'HONEYPOT_SELL_BLOCKED',
        },
      },
    });
    const findings = buildFindings(facts);
    const score = scoreFindings(findings, facts);

    const honeypot = findings.find((finding) => finding.id === 'HONEYPOT_CONFIRMED');
    expect(honeypot).toBeDefined();
    expect(honeypot?.severity).toBe('CRITICAL');
    expect(honeypot?.confidence).toBe('HIGH');
    expect(score.riskScore).toBeGreaterThanOrEqual(98);
    expect(score.verdict).toBe('DANGEROUS');
    expect(score.grade).toBe('F');
  });

  it('flags a fake renouncement when ownership can be restored', () => {
    const facts = makeFacts({
      privileges: {
        owner: '0x0000000000000000000000000000000000000000',
        ownerKind: 'ZERO',
        ownerIsDeployer: false,
        capabilities: capabilities(['RESTORE_OWNER']),
      },
    });
    const findings = buildFindings(facts);

    const restore = findings.find((finding) => finding.id === 'CAPABILITY_RESTORE_OWNER');
    expect(restore).toBeDefined();
    expect(restore?.severity).toBe('HIGH');
    expect(findings.some((finding) => finding.id === 'OWNER_RENOUNCED')).toBe(false);
  });

  it('treats an unguarded privileged function as critical', () => {
    const facts = makeFacts({
      contract: {
        source: sourceFacts({ unguardedPrivilegedFunctions: ['setTaxes', 'setMaxTxAmount'] }),
      },
    });
    const findings = buildFindings(facts);
    const score = scoreFindings(findings, facts);

    const unguarded = findings.find((finding) => finding.id === 'UNGUARDED_PRIVILEGED_FUNCTION');
    expect(unguarded?.severity).toBe('CRITICAL');
    expect(unguarded?.evidence).toContain('setTaxes');
    expect(score.riskScore).toBeGreaterThanOrEqual(88);
  });

  it('does not call a taxed but sellable token a honeypot', () => {
    const facts = makeFacts({
      simulation: {
        honeypot: false,
        canSell: true,
        sell: {
          attempted: true,
          ok: true,
          amountIn: '990000000000000000000',
          expectedOut: '49000000000000000',
          actualOut: '48650000000000000',
          taxBps: 700,
          gasUsed: null,
          error: null,
        },
      },
    });
    const findings = buildFindings(facts);
    expect(findings.some((finding) => finding.id === 'HONEYPOT_CONFIRMED')).toBe(false);
    expect(findings.find((finding) => finding.id === 'SELL_TAX')?.severity).toBe('INFO');
  });

  it('raises a critical finding for a very high sell tax', () => {
    const facts = makeFacts({
      simulation: {
        sell: {
          attempted: true,
          ok: true,
          amountIn: '1000000000000000000000',
          expectedOut: '100000000000000000',
          actualOut: '1000000000000000',
          taxBps: 9_900,
          gasUsed: '90000',
          error: null,
        },
      },
    });
    const findings = buildFindings(facts);
    const tax = findings.find((finding) => finding.id === 'SELL_TAX');
    expect(tax).toBeDefined();
    expect(tax?.severity).toBe('CRITICAL');
    expect(tax?.title).toContain('99.00%');
  });

  it('flags a tax time-bomb when a later probe blocks the sell', () => {
    const facts = makeFacts({
      simulation: {
        dynamicTax: {
          probed: true,
          changed: true,
          detonated: true,
          baselineSellTaxBps: 0,
          maxBuyTaxBps: 0,
          maxSellTaxBps: 9_900,
          probes: [
            {
              offsetBlocks: 5,
              offsetSeconds: 0,
              blockNumber: 19_000_005,
              timestamp: 1_800_000_000,
              buyTaxBps: 0,
              sellTaxBps: null,
              canSell: false,
              error: 'PRICE_SLIPPAGE',
            },
          ],
        },
      },
    });
    const findings = buildFindings(facts);
    const bomb = findings.find((finding) => finding.id === 'TAX_TIME_BOMB');
    expect(bomb).toBeDefined();
    expect(bomb?.severity).toBe('CRITICAL');
  });

  it('does not report missing liquidity when the stage was disabled', () => {
    const facts = makeFacts({
      liquidity: {
        pools: [],
        primary: null,
        totalLiquidityUsd: null,
        limitations: ['Liquidity analysis was disabled by the caller.'],
      },
    });
    const findings = buildFindings(facts);
    expect(findings.some((finding) => finding.id === 'NO_LIQUIDITY')).toBe(false);
  });

  it('treats LP held by the token contract as escrow, not as an unlocked wallet', () => {
    const base = cleanContract();
    const pool = {
      dex: 'Uniswap V2',
      version: 'v2' as const,
      address: '0x00000000000000000000000000000000000000c1' as const,
      quoteToken: '0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2' as const,
      quoteSymbol: 'WETH',
      feeTier: null,
      reserveToken: '1000',
      reserveQuote: '10',
      priceQuotePerToken: 0.01,
      liquidityUsd: 1_000_000,
      lpTotalSupply: '1000',
      lpBurnedPercent: 0,
      lpLockedPercent: 0,
      lpHolders: [
        { address: base.address, balance: '994', percent: 99.4, label: 'Token contract', kind: 'CONTRACT' as const },
      ],
      tokenPercentOfSupply: 50,
      notes: [],
    };
    const facts = makeFacts({
      contract: { address: base.address },
      liquidity: { pools: [pool], primary: pool, totalLiquidityUsd: 1_000_000 },
    });
    const findings = buildFindings(facts);
    const escrow = findings.find((finding) => finding.id === 'LP_HELD_BY_TOKEN_CONTRACT');
    expect(escrow?.severity).toBe('INFO');
    expect(findings.some((finding) => finding.id === 'LP_NOT_LOCKED')).toBe(false);
  });

  it('raises the escrow finding when the token also exposes a sweep function', () => {
    const base = cleanContract();
    const pool = {
      dex: 'Uniswap V2',
      version: 'v2' as const,
      address: '0x00000000000000000000000000000000000000c1' as const,
      quoteToken: '0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2' as const,
      quoteSymbol: 'WETH',
      feeTier: null,
      reserveToken: '1000',
      reserveQuote: '10',
      priceQuotePerToken: 0.01,
      liquidityUsd: 1_000_000,
      lpTotalSupply: '1000',
      lpBurnedPercent: 0,
      lpLockedPercent: 0,
      lpHolders: [{ address: base.address, balance: '994', percent: 99.4, label: null, kind: 'CONTRACT' as const }],
      tokenPercentOfSupply: 50,
      notes: [],
    };
    const facts = makeFacts({
      contract: {
        address: base.address,
        functions: [
          {
            selector: '0x12345678',
            signature: 'rescueTokens(address,uint256)',
            name: 'rescueTokens',
            category: 'BALANCE',
            source: 'abi',
            stateMutability: 'nonpayable',
            documentedInAbi: true,
            discoveredInBytecode: true,
          },
        ],
      },
      liquidity: { pools: [pool], primary: pool, totalLiquidityUsd: 1_000_000 },
    });
    const findings = buildFindings(facts);
    expect(findings.find((finding) => finding.id === 'LP_HELD_BY_TOKEN_CONTRACT')?.severity).toBe('HIGH');
  });

  it('reports missing liquidity when the stage ran and found nothing', () => {
    const facts = makeFacts({
      liquidity: {
        pools: [],
        primary: null,
        totalLiquidityUsd: null,
        limitations: ['No pool was found.'],
      },
    });
    const findings = buildFindings(facts);
    const missing = findings.find((finding) => finding.id === 'NO_LIQUIDITY');
    expect(missing?.severity).toBe('CRITICAL');
  });

  it('flags a blacklist capability and a paused token', () => {
    const facts = makeFacts({
      privileges: {
        paused: true,
        capabilities: capabilities(['BLACKLIST', 'CHANGE_TAXES']),
      },
    });
    const findings = buildFindings(facts);
    expect(findings.find((finding) => finding.id === 'CAPABILITY_BLACKLIST')?.severity).toBe('HIGH');
    expect(findings.find((finding) => finding.id === 'CAPABILITY_CHANGE_TAXES')?.severity).toBe('MEDIUM');
    expect(findings.find((finding) => finding.id === 'TOKEN_PAUSED')?.severity).toBe('HIGH');
  });

  it('flags hidden privileged selectors and an unverified contract', () => {
    const facts = makeFacts({
      contract: cleanContract({
        verification: {
          status: 'UNVERIFIED',
          provider: 'none',
          contractName: null,
          compilerVersion: null,
          sourceAvailable: false,
          abiAvailable: false,
          match: null,
          sourceFileCount: 0,
          notes: [],
        },
        hiddenPrivilegedSelectors: [
          {
            selector: '0x40c10f19',
            signature: 'mint(address,uint256)',
            name: 'mint',
            category: 'MINT',
            source: 'bytecode',
            stateMutability: null,
            documentedInAbi: false,
            discoveredInBytecode: true,
          },
        ],
      }),
    });
    const findings = buildFindings(facts);
    expect(findings.find((finding) => finding.id === 'CONTRACT_UNVERIFIED')?.severity).toBe('MEDIUM');
    expect(findings.find((finding) => finding.id === 'HIDDEN_PRIVILEGED_SELECTORS')?.severity).toBe('HIGH');
  });

  it('sorts findings by severity and id deterministically', () => {
    const facts = makeFacts({
      privileges: { capabilities: capabilities(['MINT', 'BLACKLIST']) },
      simulation: { honeypot: true, canSell: false },
    });
    const first = buildFindings(facts);
    const second = buildFindings(facts);
    expect(first.map((finding) => finding.id)).toEqual(second.map((finding) => finding.id));
    expect(sortFindings(first).map((finding) => finding.id)).toEqual(first.map((finding) => finding.id));
    expect(first[0]?.severity).toBe('CRITICAL');
  });

  it('does not rate a contract-governed token as dangerous on capabilities alone', () => {
    const base = cleanContract();
    const facts = makeFacts({
      privileges: {
        owner: '0x00000000000000000000000000000000000000e1',
        ownerKind: 'CONTRACT',
        ownerIsDeployer: false,
        capabilities: capabilities(['MINT', 'BLACKLIST', 'PAUSE_TRADING', 'UPGRADE']),
      },
      contract: cleanContract({
        proxy: {
          ...base.proxy,
          isProxy: true,
          pattern: 'EIP-1967_TRANSPARENT',
          implementation: '0x00000000000000000000000000000000000000e2',
          implementationChain: ['0x00000000000000000000000000000000000000e2'],
          admin: '0x00000000000000000000000000000000000000e3',
          adminKind: 'CONTRACT',
          upgradeFunctions: ['upgradeTo(address)'],
        },
      }),
    });
    const findings = buildFindings(facts);
    const score = scoreFindings(findings, facts);

    expect(score.verdict).not.toBe('DANGEROUS');
    expect(score.riskScore).toBeLessThanOrEqual(55);
    expect(findings.find((finding) => finding.id === 'CAPABILITY_MINT')?.severity).toBe('MEDIUM');
    expect(findings.find((finding) => finding.id === 'PROXY_UPGRADEABLE')?.severity).toBe('MEDIUM');
  });

  it('keeps capabilities at full severity for a single-wallet owner', () => {
    const facts = makeFacts({
      privileges: {
        ownerKind: 'EOA',
        capabilities: capabilities(['MINT', 'BLACKLIST']),
      },
    });
    const findings = buildFindings(facts);
    expect(findings.find((finding) => finding.id === 'CAPABILITY_MINT')?.severity).toBe('HIGH');
    expect(findings.find((finding) => finding.id === 'CAPABILITY_BLACKLIST')?.severity).toBe('HIGH');
  });

  it('reports a failed approval as its own finding, not a honeypot', () => {
    const facts = makeFacts({
      simulation: { errors: ['Approval failed on the fork: silent approve'] },
    });
    const findings = buildFindings(facts);
    expect(findings.some((finding) => finding.id === 'APPROVE_BLOCKED')).toBe(true);
    expect(findings.some((finding) => finding.id === 'HONEYPOT_CONFIRMED')).toBe(false);
  });

  it('cites the deep probe that produced the highest tax', () => {
    const facts = makeFacts({
      simulation: {
        sell: {
          attempted: true,
          ok: true,
          amountIn: '1000',
          expectedOut: '1000',
          actualOut: '1000',
          taxBps: 0,
          gasUsed: '1',
          error: null,
        },
        dynamicTax: {
          probed: true,
          changed: true,
          detonated: false,
          baselineSellTaxBps: 0,
          maxBuyTaxBps: 0,
          maxSellTaxBps: 5000,
          probes: [
            {
              offsetBlocks: 2,
              offsetSeconds: 0,
              blockNumber: 19_000_002,
              timestamp: 1_800_000_000,
              buyTaxBps: 0,
              sellTaxBps: 5000,
              canSell: true,
              error: null,
            },
          ],
        },
      },
    });
    const finding = buildFindings(facts).find((entry) => entry.id === 'SELL_TAX');
    const evidence = finding?.evidence.join(' ') ?? '';
    expect(finding?.title).toContain('50.00%');
    expect(evidence).toContain('+2 blocks');
    expect(evidence).toContain('Highest measured sell tax');
    expect(evidence).not.toContain('Actual sell output: 1000');
  });

  it('uses the hard tax bound to grade a changeable tax', () => {
    const high = makeFacts({
      privileges: { capabilities: capabilities(['CHANGE_TAXES']) },
      contract: { source: sourceFacts({ maxFeeLiteralBps: 9900 }) },
    });
    const low = makeFacts({
      privileges: { capabilities: capabilities(['CHANGE_TAXES']) },
      contract: { source: sourceFacts({ maxFeeLiteralBps: 500 }) },
    });
    expect(buildFindings(high).find((entry) => entry.id === 'CAPABILITY_CHANGE_TAXES')?.severity).toBe('HIGH');
    expect(buildFindings(low).find((entry) => entry.id === 'CAPABILITY_CHANGE_TAXES')?.severity).toBe('INFO');
  });

  it('does not escalate LP escrow for an unrelated user withdraw()', () => {
    const base = cleanContract();
    const pool = {
      dex: 'Uniswap V2',
      version: 'v2' as const,
      address: '0x00000000000000000000000000000000000000c1' as const,
      quoteToken: '0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2' as const,
      quoteSymbol: 'WETH',
      feeTier: null,
      reserveToken: '1000',
      reserveQuote: '10',
      priceQuotePerToken: 0.01,
      liquidityUsd: 1_000_000,
      lpTotalSupply: '1000',
      lpBurnedPercent: 0,
      lpLockedPercent: 0,
      lpHolders: [{ address: base.address, balance: '994', percent: 99.4, label: null, kind: 'CONTRACT' as const }],
      tokenPercentOfSupply: 50,
      notes: [],
    };
    const facts = makeFacts({
      contract: {
        address: base.address,
        functions: [
          {
            selector: '0x3ccfd60b',
            signature: 'withdraw()',
            name: 'withdraw',
            category: 'BALANCE',
            source: 'abi',
            stateMutability: 'nonpayable',
            documentedInAbi: true,
            discoveredInBytecode: true,
          },
        ],
      },
      liquidity: { pools: [pool], primary: pool, totalLiquidityUsd: 1_000_000 },
    });
    expect(findingsFor(facts, 'LP_HELD_BY_TOKEN_CONTRACT')?.severity).toBe('INFO');
  });

  it('reduces confidence when no fork simulation ran', () => {
    const facts = makeFacts({
      simulation: {
        mode: 'STATE_OVERRIDE',
        honeypot: true,
        canSell: false,
      },
      holders: { coverage: 'partial' },
      contract: cleanContract({ verification: { ...cleanContract().verification, status: 'PARTIAL' } }),
    });
    const findings = buildFindings(facts);
    const honeypot = findings.find((finding) => finding.id === 'HONEYPOT_CONFIRMED');
    expect(honeypot?.confidence).toBe('MEDIUM');
    const score = scoreFindings(findings, facts);
    expect(score.confidence).toBe('MEDIUM');
  });
});

describe('report builder', () => {
  it('builds a schema-valid report and carries data sources', () => {
    const facts = makeFacts();
    const findings = buildFindings(facts);
    const score = scoreFindings(findings, facts);
    const report = buildReport({
      facts,
      findings,
      score,
      context: {
        chainId: 1,
        chainName: 'Ethereum',
        blockNumber: 19_000_000,
        blockHash: '0xcccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc',
        durationMs: 1234,
        dataSources: {
          rpc: ['https://ethereum-rpc.publicnode.com'],
          blockscout: 'https://eth.blockscout.com',
          sourcify: 'https://sourcify.dev/server',
          etherscan: false,
        },
        limitations: [],
      },
    });

    expect(report.schemaVersion).toBe('1.0');
    expect(report.token.symbol).toBe('MOCK');
    expect(report.findings.length).toBe(findings.length);
    expect(report.summary.length).toBeGreaterThan(0);
    expect(report.dataSources.rpc).toHaveLength(1);
    expect(report.durationMs).toBe(1234);
  });

  it('rejects a tampered report', () => {
    const facts = makeFacts();
    const findings = buildFindings(facts);
    const score = scoreFindings(findings, facts);
    const report = buildReport({
      facts,
      findings,
      score,
      context: {
        chainId: 1,
        chainName: 'Ethereum',
        blockNumber: 19_000_000,
        blockHash: null,
        durationMs: 1,
        dataSources: { rpc: ['x'], blockscout: null, sourcify: 'y', etherscan: false },
        limitations: [],
      },
    });

    expect(() => buildReport({ facts, findings, score: { ...score, riskScore: 140 }, context: {
      chainId: 1,
      chainName: 'Ethereum',
      blockNumber: 19_000_000,
      blockHash: null,
      durationMs: 1,
      dataSources: { rpc: ['x'], blockscout: null, sourcify: 'y', etherscan: false },
      limitations: [],
    } })).toThrow(/schema validation/);
    expect(report.riskScore).toBe(score.riskScore);
  });
});
