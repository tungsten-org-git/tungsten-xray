import { describe, expect, it } from 'vitest';
import { BASE, ETHEREUM } from '../../src/config.js';
import {
  encodeAerodromeCall,
  encodeSlipstreamQuote,
  encodeSlipstreamSwap,
  encodeV2Call,
  encodeV3Swap,
  chooseSimulationRoute,
} from '../../src/simulation/route.js';
import {
  detectLimitReason,
  setBaselineDynamicTax,
  summarizeLimits,
} from '../../src/simulation/common.js';
import { emptySimulationFacts } from '../../src/simulation/common.js';
import type { LimitProbe, LiquidityFacts, LiquidityPool } from '../../src/types.js';
import { resolveMode } from '../../src/simulation/simulate.js';
import { atomicStatus } from '../../src/simulation/atomic.js';
import { classifyHoneypot } from '../../src/simulation/honeypot.js';
import { tokenScannerSimulator } from '../../src/simulation/helper-artifact.generated.js';

const TOKEN = '0x6982508145454Ce325dDbE47a25d4ec3d2311933' as const;
const WETH = ETHEREUM.wrappedNative;
const USDC = '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48' as const;
const BASE_TOKEN = '0x940181a94A35A4569E4529A3CDfB74e38FD98631' as const;
const BASE_WETH = BASE.wrappedNative;

function pool(overrides: Partial<LiquidityPool>): LiquidityPool {
  return {
    dex: 'Uniswap V2',
    version: 'v2',
    address: '0x00000000000000000000000000000000000000f1',
    quoteToken: WETH,
    quoteSymbol: 'WETH',
    feeTier: null,
    reserveToken: '1000',
    reserveQuote: '10',
    priceQuotePerToken: 0.01,
    liquidityUsd: 10_000,
    lpTotalSupply: '1',
    lpBurnedPercent: 100,
    lpLockedPercent: 0,
    lpHolders: [],
    tokenPercentOfSupply: 50,
    notes: [],
    ...overrides,
  };
}

function liquidity(pools: LiquidityPool[]): LiquidityFacts {
  return { pools, primary: pools[0] ?? null, totalLiquidityUsd: 10_000, quoteUsd: { ETH: 3000 }, limitations: [] };
}

describe('route selection', () => {
  it('prefers a WETH V2 pool over a stablecoin pool', () => {
    const route = chooseSimulationRoute(
      liquidity([
        pool({ address: '0x00000000000000000000000000000000000000a1', quoteToken: USDC, quoteSymbol: 'USDC' }),
        pool({ address: '0x00000000000000000000000000000000000000b1' }),
      ]),
      ETHEREUM,
      TOKEN,
    );
    expect(route?.version).toBe('v2');
    expect(route?.quoteSymbol).toBe('WETH');
    expect(route?.buyPath).toEqual([WETH, TOKEN]);
    expect(route?.sellPath).toEqual([TOKEN, WETH]);
    expect(route?.router).toBe(ETHEREUM.v2[0]?.router);
  });

  it('builds a two-hop path for a stablecoin V2 pool', () => {
    const route = chooseSimulationRoute(
      liquidity([pool({ quoteToken: USDC, quoteSymbol: 'USDC', liquidityUsd: 5_000 })]),
      ETHEREUM,
      TOKEN,
    );
    expect(route?.buyPath).toEqual([WETH, USDC, TOKEN]);
    expect(route?.sellPath).toEqual([TOKEN, USDC, WETH]);
  });

  it('returns null when only a stablecoin V3 pool exists', () => {
    const route = chooseSimulationRoute(
      liquidity([
        pool({
          version: 'v3',
          dex: 'Uniswap V3',
          feeTier: 500,
          quoteToken: USDC,
          quoteSymbol: 'USDC',
        }),
      ]),
      ETHEREUM,
      TOKEN,
    );
    expect(route).toBeNull();
  });

  it('selects a WETH V3 pool and carries the fee tier', () => {
    const route = chooseSimulationRoute(
      liquidity([
        pool({
          version: 'v3',
          dex: 'Uniswap V3',
          feeTier: 3000,
          address: '0x00000000000000000000000000000000000000c1',
        }),
      ]),
      ETHEREUM,
      TOKEN,
    );
    expect(route?.version).toBe('v3');
    expect(route?.feeTier).toBe(3000);
    expect(route?.quoter).toBe(ETHEREUM.v3[0]?.quoterV2);
  });

  it('scales the trade size to pool liquidity', () => {
    const amounts = [500, 5_000, 20_000, 200_000].map((usd) => {
      const route = chooseSimulationRoute(liquidity([pool({ liquidityUsd: usd })]), ETHEREUM, TOKEN);
      return route?.amountInEth;
    });
    expect(amounts).toEqual(['0.0005', '0.002', '0.01', '0.05']);
  });

  it('encodes router selectors that match the canonical ABI', () => {
    expect(encodeV2Call('getAmountsOut', [1n, [WETH, TOKEN]]).slice(0, 10)).toBe('0xd06ca61f');
    expect(
      encodeV2Call('swapExactETHForTokens', [0n, [WETH, TOKEN], TOKEN, 1n]).slice(0, 10),
    ).toBe('0x7ff36ab5');
    expect(encodeV2Call('swapExactTokensForETHSupportingFeeOnTransferTokens', [1n, 0n, [TOKEN, WETH], TOKEN, 1n]).slice(0, 10)).toBe('0x791ac947');
    expect(encodeV3Swap(WETH, TOKEN, 3000, TOKEN, 1n).slice(0, 10)).toBe('0x04e45aaf');
  });

  it('selects an Aerodrome volatile WETH route with the Aerodrome router', () => {
    const route = chooseSimulationRoute(
      liquidity([
        pool({
          dex: 'Aerodrome V2 (volatile)',
          poolKind: 'aerodrome-v2',
          stable: false,
          quoteToken: BASE_WETH,
          liquidityUsd: 100_000,
        }),
      ]),
      BASE,
      BASE_TOKEN,
    );
    expect(route?.kind).toBe('aerodrome-v2');
    expect(route?.router).toBe(BASE.v2[1]?.router);
    expect(route?.stable).toBe(false);
    expect(route?.buyRoutes).toEqual([
      {
        from: BASE_WETH,
        to: BASE_TOKEN,
        stable: false,
        factory: BASE.v2[1]?.factory,
      },
    ]);
    expect(route?.sellRoutes[0]?.from).toBe(BASE_TOKEN);
    expect(route?.sellRoutes[0]?.to).toBe(BASE_WETH);
  });

  it('selects a Slipstream WETH route with tick spacing', () => {
    const route = chooseSimulationRoute(
      liquidity([
        pool({
          version: 'v3',
          dex: 'Aerodrome Slipstream (tick spacing 200)',
          poolKind: 'slipstream-v3',
          feeTier: null,
          tickSpacing: 200,
          quoteToken: BASE_WETH,
          liquidityUsd: 100_000,
        }),
      ]),
      BASE,
      BASE_TOKEN,
    );
    expect(route?.kind).toBe('slipstream-v3');
    expect(route?.router).toBe(BASE.v3[1]?.router02);
    expect(route?.quoter).toBe(BASE.v3[1]?.quoterV2);
    expect(route?.tickSpacing).toBe(200);
    expect(route?.feeTier).toBeNull();
  });

  it('encodes Aerodrome and Slipstream selectors that match the live ABIs', () => {
    const routes = [{ from: BASE_WETH, to: BASE_TOKEN, stable: false, factory: BASE.v2[1]?.factory }];
    expect(encodeAerodromeCall('getAmountsOut', [1n, routes]).slice(0, 10)).toBe('0x5509a1ac');
    expect(
      encodeAerodromeCall('swapExactETHForTokens', [0n, routes, BASE_TOKEN, 1n]).slice(0, 10),
    ).toBe('0x903638a4');
    expect(
      encodeAerodromeCall('swapExactTokensForETHSupportingFeeOnTransferTokens', [1n, 0n, routes, BASE_TOKEN, 1n]).slice(0, 10),
    ).toBe('0x12bc3aca');
    expect(encodeSlipstreamQuote(BASE_WETH, BASE_TOKEN, 1n, 200).slice(0, 10)).toBe('0x9e7defe6');
    expect(encodeSlipstreamSwap(BASE_WETH, BASE_TOKEN, 200, BASE_TOKEN, 1n).slice(0, 10)).toBe('0xf59a7099');
  });

  it('ships atomic lifecycle functions for Aerodrome and Slipstream', () => {
    for (const name of ['aerodromeLifecycle', 'slipstreamLifecycle']) {
      expect(
        tokenScannerSimulator.abi.find((entry) => entry.type === 'function' && entry.name === name),
      ).toBeTruthy();
    }
  });

  it('passes the selected V2 quote path to the atomic helper', () => {
    const lifecycle = tokenScannerSimulator.abi.find(
      (entry) => entry.type === 'function' && entry.name === 'v2Lifecycle',
    );
    expect(lifecycle?.type).toBe('function');
    if (lifecycle?.type !== 'function') return;
    expect(lifecycle.inputs.filter((input) => input.type === 'address[]').map((input) => input.name)).toEqual([
      'buyPath',
      'sellPath',
    ]);
  });
});

describe('limit and dynamic tax helpers', () => {
  it('classifies limit revert reasons', () => {
    expect(detectLimitReason('MAX_TX_EXCEEDED')).toBe('maxTransaction');
    expect(detectLimitReason('exceeds the max transaction')).toBe('maxTransaction');
    expect(detectLimitReason('Max wallet size exceeded')).toBe('maxWallet');
    expect(detectLimitReason('transfer amount exceeds balance')).toBeNull();
    expect(detectLimitReason(null)).toBeNull();
  });

  it('summarizes a limit ladder', () => {
    const probes: LimitProbe[] = [
      { buyAmountEth: '0.01', ok: false, reason: 'MAX_TX_EXCEEDED' },
      { buyAmountEth: '0.05', ok: false, reason: 'wallet limit' },
    ];
    expect(summarizeLimits(probes, [])).toEqual({ maxTransactionDetected: true, maxWalletDetected: true });
  });

  it('does not treat an unproven sell probe as a detonation', () => {
    const facts = emptySimulationFacts();
    setBaselineDynamicTax(
      facts,
      [
        {
          offsetBlocks: 2,
          offsetSeconds: 0,
          blockNumber: 100,
          timestamp: 1000,
          buyTaxBps: null,
          sellTaxBps: null,
          canSell: null,
          error: 'buy failed',
        },
      ],
      null,
      null,
    );
    expect(facts.dynamicTax.detonated).toBe(false);
    expect(facts.dynamicTax.changed).toBe(false);
  });

  it('detects a detonated dynamic tax', () => {
    const facts = emptySimulationFacts();
    setBaselineDynamicTax(
      facts,
      [
        {
          offsetBlocks: 5,
          offsetSeconds: 0,
          blockNumber: 100,
          timestamp: 1000,
          buyTaxBps: 0,
          sellTaxBps: null,
          canSell: false,
          error: 'blocked',
        },
      ],
      0,
      0,
    );
    expect(facts.dynamicTax.detonated).toBe(true);
    expect(facts.dynamicTax.changed).toBe(true);
  });

  it('detects a tax jump above ten percent', () => {
    const facts = emptySimulationFacts();
    setBaselineDynamicTax(
      facts,
      [
        {
          offsetBlocks: 2,
          offsetSeconds: 0,
          blockNumber: 100,
          timestamp: 1000,
          buyTaxBps: 0,
          sellTaxBps: 5_000,
          canSell: true,
          error: null,
        },
      ],
      0,
      100,
    );
    expect(facts.dynamicTax.changed).toBe(true);
    expect(facts.dynamicTax.detonated).toBe(false);
    expect(facts.dynamicTax.maxSellTaxBps).toBe(5_000);
  });

  it('does not flag a stable tax', () => {
    const facts = emptySimulationFacts();
    setBaselineDynamicTax(
      facts,
      [
        {
          offsetBlocks: 2,
          offsetSeconds: 0,
          blockNumber: 100,
          timestamp: 1000,
          buyTaxBps: 100,
          sellTaxBps: 100,
          canSell: true,
          error: null,
        },
      ],
      100,
      100,
    );
    expect(facts.dynamicTax.changed).toBe(false);
  });

  it('resolves the simulation mode from an argument or the environment', () => {
    expect(resolveMode('atomic')).toBe('atomic');
    expect(resolveMode('bogus' as never)).toBe('auto');
    const original = process.env.SCANNER_SIMULATION;
    process.env.SCANNER_SIMULATION = 'none';
    expect(resolveMode(undefined)).toBe('none');
    if (original === undefined) delete process.env.SCANNER_SIMULATION;
    else process.env.SCANNER_SIMULATION = original;
  });
});

describe('atomic honeypot policy', () => {
  it('confirms a honeypot only after a V2 sell revert', () => {
    expect(classifyHoneypot('v2', true, false, true)).toBe(true);
    expect(classifyHoneypot('v2', true, false, false)).toBeNull();
    expect(classifyHoneypot('v2', true, true, false)).toBe(false);
    expect(classifyHoneypot('v2', false, false, true)).toBeNull();
  });

  it('never calls a V3 sell failure a honeypot', () => {
    expect(classifyHoneypot('v3', true, false, true)).toBeNull();
    expect(classifyHoneypot('v3', true, false, false)).toBeNull();
  });

  it('marks a simulation complete only when both trade legs succeeded', () => {
    expect(atomicStatus(true, true)).toBe('COMPLETED');
    expect(atomicStatus(true, false)).toBe('PARTIAL');
    expect(atomicStatus(false, true)).toBe('PARTIAL');
    expect(atomicStatus(false, false)).toBe('PARTIAL');
  });
});
