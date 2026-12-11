import { bps, maxOf, taxBps } from '../utils/index.js';
import type {
  DynamicTaxProbe,
  LimitProbe,
  SimulationFacts,
  TradeLegFacts,
} from '../types.js';

export function emptySimulationFacts(): SimulationFacts {
  return {
    status: 'UNAVAILABLE',
    mode: 'NONE',
    simulatedAtBlock: null,
    buyer: null,
    poolAddress: null,
    poolDex: null,
    poolVersion: null,
    quoteSymbol: null,
    buyAmountEth: null,
    buy: emptyLeg(),
    transfer: emptyLeg(),
    sell: emptyLeg(),
    roundTripLossBps: null,
    canBuy: null,
    canSell: null,
    honeypot: null,
    dynamicTax: {
      probed: false,
      changed: false,
      detonated: false,
      baselineSellTaxBps: null,
      maxBuyTaxBps: null,
      maxSellTaxBps: null,
      probes: [],
    },
    limits: {
      probed: false,
      maxTransactionDetected: false,
      maxWalletDetected: false,
      reasons: [],
      probes: [],
    },
    cooldown: {
      probed: false,
      detected: false,
      reasons: [],
    },
    errors: [],
    limitations: [],
  };
}

export function emptyLeg(): TradeLegFacts {
  return {
    attempted: false,
    ok: false,
    amountIn: null,
    expectedOut: null,
    actualOut: null,
    taxBps: null,
    gasUsed: null,
    error: null,
  };
}

export function buildLeg(args: {
  attempted: boolean;
  ok: boolean;
  amountIn: bigint | null;
  expectedOut: bigint | null;
  actualOut: bigint | null;
  gasUsed?: bigint | null;
  error?: string | null;
}): TradeLegFacts {
  const tax =
    args.expectedOut !== null && args.actualOut !== null && args.expectedOut > 0n
      ? taxBps(args.expectedOut, args.actualOut)
      : null;
  return {
    attempted: args.attempted,
    ok: args.ok,
    amountIn: args.amountIn !== null ? args.amountIn.toString() : null,
    expectedOut: args.expectedOut !== null ? args.expectedOut.toString() : null,
    actualOut: args.actualOut !== null ? args.actualOut.toString() : null,
    taxBps: tax,
    gasUsed: args.gasUsed !== undefined && args.gasUsed !== null ? args.gasUsed.toString() : null,
    error: args.error ?? null,
  };
}

export function setBaselineDynamicTax(
  facts: SimulationFacts,
  probes: DynamicTaxProbe[],
  baselineBuyTaxBps: number | null,
  baselineSellTaxBps: number | null,
): void {
  const maxBuy = maxOf([baselineBuyTaxBps, ...probes.map((probe) => probe.buyTaxBps)]);
  const maxSell = maxOf([baselineSellTaxBps, ...probes.map((probe) => probe.sellTaxBps)]);
  const detonated = probes.some((probe) => probe.canSell === false);
  const sellJump = maxSell !== null && baselineSellTaxBps !== null && maxSell - baselineSellTaxBps >= 1000;
  const buyJump = maxBuy !== null && baselineBuyTaxBps !== null && maxBuy - baselineBuyTaxBps >= 1000;
  facts.dynamicTax = {
    probed: probes.length > 0,
    changed: sellJump || buyJump || detonated,
    detonated,
    baselineSellTaxBps,
    maxBuyTaxBps: maxBuy,
    maxSellTaxBps: maxSell,
    probes,
  };
}

export function detectLimitReason(reason: string | null | undefined): 'maxTransaction' | 'maxWallet' | null {
  if (!reason) return null;
  const normalized = reason.replace(/[_-]+/g, ' ');
  if (/(max\s*wallet|wallet\s*(size|limit)|max\s*holding)/i.test(normalized)) return 'maxWallet';
  if (
    /(max\s*(tx|transaction|buy|sell|amount)|tx\s*limit|transfer\s*limit|exceeds?\s*(the\s*)?max|amount\s*too\s*(high|large)|over\s*(the\s*)?limit)/i.test(
      normalized,
    )
  ) {
    return 'maxTransaction';
  }
  return null;
}

export function summarizeLimits(probes: LimitProbe[], reasons: string[]): {
  maxTransactionDetected: boolean;
  maxWalletDetected: boolean;
} {
  let maxTransactionDetected = false;
  let maxWalletDetected = false;
  for (const probe of probes) {
    const kind = detectLimitReason(probe.reason);
    if (kind === 'maxTransaction') maxTransactionDetected = true;
    if (kind === 'maxWallet') maxWalletDetected = true;
  }
  for (const reason of reasons) {
    const kind = detectLimitReason(reason);
    if (kind === 'maxTransaction') maxTransactionDetected = true;
    if (kind === 'maxWallet') maxWalletDetected = true;
  }
  return { maxTransactionDetected, maxWalletDetected };
}

export function roundTripLossBps(amountIn: bigint, received: bigint): number | null {
  if (amountIn <= 0n) return null;
  return bps(amountIn, amountIn) - bps(received, amountIn) < 0 ? 0 : bps(amountIn - (received > amountIn ? amountIn : received), amountIn);
}

export function combineErrors(...values: Array<string | null | undefined>): string | null {
  const errors = values.filter((value): value is string => Boolean(value && value.trim().length > 0));
  return errors.length > 0 ? [...new Set(errors)].join('; ') : null;
}
