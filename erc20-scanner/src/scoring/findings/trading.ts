import type { Confidence, Finding, SimulationFacts } from '../../types.js';
import { maxOf } from '../../utils/index.js';
import type { AddFinding, FindingInputs } from './types.js';

export function addTradingFindings(
  inputs: FindingInputs,
  add: AddFinding,
  simulationConfidence: Confidence,
): void {
  const { simulation } = inputs;
  // ---------------------------------------------------------------- honeypot
  if (simulation.honeypot === true) {
    add({
      id: 'HONEYPOT_CONFIRMED',
      category: 'HONEYPOT',
      severity: 'CRITICAL',
      confidence: simulationConfidence,
      title: 'Honeypot: the token can be bought but not sold',
      description:
        'A complete buy, approve, transfer and sell cycle was executed. The buy succeeded and the sell failed. Tokens bought through this pool cannot be converted back to ETH.',
      evidence: [
        `Buy: ${simulation.buy.ok ? 'succeeded' : 'failed'}`,
        `Sell: ${simulation.sell.ok ? 'succeeded' : 'failed'}${simulation.sell.error ? ` (${simulation.sell.error})` : ''}`,
        `Simulation mode: ${simulation.mode} at block ${simulation.simulatedAtBlock ?? 'unknown'}`,
      ],
      recommendation: 'Do not buy this token. A sell block is the defining feature of a honeypot.',
    });
  } else if (simulation.canBuy === false && simulation.status !== 'UNAVAILABLE') {
    add({
      id: 'BUY_BLOCKED',
      category: 'HONEYPOT',
      severity: 'HIGH',
      confidence: simulationConfidence,
      title: 'Buying through the main pool fails',
      description:
        'The simulation could not buy the token from the deepest pool. Trading may be disabled, the pool may be drained, or the router path may be blocked for new wallets.',
      evidence: [simulation.buy.error ?? 'The buy transaction reverted without a decoded reason.'],
      recommendation: 'Do not buy until you can reproduce a successful buy from a fresh wallet.',
    });
  }

  if (simulation.transfer.attempted && simulation.transfer.ok === false) {
    add({
      id: 'TRANSFER_BLOCKED',
      category: 'HONEYPOT',
      severity: 'HIGH',
      confidence: simulationConfidence,
      title: 'Plain wallet-to-wallet transfers fail',
      description:
        'The token was bought, but a transfer to another wallet failed. A token that blocks ordinary transfers cannot be used or sold normally.',
      evidence: [simulation.transfer.error ?? 'The transfer reverted without a decoded reason.'],
      recommendation: 'Do not buy a token that cannot be transferred between wallets.',
    });
  }

  if (simulation.errors.some((error) => /approv/i.test(error))) {
    add({
      id: 'APPROVE_BLOCKED',
      category: 'HONEYPOT',
      severity: 'MEDIUM',
      confidence: simulationConfidence,
      title: 'Router approval fails',
      description:
        'The token did not accept an allowance for the router. Without an allowance the token cannot be sold through a DEX.',
      evidence: simulation.errors.filter((error) => /approve/i.test(error)).slice(0, 3),
      recommendation: 'Check the approve function and any owner-only trading gate.',
    });
  }

  // --------------------------------------------------------------- taxes
  if (simulation.dynamicTax.detonated) {
    add({
      id: 'TAX_TIME_BOMB',
      category: 'TRADING_TAX',
      severity: 'CRITICAL',
      confidence: simulation.dynamicTax.probes.some((probe) => probe.canSell === false) ? 'HIGH' : 'MEDIUM',
      title: 'Tax time-bomb: selling stops after a block or time trigger',
      description:
        'The baseline sell worked. A later block or timestamp made the sell fail. This is a delayed trap, not a stable trading rule.',
      evidence: probeEvidence(simulation),
      recommendation: 'Do not buy a token whose sell path changes at a later block or time.',
    });
  } else if (simulation.dynamicTax.changed) {
    add({
      id: 'TAX_CHANGES_OVER_TIME',
      category: 'TRADING_TAX',
      severity: 'HIGH',
      confidence: simulation.dynamicTax.probes.length > 0 ? 'MEDIUM' : 'LOW',
      title: 'Trading tax changes with block or time',
      description:
        'The measured sell or buy tax was different in a later block or timestamp. Variable taxes make the quoted price unreliable and are a common exit-scam pattern.',
      evidence: probeEvidence(simulation),
      recommendation: 'Treat the current tax as temporary. Check the code for a block-number or timestamp trigger.',
    });
  }

  const sellTax = maxOf([simulation.sell.taxBps, simulation.dynamicTax.maxSellTaxBps]);
  if (sellTax !== null) {
    const severity = taxSeverity(sellTax, 'sell');
    if (severity) {
      add({
        id: 'SELL_TAX',
        category: 'TRADING_TAX',
        severity,
        confidence: simulationConfidence,
        title: `Sell tax measured at ${(sellTax / 100).toFixed(2)}%`,
        description:
          'The sell returned less than the pool quote. The difference is taken on every exit and can make a profitable position impossible.',
        evidence: taxEvidence(simulation, 'sell', sellTax),
        recommendation: 'Compare the tax with the advertised fee and check whether the owner can raise it.',
      });
    }
  }

  const buyTax = maxOf([simulation.buy.taxBps, simulation.dynamicTax.maxBuyTaxBps]);
  if (buyTax !== null) {
    const severity = taxSeverity(buyTax, 'buy');
    if (severity) {
      add({
        id: 'BUY_TAX',
        category: 'TRADING_TAX',
        severity,
        confidence: simulationConfidence,
        title: `Buy tax measured at ${(buyTax / 100).toFixed(2)}%`,
        description: 'The buy delivered fewer tokens than the pool quote. The difference is taken on entry.',
        evidence: taxEvidence(simulation, 'buy', buyTax),
        recommendation: 'Check whether the buy tax is bounded in the code.',
      });
    }
  }

  const transferTax = simulation.transfer.taxBps;
  if (transferTax !== null) {
    const severity = transferTaxSeverity(transferTax);
    if (severity) {
      add({
        id: 'TRANSFER_TAX',
        category: 'TRADING_TAX',
        severity,
        confidence: simulationConfidence,
        title: `Transfer tax measured at ${(transferTax / 100).toFixed(2)}%`,
        description:
          'A plain wallet-to-wallet transfer delivered fewer tokens than were sent. This tax applies whenever the token moves outside a DEX trade, so it can trap value in ordinary transfers.',
        evidence: [
          `Expected transfer output: ${simulation.transfer.expectedOut ?? 'unknown'}`,
          `Actual transfer output: ${simulation.transfer.actualOut ?? 'unknown'}`,
          `Measured transfer tax: ${(transferTax / 100).toFixed(2)}%`,
        ],
        recommendation:
          'Check whether the transfer tax is bounded in the code and whether the owner can raise it.',
      });
    }
  }

  if (simulation.limits.maxTransactionDetected) {
    add({
      id: 'MAX_TRANSACTION_LIMIT',
      category: 'TRADING_LIMIT',
      severity: 'MEDIUM',
      confidence: 'HIGH',
      title: 'Maximum transaction size is enforced',
      description:
        'A larger test trade reverted with a limit message. A low cap can stop large wallets from exiting in one transaction.',
      evidence: simulation.limits.reasons.slice(0, 4),
      recommendation: 'Check the cap against the pool size before you size a position.',
    });
  }

  if (simulation.limits.maxWalletDetected) {
    add({
      id: 'MAX_WALLET_LIMIT',
      category: 'TRADING_LIMIT',
      severity: 'MEDIUM',
      confidence: 'HIGH',
      title: 'Maximum wallet size is enforced',
      description:
        'A test trade reverted with a wallet-size limit message. A holder above the cap can be forced to sell in small pieces or not at all.',
      evidence: simulation.limits.reasons.slice(0, 4),
      recommendation: 'Check the cap and whether the owner can lower it later.',
    });
  }

  if (simulation.cooldown.detected) {
    add({
      id: 'SELL_COOLDOWN',
      category: 'TRADING_LIMIT',
      severity: 'HIGH',
      confidence: 'HIGH',
      title: 'A second sell is blocked',
      description:
        'A repeat sell from the same wallet reverted. Cooldown guards trap wallets that try to exit quickly and are used to slow down detected bots and real holders alike.',
      evidence: simulation.cooldown.reasons.slice(0, 3),
      recommendation: 'Test your own exit path. Treat fast exits as unreliable.',
    });
  }

  if (simulation.roundTripLossBps !== null && simulation.roundTripLossBps >= 3000 && sellTax === null) {
    add({
      id: 'ROUND_TRIP_LOSS',
      category: 'TRADING_TAX',
      severity: 'MEDIUM',
      confidence: simulationConfidence,
      title: `A round trip loses ${(simulation.roundTripLossBps / 100).toFixed(2)}%`,
      description: 'Buying and immediately selling returned much less ETH than it cost.',
      evidence: [`Round-trip loss: ${(simulation.roundTripLossBps / 100).toFixed(2)}%`],
      recommendation: 'Check fees, price impact and the pool depth.',
    });
  }

}
function transferTaxSeverity(bps: number): Finding['severity'] | null {
  if (bps >= 5000) return 'CRITICAL';
  if (bps >= 2000) return 'HIGH';
  if (bps >= 1000) return 'MEDIUM';
  if (bps >= 500) return 'INFO';
  return null;
}

function taxSeverity(bps: number, side: 'buy' | 'sell'): Finding['severity'] | null {
  if (side === 'sell') {
    if (bps >= 5000) return 'CRITICAL';
    if (bps >= 2000) return 'HIGH';
    if (bps >= 1000) return 'MEDIUM';
    if (bps >= 500) return 'INFO';
    return null;
  }
  if (bps >= 5000) return 'HIGH';
  if (bps >= 2000) return 'MEDIUM';
  if (bps >= 1000) return 'INFO';
  return null;
}

/** Evidence must match the number in the title. If the highest tax came from a
 * deep probe, cite that probe; the baseline leg has different outputs. */
function taxEvidence(
  simulation: SimulationFacts,
  side: 'buy' | 'sell',
  measuredBps: number,
): string[] {
  const leg = side === 'sell' ? simulation.sell : simulation.buy;
  if (leg.taxBps === measuredBps) {
    return [
      `Expected ${side} output: ${leg.expectedOut ?? 'unknown'}`,
      `Actual ${side} output: ${leg.actualOut ?? 'unknown'}`,
      `Measured tax: ${(measuredBps / 100).toFixed(2)}% at the baseline block`,
    ];
  }
  const probes = simulation.dynamicTax.probes.filter((probe) =>
    side === 'sell' ? probe.sellTaxBps === measuredBps : probe.buyTaxBps === measuredBps,
  );
  const probe = probes[probes.length - 1];
  const when = probe
    ? [
        probe.offsetBlocks > 0 ? `+${probe.offsetBlocks} blocks` : null,
        probe.offsetSeconds > 0 ? `+${probe.offsetSeconds}s` : null,
      ]
        .filter(Boolean)
        .join(' / ') || 'baseline block'
    : 'a deep probe';
  const baseline = side === 'sell' ? simulation.sell.taxBps : simulation.buy.taxBps;
  return [
    `Highest measured ${side} tax: ${(measuredBps / 100).toFixed(2)}% at ${when}`,
    `Baseline ${side} tax: ${baseline === null ? 'unknown' : `${(baseline / 100).toFixed(2)}%`}`,
    `At ${when}: buy ${formatBps(probe?.buyTaxBps ?? null)}, sell ${formatBps(probe?.sellTaxBps ?? null)}`,
  ];
}

function probeEvidence(simulation: SimulationFacts): string[] {
  const evidence = simulation.dynamicTax.probes
    .slice(0, 6)
    .map((probe) => {
      const when = [
        probe.offsetBlocks > 0 ? `+${probe.offsetBlocks} blocks` : null,
        probe.offsetSeconds > 0 ? `+${probe.offsetSeconds}s` : null,
      ]
        .filter(Boolean)
        .join(' / ');
      return `${when || 'baseline'}: buy ${formatBps(probe.buyTaxBps)}, sell ${formatBps(probe.sellTaxBps)}, can sell ${probe.canSell === null ? 'unknown' : probe.canSell ? 'yes' : 'no'}`;
    });
  if (simulation.dynamicTax.baselineSellTaxBps !== null) {
    evidence.unshift(`Baseline sell tax: ${(simulation.dynamicTax.baselineSellTaxBps / 100).toFixed(2)}%`);
  }
  return evidence;
}

function formatBps(value: number | null): string {
  return value === null ? 'unknown' : `${(value / 100).toFixed(2)}%`;
}
