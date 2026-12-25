/** Contract / Token Analysis tab: search, scan orchestration and form events. */

import { exportDataFile } from './backup.js';
import { copyFromButton } from './clipboard.js';
import { getByokRpcs } from './config.js';
import { DEMO_PRESETS, buildDemoReport } from './demo-reports.js';
import { setTab, toast } from './dom.js';
import { openProModal, wireProModal } from './pro-modal.js';
import { evaluateDeepProbe, evaluateScan, recordCompletedScan } from './pro-gate.js';
import { trackEvent } from './metrics.js';
import { addRecentScan, entryKey, getCachedReport, putCachedReport, readLastChain, readRecentScans, saveLastChain } from './scan-store.js';
import { canCopyImage, copyShareCard, downloadShareCard } from './share-card.js';
import { copyPayload, getCurrentReport, renderLivePartial, renderReport, resetLivePartial } from './scanner-report.js';
import { durationText, shortAddress, text, usd } from './scanner-format.js';
import { isEvmAddress, loadTokenList, searchChainLabel, searchTokens } from './token-search.js';
import { renderTokenFlow, renderTokenFlowLoading, renderTokenFlowUnavailable } from './token-flow.js';

const CHAINS = {
  1: {
    label: 'Ethereum',
    rpcs: 'https://ethereum-rpc.publicnode.com,https://gateway.tenderly.co/public/mainnet',
    placeholder: 'PEPE, Uniswap, Chainlink, Aave, or 0x…',
    presets: {
      USDC: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48',
      UNI: '0x1f9840a85d5aF5bf1D1762F925BDADdC4201F984',
      PEPE: '0x6982508145454Ce325dDbE47a25d4ec3d2311933'
    }
  },
  56: {
    label: 'BNB Smart Chain',
    rpcs: 'https://bsc-rpc.publicnode.com,https://bsc-dataseed.binance.org,https://bsc.drpc.org',
    placeholder: 'CAKE, USDT, WBNB, or 0x…',
    presets: {
      USDT: '0x55d398326f99059fF775485246999027B3197955',
      CAKE: '0x0E09FaBB73Bd3Ade0a17ECC321fD13a19e81cE82',
      WBNB: '0xbb4CdB9CBd36B01bD1cBaEBF2De08d9173bc095c'
    }
  },
  8453: {
    label: 'Base',
    rpcs: 'https://base-rpc.publicnode.com,https://base.drpc.org',
    placeholder: 'Aerodrome, Brett, USDC, or 0x…',
    presets: {
      USDC: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913',
      AERO: '0x940181a94A35A4569E4529A3CDfB74e38FD98631',
      BRETT: '0x532f27101965dd16442E59d40670FaF5eBB142E4'
    }
  }
};

let activeChainId = 1;

let running = false;
let scannerModulePromise = null;
let searchTimer = null;
let searchController = null;
let searchRequest = 0;
let suggestions = [];
let suggestionIndex = -1;
let activeScanAddress = '';
let activeChain = 1;
let scanGeneration = 0;
let shownCacheKey = null;
let autoScanTimer = null;
let lastAutoScanValue = '';
let flowRunId = 0;

const CHAIN_SLUGS = { 1: 'ethereum', 56: 'bsc', 8453: 'base' };

const $ = id => document.getElementById(id);

function chainIdFromSlug(value) {
  const normalized = String(value || '').toLowerCase();
  if (normalized === 'base' || normalized === '8453') return 8453;
  if (normalized === 'bsc' || normalized === 'bnb' || normalized === '56') return 56;
  if (normalized === 'ethereum' || normalized === 'eth' || normalized === '1') return 1;
  return null;
}

function chainSlug(chainId) {
  return CHAIN_SLUGS[chainId] || 'ethereum';
}

function formattedTime(ms) {
  try {
    return new Date(ms || Date.now()).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  } catch {
    return 'earlier today';
  }
}

/** Saved result from today, shown without a network call or a free scan. */
function showCachedReport(cached, key, address) {
  renderReport(cached.report);
  shownCacheKey = key;
  setStatus('Showing today\'s saved result from ' + formattedTime(cached.savedAt) + ' (no free scan used). Click “Scan token” again to refresh.', false);
  syncScannerUrl({ chainId: activeChainId, token: address });
}

/** Small chips for the last scans on this device. A click reopens the token. */
function renderRecentScans() {
  const host = $('recentScans');
  const row = $('recentScansRow');
  if (!host || !row) return;
  const list = readRecentScans();
  host.innerHTML = '';
  if (!list.length) {
    row.hidden = true;
    return;
  }
  row.hidden = false;
  list.forEach(item => {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = (item.symbol || shortAddress(item.address)) + (item.verdict ? ' · ' + item.verdict : '');
    button.title = (item.name ? item.name + ' — ' : '') + item.address;
    button.addEventListener('click', () => {
      const input = $('scannerAddress');
      if (!input) return;
      setChain(item.chainId, { sync: false });
      input.value = item.address;
      lastAutoScanValue = '';
      closeSuggestions();
      clearError();
      runScan().catch(error => showError(error && error.message ? error.message : String(error)));
    });
    host.appendChild(button);
  });
}

function syncScannerUrl(options = {}) {
  try {
    const url = new URL(location.href);
    const chainId = options.chainId || activeChainId;
    url.searchParams.set('tab', 'scanner');
    url.searchParams.set('chain', CHAIN_SLUGS[chainId] || 'ethereum');
    if (options.token && validateAddress(options.token)) url.searchParams.set('token', options.token);
    else url.searchParams.delete('token');
    url.searchParams.delete('demo');
    url.searchParams.delete('tx');
    url.searchParams.delete('hex');
    history.replaceState(null, '', url.pathname + (url.search ? url.search : '') + url.hash);
  } catch {
    // History is optional; a private-mode failure must not break the scan.
  }
}

/** Called when the user opens the Token Analysis tab. */
export function syncScannerTabUrl() {
  const input = $('scannerAddress');
  syncScannerUrl({ chainId: activeChainId, token: input ? input.value.trim() : '' });
}

/** A sample report keeps its own id in the URL so the link can be shared. */
function syncDemoUrl(id) {
  try {
    const url = new URL(location.href);
    url.searchParams.set('tab', 'scanner');
    url.searchParams.set('chain', 'ethereum');
    url.searchParams.set('demo', id);
    url.searchParams.delete('token');
    url.searchParams.delete('tx');
    url.searchParams.delete('hex');
    history.replaceState(null, '', url.pathname + (url.search || '') + url.hash);
  } catch {
    // History is optional; a private-mode failure must not break the demo.
  }
}

/** Remove scanner state when the user leaves the token tab. */
export function clearScannerUrl() {
  try {
    const url = new URL(location.href);
    url.searchParams.delete('tab');
    url.searchParams.delete('chain');
    url.searchParams.delete('token');
    url.searchParams.delete('demo');
    history.replaceState(null, '', url.pathname + (url.search ? url.search : '') + url.hash);
  } catch {
    // Ignore history errors.
  }
}

function readScannerUrl() {
  try {
    const params = new URLSearchParams(location.search);
    const token = params.get('token');
    return {
      scanner: params.get('tab') === 'scanner',
      chainId: chainIdFromSlug(params.get('chain')),
      token: token && validateAddress(token) ? token : null
    };
  } catch {
    return { scanner: false, chainId: null, token: null };
  }
}

function emptyText(chain) {
  const article = /^[aeiou]/i.test(chain.label) ? 'an' : 'a';
  return 'Pick ' + article + ' ' + chain.label
    + ' preset, search by name, or paste a token address. The report shows a heuristic risk verdict (not a security audit) plus trading safety, contract powers, top holders and liquidity health.';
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
  panel.innerHTML = '<div class="suggestion-empty"><span class="scanner-spinner" aria-hidden="true"></span> Searching '
    + text(searchChainLabel(activeChainId)) + ' tokens…</div>';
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

  const label = searchChainLabel(activeChainId);
  if (!items.length) {
    panel.innerHTML = '<div class="suggestion-empty">No ' + text(label) + ' token found for “' + text(query) + '”. Check the spelling or paste the contract address.</div>';
  } else {
    panel.innerHTML = '<div class="suggestions-head" role="presentation"><span>' + text(label) + ' tokens</span>'
      + '<span>' + items.length + ' match' + (items.length === 1 ? '' : 'es') + '</span></div>'
      + items.map((item, index) => suggestionMarkup(item, index)).join('')
      + '<div class="suggestions-foot" role="presentation">DexScreener (chain: ' + text(label.toLowerCase()) + ') + listed and curated token data. Verify the contract before you trade.</div>';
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
  // A programmatic selection is a new scan context; allow the next paste of
  // any address, including a previous one, to auto-scan again.
  lastAutoScanValue = '';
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
    const items = await searchTokens(query, { chainId: activeChainId, signal: controller.signal });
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

  if (isEvmAddress(query) || query.length < 2) {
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

/**
 * A complete EVM address starts a scan after 250 ms. Partial input, an address
 * that was just scanned, and a scan that is already running do nothing.
 */
function scheduleAutoScan() {
  const input = $('scannerAddress');
  if (!input) return;
  const value = input.value.trim();
  clearTimeout(autoScanTimer);
  if (!isEvmAddress(value)) {
    lastAutoScanValue = '';
    return;
  }
  if (value.toLowerCase() === lastAutoScanValue) return;
  autoScanTimer = setTimeout(() => {
    const current = $('scannerAddress')?.value.trim() || '';
    if (!isEvmAddress(current) || current.toLowerCase() === lastAutoScanValue) return;
    if (running) return;
    lastAutoScanValue = current.toLowerCase();
    closeSuggestions();
    runScan().catch(error => showError(error && error.message ? error.message : String(error)));
  }, 250);
}

function restoreCardButton(button, label, originalLabel, delay = 1900) {
  if (!button) return;
  button.textContent = label;
  setTimeout(() => {
    if (button.isConnected) button.textContent = originalLabel;
  }, delay);
}

async function handleShareCard(kind, button) {
  const report = getCurrentReport();
  if (!report) {
    toast('Run a token scan first. The share card needs a completed report.');
    return;
  }
  if (kind === 'copy' && !canCopyImage()) {
    toast('Copy image is not supported in this browser. Use Download Card instead.');
    return;
  }
  if (button) button.disabled = true;
  const originalLabel = kind === 'copy' ? 'Copy Image' : 'Download Card';
  try {
    if (kind === 'copy') {
      await copyShareCard(report);
      restoreCardButton(button, 'Image copied!', originalLabel);
    } else {
      if (button) button.textContent = 'Rendering…';
      await downloadShareCard(report);
      restoreCardButton(button, 'Card saved!', originalLabel);
    }
  } catch (error) {
    restoreCardButton(button, 'Failed — retry', originalLabel);
    toast(error && error.message ? error.message : 'The share card could not be created.');
  } finally {
    if (button) button.disabled = false;
  }
}

async function startTokenFlow(context) {
  const slot = $('tokenFlowSlot');
  if (!slot) return;
  const runId = flowRunId;
  renderTokenFlowLoading(slot);
  try {
    const scanner = await loadScannerModule();
    const report = context.report;
    const pools = (report.liquidity?.pools || []).map(pool => ({
      address: pool.address,
      label: [pool.dex, pool.quoteSymbol ? pool.quoteSymbol + ' pool' : 'pool'].filter(Boolean).join(' ')
    }));
    const holders = (report.holders?.holders || []).slice(0, 10).map((holder, index) => ({
      address: holder.address,
      rank: Number(holder.rank) || index + 1
    }));
    const flow = await scanner.scanTokenFlow({
      address: context.address,
      chainId: context.chainId,
      rpcUrls: context.rpcUrls,
      headBlock: report.blockNumber,
      headTimestamp: context.blockTimestamp,
      pools,
      holders,
      totalSupply: report.token.totalSupply
    });
    if (runId !== flowRunId || !slot.isConnected) return;
    renderTokenFlow(slot, flow, {
      chainId: context.chainId,
      symbol: report.token.symbol,
      decimals: report.token.decimals
    });
  } catch {
    if (runId !== flowRunId || !slot.isConnected) return;
    renderTokenFlowUnavailable(slot, 'The live flow query could not finish.');
  }
}

function resetScanButton() {
  const scanButton = $('scanBtn');
  if (scanButton) {
    scanButton.disabled = false;
    scanButton.textContent = 'Scan token';
  }
}

/** Render a static example. It never calls the scanner or the free-scan quota. */
function runDemo(id) {
  const report = buildDemoReport(id);
  if (!report) return;
  clearTimeout(autoScanTimer);
  clearTimeout(searchTimer);
  searchController?.abort();
  searchRequest += 1;
  scanGeneration += 1;
  flowRunId += 1;
  running = false;
  resetScanButton();
  setChain(report.chainId, { sync: false });
  const addressInput = $('scannerAddress');
  if (addressInput) {
    addressInput.value = report.token.address;
    lastAutoScanValue = report.token.address.toLowerCase();
  }
  closeSuggestions();
  clearError();
  setStatus('Sample report loaded. This example does not use one of your 10 free daily scans.', false);
  renderReport(report);
  syncDemoUrl(id);
}

/** The one example button that runs a real scan. */
function runLiveExample(address, chainId) {
  setChain(chainId, { sync: false });
  const addressInput = $('scannerAddress');
  if (!addressInput) return;
  addressInput.value = address;
  lastAutoScanValue = '';
  closeSuggestions();
  clearError();
  runScan().catch(error => showError(error && error.message ? error.message : String(error)));
}

async function runScan(options = {}) {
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

  const chain = CHAINS[activeChainId] || CHAINS[1];
  const rpcUrls = String(rpcInput ? rpcInput.value : '')
    .split(',')
    .map(value => value.trim())
    .filter(Boolean);
  if (rpcUrls.length === 0) {
    const byok = getByokRpcs();
    rpcUrls.push(...(byok.length ? byok : chain.rpcs.split(',')));
  }
  const invalid = rpcUrls.find(value => !/^https?:\/\//i.test(value));
  if (invalid) {
    clearError();
    showError('RPC endpoints must start with http:// or https://: ' + invalid);
    return;
  }

  if (deepInput && deepInput.checked && !evaluateDeepProbe().allowed) {
    clearError();
    showError('Deep probes are part of Pro. Turn the toggle off to run a standard scan, or request an invite.');
    openProModal({ reason: 'deep', chain: chainSlug(activeChainId), token: address });
    return;
  }

  const scanAccess = evaluateScan(undefined, chainSlug(activeChainId), address);
  if (!scanAccess.allowed) {
    clearError();
    openProModal({ reason: 'scan', chain: chainSlug(activeChainId), token: address });
    return;
  }

  const cacheKey = entryKey(chainSlug(activeChainId), address);
  const wantsFresh = options.force === true || Boolean(deepInput && deepInput.checked);
  if (!wantsFresh) {
    const cached = getCachedReport(chainSlug(activeChainId), address);
    if (cached) {
      // Only a scan that is allowed to start may change the shareable URL.
      syncScannerUrl({ chainId: activeChainId, token: address });
      showCachedReport(cached, cacheKey, address);
      return;
    }
  }

  // Only a scan that is allowed to start may change the shareable URL.
  syncScannerUrl({ chainId: activeChainId, token: address });
  running = true;
  scanGeneration += 1;
  flowRunId += 1;
  const generation = scanGeneration;
  activeScanAddress = address;
  activeChain = activeChainId;
  resetLivePartial();
  scanButton.disabled = true;
  scanButton.textContent = 'Scanning…';
  clearError();
  closeSuggestions();
  if (report) report.innerHTML = '';
  setStatus('Loading the scanner and latest block…', true);

  try {
    const scanner = await loadScannerModule();
    trackEvent('scan_started');
    const result = await scanner.scanTokenBrowser({
      address,
      chainId: activeChain,
      rpcUrls,
      deepProbes: Boolean(deepInput && deepInput.checked),
      onProgress: message => {
        if (generation === scanGeneration) setStatus(message, true);
      },
      onPartial: partial => {
        if (generation === scanGeneration) renderLivePartial(partial, activeScanAddress, activeChain);
      }
    });
    if (generation !== scanGeneration) return;
    setStatus('Scan finished in ' + durationText(result.durationMs) + '.', false);
    renderReport(result.report);
    shownCacheKey = null;
    // Only a completed report uses one of the free scans.
    recordCompletedScan(undefined, chainSlug(activeChain), activeScanAddress);
    putCachedReport(chainSlug(activeChain), activeScanAddress, result.report);
    addRecentScan({
      chainId: activeChain,
      chainSlug: chainSlug(activeChain),
      address: activeScanAddress,
      symbol: result.report && result.report.token && result.report.token.symbol,
      name: result.report && result.report.token && result.report.token.name,
      verdict: result.report && result.report.verdict,
      riskScore: result.report && result.report.riskScore
    });
    renderRecentScans();
    trackEvent('scan_finished');
    try { window.dispatchEvent(new Event('tungsten:task-done')); } catch (error) { /* install hint is optional */ }
    // Start the optional flow card after the verdict and card data are ready.
    startTokenFlow({
      address,
      chainId: activeChain,
      rpcUrls,
      report: result.report,
      blockTimestamp: result.blockTimestamp
    }).catch(() => {});
  } catch (error) {
    if (generation !== scanGeneration) return;
    setStatus('', false);
    const message = error && error.message ? error.message : String(error);
    const busy = /timeout|HTTP 4\d\d|HTTP 5\d\d|rate|fetch|network/i.test(message);
    const hint = busy
      ? ' The public RPC may be busy. Wait a minute and try again, or add your own RPC under Advanced settings (BYOK).'
      : ' If the RPC blocks browser requests, try another public RPC in Advanced settings or add your own RPC (BYOK).';
    showError(message + hint);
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

  wireProModal();

  // Export the current scan report as JSON or CSV (shared Tungsten helper).
  const reportHost = $('scannerReport');
  if (reportHost) {
    reportHost.addEventListener('click', event => {
      const button = event.target.closest('[data-export-report]');
      if (!button) return;
      const report = getCurrentReport();
      if (!report) return;
      const format = button.dataset.exportReport === 'csv' ? 'csv' : 'json';
      const simulation = report.simulation || {};
      const token = report.token || {};
      const rows = [
        ['Verdict', report.verdict],
        ['Grade', report.grade],
        ['Risk score', report.riskScore],
        ['Confidence', report.confidence],
        ['Token', token.name],
        ['Symbol', token.symbol],
        ['Address', token.address],
        ['Chain ID', report.chainId],
        ['Block', report.blockNumber],
        ['Buy tax (bps)', simulation.buy?.taxBps],
        ['Sell tax (bps)', simulation.sell?.taxBps],
        ['Transfer tax (bps)', simulation.transfer?.taxBps],
        ['Honeypot', simulation.honeypot],
        ['Owner', report.ownership?.owner],
        ['Owner type', report.ownership?.ownerKind],
        ['Proxy', report.contract?.proxy?.isProxy],
        ['Verification', report.contract?.verification?.status],
        ...(report.summary || []).map((line, index) => ['Summary ' + (index + 1), line])
      ];
      exportDataFile(format, 'tungsten-xray-' + String(token.address || 'report').slice(0, 10), {
        data: report,
        rows,
        columns: [{ key: 'metric', label: 'Metric' }, { key: 'value', label: 'Value' }]
      });
      toast(format === 'csv' ? 'Report CSV exported.' : 'Report JSON exported.');
    });
  }

  const deepInput = $('scannerDeep');
  deepInput?.addEventListener('change', () => {
    if (!deepInput.checked) return;
    const access = evaluateDeepProbe();
    if (access.allowed) return;
    // The modal owns the upgrade path, so the checkbox must snap back.
    deepInput.checked = false;
    openProModal({
      reason: 'deep',
      chain: chainSlug(activeChainId),
      token: addressInput.value.trim()
    });
  });

  document.querySelectorAll('.tab[data-tab="scanner"]').forEach(tab => {
    tab.addEventListener('click', warmScanner);
  });

  document.querySelectorAll('[data-chain-id]').forEach(button => {
    button.addEventListener('click', () => setChain(Number(button.dataset.chainId)));
  });
  document.querySelectorAll('[data-demo]').forEach(button => {
    button.addEventListener('click', () => {
      const preset = DEMO_PRESETS.find(item => item.id === button.dataset.demo);
      if (!preset) return;
      if (preset.kind === 'live') runLiveExample(preset.address, preset.chainId);
      else runDemo(preset.id);
    });
  });

  const initialUrl = readScannerUrl();
  setChain(initialUrl.chainId || readLastChain(1), { sync: false });
  renderRecentScans();
  const initialDemo = new URLSearchParams(location.search).get('demo');
  if (initialDemo && buildDemoReport(initialDemo)) {
    runDemo(initialDemo);
  } else if (initialUrl.scanner) {
    setTab('scanner');
    if (initialUrl.token) {
      addressInput.value = initialUrl.token;
      setTimeout(() => {
        runScan().catch(error => showError(error && error.message ? error.message : String(error)));
      }, 0);
    } else {
      syncScannerUrl({ chainId: activeChainId, token: null });
    }
  }

  scanButton.addEventListener('click', () => {
    closeSuggestions();
    const force = Boolean(shownCacheKey) && shownCacheKey === entryKey(chainSlug(activeChainId), addressInput.value.trim());
    runScan({ force }).catch(error => showError(error && error.message ? error.message : String(error)));
  });

  addressInput.addEventListener('input', () => {
    scheduleSearch();
    scheduleAutoScan();
  });
  addressInput.addEventListener('focus', () => {
    const query = addressInput.value.trim();
    if (panel && panel.hidden && !isEvmAddress(query) && query.length >= 2) {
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

  const reportTarget = $('scannerReport');
  if (reportTarget) {
    reportTarget.addEventListener('click', event => {
      const cardButton = event.target.closest('[data-share-card]');
      if (cardButton) {
        handleShareCard(cardButton.dataset.shareCard, cardButton).catch(() => {});
        return;
      }
      const button = event.target.closest('[data-copy-value], [data-copy-kind]');
      if (button) copyFromButton(button, copyPayload).catch(() => {});
    });
  }

  document.querySelectorAll('.preset-row [data-preset]').forEach(button => {
    button.addEventListener('click', () => {
      const preset = CHAINS[activeChainId].presets[button.dataset.preset];
      if (!preset) return;
      addressInput.value = preset;
      lastAutoScanValue = '';
      closeSuggestions();
      const force = Boolean(shownCacheKey) && shownCacheKey === entryKey(chainSlug(activeChainId), preset);
      runScan({ force }).catch(error => showError(error && error.message ? error.message : String(error)));
    });
  });

  const rpcInput = $('scannerRpc');
  if (rpcInput && !rpcInput.value.trim()) rpcInput.value = getByokRpcs().join(', ') || CHAINS[1].rpcs;

  // The scanner is the landing tab, so warm its bundle and token list after
  // the first paint instead of waiting for the first keypress.
  if (document.querySelector('.tabpanel[data-panel="scanner"]')?.classList.contains('active')) {
    const warm = () => warmScanner();
    if (typeof window.requestIdleCallback === 'function') window.requestIdleCallback(warm, { timeout: 3000 });
    else setTimeout(warm, 1500);
  }
}

/** Switch the Token Analysis form between Ethereum and Base. */
function setChain(chainId, options = {}) {
  const next = CHAINS[chainId] ? chainId : 1;
  const changed = next !== activeChainId;
  const previous = CHAINS[activeChainId];
  const addressInput = $('scannerAddress');
  const rpcInput = $('scannerRpc');
  const wasPreset = addressInput
    && Object.values(previous.presets).some(address => address.toLowerCase() === addressInput.value.trim().toLowerCase());
  activeChainId = next;
  const chain = CHAINS[next];
  saveLastChain(next);

  if (changed) {
    shownCacheKey = null;
    // Stop an in-flight scan and remove the old chain's report immediately.
    clearTimeout(searchTimer);
    clearTimeout(autoScanTimer);
    lastAutoScanValue = '';
    searchController?.abort();
    searchRequest += 1;
    scanGeneration += 1;
    flowRunId += 1;
    running = false;
    const scanButton = $('scanBtn');
    if (scanButton) {
      scanButton.disabled = false;
      scanButton.textContent = 'Scan token';
    }
    const report = $('scannerReport');
    if (report) report.innerHTML = '<div class="scanner-empty">' + text(emptyText(chain)) + '</div>';
    setStatus('', false);
    if (options.sync !== false) syncScannerUrl({ chainId: next, token: null });
  }

  document.querySelectorAll('[data-chain-id]').forEach(button => {
    const active = Number(button.dataset.chainId) === next;
    button.classList.toggle('active', active);
    button.setAttribute('aria-checked', active ? 'true' : 'false');
  });

  if (addressInput) {
    addressInput.placeholder = chain.placeholder;
    addressInput.setAttribute('aria-label', 'Token name, symbol or contract address on ' + chain.label);
    if (wasPreset) addressInput.value = '';
  }
  const suggestions = $('scannerSuggestions');
  if (suggestions) suggestions.setAttribute('aria-label', chain.label + ' token matches');

  document.querySelectorAll('.preset-row [data-preset]').forEach((button, index) => {
    const keys = Object.keys(chain.presets);
    const key = keys[index];
    if (!key) {
      button.hidden = true;
      return;
    }
    button.hidden = false;
    button.dataset.preset = key;
    button.textContent = key;
    button.title = chain.label + ' preset';
    button.setAttribute('aria-label', 'Scan ' + key + ' on ' + chain.label);
  });

  if (rpcInput) rpcInput.value = getByokRpcs().join(', ') || chain.rpcs;
  const empty = document.querySelector('#scannerReport .scanner-empty');
  if (empty) empty.textContent = emptyText(chain);
  closeSuggestions();
  if (!changed) setStatus('', false);
  clearError();
}
