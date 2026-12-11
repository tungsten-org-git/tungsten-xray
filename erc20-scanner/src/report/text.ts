import pc from 'picocolors';
import type { Finding, ScanReport, Severity, TradeLegFacts } from '../types.js';
import { formatPercent, formatUsd, shortAddress, truncate } from '../utils/index.js';

export interface RenderOptions {
  color?: boolean;
  maxEvidence?: number;
  showLimitations?: boolean;
}

const SEVERITY_ORDER: Severity[] = ['CRITICAL', 'HIGH', 'MEDIUM', 'INFO'];

/** Renders a human-readable report. The same data is available in the JSON output. */
export function renderReport(report: ScanReport, options: RenderOptions = {}): string {
  const paint = resolvePaint(options.color);
  const lines: string[] = [];
  const tokenLabel = report.token.name ?? 'Unknown token';
  const symbol = report.token.symbol ? ` (${report.token.symbol})` : '';

  lines.push('');
  lines.push(paint.bold(`Token Risk Report — ${tokenLabel}${symbol}`));
  lines.push(paint.dim('─'.repeat(72)));
  lines.push(`Address   ${report.token.address}`);
  lines.push(`Chain     ${report.chainName} (id ${report.chainId}) at block ${report.blockNumber}`);
  lines.push(`Decimals  ${report.token.decimals ?? 'unknown'}   Supply  ${report.token.totalSupply ?? 'unknown'}`);
  lines.push(`Generated ${report.generatedAt}   Duration ${(report.durationMs / 1000).toFixed(1)}s`);
  lines.push('');

  const verdictColor =
    report.verdict === 'DANGEROUS'
      ? paint.red
      : report.verdict === 'HIGH_RISK'
        ? paint.red
        : report.verdict === 'CAUTION'
          ? paint.yellow
          : report.verdict === 'LOW_RISK' || report.verdict === 'SAFE'
            ? paint.green
            : paint.dim;
  lines.push(
    `Trading   ${verdictColor(paint.bold(report.verdict))}   Score ${report.riskScore}/100   Grade ${report.grade}   Confidence ${report.confidence}`,
  );
  if (report.blueChip) {
    lines.push(`Blue-chip ${paint.green('VERIFIED')}   ${report.blueChip.name} (${report.blueChip.symbol})`);
    lines.push(`          ${report.blueChip.note}`);
  }
  lines.push(
    `Powers    ${report.centralization.level}   Admin exposure ${report.centralization.score}/100 (raw ${report.centralization.rawScore}, maturity -${report.centralization.mitigation})`,
  );
  lines.push(`Maturity  ${report.maturity.tier}   Stability ${report.maturity.score}/100`);
  lines.push('');

  lines.push(paint.bold('Summary'));
  for (const sentence of report.summary) lines.push(`  • ${sentence}`);
  lines.push('');

  lines.push(paint.bold(`Findings (${report.findings.length})`));
  lines.push(paint.dim('  The primary grade uses TRADING findings only. CENTRALIZATION findings are shown separately.'));
  if (report.findings.length === 0) {
    lines.push(paint.dim('  No findings were raised from the available data.'));
  } else {
    const grouped = SEVERITY_ORDER.map((severity) => ({
      severity,
      items: report.findings.filter((finding) => finding.severity === severity),
    })).filter((group) => group.items.length > 0);

    for (const group of grouped) {
      lines.push('');
      lines.push(`  ${severityLabel(group.severity, paint)}`);
      for (const finding of group.items) {
        lines.push(`    ${paint.bold(finding.title)} ${paint.dim(`[${finding.area}] [${finding.id}] confidence ${finding.confidence}`)}`);
        lines.push(...wrap(finding.description, 4, 108));
        const evidence = finding.evidence.slice(0, options.maxEvidence ?? 5);
        for (const item of evidence) {
          lines.push(paint.dim(`      - ${truncate(item, 220)}`));
        }
        lines.push(`      ${paint.cyan('Action:')} ${finding.recommendation}`);
        lines.push('');
      }
    }
  }

  lines.push(paint.bold('Trade simulation'));
  lines.push(`  Mode      ${report.simulation.mode}   Status ${report.simulation.status}`);
  lines.push(`  Block     ${report.simulation.simulatedAtBlock ?? 'unknown'}`);
  lines.push(
    `  Pool      ${report.simulation.poolDex ?? 'unknown'} ${report.simulation.poolAddress ? shortAddress(report.simulation.poolAddress) : ''} ${report.simulation.poolVersion ? `(${report.simulation.poolVersion})` : ''}`,
  );
  lines.push(`  Notional  ${report.simulation.buyAmountEth ?? 'unknown'} ETH`);
  lines.push(`  Buy       ${renderLeg(report.simulation.buy, paint)}`);
  lines.push(`  Transfer  ${renderLeg(report.simulation.transfer, paint)}`);
  lines.push(`  Sell      ${renderLeg(report.simulation.sell, paint)}`);
  if (report.simulation.dynamicTax.probed) {
    lines.push(
      `  Tax probes ${report.simulation.dynamicTax.probes.length}   changed ${report.simulation.dynamicTax.changed}   detonated ${report.simulation.dynamicTax.detonated}`,
    );
  }
  if (report.simulation.cooldown.probed) {
    lines.push(`  Cooldown  ${report.simulation.cooldown.detected ? paint.red('detected') : 'not detected'}`);
  }
  if (report.simulation.limits.probed) {
    lines.push(
      `  Limits    max transaction ${report.simulation.limits.maxTransactionDetected}   max wallet ${report.simulation.limits.maxWalletDetected}`,
    );
  }
  lines.push('');

  lines.push(paint.bold('Contract powers and ownership'));
  lines.push(
    `  Admin exposure ${report.centralization.level} (${report.centralization.score}/100 after ${report.centralization.mitigation} points of maturity mitigation; raw ${report.centralization.rawScore}/100)`,
  );
  lines.push(
    `  Owner ${report.ownership.owner ?? 'unknown'} (${report.ownership.ownerKind})   Deployer ${report.contract.creation.deployer ?? 'unknown'}`,
  );
  const capabilities = Object.entries(report.ownership.capabilities)
    .filter(([, value]) => value.present)
    .map(([key]) => key);
  lines.push(`  Capabilities ${capabilities.length > 0 ? capabilities.join(', ') : 'none detected'}`);
  for (const note of report.centralization.notes) lines.push(paint.dim(`    - ${note}`));
  lines.push(
    `  Maturity ${report.maturity.tier} (${report.maturity.score}/100)   Age ${report.maturity.ageDays === null ? 'unknown' : `${report.maturity.ageDays} days`}   Pools ${report.maturity.poolCount}   Holders ${report.maturity.holderCount ?? 'unknown'}`,
  );
  for (const mitigation of report.maturity.mitigations) lines.push(paint.dim(`    + ${mitigation}`));
  if (report.contract.proxy.isProxy) {
    lines.push(
      `  Proxy ${report.contract.proxy.pattern} implementation ${report.contract.proxy.implementation ?? 'unknown'}`,
    );
  }
  lines.push('');

  lines.push(paint.bold('Holders'));
  if (report.holders.coverage === 'unavailable') {
    lines.push(`  ${paint.dim('Holder data is unavailable.')}`);
  } else {
    lines.push(
      `  Top 10 ${formatPercent(report.holders.concentration.top10ExcludingPoolsAndBurnsPercent)} of circulating (pools, lockers and burns excluded)   owner ${formatPercent(report.holders.concentration.ownerPercentOfCirculating)}   burned ${formatPercent(report.holders.concentration.burnedPercentOfTotal)} of total`,
    );
    for (const holder of report.holders.holders.slice(0, 5)) {
      lines.push(
        `    #${holder.rank} ${holder.address} ${(Number(holder.balance) / 10 ** (report.token.decimals ?? 18)).toFixed(4)} (${holder.kind}${holder.label ? `: ${holder.label}` : ''}) ${formatPercent(holder.percentOfCirculating)} of circulating`,
      );
    }
  }
  lines.push('');

  lines.push(paint.bold('Liquidity'));
  if (report.liquidity.pools.length === 0) {
    lines.push(`  ${paint.dim('No configured DEX pool was found.')}`);
  } else {
    lines.push(`  Total ${formatUsd(report.liquidity.totalLiquidityUsd)} across ${report.liquidity.pools.length} pool(s)`);
    for (const pool of report.liquidity.pools.slice(0, 4)) {
      lines.push(
        `    ${pool.dex} ${shortAddress(pool.address)} ${formatUsd(pool.liquidityUsd)}  LP burned ${formatPercent(pool.lpBurnedPercent ?? 0)} locked ${formatPercent(pool.lpLockedPercent ?? 0)}`,
      );
    }
  }
  lines.push('');

  lines.push(paint.bold('Contract'));
  lines.push(
    `  Verification ${report.contract.verification.status} (${report.contract.verification.provider})   code ${report.contract.bytecode.codeSize} bytes   source files ${report.contract.verification.sourceFileCount}`,
  );
  lines.push(
    `  Functions ${report.contract.functions.length}   hidden privileged selectors ${report.contract.hiddenPrivilegedSelectors.length}`,
  );
  lines.push(
    `  Bytecode selfdestruct ${report.contract.bytecode.hasSelfdestruct} delegatecall ${report.contract.bytecode.hasDelegatecall} tx.origin ${report.contract.bytecode.usesOrigin} block.number ${report.contract.bytecode.usesBlockNumber}`,
  );
  lines.push('');

  if (options.showLimitations !== false) {
    lines.push(paint.bold('Limitations'));
    if (report.limitations.length === 0) lines.push(paint.dim('  None recorded.'));
    for (const limitation of report.limitations.slice(0, 14)) {
      lines.push(paint.dim(`  - ${limitation}`));
    }
    lines.push('');
  }

  lines.push(paint.dim(`Data sources: RPC ${report.dataSources.rpc.join(', ')}`));
  lines.push(
    paint.dim(
      `              Blockscout ${report.dataSources.blockscout ?? 'off'} | Sourcify ${report.dataSources.sourcify} | Etherscan ${report.dataSources.etherscan ? 'on' : 'off'}`,
    ),
  );
  lines.push('');
  lines.push(paint.dim('This report is automated evidence, not financial advice. Verify critical findings yourself.'));

  return `${lines.join('\n')}\n`;
}

function renderLeg(leg: TradeLegFacts, paint: ReturnType<typeof resolvePaint>): string {
  if (!leg.attempted) return paint.dim('not attempted');
  const status = leg.ok ? paint.green('ok') : paint.red('failed');
  const parts = [`${status}`];
  if (leg.amountIn) parts.push(`in ${leg.amountIn}`);
  if (leg.expectedOut) parts.push(`expected ${leg.expectedOut}`);
  if (leg.actualOut) parts.push(`actual ${leg.actualOut}`);
  if (leg.taxBps !== null) parts.push(`tax ${(leg.taxBps / 100).toFixed(2)}%`);
  if (leg.error) parts.push(paint.red(truncate(leg.error, 160)));
  return parts.join('   ');
}

function severityLabel(severity: Severity, paint: ReturnType<typeof resolvePaint>): string {
  const label = `[${severity}]`;
  if (severity === 'CRITICAL') return paint.red(paint.bold(label));
  if (severity === 'HIGH') return paint.red(label);
  if (severity === 'MEDIUM') return paint.yellow(label);
  return paint.dim(label);
}

function resolvePaint(color: boolean | undefined): {
  bold: (value: string) => string;
  dim: (value: string) => string;
  red: (value: string) => string;
  yellow: (value: string) => string;
  green: (value: string) => string;
  cyan: (value: string) => string;
} {
  if (color === false) {
    const identity = (value: string): string => value;
    return { bold: identity, dim: identity, red: identity, yellow: identity, green: identity, cyan: identity };
  }
  return {
    bold: pc.bold,
    dim: pc.dim,
    red: pc.red,
    yellow: pc.yellow,
    green: pc.green,
    cyan: pc.cyan,
  };
}

function wrap(text: string, indent: number, width: number): string[] {
  const prefix = ' '.repeat(indent);
  const words = text.split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let current = prefix;
  for (const word of words) {
    if (current.length + word.length + 1 > width && current.trim().length > 0) {
      lines.push(current);
      current = prefix;
    }
    current += current.trim().length === 0 ? word : ` ${word}`;
  }
  if (current.trim().length > 0) lines.push(current);
  return lines;
}

export function summarizeFindingsForJson(findings: Finding[]): Array<{ id: string; severity: Severity; title: string }> {
  return findings.map((finding) => ({ id: finding.id, severity: finding.severity, title: finding.title }));
}
