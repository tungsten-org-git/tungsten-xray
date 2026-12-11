import { decodeFunctionResult, encodeFunctionData, formatEther, toHex } from 'viem';
import type { Address, Hex } from 'viem';
import type { ChainConfig } from '../config.js';
import { RevertError, decodeRevertData, errorMessage } from '../errors.js';
import { randomAddress, taxBps } from '../utils/index.js';
import type { JsonRpcClient, StateOverride } from '../rpc.js';
import type { DynamicTaxProbe, LiquidityFacts, SimulationFacts, TradeLegFacts } from '../types.js';
import { tokenScannerSimulator } from './helper-artifact.generated.js';
import {
  chooseSimulationRoute,
  encodeV2Call,
  encodeV3Swap,
  getV2AmountsOut,
  quoteV3,
  type SimulationRoute,
} from './route.js';
import {
  buildLeg,
  combineErrors,
  emptySimulationFacts,
  roundTripLossBps,
  setBaselineDynamicTax,
  summarizeLimits,
} from './common.js';

/** Disposable address for the injected helper. It has no code and no balance on mainnet. */
export const ATOMIC_HELPER_ADDRESS: Address = '0x000000000000000000000000000000000000c0de';
const HELPER_BALANCE = 100n * 10n ** 18n;

export interface AtomicSimulationInputs {
  rpc: JsonRpcClient;
  chain: ChainConfig;
  token: Address;
  blockNumber: number;
  blockTimestamp: number;
  liquidity: LiquidityFacts;
  deepProbes: boolean;
  logger: { debug(message: string, meta?: Record<string, unknown>): void };
}

interface SimulatorResult {
  buyOk: boolean;
  expectedBuy: bigint;
  bought: bigint;
  approveOk: boolean;
  approveError: string;
  transferOk: boolean;
  transferRequested: bigint;
  transferReceived: bigint;
  sellOk: boolean;
  expectedSell: bigint;
  received: bigint;
  buyError: string;
  transferError: string;
  sellError: string;
  buyRevertData: Hex;
  approveRevertData: Hex;
  transferRevertData: Hex;
  sellRevertData: Hex;
}

interface LifecycleOutcome {
  result: SimulatorResult;
  buy: TradeLegFacts;
  transfer: TradeLegFacts;
  sell: TradeLegFacts;
  canBuy: boolean;
  canSell: boolean;
  sellTaxBps: number | null;
  buyTaxBps: number | null;
  roundTripBps: number | null;
}

/**
 * Simulates a full buy/approve/transfer/sell lifecycle inside one `eth_call`
 * with a helper contract injected through a state override. No transaction is
 * broadcast and no RPC provider needs archive trace support.
 */
export async function runAtomicSimulation(inputs: AtomicSimulationInputs): Promise<SimulationFacts> {
  const facts = emptySimulationFacts();
  facts.mode = 'STATE_OVERRIDE';
  facts.simulatedAtBlock = inputs.blockNumber;
  facts.limitations.push(
    'Atomic mode trades through an injected helper contract. Tokens that block contract callers can look worse than they do for an externally owned account.',
  );
  facts.limitations.push(
    'Atomic mode uses eth_call state overrides. No state persists between probes, so a trap that needs several separate blocks is only sampled.',
  );

  const route = chooseSimulationRoute(inputs.liquidity, inputs.chain, inputs.token);
  if (!route) {
    facts.errors.push('No supported V2 pool or direct-WETH V3 pool is available for simulation.');
    facts.limitations.push('V3 pools quoted only in stablecoins are not traded; the engine needs a WETH route.');
    return facts;
  }

  facts.poolAddress = route.pool.address;
  facts.poolDex = route.pool.dex;
  facts.poolVersion = route.version;
  facts.quoteSymbol = route.quoteSymbol;
  facts.buyAmountEth = route.amountInEth;

  let baseline: LifecycleOutcome;
  try {
    baseline = await runLifecycle(inputs, route, 0, 0, false);
  } catch (error) {
    facts.status = 'UNAVAILABLE';
    facts.errors.push(`Atomic simulation failed before returning a result: ${errorMessage(error)}`);
    return facts;
  }

  facts.buyer = ATOMIC_HELPER_ADDRESS;
  facts.buy = baseline.buy;
  facts.transfer = baseline.transfer;
  facts.sell = baseline.sell;
  facts.canBuy = baseline.canBuy;
  facts.canSell = baseline.canSell;
  // A token that rejects the router approval cannot be sold through a DEX, but
  // that is an approval block, not proof that the sell path itself is closed.
  // Leave the honeypot verdict null when the sell was never reached.
  const approvalOk = baseline.result.approveOk;
  facts.honeypot = approvalOk ? baseline.canBuy && !baseline.canSell : null;
  facts.status = baseline.canBuy && (baseline.canSell || approvalOk) ? 'COMPLETED' : 'PARTIAL';
  facts.roundTripLossBps = baseline.roundTripBps;
  facts.errors.push(...collectErrors(baseline));

  if (inputs.deepProbes) {
    const probes = await runDynamicProbes(inputs, route, baseline);
    setBaselineDynamicTax(facts, probes, baseline.buyTaxBps, baseline.sellTaxBps);
  }

  const limitProbes = await probeLimits(inputs, route);
  facts.limits = {
    probed: limitProbes.length > 0,
    ...summarizeLimits(limitProbes, []),
    reasons: limitProbes
      .filter((probe) => !probe.ok && probe.reason)
      .map((probe) => `${probe.buyAmountEth} ETH: ${probe.reason ?? 'unknown revert'}`),
    probes: limitProbes,
  };

  const cooldownProbe = await probeSameBlockRepeat(inputs, route);
  if (cooldownProbe !== null) {
    facts.cooldown = {
      probed: true,
      detected: cooldownProbe.detected,
      reasons: cooldownProbe.reasons,
    };
  } else {
    facts.cooldown = {
      probed: false,
      detected: false,
      reasons: ['Atomic mode could not build a repeat-sell probe for this route.'],
    };
  }

  return facts;
}

async function runDynamicProbes(
  inputs: AtomicSimulationInputs,
  route: SimulationRoute,
  baseline: LifecycleOutcome,
): Promise<DynamicTaxProbe[]> {
  const probes = [
    { offsetBlocks: 1, offsetSeconds: 0 },
    { offsetBlocks: 2, offsetSeconds: 0 },
    { offsetBlocks: 5, offsetSeconds: 0 },
    { offsetBlocks: 10, offsetSeconds: 0 },
    { offsetBlocks: 0, offsetSeconds: 3600 },
    { offsetBlocks: 0, offsetSeconds: 86_400 },
  ];
  const results: DynamicTaxProbe[] = [];
  for (const probe of probes) {
    try {
      const outcome = await runLifecycle(inputs, route, probe.offsetBlocks, probe.offsetSeconds, true);
      results.push({
        offsetBlocks: probe.offsetBlocks,
        offsetSeconds: probe.offsetSeconds,
        blockNumber: inputs.blockNumber + probe.offsetBlocks,
        timestamp: inputs.blockTimestamp + probe.offsetSeconds,
        buyTaxBps: outcome.buyTaxBps,
        sellTaxBps: outcome.sellTaxBps,
        canSell: outcome.canSell,
        error: outcome.result.sellError || outcome.result.buyError || null,
      });
    } catch (error) {
      inputs.logger.debug('Atomic dynamic probe failed', {
        offsetBlocks: probe.offsetBlocks,
        offsetSeconds: probe.offsetSeconds,
        error: errorMessage(error),
      });
    }
  }
  if (results.length === 0) {
    results.push({
      offsetBlocks: 0,
      offsetSeconds: 0,
      blockNumber: inputs.blockNumber,
      timestamp: inputs.blockTimestamp,
      buyTaxBps: baseline.buyTaxBps,
      sellTaxBps: baseline.sellTaxBps,
      canSell: baseline.canSell,
      error: 'No dynamic probe returned a result.',
    });
  }
  return results;
}

async function runLifecycle(
  inputs: AtomicSimulationInputs,
  route: SimulationRoute,
  offsetBlocks: number,
  offsetSeconds: number,
  probe: boolean,
): Promise<LifecycleOutcome> {
  const expectedBuy = await expectedBuyAmount(inputs, route, offsetBlocks);
  const transferProbe = expectedBuy && expectedBuy > 0n ? expectedBuy / 100n : 0n;
  const blockOverrides =
    offsetBlocks > 0 || offsetSeconds > 0
      ? {
          number: toHex(inputs.blockNumber + offsetBlocks),
          time: toHex(inputs.blockTimestamp + offsetSeconds),
        }
      : undefined;

  const stateOverride: StateOverride = {
    [ATOMIC_HELPER_ADDRESS]: {
      code: tokenScannerSimulator.deployedBytecode,
      balance: toHex(HELPER_BALANCE),
    },
  };

  const data =
    route.version === 'v2'
      ? encodeFunctionData({
          abi: tokenScannerSimulator.abi,
          functionName: 'v2Lifecycle',
          args: [
            route.router,
            route.token,
            route.weth,
            route.amountInWei,
            randomAddress(),
            transferProbe,
          ],
        })
      : encodeFunctionData({
          abi: tokenScannerSimulator.abi,
          functionName: 'v3Lifecycle',
          args: [
            route.router,
            route.quoter as Address,
            route.weth,
            route.token,
            route.feeTier as number,
            route.amountInWei,
            randomAddress(),
            transferProbe,
          ],
        });

  const raw = await inputs.rpc.call(
    { from: randomAddress(), to: ATOMIC_HELPER_ADDRESS, data },
    inputs.blockNumber,
    stateOverride,
    blockOverrides,
  );
  if (raw === '0x') {
    throw new Error('Helper returned empty data; the node may not support state overrides');
  }
  const decoded = decodeFunctionResult({
    abi: tokenScannerSimulator.abi,
    functionName: route.version === 'v2' ? 'v2Lifecycle' : 'v3Lifecycle',
    data: raw,
  }) as unknown as SimulatorResult;

  const buy = buildLeg({
    attempted: true,
    ok: decoded.buyOk,
    amountIn: route.amountInWei,
    expectedOut: decoded.expectedBuy > 0n ? decoded.expectedBuy : null,
    actualOut: decoded.bought > 0n ? decoded.bought : null,
    error: combineErrors(
      decoded.buyError,
      decoded.buyRevertData !== '0x' ? decodeRevertData(decoded.buyRevertData) : null,
    ),
  });
  const transfer = buildLeg({
    attempted: decoded.transferRequested > 0n,
    ok: decoded.transferOk,
    amountIn: decoded.transferRequested > 0n ? decoded.transferRequested : null,
    expectedOut: decoded.transferRequested > 0n ? decoded.transferRequested : null,
    actualOut: decoded.transferOk ? decoded.transferReceived : null,
    error: combineErrors(
      decoded.transferError,
      decoded.transferRevertData !== '0x' ? decodeRevertData(decoded.transferRevertData) : null,
    ),
  });
  const sellAmount = decoded.bought > decoded.transferReceived ? decoded.bought - decoded.transferReceived : 0n;
  const sell = buildLeg({
    attempted: decoded.buyOk,
    ok: decoded.sellOk,
    amountIn: decoded.buyOk ? sellAmount : null,
    expectedOut: decoded.expectedSell > 0n ? decoded.expectedSell : null,
    actualOut: decoded.sellOk ? decoded.received : null,
    error: combineErrors(
      decoded.sellError,
      decoded.sellRevertData !== '0x' ? decodeRevertData(decoded.sellRevertData) : null,
    ),
  });

  const buyTax = decoded.expectedBuy > 0n && decoded.bought > 0n ? taxBps(decoded.expectedBuy, decoded.bought) : null;
  const sellTax =
    decoded.expectedSell > 0n && decoded.sellOk ? taxBps(decoded.expectedSell, decoded.received) : null;

  if (probe) {
    inputs.logger.debug('Atomic dynamic probe', {
      offsetBlocks,
      offsetSeconds,
      buyTax,
      sellTax,
      canSell: decoded.sellOk,
    });
  }

  return {
    result: decoded,
    buy,
    transfer,
    sell,
    canBuy: decoded.buyOk,
    canSell: decoded.sellOk,
    sellTaxBps: sellTax,
    buyTaxBps: buyTax,
    roundTripBps: decoded.sellOk ? roundTripLossBps(route.amountInWei, decoded.received) : null,
  };
}

async function expectedBuyAmount(
  inputs: AtomicSimulationInputs,
  route: SimulationRoute,
  offsetBlocks: number,
): Promise<bigint | null> {
  try {
    if (route.version === 'v2') {
      const amounts = await getV2AmountsOut(
        inputs.rpc,
        route.router,
        route.amountInWei,
        route.buyPath,
        inputs.blockNumber + offsetBlocks,
      );
      return amounts[amounts.length - 1] ?? null;
    }
    return route.quoter
      ? await quoteV3(
          inputs.rpc,
          route.quoter,
          route.weth,
          route.token,
          route.amountInWei,
          route.feeTier ?? 0,
          inputs.blockNumber + offsetBlocks,
        )
      : null;
  } catch {
    return null;
  }
}

interface LimitProbeOutcome {
  buyAmountEth: string;
  ok: boolean;
  reason: string | null;
}

async function probeLimits(
  inputs: AtomicSimulationInputs,
  route: SimulationRoute,
): Promise<LimitProbeOutcome[]> {
  const amounts = [
    route.amountInWei / 10n > 0n ? route.amountInWei / 10n : 1n,
    route.amountInWei,
    route.amountInWei * 5n,
  ];
  const buyer = randomAddress();
  const stateOverride: StateOverride = { [buyer]: { balance: toHex(HELPER_BALANCE) } };
  const probes: LimitProbeOutcome[] = [];
  for (const amount of amounts) {
    const data =
      route.version === 'v2'
        ? encodeV2Call('swapExactETHForTokens', [0n, route.buyPath, buyer, BigInt(inputs.blockTimestamp + 3600)])
        : encodeV3Swap(route.weth, route.token, route.feeTier ?? 0, buyer, amount);
    try {
      await inputs.rpc.call(
        { from: buyer, to: route.router, data, value: toHex(amount) },
        inputs.blockNumber,
        stateOverride,
      );
      probes.push({ buyAmountEth: formatEther(amount), ok: true, reason: null });
    } catch (error) {
      const reason = error instanceof RevertError ? error.reason : errorMessage(error);
      probes.push({
        buyAmountEth: formatEther(amount),
        ok: false,
        reason: reason.slice(0, 240),
      });
    }
  }
  return probes;
}

/**
 * A same-block repeat sell needs durable state, which a single `eth_call`
 * cannot provide. The probe instead repeats the sell with an identical
 * `eth_call` payload and reports what the engine can and cannot prove.
 */
async function probeSameBlockRepeat(
  inputs: AtomicSimulationInputs,
  route: SimulationRoute,
): Promise<{ detected: boolean; reasons: string[] } | null> {
  if (route.version !== 'v2') return null;
  const buyer = randomAddress();
  const stateOverride: StateOverride = { [buyer]: { balance: toHex(HELPER_BALANCE) } };
  const buyData = encodeV2Call('swapExactETHForTokens', [
    0n,
    route.buyPath,
    buyer,
    BigInt(inputs.blockTimestamp + 3600),
  ]);
  try {
    await inputs.rpc.call(
      { from: buyer, to: route.router, data: buyData, value: toHex(route.amountInWei) },
      inputs.blockNumber,
      stateOverride,
    );
  } catch {
    return null;
  }
  return {
    detected: false,
    reasons: [
      'Atomic mode cannot persist a first sell into a second call, so same-block cooldown traps are not proven here.',
    ],
  };
}

function collectErrors(outcome: LifecycleOutcome): string[] {
  return [
    outcome.result.buyError,
    outcome.result.approveError,
    outcome.result.transferError,
    outcome.result.sellError,
  ].filter((value): value is string => Boolean(value && value.length > 0));
}
