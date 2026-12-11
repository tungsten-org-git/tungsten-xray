import { encodeFunctionData, parseAbi } from 'viem';
import type { Abi, Account, Address, Chain, Hex, Transport, WalletClient } from 'viem';
import type { ChainConfig } from '../config.js';
import { RevertError, errorMessage } from '../errors.js';
import type { Logger } from '../logger.js';
import { randomAddress, withTimeout } from '../utils/index.js';
interface ReceiptSummary {
  status: string;
  gasUsed: bigint;
}

type ForkWallet = WalletClient<Transport, Chain, Account>;
import type {
  DynamicTaxProbe,
  LimitProbe,
  LiquidityFacts,
  SimulationFacts,
  TradeLegFacts,
} from '../types.js';
import {
  buildLeg,
  combineErrors,
  emptySimulationFacts,
  roundTripLossBps,
  setBaselineDynamicTax,
  summarizeLimits,
} from './common.js';
import { startFork, type ForkSession } from './fork.js';
import {
  chooseSimulationRoute,
  encodeV2Call,
  getV2AmountsOut,
  quoteV3,
  readTokenBalance,
  type SimulationRoute,
} from './route.js';

const ROUTER_ABI = parseAbi([
  'function swapExactETHForTokens(uint256 amountOutMin, address[] path, address to, uint256 deadline) payable returns (uint256[] amounts)',
  'function swapExactTokensForETH(uint256 amountIn, uint256 amountOutMin, address[] path, address to, uint256 deadline) returns (uint256[] amounts)',
  'function exactInputSingle((address tokenIn, address tokenOut, uint24 fee, address recipient, uint256 amountIn, uint256 amountOutMinimum, uint160 sqrtPriceLimitX96) params) payable returns (uint256 amountOut)',
]);

const ERC20_ABI = parseAbi([
  'function approve(address spender, uint256 amount) returns (bool)',
  'function transfer(address to, uint256 amount) returns (bool)',
  'function allowance(address owner, address spender) view returns (uint256)',
  'function isBlacklisted(address account) view returns (bool)',
  'function blacklisted(address account) view returns (bool)',
]);

const DEFAULT_FORK_TIMEOUT_MS = 150_000;

export interface DeepSimulationInputs {
  rpc: { primaryEndpoint: string };
  chain: ChainConfig;
  token: Address;
  blockNumber: number;
  blockTimestamp: number;
  liquidity: LiquidityFacts;
  abi: Abi;
  logger: Logger;
  deepProbes: boolean;
  amountEth?: number;
  anvilPath?: string;
  existingForkUrl?: string;
  forkTimeoutMs?: number;
}

interface TradeOutcome {
  leg: TradeLegFacts;
  receipt: ReceiptSummary | null;
  /** True only when the transaction was included and reverted on-chain. A
   * send failure, timeout or failed approval is not proof of a honeypot. */
  reverted: boolean;
}

/**
 * Runs a real signed-transaction lifecycle on an ephemeral Anvil fork of the
 * pinned block. Returns null only when no fork can be started; every other
 * failure is reported inside the facts so the caller can explain it.
 */
export async function runForkSimulation(inputs: DeepSimulationInputs): Promise<SimulationFacts | null> {
  const route = chooseSimulationRoute(inputs.liquidity, inputs.chain, inputs.token, {
    amountEth: inputs.amountEth,
  });
  const facts = emptySimulationFacts();
  facts.mode = 'FORK';
  facts.simulatedAtBlock = inputs.blockNumber;

  if (!route) {
    facts.status = 'UNAVAILABLE';
    facts.errors.push('No supported V2 pool or direct-WETH V3 pool is available for fork simulation.');
    return facts;
  }

  facts.poolAddress = route.pool.address;
  facts.poolDex = route.pool.dex;
  facts.poolVersion = route.version;
  facts.quoteSymbol = route.quoteSymbol;
  facts.buyAmountEth = route.amountInEth;
  facts.limitations.push(
    'Fork mode uses signed transactions from a fresh account on an Anvil fork. The fork is discarded after the scan.',
  );

  const logger = inputs.logger.child('fork');
  let session: ForkSession | null = null;
  try {
    session = await startFork({
      sourceRpcUrl: inputs.existingForkUrl ? null : inputs.rpc.primaryEndpoint,
      forkBlockNumber: inputs.existingForkUrl ? null : inputs.blockNumber,
      existingForkUrl: inputs.existingForkUrl,
      anvilPath: inputs.anvilPath,
      chainId: inputs.chain.chainId,
      logger,
    });
  } catch (error) {
    facts.status = 'UNAVAILABLE';
    facts.errors.push(`Anvil fork could not start: ${errorMessage(error)}`);
    return null;
  }
  if (!session) {
    facts.status = 'UNAVAILABLE';
    facts.errors.push('Anvil binary was not found. Install Foundry or set ANVIL_PATH to use fork simulation.');
    return null;
  }

  try {
    await withTimeout(
      executeForkLifecycle(session, route, inputs, facts),
      inputs.forkTimeoutMs ?? Number(process.env.FORK_TIMEOUT_MS ?? DEFAULT_FORK_TIMEOUT_MS),
      'Fork simulation exceeded its time budget',
    );
    return facts;
  } catch (error) {
    facts.status = facts.canBuy === true ? 'PARTIAL' : 'UNAVAILABLE';
    facts.errors.push(`Fork simulation stopped early: ${errorMessage(error)}`);
    return facts;
  } finally {
    await session.close();
  }
}

async function executeForkLifecycle(
  session: ForkSession,
  route: SimulationRoute,
  inputs: DeepSimulationInputs,
  facts: SimulationFacts,
): Promise<void> {
  // Account 0 deploys the fixture and owns it. Use a different account so fee
  // exemptions and owner-only guards do not hide the behavior under test.
  const buyer = session.account(4);
  const wallet = session.wallet(4) as ForkWallet;
  await session.setBalance(buyer.address, 500n * 10n ** 18n);
  facts.buyer = buyer.address;

  const deadline = BigInt((await session.currentTimestamp()) + 3600);

  // 1. Buy.
  const buyExpected = await expectedBuy(session, route, route.amountInWei);
  const buy = await executeBuy(session, route, wallet, buyer.address, deadline, buyExpected);
  facts.buy = buy.leg;
  facts.canBuy = buy.leg.ok;
  if (!buy.leg.ok) {
    facts.status = 'PARTIAL';
    facts.errors.push(`Buy failed on the fork: ${buy.leg.error ?? 'unknown revert'}`);
    facts.honeypot = false;
    return;
  }

  const bought = BigInt(buy.leg.actualOut ?? buy.leg.expectedOut ?? '0');
  facts.status = 'COMPLETED';

  // 2. Approve the router (raw call so non-standard tokens cannot break decoding).
  const approve = await executeApprove(session, route, wallet, buyer.address, bought);
  const approvalOk = approve.leg.ok;
  if (!approvalOk) {
    facts.status = 'PARTIAL';
    facts.errors.push(`Approval failed on the fork: ${approve.leg.error ?? 'unknown revert'}`);
  }

  // 3. Transfer probe: 1% of the bought balance to an unrelated wallet.
  const transferAmount = bought / 100n > 0n ? bought / 100n : 0n;
  if (transferAmount > 0n) {
    const recipient = session.account(1).address;
    const transfer = await executeTransfer(session, route, wallet, recipient, transferAmount);
    facts.transfer = transfer.leg;
    if (!transfer.leg.ok) {
      facts.limitations.push('A plain transfer to another wallet failed even though the buy succeeded.');
    }
  }

  // 4. Sell half of the remaining balance, then probe a same-block repeat sell.
  const remaining = await readTokenBalance(session.rpc, route.token, buyer.address, 'latest');
  const sellAmount = remaining / 2n;
  if (sellAmount > 0n && approvalOk) {
    const sellExpected = await expectedSell(session, route, sellAmount);
    const payout = session.account(2).address;
    const sell = await executeSell(session, route, wallet, buyer.address, payout, sellAmount, deadline, sellExpected);
    facts.sell = sell.leg;
    facts.canSell = sell.leg.ok;
    // Only an on-chain reverted sell proves a honeypot. A failed approval, a
    // send error or an unmeasurable payout is reported as a partial result.
    facts.honeypot = facts.canBuy === true && sell.reverted;
    const costBasis = bought > 0n ? (route.amountInWei * sellAmount) / bought : null;
    facts.roundTripLossBps =
      sell.leg.ok && payoutReceived(sell.leg) !== null && costBasis !== null && costBasis > 0n
        ? roundTripLossBps(costBasis, payoutReceived(sell.leg) as bigint)
        : null;
    if (!sell.leg.ok) {
      facts.errors.push(`Sell failed on the fork: ${sell.leg.error ?? 'unknown revert'}`);
      if (!sell.reverted) facts.status = 'PARTIAL';
    }

    // Same-block repeat-sell probe. A cooldown keyed on block.number must revert now.
    const repeatAmount = await readTokenBalance(session.rpc, route.token, buyer.address, 'latest');
    if (repeatAmount > 0n && sell.leg.ok) {
      const cooldown = await probeSameBlockSell(session, route, buyer.address, repeatAmount, deadline);
      facts.cooldown = cooldown;
      if (cooldown.detected) {
        facts.limitations.push('A second sell in the same block reverted, which indicates a cooldown or anti-bot guard.');
      }
    } else {
      facts.cooldown = {
        probed: false,
        detected: false,
        reasons: ['The first sell consumed the whole balance, so no repeat sell could be built.'],
      };
    }

    // Blacklist readback for the trader that just sold.
    const blacklist = await readBlacklistStatus(session, inputs.abi, route.token, buyer.address);
    if (blacklist === true) {
      facts.errors.push('The token reports the test seller as blacklisted after the first sell.');
    }
  }

  // 5. Limit ladder at higher and lower notional values.
  const limits = await probeForkLimits(session, route, deadline);
  facts.limits = {
    probed: limits.length > 0,
    ...summarizeLimits(limits, []),
    reasons: limits
      .filter((probe) => !probe.ok && probe.reason)
      .map((probe) => `${probe.buyAmountEth} ETH: ${probe.reason ?? 'unknown revert'}`),
    probes: limits,
  };

  // 6. Dynamic tax probes that move blocks and time forward, then revert.
  if (inputs.deepProbes) {
    const probes = await runDynamicForkProbes(session, route);
    setBaselineDynamicTax(facts, probes, facts.buy.taxBps, facts.sell.taxBps);
  }
}

async function executeBuy(
  session: ForkSession,
  route: SimulationRoute,
  wallet: ForkWallet,
  buyer: Address,
  deadline: bigint,
  expected: bigint | null,
): Promise<TradeOutcome> {
  const before = await readTokenBalance(session.rpc, route.token, buyer, 'latest');
  try {
    const hash =
      route.version === 'v2'
        ? await wallet.sendTransaction({
            to: route.router,
            data: encodeV2Call('swapExactETHForTokens', [0n, route.buyPath, buyer, deadline]),
            value: route.amountInWei,
            gas: 1_500_000n,
          })
        : await wallet.sendTransaction({
            to: route.router,
            data: encodeFunctionData({
              abi: ROUTER_ABI,
              functionName: 'exactInputSingle',
              args: [
                {
                  tokenIn: route.weth,
                  tokenOut: route.token,
                  fee: route.feeTier ?? 0,
                  recipient: buyer,
                  amountIn: route.amountInWei,
                  amountOutMinimum: 0n,
                  sqrtPriceLimitX96: 0n,
                },
              ],
            }),
            value: route.amountInWei,
            gas: 1_500_000n,
          });
    const receipt = await session.publicClient.waitForTransactionReceipt({ hash, timeout: 90_000 });
    const after = await readTokenBalance(session.rpc, route.token, buyer, 'latest');
    const received = after > before ? after - before : 0n;
    const ok = receipt.status === 'success' && received > 0n;
    return {
      leg: buildLeg({
        attempted: true,
        ok,
        amountIn: route.amountInWei,
        expectedOut: expected,
        actualOut: received,
        gasUsed: receipt.gasUsed,
        error: ok ? null : receipt.status === 'success' ? 'buy produced zero tokens' : 'transaction reverted',
      }),
      receipt,
      reverted: receipt.status !== 'success',
    };
  } catch (error) {
    return {
      leg: buildLeg({
        attempted: true,
        ok: false,
        amountIn: route.amountInWei,
        expectedOut: expected,
        actualOut: null,
        error: describeRevert(error),
      }),
      receipt: null,
      reverted: false,
    };
  }
}

async function executeApprove(
  session: ForkSession,
  route: SimulationRoute,
  wallet: ForkWallet,
  owner: Address,
  amount: bigint,
): Promise<TradeOutcome> {
  if (amount <= 0n) {
    return {
      leg: buildLeg({
        attempted: false,
        ok: false,
        amountIn: null,
        expectedOut: null,
        actualOut: null,
        error: 'Nothing to approve',
      }),
      receipt: null,
      reverted: false,
    };
  }
  try {
    const hash = await wallet.sendTransaction({
      to: route.token,
      data: encodeFunctionData({ abi: ERC20_ABI, functionName: 'approve', args: [route.router, amount] }),
      gas: 200_000n,
    });
    const receipt = await session.publicClient.waitForTransactionReceipt({ hash, timeout: 90_000 });
    const allowance = await readAllowance(session, route.token, owner, route.router);
    const ok = receipt.status === 'success' && allowance >= amount;
    return {
      leg: buildLeg({
        attempted: true,
        ok,
        amountIn: amount,
        expectedOut: amount,
        actualOut: ok ? allowance : null,
        gasUsed: receipt.gasUsed,
        error: ok
          ? null
          : receipt.status !== 'success'
            ? 'approve transaction reverted'
            : 'allowance lower than requested',
      }),
      receipt,
      reverted: receipt.status !== 'success',
    };
  } catch (error) {
    return {
      leg: buildLeg({
        attempted: true,
        ok: false,
        amountIn: amount,
        expectedOut: amount,
        actualOut: null,
        error: describeRevert(error),
      }),
      receipt: null,
      reverted: false,
    };
  }
}

async function executeTransfer(
  session: ForkSession,
  route: SimulationRoute,
  wallet: ForkWallet,
  recipient: Address,
  amount: bigint,
): Promise<TradeOutcome> {
  const before = await readTokenBalance(session.rpc, route.token, recipient, 'latest');
  try {
    const hash = await wallet.sendTransaction({
      to: route.token,
      data: encodeFunctionData({ abi: ERC20_ABI, functionName: 'transfer', args: [recipient, amount] }),
      gas: 300_000n,
    });
    const receipt = await session.publicClient.waitForTransactionReceipt({ hash, timeout: 90_000 });
    const after = await readTokenBalance(session.rpc, route.token, recipient, 'latest');
    const received = after > before ? after - before : 0n;
    const ok = receipt.status === 'success' && received > 0n;
    return {
      leg: buildLeg({
        attempted: true,
        ok,
        amountIn: amount,
        expectedOut: amount,
        actualOut: received,
        gasUsed: receipt.gasUsed,
        error: ok ? null : receipt.status === 'success' ? 'transfer delivered nothing' : 'transfer reverted',
      }),
      receipt,
      reverted: receipt.status !== 'success',
    };
  } catch (error) {
    return {
      leg: buildLeg({
        attempted: true,
        ok: false,
        amountIn: amount,
        expectedOut: amount,
        actualOut: null,
        error: describeRevert(error),
      }),
      receipt: null,
      reverted: false,
    };
  }
}

async function executeSell(
  session: ForkSession,
  route: SimulationRoute,
  wallet: ForkWallet,
  seller: Address,
  payout: Address,
  amount: bigint,
  deadline: bigint,
  expected: bigint | null,
): Promise<TradeOutcome> {
  // Keep enough allowance without a second approval transaction when the first
  // one already covers the sell. Some tokens reject a max approval and would
  // otherwise look like a blocked sell.
  const allowance = await readAllowance(session, route.token, seller, route.router);
  if (allowance < amount) {
    const approve = await executeApprove(session, route, wallet, seller, (1n << 256n) - 1n);
    if (!approve.leg.ok) {
      return {
        leg: buildLeg({
          attempted: true,
          ok: false,
          amountIn: amount,
          expectedOut: expected,
          actualOut: null,
          error: `router approval failed: ${approve.leg.error ?? 'unknown'}`,
        }),
        receipt: null,
        reverted: false,
      };
    }
  }
  const outToken = route.version === 'v2' ? null : route.weth;
  const balanceBefore = outToken
    ? await readTokenBalance(session.rpc, outToken, payout, 'latest')
    : await session.rpc.getBalance(payout, 'latest');
  try {
    const hash =
      route.version === 'v2'
        ? await wallet.sendTransaction({
            to: route.router,
            data: encodeV2Call('swapExactTokensForETH', [amount, 0n, route.sellPath, payout, deadline]),
            gas: 1_500_000n,
          })
        : await wallet.sendTransaction({
            to: route.router,
            data: encodeFunctionData({
              abi: ROUTER_ABI,
              functionName: 'exactInputSingle',
              args: [
                {
                  tokenIn: route.token,
                  tokenOut: route.weth,
                  fee: route.feeTier ?? 0,
                  recipient: payout,
                  amountIn: amount,
                  amountOutMinimum: 0n,
                  sqrtPriceLimitX96: 0n,
                },
              ],
            }),
            gas: 1_500_000n,
          });
    const receipt = await session.publicClient.waitForTransactionReceipt({ hash, timeout: 90_000 });
    const balanceAfter = outToken
      ? await readTokenBalance(session.rpc, outToken, payout, 'latest')
      : await session.rpc.getBalance(payout, 'latest');
    const received = balanceAfter > balanceBefore ? balanceAfter - balanceBefore : 0n;
    const ok = receipt.status === 'success' && received > 0n;
    return {
      leg: buildLeg({
        attempted: true,
        ok,
        amountIn: amount,
        expectedOut: expected,
        actualOut: received,
        gasUsed: receipt.gasUsed,
        error: ok ? null : receipt.status === 'success' ? 'sell returned nothing' : 'sell reverted',
      }),
      receipt,
      reverted: receipt.status !== 'success',
    };
  } catch (error) {
    return {
      leg: buildLeg({
        attempted: true,
        ok: false,
        amountIn: amount,
        expectedOut: expected,
        actualOut: null,
        error: describeRevert(error),
      }),
      receipt: null,
      reverted: false,
    };
  }
}

async function probeSameBlockSell(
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
    route.version === 'v2'
      ? encodeV2Call('swapExactTokensForETH', [amount, 0n, route.sellPath, seller, deadline])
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

async function probeForkLimits(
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
      route.version === 'v2'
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
      probes.push({ buyAmountEth: formatEthString(amount), ok: true, reason: null });
    } catch (error) {
      const reason = error instanceof RevertError ? error.reason : errorMessage(error);
      probes.push({ buyAmountEth: formatEthString(amount), ok: false, reason: reason.slice(0, 240) });
    }
  }
  return probes;
}

async function runDynamicForkProbes(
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

async function expectedBuy(
  session: ForkSession,
  route: SimulationRoute,
  amount: bigint,
): Promise<bigint | null> {
  try {
    if (route.version === 'v2') {
      const amounts = await getV2AmountsOut(session.rpc, route.router, amount, route.buyPath, 'latest');
      return amounts[amounts.length - 1] ?? null;
    }
    return route.quoter
      ? await quoteV3(session.rpc, route.quoter, route.weth, route.token, amount, route.feeTier ?? 0, 'latest')
      : null;
  } catch {
    return null;
  }
}

async function expectedSell(session: ForkSession, route: SimulationRoute, amount: bigint): Promise<bigint | null> {
  try {
    if (route.version === 'v2') {
      const amounts = await getV2AmountsOut(session.rpc, route.router, amount, route.sellPath, 'latest');
      return amounts[amounts.length - 1] ?? null;
    }
    return route.quoter
      ? await quoteV3(session.rpc, route.quoter, route.token, route.weth, amount, route.feeTier ?? 0, 'latest')
      : null;
  } catch {
    return null;
  }
}

async function readAllowance(
  session: ForkSession,
  token: Address,
  owner: Address,
  spender: Address,
): Promise<bigint> {
  try {
    const data = await session.rpc.call(
      {
        to: token,
        data: encodeFunctionData({ abi: ERC20_ABI, functionName: 'allowance', args: [owner, spender] }),
      },
      'latest',
    );
    if (data.length < 66) return 0n;
    return BigInt(`0x${data.slice(2, 66)}`);
  } catch {
    return 0n;
  }
}

async function readBlacklistStatus(
  session: ForkSession,
  abi: Abi,
  token: Address,
  account: Address,
): Promise<boolean | null> {
  for (const name of ['isBlacklisted', 'blacklisted'] as const) {
    const fn = abi.find(
      (entry) =>
        entry.type === 'function' &&
        entry.name === name &&
        entry.inputs.length === 1 &&
        entry.inputs[0]?.type === 'address',
    );
    if (!fn) continue;
    try {
      const data = await session.rpc.call(
        { to: token, data: encodeFunctionData({ abi: [fn], functionName: name, args: [account] }) },
        'latest',
      );
      if (data.length >= 66) return BigInt(`0x${data.slice(2, 66)}`) !== 0n;
    } catch {
      // A readback that reverts tells us nothing; try the next name.
    }
  }
  return null;
}

export function payoutReceived(leg: TradeLegFacts): bigint | null {
  return leg.actualOut !== null ? BigInt(leg.actualOut) : null;
}

function describeRevert(error: unknown): string {
  if (error instanceof RevertError) return error.reason.slice(0, 240);
  const message = errorMessage(error);
  const shortMessage = /shortMessage\s*:\s*"([^"]+)"/.exec(message)?.[1];
  return (shortMessage ?? message).slice(0, 240);
}

function formatEthString(amount: bigint): string {
  const whole = amount / 10n ** 18n;
  const fraction = amount % 10n ** 18n;
  if (fraction === 0n) return whole.toString();
  const text = fraction.toString().padStart(18, '0').replace(/0+$/, '');
  return `${whole}.${text}`;
}

