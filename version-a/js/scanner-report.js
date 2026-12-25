/** Rendering for the Token Analysis report and its live partial view. */

import { copyButton, copyKindButton } from './clipboard.js';
import { canCopyImage } from './share-card.js';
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

const AREA_LABELS = {
  TRADING: 'Trading & Rug Pull',
  CENTRALIZATION: 'Contract Powers & Centralization',
  QUALITY: 'Data Quality'
};

const CENTRALIZATION_TONE = {
  MINIMAL: 'good',
  LOW: 'good',
  MODERATE: 'warn',
  ELEVATED: 'warn',
  HIGH: 'bad'
};

const MATURITY_TONE = {
  NEW: 'neutral',
  EMERGING: 'warn',
  ESTABLISHED: 'good',
  MATURE: 'good'
};

function verdictTone(verdict) {
  const value = String(verdict || '').toUpperCase();
  if (value === 'SAFE') return 'good';
  if (value === 'CAUTION') return 'warn';
  if (value === 'DANGER') return 'bad';
  return 'neutral';
}

function centralizationTone(level) {
  return CENTRALIZATION_TONE[level] || 'neutral';
}

function maturityTone(tier) {
  return MATURITY_TONE[tier] || 'neutral';
}

function capabilityLabels(keys) {
  return (keys || []).map(key => CAPABILITY_LABELS[key] || key);
}

const CHAIN_PILLS = { 1: 'ETHEREUM', 56: 'BSC', 8453: 'BASE' };
const CHAIN_SLUGS = { 1: 'ethereum', 56: 'bsc', 8453: 'base' };
const EXPLORER_NAMES = { 1: 'Etherscan', 56: 'BscScan', 8453: 'Basescan' };

function shareUrl(report) {
  try {
    const url = new URL(location.href);
    const params = new URLSearchParams();
    params.set('tab', 'scanner');
    params.set('chain', CHAIN_SLUGS[Number(report.chainId)] || 'ethereum');
    // A demo address is not a contract. Share the sample, never a fake scan.
    if (report.demo) params.set('demo', String(report.demo));
    else params.set('token', report.token.address);
    url.search = params.toString();
    url.hash = '';
    return url.toString();
  } catch {
    return '';
  }
}

function blueChipNote(report) {
  if (!report.blueChip) return '';
  const anomaly = report.tradingSafety && report.tradingSafety.anomaly;
  return '<div class="blue-chip-note">'
    + '<p>' + text(report.blueChip.note) + '</p>'
    + (anomaly
      ? '<p class="scan-warning">The live simulation found a trading anomaly, so the blue-chip SAFE / A override was not applied. The verified address badge is still shown.</p>'
      : '')
    + '</div>';
}

function axisCards(report) {
  const trading = report.tradingSafety || { score: report.riskScore, verdict: report.verdict };
  const centralization = report.centralization;
  if (!centralization) return '';
  const standard = centralization.standardPowers && centralization.standardPowers.length
    ? capabilityLabels(centralization.standardPowers).join(', ')
    : 'No standard admin powers detected';
  const tradingValue = String(trading.verdict || '').replace(/_/g, ' ') + ' · ' + trading.score + '/100';
  const powerValue = centralization.level + ' · ' + centralization.score + '/100';
  return '<div class="axis-grid">'
    + '<div class="axis-card tone-' + verdictTone(trading.verdict) + '">'
    + '<div class="axis-label">Trading & Rug Safety</div>'
    + '<div class="axis-value" data-copy="' + text(tradingValue) + '">' + text(tradingValue) + '</div>'
    + '<div class="axis-sub">Honeypot, taxes, transfer limits and liquidity</div>'
    + '</div>'
    + '<div class="axis-card tone-' + centralizationTone(centralization.level) + '">'
    + '<div class="axis-label">Contract Powers & Centralization</div>'
    + '<div class="axis-value" data-copy="' + text(powerValue) + '">' + text(powerValue) + '</div>'
    + '<div class="axis-sub">' + text(standard) + '</div>'
    + '</div>'
    + '</div>';
}

function centralizationCard(report) {
  const centralization = report.centralization;
  if (!centralization) {
    return '<div class="report-card"><h3>Contract Powers & Centralization</h3><p class="muted-note">Not available in this report.</p></div>';
  }
  const caps = (centralization.capabilities || []).map(key =>
    '<span class="cap-pill" title="' + text((report.ownership.capabilities[key] && report.ownership.capabilities[key].functions || []).join(', ')) + '">'
    + text(CAPABILITY_LABELS[key] || key) + '</span>'
  ).join('');
  const hidden = report.contract.hiddenPrivilegedSelectors || [];
  return '<div class="report-card centralization-card">'
    + '<h3>Contract Powers & Centralization</h3>'
    + '<div class="axis-inline"><span class="health-chip tone-' + centralizationTone(centralization.level) + '">'
    + text(centralization.level) + '</span><strong>' + text(centralization.score) + '/100</strong>'
    + '<span class="muted-note">admin exposure · raw ' + text(centralization.rawScore)
    + ' · maturity −' + text(centralization.mitigation) + '</span></div>'
    + '<div class="cap-list">' + (caps || '<span class="muted-note">No mint, freeze, pause or upgrade powers detected.</span>') + '</div>'
    + '<ul class="scan-note-list">' + (centralization.notes || []).map(note => '<li>' + text(note) + '</li>').join('') + '</ul>'
    + (hidden.length
      ? '<p class="scan-warning">' + hidden.length + ' privileged selector(s) appear in bytecode but not in the verified ABI.</p>'
      : '')
    + '<p class="muted-note">This is a separate axis. Standard issuer controls are disclosed here and do not lower the trading-safety grade.</p>'
    + '</div>';
}

function maturityCard(report) {
  const maturity = report.maturity;
  if (!maturity) {
    return '<div class="report-card"><h3>Stability & Maturity</h3><p class="muted-note">Not available in this report.</p></div>';
  }
  const age = maturity.ageDays == null
    ? 'unknown'
    : maturity.ageDays >= 365
      ? (maturity.ageDays / 365).toFixed(1) + ' years'
      : maturity.ageDays + ' days';
  const holderCount = maturity.holderCount == null
    ? 'unknown'
    : Number(maturity.holderCount).toLocaleString('en-US');
  return '<div class="report-card maturity-card">'
    + '<h3>Stability & Maturity</h3>'
    + '<div class="axis-inline"><span class="health-chip tone-' + maturityTone(maturity.tier) + '">'
    + text(maturity.tier) + '</span><strong>' + text(maturity.score) + '/100</strong>'
    + '<span class="muted-note">stability score</span></div>'
    + rows([
      ['Age', text(age)],
      ['Active pools', text(maturity.poolCount)],
      ['Total liquidity', text(usd(maturity.liquidityUsd))],
      ['Holders', text(holderCount)]
    ])
    + (maturity.mitigations.length
      ? '<p class="muted-note">Mitigating factors: ' + maturity.mitigations.map(text).join(', ') + '.</p>'
      : '')
    + ((maturity.notes || []).length
      ? '<p class="muted-note">' + maturity.notes.map(text).join(' ') + '</p>'
      : '')
    + '<p class="muted-note">Age, pool depth and holder breadth lower the centralization score. They never cancel a honeypot or an excessive tax.</p>'
    + '</div>';
}

function findingCard(finding) {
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
}

function findingsSections(report) {
  const areas = ['TRADING', 'CENTRALIZATION', 'QUALITY'];
  const sections = areas.map(area => {
    const items = report.findings.filter(finding => (finding.area || 'TRADING') === area);
    if (!items.length) return '';
    const open = area === 'QUALITY' ? '' : ' open';
    const note = area === 'CENTRALIZATION'
      ? '<p class="muted-note">Shown for transparency. These findings do not drive the primary grade.</p>'
      : '';
    return '<details class="finding-group"' + open + '><summary><span class="finding-group-title">'
      + text(AREA_LABELS[area]) + ' (' + items.length + ')</span></summary>'
      + note + items.map(findingCard).join('') + '</details>';
  }).join('');
  return sections || '<p class="muted-note">No findings were raised from the available data.</p>';
}

let currentReport = null;
let livePartialState = {};
let livePartialVisible = false;

function explorerBase(chainId) {
  if (Number(chainId) === 8453) return 'https://basescan.org';
  if (Number(chainId) === 56) return 'https://bscscan.com';
  return 'https://etherscan.io';
}

function blockscoutBase(chainId) {
  return Number(chainId) === 8453 ? 'https://base.blockscout.com' : 'https://eth.blockscout.com';
}

function explorerName(chainId) {
  return EXPLORER_NAMES[Number(chainId)] || 'explorer';
}

function addressLink(address, copyDescription = 'address', chainId = 1) {
  if (!address) return '—';
  // The address text is the copy target; the small arrow keeps the explorer link.
  return '<span class="address-cell" data-copy="' + text(address) + '">'
    + '<span class="copy-address" data-copy="' + text(address) + '"'
    + ' title="Click to copy ' + text(address) + '">' + text(shortAddress(address)) + '</span>'
    + '<a class="accent-link address-explorer" target="_blank" rel="noopener"'
    + ' href="' + explorerBase(chainId) + '/address/' + encodeURIComponent(address) + '"'
    + ' title="Open on ' + text(explorerName(chainId)) + '">↗</a>'
    + copyButton(address, copyDescription + ' ' + shortAddress(address)) + '</span>';
}

/** Demo reports use synthetic addresses, so they must not link to an explorer. */
function reportAddressLink(report, address, copyDescription = 'address') {
  if (!address) return '—';
  if (report.demo) {
    return '<span class="demo-address copy-address" data-copy="' + text(address) + '"'
      + ' title="Synthetic demo address — click to copy">'
      + text(shortAddress(address)) + '</span>';
  }
  return addressLink(address, copyDescription, report.chainId);
}

function tokenExplorerLinks(report) {
  if (!report || !report.token || !report.token.address) return '';
  // Demo addresses have no explorer page.
  if (report.demo) return '';
  const address = report.token.address;
  const main = '<a class="accent-link" target="_blank" rel="noopener" href="'
    + explorerBase(report.chainId) + '/token/' + encodeURIComponent(address) + '">'
    + text(EXPLORER_NAMES[Number(report.chainId)] || 'Explorer') + ' ↗</a>';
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
      + '<td data-copy="' + text(holder.address) + '">' + reportAddressLink(report, holder.address, label + ' holder') + '</td>'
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
    ['Pair', reportAddressLink(report, primary.address, 'liquidity pool address')],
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
        '<tr><td data-copy="' + text(holder.address) + '">' + reportAddressLink(report, holder.address, 'LP holder address') + '</td><td>' + text(holder.kind) + '</td><td>'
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
  const centralization = report.centralization;
  return [
    (report.token.name || 'Unknown token') + ' (' + (report.token.symbol || '?') + ')',
    report.token.address,
    report.blueChip ? 'Verified blue-chip asset: ' + report.blueChip.name + ' (' + report.blueChip.symbol + ')' : '',
    'Trading safety: ' + String(report.verdict || '').replace(/_/g, ' ')
      + ' · ' + report.riskScore + '/100 · Grade ' + report.grade + ' · ' + report.confidence + ' confidence',
    centralization
      ? 'Contract powers: ' + centralization.level + ' · ' + centralization.score + '/100 admin exposure'
      : '',
    'Buy tax: ' + taxText(simulation.buy.taxBps)
      + ' · Sell tax: ' + taxText(simulation.sell.taxBps)
      + ' · Transfer tax: ' + taxText(simulation.transfer.taxBps)
      + ' · Honeypot: ' + honeypot,
    '',
    ...(report.summary || [])
  ].filter(Boolean).join('\n');
}

/** The latest completed report, used by the share-card buttons. */
export function getCurrentReport() {
  return currentReport;
}

/** Resolve the payload for the report-level copy controls. */
export function copyPayload(kind) {
  if (!currentReport) return '';
  if (kind === 'json') return JSON.stringify(currentReport, null, 2);
  if (kind === 'summary') return summaryText(currentReport);
  if (kind === 'share') return shareUrl(currentReport);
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

  const findingsHtml = findingsSections(report);

  const ownership = report.ownership;
  const proxy = report.contract.proxy;
  const verification = report.contract.verification;
  const creator = report.contract.creation ? report.contract.creation.deployer : null;
  const ownershipRows = [
    ...(creator ? [['Creator', reportAddressLink(report, creator, 'creator address')]] : []),
    ['Owner', reportAddressLink(report, ownership.owner, 'owner address')],
    ['Owner type', text(ownership.ownerKind)],
    ['Owner holding', percent(ownership.ownerTokenPercent) + ' of total supply'],
    ['Paused', ownership.paused == null ? 'unknown' : ownership.paused ? 'yes' : 'no'],
    ['Pending owner', reportAddressLink(report, ownership.pendingOwner, 'pending owner address')],
    ['Proxy', proxy.isProxy ? text(proxy.pattern) : 'no proxy detected'],
    ['Implementation', reportAddressLink(report, proxy.implementation, 'proxy implementation address')],
    ['Proxy admin', reportAddressLink(report, proxy.admin, 'proxy admin address')],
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
    '<div class="scan-token-name" data-copy="' + text(name + symbol) + '"><span class="report-chain-pill">' + text(CHAIN_PILLS[Number(report.chainId)] || 'CHAIN ' + report.chainId) + '</span>'
      + text(name) + '<span>' + text(symbol) + '</span>'
      + (report.blueChip ? '<span class="blue-chip-badge">Verified Blue-Chip Asset</span>' : '') + '</div>',
    '<div class="scan-token-address">' + (report.demo
      ? '<span class="demo-address copy-address" data-copy="' + text(report.token.address) + '" title="Synthetic demo address — click to copy">' + text(report.token.address) + '</span>'
      : addressLink(report.token.address, 'token contract address', report.chainId))
      + '<span class="token-explorers">' + tokenExplorerLinks(report) + '</span></div>',
    '<div class="scan-verdict-line"><span class="verdict-chip tone-' + verdictTone(report.verdict) + '">' + text(verdict) + '</span>'
      + '<strong>' + text(report.riskScore) + '/100</strong> · ' + text(report.confidence) + ' confidence'
      + '<span class="axis-caption">Trading & Rug Safety</span></div>',
    '<p class="muted-note verdict-note">Heuristic risk verdict from on-chain data and trade simulation. Not a security audit.</p>',
    '</div>',
    '<div class="scan-hero-meta">Block ' + text(report.blockNumber) + '<br>' + text(durationText(report.durationMs)) + '</div>',
    '</section>',
    (report.demo
      ? '<div class="demo-banner"><strong>Sample report.</strong> Pre-computed example data, not a live scan. '
        + 'It does not use one of your 10 free daily scans.</div>'
      : ''),
    blueChipNote(report),
    '<div class="report-actions">'
      + '<span class="muted-note">Share this report</span>'
      + copyKindButton('share', 'Copy a share link that opens this scan', 'Copy share link')
      + copyKindButton('summary', 'Copy plain-English summary', 'Copy summary')
      + '<button type="button" class="copy-btn card-action" data-share-card="download"'
      + ' aria-label="Download this verdict as a PNG card" title="Download this verdict as a PNG card">Download Card</button>'
      + (canCopyImage()
        ? '<button type="button" class="copy-btn card-action" data-share-card="copy"'
          + ' aria-label="Copy this verdict card as an image" title="Copy this verdict card as an image">Copy Image</button>'
        : '')
      + copyKindButton('json', 'Copy full JSON report', 'Copy JSON')
      + '<button type="button" class="copy-btn card-action" data-export-report="json" aria-label="Export this report as JSON" title="Export this report as JSON">Export JSON</button>'
      + '<button type="button" class="copy-btn card-action" data-export-report="csv" aria-label="Export this report as CSV" title="Export this report as CSV">Export CSV</button>'
      + '</div>',
    '<p class="copy-hint report-copy-hint"><span aria-hidden="true">⧉</span> Click any address, value, or summary line in this report to copy it.</p>',
    '<div class="scan-summary card"><h3>Plain-English summary</h3><ul>'
      + report.summary.map(line => '<li data-copy="' + text(line) + '">' + text(line) + '</li>').join('') + '</ul></div>',
    axisCards(report),
    '<div class="metric-grid">',
    metric('Buy tax', taxText(simulation.buy.taxBps), buySub, taxTone(simulation.buy.taxBps)),
    metric('Sell tax', taxText(simulation.sell.taxBps), sellSub, taxTone(simulation.sell.taxBps)),
    metric('Transfer tax', taxText(simulation.transfer.taxBps), transferSub, taxTone(simulation.transfer.taxBps)),
    metric('Honeypot', honeypotValue, modeLabel + ' · ' + simulation.status.toLowerCase(), honeypotTone),
    '</div>',
    simulationReady ? '' : '<div class="scan-notice">The atomic trade simulation did not complete. Tax and honeypot results are not proven. '
      + (simulation.errors || []).map(text).join(' ') + '</div>',
    '<div class="report-grid">',
    centralizationCard(report),
    maturityCard(report),
    '</div>',
    '<div class="report-card"><h3>Ownership, proxy and verification</h3>' + rows(ownershipRows) + '</div>',
    '<div class="report-card"><h3>Top holders</h3>' + holderTable(report) + '</div>',
    '<div class="report-card"><h3>Liquidity health</h3>' + lpSection(report) + '</div>',
    '<div class="report-card"><h3>Findings (' + report.findings.length + ')</h3>' + findingsHtml + '</div>',
    '<details class="scan-details"><summary>Data sources and limitations (' + report.limitations.length + ')</summary>'
      + '<p class="muted-note">' + text(dataSources) + '</p>'
      + (report.limitations.length ? '<ul>' + report.limitations.map(note => '<li>' + text(note) + '</li>').join('') + '</ul>' : '')
      + '<p class="muted-note">Generated ' + text(new Date(report.generatedAt).toLocaleString()) + '. Automated on-chain evidence, not financial advice.</p>'
      + '</details>',
    '<div id="tokenFlowSlot" class="token-flow-slot"></div>'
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
