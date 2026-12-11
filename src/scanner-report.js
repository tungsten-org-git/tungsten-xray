/** Rendering for the Token Analysis report and its live partial view. */

import { copyButton, copyKindButton } from './clipboard.js';
import {
  durationText,
  lpHealth,
  metric,
  percent,
  rows,
  shortAddress,
  taxText,
  taxTone,
  text,
  tokenAmount,
  usd
} from './scanner-format.js';

const CAPABILITY_LABELS = {
  MINT: 'Mint supply',
  PAUSE_TRADING: 'Pause transfers',
  BLACKLIST: 'Blacklist wallets',
  CHANGE_TAXES: 'Change taxes',
  CHANGE_LIMITS: 'Change limits',
  TOGGLE_TRADING: 'Toggle trading',
  MUTATE_BALANCES: 'Rewrite balances',
  RESTORE_OWNER: 'Restore owner',
  UPGRADE: 'Upgrade logic',
  EXTERNAL_CALL: 'Arbitrary calls',
  SELFDESTRUCT: 'Selfdestruct'
};

const CAPABILITY_ORDER = [
  'MINT', 'PAUSE_TRADING', 'BLACKLIST', 'CHANGE_TAXES', 'CHANGE_LIMITS',
  'TOGGLE_TRADING', 'MUTATE_BALANCES', 'RESTORE_OWNER', 'UPGRADE',
  'EXTERNAL_CALL', 'SELFDESTRUCT'
];

const HOLDER_KIND_LABELS = {
  EOA: 'Wallet',
  CONTRACT: 'Contract',
  AMM_POOL: 'DEX pool',
  BURN: 'Burn',
  LOCKER: 'Locker',
  CEX: 'Exchange',
  TREASURY: 'Treasury',
  UNKNOWN: 'Unknown'
};

let currentReport = null;
let livePartialState = {};
let livePartialVisible = false;

function explorerBase(chainId) {
  return Number(chainId) === 8453 ? 'https://basescan.org' : 'https://etherscan.io';
}

function blockscoutBase(chainId) {
  return Number(chainId) === 8453 ? 'https://base.blockscout.com' : 'https://eth.blockscout.com';
}

function addressLink(address, copyDescription = 'address', chainId = 1) {
  if (!address) return '—';
  return '<span class="address-cell"><a class="accent-link" target="_blank" rel="noopener"'
    + ' href="' + explorerBase(chainId) + '/address/' + encodeURIComponent(address) + '"'
    + ' title="' + text(address) + '">' + text(shortAddress(address)) + ' ↗</a>'
    + copyButton(address, copyDescription + ' ' + shortAddress(address)) + '</span>';
}

function tokenExplorerLinks(report) {
  if (!report || !report.token || !report.token.address) return '';
  const address = report.token.address;
  const main = '<a class="accent-link" target="_blank" rel="noopener" href="'
    + explorerBase(report.chainId) + '/token/' + encodeURIComponent(address) + '">'
    + text(Number(report.chainId) === 8453 ? 'Basescan' : 'Etherscan') + ' ↗</a>';
  if (Number(report.chainId) !== 8453) return main;
  return main + '<span class="link-sep">·</span>'
    + '<a class="accent-link" target="_blank" rel="noopener" href="'
    + blockscoutBase(report.chainId) + '/token/' + encodeURIComponent(address) + '">Blockscout ↗</a>';
}

function holderTable(report) {
  const holders = report.holders;
  const aggregate = holders.aggregate;
  if (holders.coverage === 'unavailable' && !aggregate) {
    return '<div class="scan-notice">Holder data is unavailable for this scan. '
      + holders.limitations.map(text).join(' ') + '</div>';
  }

  const top = holders.holders.slice(0, 10);
  // Include burns or pools in the numerator and the result can pass 100%.
  // Use the concentration figure that excludes both.
  const concentration = Math.max(0, Math.min(100, Number(holders.concentration.top10ExcludingPoolsAndBurnsPercent) || 0));
  const rowsHtml = top.map(holder => {
    const label = holder.label || (holder.tags && holder.tags[0]) || HOLDER_KIND_LABELS[holder.kind] || '—';
    const kind = HOLDER_KIND_LABELS[holder.kind] || holder.kind;
    return '<tr>'
      + '<td>' + holder.rank + '</td>'
      + '<td>' + addressLink(holder.address, label + ' holder', report.chainId) + '</td>'
      + '<td><span class="kind-pill kind-' + text(String(holder.kind).toLowerCase()) + '">'
      + text(kind) + '</span></td>'
      + '<td>' + percent(holder.percentOfCirculating) + '</td>'
      + '<td>' + text(tokenAmount(holder.balance, report.token.decimals)) + '</td>'
      + '</tr>';
  }).join('');

  const aggregateNote = aggregate && aggregate.top10Percent != null
    ? '<p class="muted-note">Indexed top 10 hold <strong>' + percent(aggregate.top10Percent)
      + '</strong> of supply (GeckoTerminal; includes pools, locks and burns).</p>'
    : '';
  return '<div class="concentration-head"><span title="Pools, lockers and burn addresses are excluded">Top 10 concentration</span><strong>'
    + percent(holders.concentration.top10ExcludingPoolsAndBurnsPercent) + '</strong></div>'
    + '<p class="muted-note">Pools, lockers and burn addresses are excluded from this percentage.</p>'
    + '<div class="concentration-bar"><span style="width:' + concentration.toFixed(2) + '%"></span></div>'
    + '<div class="holder-stats">'
    + '<span><b>' + percent(holders.concentration.ownerPercentOfCirculating) + '</b> owner</span>'
    + '<span><b>' + percent(holders.concentration.pooledPercentOfCirculating) + '</b> in pools</span>'
    + '<span><b>' + percent(holders.concentration.burnedPercentOfTotal) + '</b> burned</span>'
    + '<span><b>' + text(holders.totalHolders == null ? '—' : holders.totalHolders) + '</b> indexed holders</span>'
    + '</div>'
    + aggregateNote
    + (top.length
      ? '<div class="table-scroll"><table class="data-table holder-table"><thead><tr>'
        + '<th>#</th><th>Holder</th><th>Type</th><th>% circulating</th><th>Balance</th>'
        + '</tr></thead><tbody>' + rowsHtml + '</tbody></table></div>'
        + '<p class="muted-note holder-mobile-note">Rank, type and balance are hidden on small screens; distribution percentages are shown.</p>'
      : '')
    + (holders.coverage === 'partial'
      ? '<p class="muted-note">Coverage is partial. ' + holders.limitations.map(text).join(' ') + '</p>'
      : '');
}

function lpSection(report) {
  const liquidity = report.liquidity;
  const primary = liquidity.primary;
  if (!primary) {
    return '<div class="scan-notice">No configured DEX pool was found. '
      + liquidity.limitations.map(text).join(' ') + '</div>';
  }

  const health = lpHealth(primary);
  const lpRows = [
    ['DEX', text(primary.dex)],
    ['Pair', addressLink(primary.address, 'liquidity pool address', report.chainId)],
    ['Quote', text(primary.quoteSymbol)],
    ['Liquidity', text(usd(primary.liquidityUsd))],
    ['Token in pool', percent(primary.tokenPercentOfSupply) + ' of supply'],
    ['LP burned', primary.lpBurnedPercent == null ? 'not applicable' : percent(primary.lpBurnedPercent)],
    ['LP locked', primary.version === 'v3' ? 'not applicable' : primary.lpLockedPercent == null ? 'not checked' : percent(primary.lpLockedPercent)],
    ['Price', primary.priceQuotePerToken == null ? '—' : text(primary.priceQuotePerToken.toPrecision(6)) + ' ' + text(primary.quoteSymbol) + ' per token']
  ];
  const lpRowsHtml = primary.lpHolders && primary.lpHolders.length
    ? '<div class="table-scroll"><table class="data-table"><thead><tr><th>LP holder</th><th>Kind</th><th>% LP</th></tr></thead><tbody>'
      + primary.lpHolders.slice(0, 6).map(holder =>
        '<tr><td>' + addressLink(holder.address, 'LP holder address', report.chainId) + '</td><td>' + text(holder.kind) + '</td><td>'
        + percent(holder.percent) + '</td></tr>'
      ).join('') + '</tbody></table></div>'
    : '';

  return '<div class="lp-head"><span class="health-chip tone-' + health.tone + '">' + text(health.label)
    + '</span><span class="muted-note">' + text(health.detail) + '</span></div>'
    + rows(lpRows)
    + lpRowsHtml
    + (liquidity.pools.length > 1
      ? '<p class="muted-note">' + (liquidity.pools.length - 1) + ' more pool(s) were found. The most liquid pool is shown above.</p>'
      : '')
    + (liquidity.limitations.length
      ? '<details class="scan-details"><summary>Liquidity notes (' + liquidity.limitations.length + ')</summary><ul>'
        + liquidity.limitations.map(note => '<li>' + text(note) + '</li>').join('') + '</ul></details>'
      : '');
}

function summaryText(report) {
  const simulation = report.simulation;
  const honeypot = simulation.honeypot === true ? 'YES' : simulation.honeypot === false ? 'No' : 'Not proven';
  return [
    (report.token.name || 'Unknown token') + ' (' + (report.token.symbol || '?') + ')',
    report.token.address,
    'Grade ' + report.grade + ' · Risk ' + report.riskScore + '/100 · '
      + String(report.verdict || '').replace(/_/g, ' ') + ' · ' + report.confidence + ' confidence',
    'Buy tax: ' + taxText(simulation.buy.taxBps)
      + ' · Sell tax: ' + taxText(simulation.sell.taxBps)
      + ' · Transfer tax: ' + taxText(simulation.transfer.taxBps)
      + ' · Honeypot: ' + honeypot,
    '',
    ...(report.summary || [])
  ].join('\n');
}

/** Resolve the payload for the report-level copy controls. */
export function copyPayload(kind) {
  if (!currentReport) return '';
  if (kind === 'json') return JSON.stringify(currentReport, null, 2);
  if (kind === 'summary') return summaryText(currentReport);
  return '';
}

export function resetLivePartial() {
  currentReport = null;
  livePartialState = {};
  livePartialVisible = false;
}

export function renderReport(report) {
  const target = document.getElementById('scannerReport');
  if (!target) return;
  currentReport = report;

  const simulation = report.simulation;
  const verdict = String(report.verdict || '').replace(/_/g, ' ');
  const grade = String(report.grade || '?').toUpperCase();
  const name = report.token.name || 'Unknown token';
  const symbol = report.token.symbol ? ' (' + report.token.symbol + ')' : '';
  const simulationReady = simulation.status !== 'UNAVAILABLE';
  const buySub = simulation.buy.attempted ? (simulation.buy.ok ? 'buy succeeded' : 'buy failed') : 'not attempted';
  const sellSub = simulation.sell.attempted ? (simulation.sell.ok ? 'sell succeeded' : 'sell failed') : 'not attempted';
  const transferSub = simulation.transfer.attempted
    ? (simulation.transfer.ok ? 'transfer succeeded' : 'transfer failed')
    : 'not attempted';
  const honeypotValue = simulation.honeypot === true ? 'YES' : simulation.honeypot === false ? 'No' : 'Not proven';
  const honeypotTone = simulation.honeypot === true ? 'bad' : simulation.honeypot === false ? 'good' : 'neutral';
  const modeLabel = simulation.mode === 'STATE_OVERRIDE'
    ? 'atomic eth_call simulation'
    : simulation.mode === 'FORK' ? 'fork simulation' : 'no simulation';

  const findingsHtml = report.findings.length
    ? report.findings.map(finding => {
      const severity = String(finding.severity).toLowerCase();
      const evidence = (finding.evidence || []).map(item => '<li>' + text(item) + '</li>').join('');
      return '<details class="finding sev-' + severity + '"' + (severity === 'critical' || severity === 'high' ? ' open' : '') + '>'
        + '<summary><span class="severity sev-' + severity + '">' + text(finding.severity) + '</span>'
        + '<span class="finding-title">' + text(finding.title) + '</span>'
        + '<span class="finding-conf">' + text(finding.confidence) + ' confidence</span></summary>'
        + '<p>' + text(finding.description) + '</p>'
        + (finding.recommendation ? '<p class="finding-rec"><strong>What to check:</strong> ' + text(finding.recommendation) + '</p>' : '')
        + (evidence ? '<details class="evidence"><summary>Evidence (' + finding.evidence.length + ')</summary><ul>' + evidence + '</ul></details>' : '')
        + '</details>';
    }).join('')
    : '<p class="muted-note">No findings were raised from the available data.</p>';

  const ownership = report.ownership;
  const presented = CAPABILITY_ORDER
    .filter(key => ownership.capabilities && ownership.capabilities[key] && ownership.capabilities[key].present)
    .map(key => {
      const capability = ownership.capabilities[key];
      const functions = (capability.functions || []).join(', ');
      return '<span class="cap-pill" title="' + text(functions) + '">' + text(CAPABILITY_LABELS[key] || key) + '</span>';
    });
  const hidden = report.contract.hiddenPrivilegedSelectors || [];
  const proxy = report.contract.proxy;
  const verification = report.contract.verification;
  const creator = report.contract.creation ? report.contract.creation.deployer : null;
  const ownershipRows = [
    ...(creator ? [['Creator', addressLink(creator, 'creator address', report.chainId)]] : []),
    ['Owner', addressLink(ownership.owner, 'owner address', report.chainId)],
    ['Owner type', text(ownership.ownerKind)],
    ['Owner holding', percent(ownership.ownerTokenPercent) + ' of total supply'],
    ['Paused', ownership.paused == null ? 'unknown' : ownership.paused ? 'yes' : 'no'],
    ['Pending owner', addressLink(ownership.pendingOwner, 'pending owner address', report.chainId)],
    ['Proxy', proxy.isProxy ? text(proxy.pattern) : 'no proxy detected'],
    ['Implementation', addressLink(proxy.implementation, 'proxy implementation address', report.chainId)],
    ['Proxy admin', addressLink(proxy.admin, 'proxy admin address', report.chainId)],
    ['Verification', text(verification.status) + ' · ' + text(verification.provider)],
    ['Source files', text(verification.sourceFileCount)]
  ];

  const dataSources = 'RPC: ' + (report.dataSources.rpc || []).join(', ')
    + ' · Blockscout: ' + (report.dataSources.blockscout || 'off')
    + ' · Sourcify: ' + (report.dataSources.sourcify || 'off')
    + ' · Etherscan: ' + (report.dataSources.etherscan ? 'on' : 'off');

  target.innerHTML = [
    '<section class="scan-hero grade-' + text(grade.toLowerCase()) + '">',
    '<div class="grade-badge">' + text(grade) + '</div>',
    '<div class="scan-hero-main">',
    '<div class="scan-token-name">' + text(name) + '<span>' + text(symbol) + '</span></div>',
    '<div class="scan-token-address">' + addressLink(report.token.address, 'token contract address', report.chainId)
      + '<span class="token-explorers">' + tokenExplorerLinks(report) + '</span></div>',
    '<div class="scan-verdict-line"><span class="verdict-chip">' + text(verdict) + '</span>'
      + '<strong>' + text(report.riskScore) + '/100</strong> · ' + text(report.confidence) + ' confidence</div>',
    '</div>',
    '<div class="scan-hero-meta">Block ' + text(report.blockNumber) + '<br>' + text(durationText(report.durationMs)) + '</div>',
    '</section>',
    '<div class="report-actions">'
      + '<span class="muted-note">Copy this report</span>'
      + copyKindButton('summary', 'Copy plain-English summary', 'Copy summary')
      + copyKindButton('json', 'Copy full JSON report', 'Copy JSON')
      + '</div>',
    '<div class="scan-summary card"><h3>Plain-English summary</h3><ul>'
      + report.summary.map(line => '<li>' + text(line) + '</li>').join('') + '</ul></div>',
    '<div class="metric-grid">',
    metric('Buy tax', taxText(simulation.buy.taxBps), buySub, taxTone(simulation.buy.taxBps)),
    metric('Sell tax', taxText(simulation.sell.taxBps), sellSub, taxTone(simulation.sell.taxBps)),
    metric('Transfer tax', taxText(simulation.transfer.taxBps), transferSub, taxTone(simulation.transfer.taxBps)),
    metric('Honeypot', honeypotValue, modeLabel + ' · ' + simulation.status.toLowerCase(), honeypotTone),
    '</div>',
    simulationReady ? '' : '<div class="scan-notice">The atomic trade simulation did not complete. Tax and honeypot results are not proven. '
      + (simulation.errors || []).map(text).join(' ') + '</div>',
    '<div class="report-grid">',
    '<div class="report-card"><h3>Ownership, proxy and verification</h3>' + rows(ownershipRows) + '</div>',
    '<div class="report-card"><h3>Privileged powers</h3><div class="cap-list">'
      + (presented.length ? presented.join('') : '<span class="muted-note">No privileged mutators were detected.</span>')
      + '</div>'
      + (hidden.length
        ? '<p class="scan-warning">' + hidden.length + ' privileged selector(s) appear in bytecode but not in the verified ABI.</p>'
        : '')
      + '<p class="muted-note">Owner controls are not automatically malicious. Check who controls the owner and whether it is a timelock or multisig.</p></div>',
    '</div>',
    '<div class="report-card"><h3>Top holders</h3>' + holderTable(report) + '</div>',
    '<div class="report-card"><h3>Liquidity health</h3>' + lpSection(report) + '</div>',
    '<div class="report-card"><h3>Findings (' + report.findings.length + ')</h3>' + findingsHtml + '</div>',
    '<details class="scan-details"><summary>Data sources and limitations (' + report.limitations.length + ')</summary>'
      + '<p class="muted-note">' + text(dataSources) + '</p>'
      + (report.limitations.length ? '<ul>' + report.limitations.map(note => '<li>' + text(note) + '</li>').join('') + '</ul>' : '')
      + '<p class="muted-note">Generated ' + text(new Date(report.generatedAt).toLocaleString()) + '. Automated on-chain evidence, not financial advice.</p>'
      + '</details>'
  ].join('');

  target.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

export function renderLivePartial(partial, activeScanAddress, chainId = 1) {
  if (!partial) return;
  livePartialState = { ...livePartialState, ...partial };
  const target = document.getElementById('scannerReport');
  if (!target) return;
  const metadata = livePartialState.metadata;
  if (!metadata) return;

  const simulation = livePartialState.simulation;
  const holdersReady = Boolean(livePartialState.holders);
  const name = metadata.name || 'Unknown token';
  const symbol = metadata.symbol ? ' <span>(' + text(metadata.symbol) + ')</span>' : '';
  const buySub = simulation
    ? (simulation.buy && simulation.buy.attempted ? (simulation.buy.ok ? 'buy succeeded' : 'buy failed') : 'not attempted')
    : 'measuring…';
  const sellSub = simulation
    ? (simulation.sell && simulation.sell.attempted ? (simulation.sell.ok ? 'sell succeeded' : 'sell failed') : 'not attempted')
    : 'measuring…';
  const transferSub = simulation
    ? (simulation.transfer && simulation.transfer.attempted ? (simulation.transfer.ok ? 'transfer succeeded' : 'transfer failed') : 'not attempted')
    : 'measuring…';
  const honeypotValue = simulation
    ? (simulation.honeypot === true ? 'YES' : simulation.honeypot === false ? 'No' : 'Not proven')
    : 'measuring…';
  const honeypotTone = simulation
    ? (simulation.honeypot === true ? 'bad' : simulation.honeypot === false ? 'good' : 'neutral')
    : 'neutral';
  const stageNote = holdersReady
    ? 'Top holders and source analysis are ready. Building the full report now.'
    : simulation
      ? 'Taxes and honeypot are ready. Top holders and source analysis are still loading.'
      : 'Tax simulation is running in parallel with source, holders and liquidity.';

  target.innerHTML = '<div class="scan-live">'
    + '<div class="scan-live-head"><span class="scanner-spinner" aria-hidden="true"></span>'
    + '<strong>Live results</strong><span class="muted-note">Full report follows automatically</span></div>'
    + '<div class="scan-live-token">'
    + '<div class="scan-live-name">' + text(name) + symbol + '</div>'
    + '<div class="scan-live-address">' + addressLink(activeScanAddress, 'token contract address', chainId) + '</div>'
    + '<div class="muted-note">Block ' + text(livePartialState.blockNumber || '—') + '</div>'
    + '</div>'
    + '<div class="metric-grid">'
    + metric('Buy tax', simulation ? taxText(simulation.buy.taxBps) : '…', buySub, simulation ? taxTone(simulation.buy.taxBps) : 'neutral')
    + metric('Sell tax', simulation ? taxText(simulation.sell.taxBps) : '…', sellSub, simulation ? taxTone(simulation.sell.taxBps) : 'neutral')
    + metric('Transfer tax', simulation ? taxText(simulation.transfer.taxBps) : '…', transferSub, simulation ? taxTone(simulation.transfer.taxBps) : 'neutral')
    + metric('Honeypot', honeypotValue, simulation ? 'atomic eth_call simulation' : 'atomic simulation', honeypotTone)
    + '</div>'
    + '<p class="muted-note scan-live-note">' + text(stageNote) + '</p>'
    + '</div>';

  if (!livePartialVisible) {
    livePartialVisible = true;
    target.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }
}
