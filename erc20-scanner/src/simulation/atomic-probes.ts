import { formatEther, toHex } from 'viem';
import { RevertError, errorMessage } from '../errors.js';
import type { StateOverride } from '../rpc.js';
import type { LimitProbe } from '../types.js';
import { randomAddress } from '../utils/index.js';
import type { AtomicSimulationInputs } from './atomic.js';
import {
  encodeV2Call,
  encodeV3Swap,
  getAerodromeAmountsOut,
  getV2AmountsOut,
  quoteV3,
  type SimulationRoute,
} from './route.js';

const PROBE_BALANCE = 100n * 10n ** 18n;

/** Quote the buy leg at the baseline or a probed block. */
export async function expectedBuyAmount(
  inputs: AtomicSimulationInputs,
  route: SimulationRoute,
  offsetBlocks: number,
): Promise<bigint | null> {
  try {
    if (route.kind === 'aerodrome-v2') {
      const amounts = await getAerodromeAmountsOut(
        inputs.rpc,
        route.router,
        route.amountInWei,
        route.buyRoutes,
        inputs.blockNumber + offsetBlocks,
      );
      return amounts[amounts.length - 1] ?? null;
    }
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

/** Size ladder that looks for transaction and wallet limits. */
export async function probeLimits(
  inputs: AtomicSimulationInputs,
  route: SimulationRoute,
): Promise<LimitProbe[]> {
  const amounts = [
    route.amountInWei / 10n > 0n ? route.amountInWei / 10n : 1n,
    route.amountInWei,
    route.amountInWei * 5n,
  ];
  const probeBuyer = randomAddress();
  const stateOverride: StateOverride = { [probeBuyer]: { balance: toHex(PROBE_BALANCE) } };
  const probes: LimitProbe[] = [];
  for (const amount of amounts) {
    const data =
      route.version === 'v2'
        ? encodeV2Call('swapExactETHForTokens', [0n, route.buyPath, probeBuyer, BigInt(inputs.blockTimestamp + 3600)])
        : encodeV3Swap(route.weth, route.token, route.feeTier ?? 0, probeBuyer, amount);
    try {
      await inputs.rpc.call(
        { from: probeBuyer, to: route.router, data, value: toHex(amount) },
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
