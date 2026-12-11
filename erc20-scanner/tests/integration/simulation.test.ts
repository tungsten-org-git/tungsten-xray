import { parseEther } from 'viem';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runAtomicSimulation } from '../../src/simulation/atomic.js';
import { runForkSimulation } from '../../src/simulation/deep.js';
import type { ForkSession } from '../../src/simulation/fork.js';
import { createLogger } from '../../src/logger.js';
import type { SimulationFacts } from '../../src/types.js';
import {
  DEFAULT_SUPPLY,
  buildMarket,
  deploy,
  startTestChain,
  testChain,
  write,
  type TestMarket,
  type MockName,
} from './market.js';
import { mockArtifacts } from '../contracts.generated.js';

const logger = createLogger('silent');

let session: ForkSession;

beforeAll(async () => {
  session = await startTestChain();
});

afterAll(async () => {
  await session.close();
});

const TOKEN_ARGS = ['Mock Token', 'MOCK', 18, DEFAULT_SUPPLY] as const;

async function atomic(market: TestMarket, deepProbes = false): Promise<SimulationFacts> {
  return runAtomicSimulation({
    rpc: session.rpc,
    chain: market.chain,
    token: market.token,
    blockNumber: market.blockNumber,
    blockTimestamp: market.blockTimestamp,
    liquidity: market.liquidity,
    deepProbes,
    logger,
  });
}

async function fork(market: TestMarket, deepProbes = false): Promise<SimulationFacts | null> {
  return runForkSimulation({
    rpc: { primaryEndpoint: session.url },
    chain: market.chain,
    token: market.token,
    blockNumber: market.blockNumber,
    blockTimestamp: market.blockTimestamp,
    liquidity: market.liquidity,
    abi: [] as never,
    logger,
    deepProbes,
    existingForkUrl: session.url,
  });
}

async function tokenSetPair(market: TestMarket, artifact: MockName): Promise<void> {
  await write(session, market.token, mockArtifacts[artifact].abi, 'setPair', [market.pair]);
}

/** WETH -> USDC -> token, so the atomic helper must accept a 3-hop quote. */
async function buildUsdcMarket(): Promise<TestMarket> {
  const weth = await deploy(session, 'MockWETH');
  const usdc = await deploy(session, 'SafeToken', [
    'USD Coin',
    'USDC',
    6,
    2_000_000n * 10n ** 6n,
  ]);
  const token = await deploy(session, 'SafeToken', TOKEN_ARGS);
  const wethUsdcPair = await deploy(session, 'MockPair', [weth, usdc]);
  const tokenUsdcPair = await deploy(session, 'MockPair', [token, usdc]);
  const router = await deploy(session, 'MockRouter', [weth]);
  const chain = {
    ...testChain(weth, router),
    stablecoins: [{ symbol: 'USDC', address: usdc, decimals: 6 }],
  };

  await write(session, router, mockArtifacts.MockRouter.abi, 'setPair', [weth, usdc, wethUsdcPair]);
  await write(session, router, mockArtifacts.MockRouter.abi, 'setPair', [usdc, token, tokenUsdcPair]);
  await write(session, weth, mockArtifacts.MockWETH.abi, 'deposit', [], 100n * 10n ** 18n);
  await write(session, weth, mockArtifacts.MockWETH.abi, 'transfer', [wethUsdcPair, 100n * 10n ** 18n]);
  await write(session, usdc, mockArtifacts.SafeToken.abi, 'transfer', [wethUsdcPair, 300_000n * 10n ** 6n]);
  await write(session, usdc, mockArtifacts.SafeToken.abi, 'transfer', [tokenUsdcPair, 400_000n * 10n ** 6n]);
  await write(session, token, mockArtifacts.SafeToken.abi, 'transfer', [tokenUsdcPair, 400_000n * 10n ** 18n]);
  await write(session, wethUsdcPair, mockArtifacts.MockPair.abi, 'sync');
  await write(session, tokenUsdcPair, mockArtifacts.MockPair.abi, 'sync');

  const block = await session.rpc.getBlock('latest');
  if (!block) throw new Error('No latest block on the test chain');
  const blockNumber = Number(BigInt(block.number ?? '0x0'));
  const blockTimestamp = Number(BigInt(block.timestamp));
  const pool = {
    dex: 'Uniswap V2',
    version: 'v2' as const,
    address: tokenUsdcPair,
    quoteToken: usdc,
    quoteSymbol: 'USDC',
    feeTier: null,
    reserveToken: (400_000n * 10n ** 18n).toString(),
    reserveQuote: (400_000n * 10n ** 6n).toString(),
    priceQuotePerToken: 1,
    liquidityUsd: 800_000,
    lpTotalSupply: null,
    lpBurnedPercent: 100,
    lpLockedPercent: 0,
    lpHolders: [],
    tokenPercentOfSupply: null,
    notes: [],
  };
  return {
    chain,
    token,
    pair: tokenUsdcPair,
    router,
    weth,
    liquidity: {
      pools: [pool],
      primary: pool,
      totalLiquidityUsd: 800_000,
      quoteUsd: { ETH: 3_000, USDC: 1 },
      limitations: [],
    },
    blockNumber,
    blockTimestamp,
  };
}

describe('atomic simulation (state override)', () => {
  it('completes a clean buy, approve, transfer and sell with no tax', async () => {
    const market = await buildMarket(session, { token: 'SafeToken', args: TOKEN_ARGS });
    const facts = await atomic(market);

    expect(facts.status).toBe('COMPLETED');
    expect(facts.mode).toBe('STATE_OVERRIDE');
    expect(facts.canBuy).toBe(true);
    expect(facts.canSell).toBe(true);
    expect(facts.honeypot).toBe(false);
    expect(facts.buy.ok).toBe(true);
    expect(facts.transfer.ok).toBe(true);
    expect(facts.sell.ok).toBe(true);
    expect(facts.sell.taxBps ?? 0).toBeLessThan(50);
    expect(facts.roundTripLossBps ?? 0).toBeLessThan(400);
  });

  it('handles a three-hop WETH -> USDC -> token route', async () => {
    const market = await buildUsdcMarket();
    const facts = await atomic(market);

    expect(facts.status).toBe('COMPLETED');
    expect(facts.canBuy).toBe(true);
    expect(facts.canSell).toBe(true);
    expect(facts.honeypot).toBe(false);
    expect(facts.errors.join(' ')).not.toMatch(/quote length/i);
  });

  it.each([6, 8, 9])(
    'measures a taxed %i-decimal token as sellable, not a honeypot',
    async (decimals) => {
      const supply = 1_000_000n * 10n ** BigInt(decimals);
      const market = await buildMarket(session, {
        token: 'FeeOnTransferToken',
        args: ['Fee Token', 'FEE', decimals, supply],
        pairAware: true,
        tokenLiquidity: 400_000n * 10n ** BigInt(decimals),
      });

      const facts = await atomic(market);
      expect(facts.canBuy).toBe(true);
      expect(facts.canSell).toBe(true);
      expect(facts.honeypot).toBe(false);
      expect(facts.sell.taxBps ?? 0).toBeGreaterThan(250);
      expect(facts.sell.taxBps ?? 0).toBeLessThan(400);
      expect(facts.sell.error).toBeNull();
    },
  );

  it('flags a classic honeypot where the sell reverts', async () => {
    const market = await buildMarket(session, {
      token: 'HoneypotToken',
      args: TOKEN_ARGS,
      pairAware: true,
    });
    const facts = await atomic(market);

    expect(facts.canBuy).toBe(true);
    expect(facts.canSell).toBe(false);
    expect(facts.honeypot).toBe(true);
    expect(facts.sell.error).toContain('HONEYPOT_SELL_BLOCKED');
  });

  it('does not call a token a honeypot when it silently ignores approve', async () => {
    const market = await buildMarket(session, { token: 'ApproveBlockToken', args: TOKEN_ARGS });
    const facts = await atomic(market);

    expect(facts.canBuy).toBe(true);
    expect(facts.canSell).toBe(false);
    // The sell was never reached, so the honeypot verdict is unknown, not true.
    expect(facts.honeypot).toBeNull();
    expect(facts.status).toBe('PARTIAL');
  });

  it('measures a 99% dynamic sell tax from a block override', async () => {
    const market = await buildMarket(session, {
      token: 'DynamicTaxToken',
      args: TOKEN_ARGS,
      pairAware: true,
    });
    await tokenSetPair(market, 'DynamicTaxToken');
    await write(session, market.token, mockArtifacts.DynamicTaxToken.abi, 'arm', [2n]);

    const block = await session.rpc.getBlock('latest');
    const blockNumber = Number(BigInt(block?.number ?? '0x0'));
    const blockTimestamp = Number(BigInt(block?.timestamp ?? '0x0'));
    const facts = await runAtomicSimulation({
      rpc: session.rpc,
      chain: market.chain,
      token: market.token,
      blockNumber,
      blockTimestamp,
      liquidity: market.liquidity,
      deepProbes: true,
      logger,
    });

    expect(facts.buy.ok).toBe(true);
    expect(facts.dynamicTax.probed).toBe(true);
    expect(facts.dynamicTax.baselineSellTaxBps ?? 0).toBeLessThan(500);
    expect(facts.dynamicTax.maxSellTaxBps ?? 0).toBeGreaterThan(9_000);
    expect(facts.dynamicTax.changed).toBe(true);
  });

  it('reports a blocked buy when the router path is drained', async () => {
    const market = await buildMarket(session, {
      token: 'SafeToken',
      args: TOKEN_ARGS,
      tokenLiquidity: 1n,
      ethLiquidity: parseEther('0.001'),
    });
    const facts = await atomic(market);
    expect(facts.canBuy).toBe(false);
    expect(facts.status).toBe('PARTIAL');
    expect(facts.honeypot).toBeNull();
  });
});

describe('fork simulation (real signed transactions)', () => {
  it('completes a clean lifecycle from an externally owned account', async () => {
    const market = await buildMarket(session, { token: 'SafeToken', args: TOKEN_ARGS });
    const facts = await fork(market);

    expect(facts).not.toBeNull();
    expect(facts?.mode).toBe('FORK');
    expect(facts?.status).toBe('COMPLETED');
    expect(facts?.canBuy).toBe(true);
    expect(facts?.canSell).toBe(true);
    expect(facts?.honeypot).toBe(false);
    expect(facts?.buy.gasUsed).not.toBeNull();
    expect(facts?.buy.taxBps ?? 0).toBeLessThan(50);
    // The sell is half of the remaining position, so the loss must be measured
    // against the matching half of the buy notional, not against the full buy.
    expect(facts?.roundTripLossBps ?? 0).toBeLessThan(400);
    expect(facts?.cooldown.probed).toBe(true);
    expect(facts?.cooldown.detected).toBe(false);
  });

  it.each([6, 8, 9])('keeps a taxed %i-decimal token sellable on a fork', async (decimals) => {
    const supply = 1_000_000n * 10n ** BigInt(decimals);
    const market = await buildMarket(session, {
      token: 'FeeOnTransferToken',
      args: ['Fee Token', 'FEE', decimals, supply],
      pairAware: true,
      tokenLiquidity: 400_000n * 10n ** BigInt(decimals),
    });

    const facts = await fork(market);
    expect(facts?.canBuy).toBe(true);
    expect(facts?.canSell).toBe(true);
    expect(facts?.honeypot).toBe(false);
    expect(facts?.sell.taxBps ?? 0).toBeGreaterThan(250);
    expect(facts?.sell.error).toBeNull();
  });

  it('reports a partial result, not a honeypot, when approve is ignored', async () => {
    const market = await buildMarket(session, { token: 'ApproveBlockToken', args: TOKEN_ARGS });
    const facts = await fork(market);

    expect(facts?.status).toBe('PARTIAL');
    expect(facts?.canBuy).toBe(true);
    // No sell was attempted because the approval failed, so the sell path is
    // unknown (null), not proven closed.
    expect(facts?.canSell).toBeNull();
    expect(facts?.honeypot).toBeNull();
    expect(facts?.errors.join(' ')).toMatch(/approval/i);
  });

  it('proves a honeypot with a real sell transaction', async () => {
    const market = await buildMarket(session, {
      token: 'HoneypotToken',
      args: TOKEN_ARGS,
      pairAware: true,
    });
    const facts = await fork(market);

    expect(facts?.canBuy).toBe(true);
    expect(facts?.canSell).toBe(false);
    expect(facts?.honeypot).toBe(true);
  });

  it('detects a same-block sell cooldown', async () => {
    const market = await buildMarket(session, {
      token: 'CooldownToken',
      args: TOKEN_ARGS,
      pairAware: true,
    });
    await tokenSetPair(market, 'CooldownToken');
    await write(session, market.token, mockArtifacts.CooldownToken.abi, 'setCooldownBlocks', [2n]);

    const facts = await fork(market);
    expect(facts?.canSell).toBe(true);
    expect(facts?.cooldown.probed).toBe(true);
    expect(facts?.cooldown.detected).toBe(true);
    expect(facts?.cooldown.reasons.join(' ')).toContain('COOLDOWN');
  });

  it('detects a blacklisted buyer at the buy step', async () => {
    const buyer = session.account(4).address;
    const market = await buildMarket(session, {
      token: 'CooldownToken',
      args: TOKEN_ARGS,
      pairAware: true,
    });
    await tokenSetPair(market, 'CooldownToken');
    await write(session, market.token, mockArtifacts.CooldownToken.abi, 'setBlacklist', [buyer, true]);

    const facts = await fork(market);
    expect(facts?.canBuy).toBe(false);
    expect(facts?.status).toBe('PARTIAL');
    // The sell never ran, so the honeypot verdict must stay unknown.
    expect(facts?.canSell).toBeNull();
    expect(facts?.honeypot).toBeNull();
  });

  it('detects a maximum transaction limit in the size ladder', async () => {
    const market = await buildMarket(session, {
      token: 'LimitToken',
      args: TOKEN_ARGS,
      pairAware: true,
    });
    await tokenSetPair(market, 'LimitToken');
    await write(session, market.token, mockArtifacts.LimitToken.abi, 'setMaxTxAmount', [parseEther('600')]);

    const facts = await fork(market);
    expect(facts?.limits.probed).toBe(true);
    expect(facts?.limits.maxTransactionDetected).toBe(true);
    expect(facts?.limits.probes.some((probe) => !probe.ok)).toBe(true);
  });

  it('detects a tax that arms after the baseline trade', async () => {
    const market = await buildMarket(session, {
      token: 'DynamicTaxToken',
      args: TOKEN_ARGS,
      pairAware: true,
    });
    await tokenSetPair(market, 'DynamicTaxToken');
    // The baseline buy, approve, transfer and sell span several blocks. Arm the
    // trap after that window, otherwise the baseline is already taxed and there
    // is no change left to detect (the sell-tax finding covers that case).
    await write(session, market.token, mockArtifacts.DynamicTaxToken.abi, 'arm', [8n]);

    const facts = await fork(market, true);
    expect(facts?.canSell).toBe(true);
    expect(facts?.dynamicTax.probed).toBe(true);
    expect(facts?.dynamicTax.changed).toBe(true);
    expect(facts?.dynamicTax.maxSellTaxBps ?? 0).toBeGreaterThan(9_000);
  });

  it('honours a tax set before the baseline trade', async () => {
    const market = await buildMarket(session, {
      token: 'DynamicTaxToken',
      args: TOKEN_ARGS,
      pairAware: true,
    });
    await tokenSetPair(market, 'DynamicTaxToken');
    await write(session, market.token, mockArtifacts.DynamicTaxToken.abi, 'setTaxes', [0n, 5_000n]);
    await write(session, market.token, mockArtifacts.DynamicTaxToken.abi, 'setTaxActivationBlock', [0n]);

    const facts = await fork(market);
    expect(facts?.sell.ok).toBe(true);
    expect(facts?.sell.taxBps ?? 0).toBeGreaterThan(4_500);
  });
});
