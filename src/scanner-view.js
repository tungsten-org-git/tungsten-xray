/** Contract / Token Analysis tab: input, progress and report rendering. */

import { escapeHtml } from './utils.js';
import { isEthereumAddress, loadTokenList, searchTokens } from './token-search.js';

const PRESETS = {
  USDC: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48',
  UNI: '0x1f9840a85d5aF5bf1D1762F925BDADdC4201F984',
  PEPE: '0x6982508145454Ce325dDbE47a25d4ec3d2311933'
};

const DEFAULT_RPCS = [
  'https://ethereum-rpc.publicnode.com',
  'https://gateway.tenderly.co/public/mainnet'
].join(',');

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

let running = false;
let scannerModulePromise = null;
let searchTimer = null;
let searchController = null;
let searchRequest = 0;
let suggestions = [];
let suggestionIndex = -1;
let livePartialState = {};
let livePartialVisible = false;
let activeScanAddress = '';
let scanGeneration = 0;

const $ = id => document.getElementById(id);
const text = value => escapeHtml(value == null ? '' : String(value));

function shortAddress(address) {
  if (!address || address.length < 12) return address || '—';
  return address.slice(0, 6) + '…' + address.slice(-4);
}

function addressLink(address, label) {
  if (!address) return '—';
  return '<a class="accent-link" target="_blank" rel="noopener" href="https://etherscan.io/address/'
    + encodeURIComponent(address) + '">' + text(label || shortAddress(address)) + ' ↗</a>';
}

function percent(value, digits = 2) {
  return value == null || !Number.isFinite(Number(value)) ? '—' : Number(value).toFixed(digits) + '%';
}

function usd(value) {
  if (value == null || !Number.isFinite(Number(value))) return '—';
  const number = Number(value);
  if (number >= 1e9) return '$' + (number / 1e9).toFixed(2) + 'B';
  if (number >= 1e6) return '$' + (number / 1e6).toFixed(2) + 'M';
  if (number >= 1e3) return '$' + (number / 1e3).toFixed(2) + 'K';
  return '$' + number.toFixed(2);
}

function tokenAmount(raw, decimals) {
  if (raw == null) return '—';
  let value;
  try {
    value = BigInt(raw);
  } catch {
    return text(raw);
  }
  if (decimals == null) return value.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const base = 10n ** BigInt(decimals);
  const whole = value / base;
  const fraction = (value % base).toString().padStart(decimals, '0').slice(0, 4).replace(/0+$/, '');
  const wholeText = whole.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return fraction ? wholeText + '.' + fraction : wholeText;
}

function taxText(bps) {
  if (bps == null) return 'not measured';
  return (bps / 100).toFixed(2) + '%';
}

function durationText(milliseconds) {
  const seconds = Math.max(0, milliseconds) / 1000;
  return seconds >= 10 ? seconds.toFixed(1) + ' s' : seconds.toFixed(1) + ' s';
}

function rows(items) {
  return '<div class="scan-rows">' + items.filter(Boolean).map(item =>
    '<div class="scan-row"><span>' + text(item[0]) + '</span><span>' + item[1] + '</span></div>'
  ).join('') + '</div>';
}

function metric(label, value, sub, tone) {
  return '<div class="metric-card tone-' + tone + '">'
    + '<div class="metric-label">' + text(label) + '</div>'
    + '<div class="metric-value">' + text(value) + '</div>'
    + '<div class="metric-sub">' + text(sub) + '</div>'
    + '</div>';
}

function taxTone(bps) {
  if (bps == null) return 'neutral';
  if (bps >= 1000) return 'bad';
  if (bps > 0) return 'warn';
  return 'good';
}

function lpHealth(pool) {
  if (pool.version === 'v3') {
    return {
      label: 'Concentrated liquidity',
      tone: 'neutral',
      detail: 'V3 liquidity is not an LP token, so burn and lock percentages do not apply.'
    };
  }
  if (pool.lpBurnedPercent != null && pool.lpBurnedPercent >= 95) {
    return { label: 'LP burned', tone: 'good', detail: percent(pool.lpBurnedPercent) + ' of the LP supply is burned.' };
  }
  if (pool.lpBurnedPercent != null && pool.lpBurnedPercent > 0) {
    return { label: 'LP partly burned', tone: 'warn', detail: percent(pool.lpBurnedPercent) + ' of the LP supply is burned.' };
  }
  if (pool.lpLockedPercent != null && pool.lpLockedPercent >= 95) {
    return { label: 'LP locked', tone: 'good', detail: percent(pool.lpLockedPercent) + ' of the LP supply is in a tagged locker.' };
  }
  if (pool.lpLockedPercent == null) {
    return { label: 'Lock status unknown', tone: 'neutral', detail: 'Locker tags were not checked in this browser scan.' };
  }
  return { label: 'LP not burned or locked', tone: 'bad', detail: 'The pool owner can remove this liquidity.' };
}

function holderTable(report) {
  const holders = report.holders;
  if (holders.coverage === 'unavailable' || holders.holders.length === 0) {
    return '<div class="scan-notice">Holder data is unavailable for this scan. '
      + holders.limitations.map(text).join(' ') + '</div>';
  }

  const top = holders.holders.slice(0, 10);
  const concentration = Math.max(0, Math.min(100, Number(holders.concentration.top10PercentOfCirculating) || 0));
  const rowsHtml = top.map(holder => {
    const label = holder.label || (holder.tags && holder.tags[0]) || HOLDER_KIND_LABELS[holder.kind] || '—';
    return '<tr>'
      + '<td>' + holder.rank + '</td>'
      + '<td>' + addressLink(holder.address, label) + '</td>'
      + '<td><span class="kind-pill kind-' + text(String(holder.kind).toLowerCase()) + '">'
      + text(HOLDER_KIND_LABELS[holder.kind] || holder.kind) + '</span></td>'
      + '<td>' + percent(holder.percentOfCirculating) + '</td>'
      + '<td>' + text(tokenAmount(holder.balance, report.token.decimals)) + '</td>'
      + '</tr>';
  }).join('');

  return '<div class="concentration-head"><span>Top 10 concentration</span><strong>'
    + percent(holders.concentration.top10PercentOfCirculating) + '</strong></div>'
    + '<div class="concentration-bar"><span style="width:' + concentration.toFixed(2) + '%"></span></div>'
    + '<div class="holder-stats">'
    + '<span><b>' + percent(holders.concentration.ownerPercentOfCirculating) + '</b> owner</span>'
    + '<span><b>' + percent(holders.concentration.pooledPercentOfCirculating) + '</b> in pools</span>'
    + '<span><b>' + percent(holders.concentration.burnedPercentOfTotal) + '</b> burned</span>'
    + '<span><b>' + text(holders.totalHolders == null ? '—' : holders.totalHolders) + '</b> indexed holders</span>'
    + '</div>'
    + '<div class="table-scroll"><table class="data-table holder-table"><thead><tr>'
    + '<th>#</th><th>Holder</th><th>Type</th><th>% circulating</th><th>Balance</th>'
    + '</tr></thead><tbody>' + rowsHtml + '</tbody></table></div>'
    + '<p class="muted-note holder-mobile-note">Rank, type and balance are hidden on small screens; distribution percentages are shown.</p>'
    + (holders.coverage === 'partial'
      ? '<p class="muted-note">Coverage is partial. ' + holders.limitations.map(text).join(' ') + '</p>'
      : '');
}

function lpSection(report) {
  const liquidity = report.liquidity;
  const primary = liquidity.primary;
  if (!primary) {
    return '<div class="scan-notice">No configured Uniswap V2, SushiSwap V2 or Uniswap V3 pool was found. '
      + liquidity.limitations.map(text).join(' ') + '</div>';
  }

  const health = lpHealth(primary);
  const lpRows = [
    ['DEX', text(primary.dex)],
    ['Pair', addressLink(primary.address)],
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
        '<tr><td>' + addressLink(holder.address, holder.label) + '</td><td>' + text(holder.kind) + '</td><td>'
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

function renderReport(report) {
  const target = $('scannerReport');
  if (!target) return;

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
  const ownershipRows = [
    ['Owner', addressLink(ownership.owner)],
    ['Owner type', text(ownership.ownerKind)],
    ['Owner holding', percent(ownership.ownerTokenPercent) + ' of circulating'],
    ['Paused', ownership.paused == null ? 'unknown' : ownership.paused ? 'yes' : 'no'],
    ['Pending owner', addressLink(ownership.pendingOwner)],
    ['Proxy', proxy.isProxy ? text(proxy.pattern) : 'no proxy detected'],
    ['Implementation', addressLink(proxy.implementation)],
    ['Proxy admin', addressLink(proxy.admin)],
    ['Verification', text(verification.status) + ' · ' + text(verification.provider)],
    ['Source files', text(verification.sourceFileCount)]
  ];

  const holders = report.holders;
  const dataSources = 'RPC: ' + (report.dataSources.rpc || []).join(', ')
    + ' · Blockscout: ' + (report.dataSources.blockscout || 'off')
    + ' · Sourcify: ' + (report.dataSources.sourcify || 'off')
    + ' · Etherscan: ' + (report.dataSources.etherscan ? 'on' : 'off');

  target.innerHTML = [
    '<section class="scan-hero grade-' + text(grade.toLowerCase()) + '">',
    '<div class="grade-badge">' + text(grade) + '</div>',
    '<div class="scan-hero-main">',
    '<div class="scan-token-name">' + text(name) + '<span>' + text(symbol) + '</span></div>',
    '<div class="scan-token-address">' + addressLink(report.token.address) + '</div>',
    '<div class="scan-verdict-line"><span class="verdict-chip">' + text(verdict) + '</span>'
      + '<strong>' + text(report.riskScore) + '/100</strong> · ' + text(report.confidence) + ' confidence</div>',
    '</div>',
    '<div class="scan-hero-meta">Block ' + text(report.blockNumber) + '<br>' + text(durationText(report.durationMs)) + '</div>',
    '</section>',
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

function setStatus(message, busy) {
  const status = $('scannerStatus');
  if (!status) return;
  status.innerHTML = message
    ? (busy ? '<span class="scanner-spinner" aria-hidden="true"></span>' : '') + '<span>' + text(message) + '</span>'
    : '';
  status.classList.toggle('busy', Boolean(busy));
}

function showError(message) {
  const box = $('scannerError');
  if (!box) return;
  box.textContent = message;
  box.style.display = message ? 'block' : 'none';
  if (message) box.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

function clearError() {
  showError('');
}

function validateAddress(value) {
  return /^0x[0-9a-fA-F]{40}$/.test(value);
}

function loadScannerModule() {
  if (!scannerModulePromise) {
    scannerModulePromise = import('../assets/scanner.js').catch(error => {
      scannerModulePromise = null;
      throw error;
    });
  }
  return scannerModulePromise;
}

/** Warm the 1 MB bundle and the token list when the tab is opened. */
function warmScanner() {
  loadScannerModule().catch(() => {});
  loadTokenList().catch(() => {});
}

function closeSuggestions() {
  const panel = $('scannerSuggestions');
  const input = $('scannerAddress');
  if (panel) {
    panel.hidden = true;
    panel.innerHTML = '';
  }
  if (input) {
    input.setAttribute('aria-expanded', 'false');
    input.removeAttribute('aria-activedescendant');
  }
  suggestions = [];
  suggestionIndex = -1;
}

function showSuggestionLoading() {
  const panel = $('scannerSuggestions');
  const input = $('scannerAddress');
  if (!panel) return;
  suggestions = [];
  suggestionIndex = -1;
  panel.innerHTML = '<div class="suggestion-empty"><span class="scanner-spinner" aria-hidden="true"></span> Searching Ethereum tokens…</div>';
  panel.hidden = false;
  if (input) {
    input.setAttribute('aria-expanded', 'true');
    input.removeAttribute('aria-activedescendant');
  }
}

function showSuggestionMessage(message) {
  const panel = $('scannerSuggestions');
  const input = $('scannerAddress');
  if (!panel) return;
  suggestions = [];
  suggestionIndex = -1;
  panel.innerHTML = '<div class="suggestion-empty">' + text(message) + '</div>';
  panel.hidden = false;
  if (input) {
    input.setAttribute('aria-expanded', 'true');
    input.removeAttribute('aria-activedescendant');
  }
}

function suggestionMarkup(item, index) {
  const listed = item.listed
    ? '<span class="suggestion-tag listed">Listed</span>'
    : '<span class="suggestion-tag unlisted">Unlisted</span>';
  const badge = item.liquidityUsd != null
    ? '<span class="suggestion-badge">' + text(usd(item.liquidityUsd)) + ' · ' + text(item.dex || 'DEX') + '</span>'
    : '<span class="suggestion-badge muted">No indexed DEX liquidity</span>';
  return '<button type="button" class="token-suggestion" role="option" id="scannerSuggestion-' + index + '"'
    + ' aria-selected="false" data-suggestion-index="' + index + '" title="' + text(item.address) + '">'
    + '<span class="suggestion-title"><strong>' + text(item.symbol || '?') + '</strong>'
    + '<span class="suggestion-name">' + text(item.name || 'Unknown token') + '</span></span>'
    + '<span class="suggestion-address">' + text(shortAddress(item.address)) + '</span>'
    + '<span class="suggestion-meta">' + listed + badge + '</span>'
    + '</button>';
}

function openSuggestions(items, query) {
  const panel = $('scannerSuggestions');
  const input = $('scannerAddress');
  if (!panel) return;
  suggestions = items;
  suggestionIndex = -1;

  if (!items.length) {
    panel.innerHTML = '<div class="suggestion-empty">No Ethereum token found for “' + text(query) + '”. Check the spelling or paste the contract address.</div>';
  } else {
    panel.innerHTML = '<div class="suggestions-head" role="presentation"><span>Ethereum tokens</span>'
      + '<span>' + items.length + ' match' + (items.length === 1 ? '' : 'es') + '</span></div>'
      + items.map((item, index) => suggestionMarkup(item, index)).join('')
      + '<div class="suggestions-foot" role="presentation">DexScreener + Uniswap token list. Verify the contract before you trade.</div>';
  }

  panel.hidden = false;
  if (input) {
    input.setAttribute('aria-expanded', 'true');
    input.removeAttribute('aria-activedescendant');
  }
}

function setActiveSuggestion(next) {
  if (!suggestions.length) return;
  const index = next < 0 ? suggestions.length - 1 : next >= suggestions.length ? 0 : next;
  suggestionIndex = index;
  const panel = $('scannerSuggestions');
  const input = $('scannerAddress');
  if (!panel) return;
  panel.querySelectorAll('.token-suggestion').forEach((button, position) => {
    const active = position === index;
    button.classList.toggle('active', active);
    button.setAttribute('aria-selected', active ? 'true' : 'false');
  });
  if (input) input.setAttribute('aria-activedescendant', 'scannerSuggestion-' + index);
  panel.querySelectorAll('.token-suggestion')[index]?.scrollIntoView({ block: 'nearest' });
}

function selectSuggestion(index) {
  const item = suggestions[index];
  const input = $('scannerAddress');
  if (!item || !input) return;
  input.value = item.address;
  closeSuggestions();
  runScan().catch(error => showError(error && error.message ? error.message : String(error)));
}

async function runTokenSearch(query) {
  const input = $('scannerAddress');
  if (!input) return;
  const request = ++searchRequest;
  searchController?.abort();
  const controller = new AbortController();
  searchController = controller;
  showSuggestionLoading();

  try {
    const items = await searchTokens(query, { signal: controller.signal });
    if (request !== searchRequest || controller.signal.aborted) return;
    if (input.value.trim() !== query) return;
    const wrap = input.closest('.token-search-wrap');
    if (document.activeElement !== input && (!wrap || !wrap.contains(document.activeElement))) return;
    openSuggestions(items, query);
  } catch (error) {
    if (request !== searchRequest || controller.signal.aborted) return;
    showSuggestionMessage('Token search is unavailable. Paste the contract address to scan.');
  }
}

function scheduleSearch(options = {}) {
  const input = $('scannerAddress');
  if (!input) return;
  const query = input.value.trim();
  clearTimeout(searchTimer);
  searchController?.abort();
  searchRequest += 1;

  if (isEthereumAddress(query) || query.length < 2) {
    closeSuggestions();
    return;
  }
  // Do not leave the previous query's rows clickable while the debounce runs.
  closeSuggestions();
  if (options.immediate) {
    runTokenSearch(query).catch(() => {});
  } else {
    searchTimer = setTimeout(() => runTokenSearch(query).catch(() => {}), 250);
  }
}

function renderLivePartial(partial) {
  if (!partial) return;
  livePartialState = { ...livePartialState, ...partial };
  const target = $('scannerReport');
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
    + '<div class="scan-live-address">' + addressLink(activeScanAddress) + '</div>'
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

async function runScan() {
  if (running) return;
  const addressInput = $('scannerAddress');
  const rpcInput = $('scannerRpc');
  const deepInput = $('scannerDeep');
  const scanButton = $('scanBtn');
  const report = $('scannerReport');
  if (!addressInput || !scanButton) return;

  const address = addressInput.value.trim();
  if (!validateAddress(address)) {
    clearError();
    showError('Choose a token from the search results, or paste a complete 0x contract address (42 characters).');
    addressInput.focus();
    return;
  }

  const rpcUrls = String(rpcInput ? rpcInput.value : '')
    .split(',')
    .map(value => value.trim())
    .filter(Boolean);
  if (rpcUrls.length === 0) rpcUrls.push(...DEFAULT_RPCS.split(','));
  const invalid = rpcUrls.find(value => !/^https?:\/\//i.test(value));
  if (invalid) {
    clearError();
    showError('RPC endpoints must start with http:// or https://: ' + invalid);
    return;
  }

  running = true;
  scanGeneration += 1;
  const generation = scanGeneration;
  activeScanAddress = address;
  livePartialState = {};
  livePartialVisible = false;
  scanButton.disabled = true;
  scanButton.textContent = 'Scanning…';
  clearError();
  closeSuggestions();
  if (report) report.innerHTML = '';
  setStatus('Loading the scanner and latest block…', true);

  try {
    const scanner = await loadScannerModule();
    const result = await scanner.scanTokenBrowser({
      address,
      rpcUrls,
      deepProbes: Boolean(deepInput && deepInput.checked),
      onProgress: message => {
        if (generation === scanGeneration) setStatus(message, true);
      },
      onPartial: partial => {
        if (generation === scanGeneration) renderLivePartial(partial);
      }
    });
    if (generation !== scanGeneration) return;
    setStatus('Scan finished in ' + durationText(result.durationMs) + '.', false);
    renderReport(result.report);
  } catch (error) {
    if (generation !== scanGeneration) return;
    setStatus('', false);
    const message = error && error.message ? error.message : String(error);
    showError(message + ' If the RPC blocks browser requests, try another endpoint or a public RPC that allows CORS.');
  } finally {
    if (generation === scanGeneration) scanGeneration += 1;
    running = false;
    scanButton.disabled = false;
    scanButton.textContent = 'Scan token';
  }
}

/** Wires the scanner form. Called once by the app boot sequence. */
export function wireScanner() {
  const scanButton = $('scanBtn');
  const addressInput = $('scannerAddress');
  const panel = $('scannerSuggestions');
  if (!scanButton || !addressInput) return;

  document.querySelectorAll('.tab[data-tab="scanner"]').forEach(tab => {
    tab.addEventListener('click', warmScanner);
  });

  scanButton.addEventListener('click', () => {
    closeSuggestions();
    runScan().catch(error => showError(error && error.message ? error.message : String(error)));
  });

  addressInput.addEventListener('input', () => scheduleSearch());
  addressInput.addEventListener('focus', () => {
    const query = addressInput.value.trim();
    if (panel && panel.hidden && !isEthereumAddress(query) && query.length >= 2) {
      scheduleSearch({ immediate: true });
    }
  });
  addressInput.addEventListener('blur', () => {
    setTimeout(() => {
      const wrap = addressInput.closest('.token-search-wrap');
      if (!wrap || !wrap.contains(document.activeElement)) closeSuggestions();
    }, 150);
  });

  addressInput.addEventListener('keydown', event => {
    const open = panel && !panel.hidden;
    if (event.key === 'ArrowDown' && open) {
      event.preventDefault();
      setActiveSuggestion(suggestionIndex < 0 ? 0 : suggestionIndex + 1);
      return;
    }
    if (event.key === 'ArrowUp' && open) {
      event.preventDefault();
      setActiveSuggestion(suggestionIndex <= 0 ? suggestions.length - 1 : suggestionIndex - 1);
      return;
    }
    if (event.key === 'Escape') {
      if (open) event.preventDefault();
      clearTimeout(searchTimer);
      searchController?.abort();
      searchRequest += 1;
      closeSuggestions();
      return;
    }
    if (event.key !== 'Enter') return;
    event.preventDefault();
    if (open && suggestions.length > 0) {
      selectSuggestion(suggestionIndex >= 0 ? suggestionIndex : 0);
      return;
    }
    runScan().catch(error => showError(error && error.message ? error.message : String(error)));
  });

  if (panel) {
    // Keep focus in the input so the click can select a row before blur closes it.
    panel.addEventListener('mousedown', event => event.preventDefault());
    panel.addEventListener('click', event => {
      const button = event.target.closest('[data-suggestion-index]');
      if (!button) return;
      selectSuggestion(Number(button.dataset.suggestionIndex));
    });
  }

  document.querySelectorAll('.preset-row [data-preset]').forEach(button => {
    button.addEventListener('click', () => {
      const preset = PRESETS[button.dataset.preset];
      if (!preset) return;
      addressInput.value = preset;
      closeSuggestions();
      runScan().catch(error => showError(error && error.message ? error.message : String(error)));
    });
  });

  const rpcInput = $('scannerRpc');
  if (rpcInput && !rpcInput.value.trim()) rpcInput.value = DEFAULT_RPCS;
}
