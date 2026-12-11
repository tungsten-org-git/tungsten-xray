/** Contract / Token Analysis tab: search, scan orchestration and form events. */

import { copyFromButton } from './clipboard.js';
import { copyPayload, renderLivePartial, renderReport, resetLivePartial } from './scanner-report.js';
import { durationText, shortAddress, text, usd } from './scanner-format.js';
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

let running = false;
let scannerModulePromise = null;
let searchTimer = null;
let searchController = null;
let searchRequest = 0;
let suggestions = [];
let suggestionIndex = -1;
let activeScanAddress = '';
let scanGeneration = 0;

const $ = id => document.getElementById(id);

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
  resetLivePartial();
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
        if (generation === scanGeneration) renderLivePartial(partial, activeScanAddress);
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

  const reportTarget = $('scannerReport');
  if (reportTarget) {
    reportTarget.addEventListener('click', event => {
      const button = event.target.closest('[data-copy-value], [data-copy-kind]');
      if (button) copyFromButton(button, copyPayload).catch(() => {});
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
