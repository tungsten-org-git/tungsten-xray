import { encodeFunctionData, formatEther } from 'viem';
import type { Address, Hex } from 'viem';
import { RevertError, errorMessage } from '../errors.js';
import type { DynamicTaxProbe, LimitProbe, SimulationFacts } from '../types.js';
import { randomAddress } from '../utils/index.js';
import { combineErrors } from './common.js';
import type { ForkSession } from './fork.js';
import {
  ROUTER_ABI,
  executeBuy,
  executeSell,
  expectedBuy,
  expectedSell,
  type ForkWallet,
} from './fork-trades.js';
import {
  encodeAerodromeCall,
  encodeSlipstreamSwap,
  encodeV2Call,
  readTokenBalance,
  type SimulationRoute,
} from './route.js';

export async function probeSameBlockSell(
  session: ForkSession,
  route: SimulationRoute,
  seller: Address,
  amount: bigint,
  deadline: bigint,
): Promise<SimulationFacts['cooldown']> {
  // The latest block is the block in which the first sell executed. A repeat
  // sell from the same account at this block exposes cooldown-style guards.
  const block = await session.rpc.getBlockNumber();
  const data =
    route.kind === 'aerodrome-v2'
      ? encodeAerodromeCall('swapExactTokensForETHSupportingFeeOnTransferTokens', [
          amount,
          0n,
          route.sellRoutes,
          seller,
          deadline,
        ])
      : route.kind === 'slipstream-v3'
        ? encodeSlipstreamSwap(route.token, route.weth, route.tickSpacing ?? 0, seller, amount)
        : route.version === 'v2'
          ? encodeV2Call('swapExactTokensForETHSupportingFeeOnTransferTokens', [
              amount,
              0n,
              route.sellPath,
              seller,
              deadline,
            ])
          : encodeV3SwapForProbe(route, seller, amount);
  try {
    await session.rpc.call({ from: seller, to: route.router, data }, block);
    return {
      probed: true,
      detected: false,
      reasons: ['A second sell in the same block succeeded.'],
    };
  } catch (error) {
    const reason = error instanceof RevertError ? error.reason : errorMessage(error);
    return {
      probed: true,
      detected: true,
      reasons: [`A second sell in the same block reverted: ${reason.slice(0, 200)}`],
    };
  }
}

function encodeV3SwapForProbe(route: SimulationRoute, seller: Address, amount: bigint): Hex {
  return encodeFunctionData({
    abi: ROUTER_ABI,
    functionName: 'exactInputSingle',
    args: [
      {
        tokenIn: route.token,
        tokenOut: route.weth,
        fee: route.feeTier ?? 0,
        recipient: seller,
        amountIn: amount,
        amountOutMinimum: 0n,
        sqrtPriceLimitX96: 0n,
      },
    ],
  });
}

export async function probeForkLimits(
  session: ForkSession,
  route: SimulationRoute,
  deadline: bigint,
): Promise<LimitProbe[]> {
  const amounts = [
    route.amountInWei / 10n > 0n ? route.amountInWei / 10n : 1n,
    route.amountInWei,
    route.amountInWei * 5n,
    route.amountInWei * 20n,
  ];
  const probe = randomAddress();
  await session.setBalance(probe, 1_000n * 10n ** 18n);
  const latest = await session.rpc.getBlockNumber();
  const probes: LimitProbe[] = [];
  for (const amount of amounts) {
    const data =
      route.kind === 'aerodrome-v2'
        ? encodeAerodromeCall('swapExactETHForTokens', [0n, route.buyRoutes, probe, deadline])
        : route.kind === 'slipstream-v3'
          ? encodeSlipstreamSwap(route.weth, route.token, route.tickSpacing ?? 0, probe, amount)
          : route.version === 'v2'
            ? encodeV2Call('swapExactETHForTokens', [0n, route.buyPath, probe, deadline])
            : encodeFunctionData({
                abi: ROUTER_ABI,
                functionName: 'exactInputSingle',
                args: [
                  {
                    tokenIn: route.weth,
                    tokenOut: route.token,
                    fee: route.feeTier ?? 0,
                    recipient: probe,
                    amountIn: amount,
                    amountOutMinimum: 0n,
                    sqrtPriceLimitX96: 0n,
                  },
                ],
              });
    try {
      await session.rpc.call({ from: probe, to: route.router, data, value: `0x${amount.toString(16)}` }, latest);
      probes.push({ buyAmountEth: formatEther(amount), ok: true, reason: null });
    } catch (error) {
      const reason = error instanceof RevertError ? error.reason : errorMessage(error);
      probes.push({ buyAmountEth: formatEther(amount), ok: false, reason: reason.slice(0, 240) });
    }
  }
  return probes;
}

export async function runDynamicForkProbes(
  session: ForkSession,
  route: SimulationRoute,
): Promise<DynamicTaxProbe[]> {
  const probes: DynamicTaxProbe[] = [];
  const plan = [
    { offsetBlocks: 1, offsetSeconds: 0 },
    { offsetBlocks: 2, offsetSeconds: 0 },
    { offsetBlocks: 5, offsetSeconds: 0 },
    { offsetBlocks: 0, offsetSeconds: 3600 },
    { offsetBlocks: 0, offsetSeconds: 86_400 },
  ];

  for (const step of plan) {
    const snapshot = await session.snapshot();
    try {
      if (step.offsetBlocks > 0) await session.mine(step.offsetBlocks);
      if (step.offsetSeconds > 0) {
        const now = await session.currentTimestamp();
        await session.setNextTimestamp(now + step.offsetSeconds);
        await session.mine(1);
      }
      const trader = session.account(1);
      await session.setBalance(trader.address, 100n * 10n ** 18n);
      const traderWallet = session.wallet(1) as ForkWallet;
      const blockNumber = await session.rpc.getBlockNumber();
      const timestamp = await session.currentTimestamp();
      // Recompute the deadline after moving time forward. Reusing the baseline
      // deadline made the +1h and +1d probes expire and look like blocked buys.
      const probeDeadline = BigInt(timestamp + 3600);
      const expected = await expectedBuy(session, route, route.amountInWei);
      const buy = await executeBuy(session, route, traderWallet, trader.address, probeDeadline, expected);
      let sellTax: number | null = null;
      let canSell: boolean | null = null;
      let sellError: string | null = null;
      if (buy.leg.ok) {
        const balance = await readTokenBalance(session.rpc, route.token, trader.address, 'latest');
        if (balance > 0n) {
          const sellExpected = await expectedSell(session, route, balance);
          const payout = session.account(3).address;
          const sell = await executeSell(
            session,
            route,
            traderWallet,
            trader.address,
            payout,
            balance,
            probeDeadline,
            sellExpected,
          );
          canSell = sell.leg.ok;
          sellTax = sell.leg.taxBps;
          sellError = sell.leg.error;
        }
      }
      probes.push({
        offsetBlocks: step.offsetBlocks,
        offsetSeconds: step.offsetSeconds,
        blockNumber,
        timestamp,
        buyTaxBps: buy.leg.taxBps,
        sellTaxBps: sellTax,
        canSell,
        error: combineErrors(buy.leg.error, sellError),
      });
    } catch (error) {
      probes.push({
        offsetBlocks: step.offsetBlocks,
        offsetSeconds: step.offsetSeconds,
        blockNumber: await session.rpc.getBlockNumber().catch(() => 0),
        timestamp: await session.currentTimestamp().catch(() => 0),
        buyTaxBps: null,
        sellTaxBps: null,
        canSell: null,
        error: errorMessage(error),
      });
    } finally {
      await session.revert(snapshot);
    }
  }
  return probes;
}
