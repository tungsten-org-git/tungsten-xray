import { decodeFunctionResult, encodeFunctionData, toHex } from 'viem';
import type { Address, Hex } from 'viem';
import type { ChainConfig } from '../config.js';
import { decodeRevertData, errorMessage } from '../errors.js';
import { randomAddress, taxBps } from '../utils/index.js';
import type { JsonRpcClient, StateOverride } from '../rpc.js';
import type { DynamicTaxProbe, LiquidityFacts, SimulationFacts, TradeLegFacts } from '../types.js';
import { expectedBuyAmount, probeLimits } from './atomic-probes.js';
import { classifyHoneypot } from './honeypot.js';
import { tokenScannerSimulator } from './helper-artifact.generated.js';
import { chooseSimulationRoute, type SimulationRoute } from './route.js';
import {
  buildLeg,
  combineErrors,
  emptySimulationFacts,
  roundTripLossBps,
  setBaselineDynamicTax,
  summarizeLimits,
} from './common.js';

/** Disposable address for the injected helper. It has no code and no balance on mainnet. */
const ATOMIC_HELPER_ADDRESS: Address = '0x000000000000000000000000000000000000c0de';
const HELPER_BALANCE = 100n * 10n ** 18n;

export function atomicStatus(canBuy: boolean, canSell: boolean): 'COMPLETED' | 'PARTIAL' {
  return canBuy && canSell ? 'COMPLETED' : 'PARTIAL';
}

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
  sellReverted: boolean;
  sellAmount: bigint;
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

  // The wrapped native token is the quote asset on every route, so there is
  // no independent DEX pair to test. Redemption happens through withdraw(),
  // not a swap, and a fake "buy failed" finding would be wrong.
  if (inputs.token.toLowerCase() === inputs.chain.wrappedNative.toLowerCase()) {
    facts.simulatedAtBlock = inputs.blockNumber;
    facts.errors.push(
      'The wrapped native token is the quote asset for every route, so a DEX honeypot test is not applicable.',
    );
    facts.limitations.push(
      'Wrapped native tokens can be redeemed through withdraw(); this scan does not simulate a DEX buy and sell.',
    );
    return facts;
  }

  const route = chooseSimulationRoute(inputs.liquidity, inputs.chain, inputs.token);
  if (!route) {
    facts.errors.push('No supported direct-WETH pool is available for simulation.');
    facts.limitations.push('Pools quoted only in stablecoins are not traded; the engine needs a WETH route.');
    return facts;
  }

  facts.poolAddress = route.pool.address;
  facts.poolDex = route.pool.dex;
  facts.poolVersion = route.version;
  facts.quoteSymbol = route.quoteSymbol;
  facts.buyAmountEth = route.amountInEth;
  if (route.version === 'v3') {
    facts.limitations.push(
      'Concentrated-liquidity swaps have no fee-on-transfer router variant, so a V3 or Slipstream sell failure can be a routing limitation rather than a honeypot.',
    );
  }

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
  // Only a V2 sell that actually reverted proves a honeypot. A failed approval,
  // a bad quote or a failed balance read leaves the sell unproven, not closed.
  // V3 also fails this test because it has no fee-on-transfer swap variant.
  facts.honeypot = classifyHoneypot(
    route.version,
    baseline.canBuy,
    baseline.canSell,
    baseline.result.sellReverted,
  );
  // A simulation is complete only when both trade legs succeeded. Approval
  // success alone does not prove that the sell path works.
  facts.status = atomicStatus(baseline.canBuy, baseline.canSell);
  facts.roundTripLossBps = baseline.roundTripBps;
  facts.errors.push(...collectErrors(baseline));
  if (baseline.sellTaxBps !== null && baseline.sellTaxBps > 0) {
    facts.limitations.push(
      'The sell tax was measured with the fee-on-transfer-aware V2 swap. A positive tax is not proof of a honeypot.',
    );
  }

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

  // A single eth_call cannot persist a first sell into a second call. Report
  // the limitation instead of spending a buy probe that cannot prove anything.
  facts.cooldown = {
    probed: false,
    detected: false,
    reasons: [
      'Atomic mode cannot persist a first sell into a second call, so same-block cooldown traps are not proven here.',
    ],
  };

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
        // A failed buy means the sell was never reached. Keep it unknown so a
        // later probe cannot report a sell-block time bomb that was not proven.
        canSell: outcome.canBuy ? outcome.canSell : null,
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

  const lifecycle = encodeLifecycle(route, transferProbe);
  const data = lifecycle.data;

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
    functionName: lifecycle.functionName,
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
  const sell = buildLeg({
    attempted: decoded.buyOk,
    ok: decoded.sellOk,
    amountIn: decoded.sellAmount > 0n ? decoded.sellAmount : null,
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

function encodeLifecycle(
  route: SimulationRoute,
  transferProbe: bigint,
): {
  functionName: 'v2Lifecycle' | 'v3Lifecycle' | 'aerodromeLifecycle' | 'slipstreamLifecycle';
  data: Hex;
} {
  if (route.kind === 'aerodrome-v2') {
    return {
      functionName: 'aerodromeLifecycle',
      data: encodeFunctionData({
        abi: tokenScannerSimulator.abi,
        functionName: 'aerodromeLifecycle',
        args: [
          route.router,
          route.token,
          route.buyRoutes,
          route.sellRoutes,
          route.amountInWei,
          randomAddress(),
          transferProbe,
        ],
      }),
    };
  }
  if (route.kind === 'slipstream-v3') {
    return {
      functionName: 'slipstreamLifecycle',
      data: encodeFunctionData({
        abi: tokenScannerSimulator.abi,
        functionName: 'slipstreamLifecycle',
        args: [
          route.router,
          route.quoter as Address,
          route.weth,
          route.token,
          route.tickSpacing as number,
          route.amountInWei,
          randomAddress(),
          transferProbe,
        ],
      }),
    };
  }
  if (route.version === 'v2') {
    return {
      functionName: 'v2Lifecycle',
      data: encodeFunctionData({
        abi: tokenScannerSimulator.abi,
        functionName: 'v2Lifecycle',
        args: [
          route.router,
          route.token,
          route.buyPath,
          route.sellPath,
          route.amountInWei,
          randomAddress(),
          transferProbe,
        ],
      }),
    };
  }
  return {
    functionName: 'v3Lifecycle',
    data: encodeFunctionData({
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
    }),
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
