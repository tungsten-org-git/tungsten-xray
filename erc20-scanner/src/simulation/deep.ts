import type { Abi, Address } from 'viem';
import type { ChainConfig } from '../config.js';
import { errorMessage } from '../errors.js';
import type { Logger } from '../logger.js';
import type { LiquidityFacts, SimulationFacts } from '../types.js';
import { withTimeout } from '../utils/index.js';
import {
  emptySimulationFacts,
  roundTripLossBps,
  setBaselineDynamicTax,
  summarizeLimits,
} from './common.js';
import { startFork, type ForkSession } from './fork.js';
import { classifyHoneypot } from './honeypot.js';
import {
  executeApprove,
  executeBuy,
  executeSell,
  executeTransfer,
  expectedBuy,
  expectedSell,
  payoutReceived,
  readBlacklistStatus,
  type ForkWallet,
} from './fork-trades.js';
import { probeForkLimits, probeSameBlockSell, runDynamicForkProbes } from './fork-probes.js';
import { chooseSimulationRoute, readTokenBalance, type SimulationRoute } from './route.js';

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
    facts.errors.push('No supported direct-WETH pool is available for fork simulation.');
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
  if (route.version === 'v3') {
    facts.limitations.push(
      'Concentrated-liquidity swaps have no fee-on-transfer router variant, so a V3 or Slipstream sell failure can be a routing limitation rather than a honeypot.',
    );
  }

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
    // The sell never ran, so the honeypot verdict stays unknown (null).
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
    // Only an on-chain reverted V2 sell proves a honeypot. V3 has no
    // supporting-fee swap, so its revert can be a routing limitation. A failed
    // approval, a send error or an unmeasurable payout is not proof either.
    facts.honeypot = classifyHoneypot(route.version, facts.canBuy === true, sell.leg.ok, sell.reverted);
    if (route.version === 'v2' && facts.sell.taxBps !== null && facts.sell.taxBps > 0) {
      facts.limitations.push(
        'The sell tax was measured with the fee-on-transfer-aware V2 swap. A positive tax is not proof of a honeypot.',
      );
    }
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
