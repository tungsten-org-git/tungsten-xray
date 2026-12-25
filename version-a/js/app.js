/** Application controller: input classification, routing, events and boot. */

import { exportDataFile } from './backup.js';
import { decodeBitcoin } from './bitcoin.js';
import './install.js';
import { trackPageView } from './metrics.js';
import { CHAIN_LABELS, CHAIN_NAMES, getByokRpcs, setByokRpcs } from './config.js';
import {
  $,
  clearOutput,
  hideExtra,
  resetToast,
  setError,
  setTab,
  showExtra,
  toast
} from './dom.js';
import {
  decodeEvm,
  evmChainId,
  evmChainKey
} from './evm.js';
import {
  lookupBitcoinHash,
  lookupEvmHash,
  lookupMoneroHash,
  lookupSolanaSignature,
  lookupTronHash
} from './lookups.js';
import { setChain, tabFor } from './navigation.js';
import { clearScannerUrl, syncScannerTabUrl, wireScanner } from './scanner-view.js';
import { wireCopyAnywhere } from './copy-anywhere.js';
import { SAMPLES } from './samples.js';
import { backupSectionHtml, esc, icon, initShell, mountBackupControls, openModal } from './shell.js';
import { looksLikeSolanaTransaction } from './solana.js';
import { beginDecode, cancelPending, isStale, state } from './state.js';
import { copyFetched, copySummary, renderResults, showOutput } from './ui.js';
import {
  renderEvm,
  runSolRewrite,
  showEvmInfo,
  showMonero,
  showMoneroAddress,
  showSolana,
  showTron
} from './views.js';
import { lookupBitcoinWallet, lookupEvmWallet, lookupSolanaWallet, lookupTronWallet } from './wallets.js';
import {
  base58Decode,
  hasValidBase58Checksum,
  hexToBytes,
  h2b,
  isEvmRawBytes
} from './utils.js';

const HASH_CHAINS = ['btc', 'eth', 'bsc', 'tron', 'xmr'];
const XRAY_STORAGE_PREFIXES = ['xray:', 'xray.', 'xray-'];
let shellApi = null;

function isXrayKey(key) {
  return Boolean(key) && XRAY_STORAGE_PREFIXES.some(prefix => key.startsWith(prefix));
}

function collectXrayState() {
  const saved = {};
  try {
    for (let index = 0; index < localStorage.length; index += 1) {
      const key = localStorage.key(index);
      if (isXrayKey(key)) saved[key] = localStorage.getItem(key);
    }
  } catch (error) {
    // Storage can be unavailable in private mode.
  }
  return saved;
}

function clearXrayState() {
  try {
    const keys = [];
    for (let index = 0; index < localStorage.length; index += 1) {
      const key = localStorage.key(index);
      if (isXrayKey(key)) keys.push(key);
    }
    keys.forEach(key => localStorage.removeItem(key));
  } catch (error) {
    // Storage can be unavailable in private mode.
  }
}

function applyXrayState(next) {
  clearXrayState();
  if (next && typeof next === 'object') {
    Object.entries(next).forEach(([key, value]) => {
      if (!isXrayKey(key) || typeof value !== 'string') return;
      try {
        localStorage.setItem(key, value);
      } catch (error) {
        // Ignore quota errors.
      }
    });
  }
  const rpcInput = $('scannerRpc');
  if (rpcInput) rpcInput.value = getByokRpcs().join(', ');
  shellApi?.setTheme(localStorage.getItem('xray.theme') || 'dark');
}

function openSettings() {
  const byok = getByokRpcs().join(', ');
  openModal({
    title: 'Settings',
    html: `<section class="settings-section">
      <h3>${icon('settings')} Custom RPC (bring your own)</h3>
      <p class="settings-about">Add one or more Ethereum, Base or BSC RPC endpoints, comma separated. Hosted public RPCs give 10 free token scans per day (local time); the count resets each day. With your own RPC, token scans are unlimited and never use the free daily hosted-RPC scans. Deep probes stay Pro.</p>
      <label class="field-label" for="byokRpcInput">RPC endpoint URLs</label>
      <textarea id="byokRpcInput" spellcheck="false" placeholder="https://your-rpc.example">${esc(byok)}</textarea>
      <div class="modal-actions modal-actions--left">
        <button type="button" class="btn btn--primary btn--sm" data-save-byok>${icon('check')} Save RPC</button>
        <button type="button" class="btn btn--ghost btn--sm" data-clear-byok>Clear</button>
      </div>
    </section>
    ${backupSectionHtml()}`,
    onMount(modal, close) {
      const input = modal.querySelector('#byokRpcInput');
      modal.querySelector('[data-save-byok]')?.addEventListener('click', () => {
        const urls = String(input?.value || '').split(/[\s,]+/).map(value => value.trim()).filter(Boolean);
        const invalid = urls.find(value => !/^https?:\/\//i.test(value));
        if (invalid) {
          toast('RPC endpoints must start with http:// or https://: ' + invalid);
          return;
        }
        setByokRpcs(urls.join(', '));
        const rpcInput = $('scannerRpc');
        if (rpcInput) rpcInput.value = urls.join(', ');
        toast(urls.length
          ? 'Custom RPC saved. Token scans are unlimited with your endpoint.'
          : 'Custom RPC cleared. Free hosted scans apply again.');
        close();
      });
      modal.querySelector('[data-clear-byok]')?.addEventListener('click', () => {
        setByokRpcs('');
        const rpcInput = $('scannerRpc');
        if (rpcInput) rpcInput.value = '';
        toast('Custom RPC cleared. Free hosted scans apply again.');
        close();
      });
      mountBackupControls(modal, {
        app: 'xray',
        label: 'Tungsten X-Ray',
        getState: collectXrayState,
        applyState: applyXrayState,
        onReset: () => {
          clearXrayState();
          shellApi?.setTheme('dark');
          const rpcInput = $('scannerRpc');
          if (rpcInput) rpcInput.value = '';
          const report = $('scannerReport');
          if (report) report.innerHTML = '';
          hideResults();
        }
      });
    }
  });
}

function extractTarget(input) {
  const text = String(input || '').trim();
  if (!text) return text;

  const withoutWhitespace = text.replace(/\s+/g, '');
  if (/^(0x)?[0-9a-f]{80,}$/i.test(withoutWhitespace)) return withoutWhitespace;
  if (/^[A-Za-z0-9+/]{100,}={0,2}$/.test(withoutWhitespace) && (withoutWhitespace.length > 110 || /[+/=]/.test(withoutWhitespace))) {
    return withoutWhitespace;
  }

  const evmHash = text.match(/0x[0-9a-fA-F]{64}(?![0-9a-fA-F])/);
  if (evmHash) return evmHash[0];

  const hexHash = text.match(/(?:^|[^0-9a-fA-F])([0-9a-fA-F]{64})(?![0-9a-fA-F])/);
  if (hexHash) return hexHash[1].toLowerCase();

  const base58Signature = text.match(/(?:^|[^1-9A-HJ-NP-Za-km-z])([1-9A-HJ-NP-Za-km-z]{87,88})(?![1-9A-HJ-NP-Za-km-z])/);
  if (base58Signature) return base58Signature[1];

  const evmAddress = text.match(/0x[0-9a-fA-F]{40}(?![0-9a-fA-F])/);
  if (evmAddress) return evmAddress[0];

  const moneroAddress = text.match(/(?:^|[^1-9A-HJ-NP-Za-km-z])(4[1-9A-HJ-NP-Za-km-z]{105}|[48][1-9A-HJ-NP-Za-km-z]{94})(?![1-9A-HJ-NP-Za-km-z])/);
  if (moneroAddress) return moneroAddress[1];

  const bitcoinBech32 = text.match(/(?:^|[^a-z0-9])(bc1[a-z0-9]{20,70})(?![a-z0-9])/i);
  if (bitcoinBech32) return bitcoinBech32[1];

  const base58Address = text.match(/(?:^|[^1-9A-HJ-NP-Za-km-z])([1-9A-HJ-NP-Za-km-z]{26,44})(?![1-9A-HJ-NP-Za-km-z])/);
  if (base58Address) return base58Address[1];

  return text;
}

const looksLikeMonero = bytes => (
  bytes.length > 60
  && (bytes[0] === 1 || bytes[0] === 2)
  && bytes[1] < 0x80
  && bytes[2] > 0
  && bytes[2] < 0x80
  && (bytes[3] === 2 || bytes[3] === 0xff)
);

async function classify(input, selection) {
  if (!input) return { type: 'base' };
  if (/^0x[0-9a-f]{40}$/i.test(input)) return { type: 'wallet-evm' };

  if (/^(0x)?[0-9a-f]{64}$/i.test(input)) {
    if (/^0x/i.test(input)) return { type: 'hash-evm' };
    return {
      type: 'hash',
      preference: HASH_CHAINS.includes(selection) ? selection : 'auto'
    };
  }

  if (input.length >= 80 && /^(0x)?([0-9a-f]{2})+$/i.test(input)) {
    const bytes = h2b(input.replace(/^0x/i, ''));
    if (isEvmRawBytes(bytes)) {
      try {
        decodeEvm(bytes);
        return { type: 'raw-evm', bytes };
      } catch (error) {
        // A Solana signature can also look like an RLP list marker.
      }
      if (looksLikeSolanaTransaction(bytes)) return { type: 'raw-sol', bytes };
      return { type: 'raw-evm', bytes };
    }
    if (bytes[0] === 0x0a && bytes[1] === 0x02) return { type: 'raw-tron', bytes };
    if (looksLikeSolanaTransaction(bytes)) return { type: 'raw-sol', bytes };
    if (looksLikeMonero(bytes)) return { type: 'raw-xmr', bytes };
    return { type: 'base', bytes };
  }

  if (/^0x[0-9a-f]{38,40}$/i.test(input) && input.length !== 42) return { type: 'bad-address' };
  if (/^(0x)?[0-9a-f]+$/i.test(input)) return { type: 'base' };
  if (/^[48][1-9A-HJ-NP-Za-km-z]{94}$/.test(input) || /^4[1-9A-HJ-NP-Za-km-z]{105}$/.test(input)) {
    return { type: 'wallet-xmr' };
  }
  if (/^bc1[a-z0-9]{20,70}$/i.test(input)) return { type: 'wallet-btc' };

  if (/^[1-9A-HJ-NP-Za-km-z]{25,90}$/.test(input)) {
    const decoded = base58Decode(input);
    if (decoded.length === 64) return { type: 'sol-signature' };
    if (decoded.length === 32) return { type: 'wallet-sol' };
    if (decoded.length === 25 && await hasValidBase58Checksum(decoded)) {
      if (decoded[0] === 0x41 && input[0] === 'T') return { type: 'wallet-tron' };
      if (decoded[0] === 0 || decoded[0] === 5) return { type: 'wallet-btc' };
    }
    return { type: 'bad-key' };
  }

  if (/^[A-Za-z0-9+/]{100,}={0,2}$/.test(input)) {
    try {
      const bytes = Uint8Array.from(atob(input), character => character.charCodeAt(0));
      if (looksLikeSolanaTransaction(bytes) || selection === 'sol') return { type: 'raw-sol-base64', bytes };
    } catch (error) {
      // Not valid base64.
    }
    return { type: 'base' };
  }

  return { type: 'base' };
}

function hashOrder(preference) {
  if (preference === 'btc') return ['btc', 'evm', 'tron', 'xmr'];
  if (preference === 'tron') return ['tron', 'evm', 'btc', 'xmr'];
  if (preference === 'xmr') return ['xmr', 'evm', 'btc', 'tron'];
  return ['evm', 'btc', 'tron', 'xmr'];
}

function syncUrl(value) {
  try {
    if (!value || value.length > 140) return;
    const url = new URL(location.href);
    url.searchParams.set('tx', value);
    url.searchParams.delete('hex');
    history.replaceState(null, '', url.pathname + url.search + url.hash);
  } catch (error) {
    // Ignore history errors.
  }
}

function showWorking(headline, detail) {
  showExtra('<h2>' + headline + '</h2><div class="field-val">' + detail + '</div>');
}

function hideResults() {
  const grid = $('outputGrid');
  if (grid) grid.style.display = 'none';
  hideExtra();
  const summary = $('summaryCard');
  if (summary) summary.style.display = 'none';
  state.summaryRows = [];
  const fetched = $('fetchedBox');
  if (fetched) fetched.style.display = 'none';
}

function selectEvmChain(bytes) {
  let chainId = null;
  try {
    chainId = evmChainId(bytes);
  } catch (error) {
    chainId = null;
  }

  const chain = evmChainKey(chainId);
  if (chainId == null || chainId === 1 || chainId === 56 || chainId === 97) {
    setChain(chain, `Detected an EVM transaction${chainId != null ? ' (chain ID ' + chainId + ')' : ''}. Chain switched to ${CHAIN_LABELS[chain]}.`);
  } else if ($('chainSel').value !== 'auto') {
    $('chainSel').value = 'auto';
    toast(`Detected an EVM transaction on ${CHAIN_NAMES[chainId] || 'chain ID ' + chainId}. The chain selector has no option for that chain, so it is on Auto-detect. The byte layout is the same.`);
  }
}

function renderRawEvm(bytes, generation) {
  selectEvmChain(bytes);
  state.fetchedRawHex = null;
  renderEvm(bytes, decodeEvm(bytes), { chain: 'evm', gen: generation });
  showOutput();
  showEvmInfo(bytes);
}

function decodeBase(raw, generation) {
  let parsed;
  try {
    parsed = hexToBytes(raw);
  } catch (error) {
    setError(error.message);
    hideResults();
    return null;
  }

  const bytes = parsed.bytes;
  if (bytes.length === 32) {
    setError('This is a 32-byte hash, not a full raw transaction. Paste a transaction hash without a chain prefix, or paste the full raw hex.');
    hideResults();
    return null;
  }

  if (isEvmRawBytes(bytes)) {
    renderRawEvm(bytes, generation);
    return null;
  }

  try {
    const segments = decodeBitcoin(bytes);
    state.fetchedRawHex = null;
    renderResults(bytes, segments, { chain: 'btc', gen: generation });
    showOutput();
    return true;
  } catch (error) {
    setError(error.message);
    hideResults();
    return null;
  }
}

async function decodeInput() {
  const generation = beginDecode();
  let raw = $('hexInput').value.trim();
  const cleaned = extractTarget(raw);
  if (cleaned && cleaned !== raw) {
    $('hexInput').value = cleaned;
    raw = cleaned;
  }

  const input = raw.replace(/\s+/g, '');
  const selection = $('chainSel').value || 'auto';
  resetToast();
  hideExtra();
  state.lastRender = null;
  state.fetchedRawHex = null;
  state.live = null;
  state.summaryRows = [];
  hideResults();
  if (!input) {
    setError('Paste a transaction hash, an explorer URL, raw hex, or a wallet address first.');
    return;
  }

  let kind;
  try {
    kind = await classify(input, selection);
  } catch (error) {
    kind = { type: 'base' };
  }
  if (isStale(generation)) return;

  if (kind.type === 'hash') {
    tabFor('tx');
    const errors = [];
    for (const chain of hashOrder(kind.preference)) {
      hideResults();
      setError('');
      state.fetchedRawHex = null;
      state.live = null;
      showWorking('Looking for this hash…', `Trying ${CHAIN_LABELS[chain] || chain}. A 64-character hash looks identical on several chains.`);
      try {
        if (chain === 'evm') await lookupEvmHash(input, selection);
        else if (chain === 'btc') await lookupBitcoinHash(input);
        else if (chain === 'tron') await lookupTronHash(input);
        else await lookupMoneroHash(input);
        if (isStale(generation)) return;
        if (chain === 'btc') setChain('btc', 'Found this transaction on Bitcoin. Chain switched to Bitcoin.');
        else if (chain === 'tron') setChain('tron', 'Found this transaction on Tron. Chain switched to Tron.');
        else if (chain === 'xmr') setChain('xmr', 'Found this transaction on Monero. Chain switched to Monero.');
        tabFor('tx');
        syncUrl(input);
        return;
      } catch (error) {
        if (isStale(generation)) return;
        errors.push(`${CHAIN_LABELS[chain] || chain}: ${error.message}`);
      }
    }
    if (isStale(generation)) return;
    hideResults();
    setError('This hash could not be decoded on any chain. Tried: ' + errors.join(' · ') + '. Check the hash, or paste the raw transaction hex.');
    return;
  }

  if (kind.type === 'hash-evm') {
    tabFor('tx');
    hideResults();
    setError('');
    showWorking('Looking for this transaction…', 'Querying Ethereum and BNB Smart Chain. The lookup ignores the chain selector for this 0x hash.');
    try {
      await lookupEvmHash(input, selection === 'bsc' ? 'bsc' : selection === 'eth' ? 'eth' : 'auto');
      if (isStale(generation)) return;
      syncUrl(input);
    } catch (error) {
      if (isStale(generation)) return;
      hideResults();
      setError(error.message);
    }
    return;
  }

  if (['raw-evm', 'raw-tron', 'raw-sol', 'raw-xmr'].includes(kind.type)) {
    tabFor('tx');
    const bytes = kind.bytes || h2b(input.replace(/^0x/i, ''));
    setError('');
    hideResults();
    state.live = null;
    try {
      if (kind.type === 'raw-evm') {
        renderRawEvm(bytes, generation);
      } else if (kind.type === 'raw-tron') {
        setChain('tron', 'Detected a raw Tron transaction. Chain switched to Tron.');
        await showTron(bytes, null);
      } else if (kind.type === 'raw-sol') {
        setChain('sol', 'Detected a raw Solana transaction. Chain switched to Solana.');
        await showSolana(bytes, null);
      } else {
        setChain('xmr', 'Detected a raw Monero transaction. Chain switched to Monero.');
        showMonero(bytes);
      }
    } catch (error) {
      hideResults();
      setError(error.message);
    }
    return;
  }

  if (kind.type === 'bad-key') {
    hideResults();
    setError('That looks like a base58 address or signature, but its length or checksum is not valid for Bitcoin, Tron, Solana or Monero. Copy it again and check for a missing or extra character.');
    return;
  }

  if (kind.type === 'bad-address') {
    hideResults();
    setError(`An EVM address must be 0x followed by 40 hex characters (42 characters total). This one has ${input.length} characters.`);
    return;
  }

  if (kind.type === 'base') {
    const decoded = decodeBase(input, generation);
    if (decoded && $('outputGrid').style.display === 'grid') {
      tabFor('tx');
      setChain('btc', selection === 'auto'
        ? 'Detected a Bitcoin transaction. Chain set to Bitcoin.'
        : `Detected Bitcoin data. Chain switched from ${CHAIN_LABELS[selection] || selection} to Bitcoin.`);
      syncUrl(input);
    }
    return;
  }

  const target = kind.type === 'wallet-btc' ? 'btc'
    : kind.type === 'wallet-evm' ? (selection === 'bsc' ? 'bsc' : 'eth')
      : kind.type === 'wallet-tron' ? 'tron'
        : kind.type === 'wallet-sol' ? 'sol'
          : kind.type === 'wallet-xmr' ? 'xmr'
            : kind.type === 'sol-signature' ? 'sol'
              : kind.type === 'raw-sol-base64' ? 'sol'
                : null;

  tabFor(kind.type);
  if (target && target !== selection) {
    const what = kind.type === 'wallet-btc' ? 'a Bitcoin address'
      : kind.type === 'wallet-evm' ? 'an EVM address'
        : kind.type === 'wallet-tron' ? 'a Tron address'
          : kind.type === 'wallet-sol' ? 'a Solana address'
            : kind.type === 'wallet-xmr' ? 'a Monero address'
              : kind.type === 'sol-signature' ? 'a Solana transaction signature'
                : 'a Solana transaction';
    setChain(target, `Detected ${what}. Chain switched from ${CHAIN_LABELS[selection] || selection} to ${CHAIN_LABELS[target]}.`);
  }

  hideResults();
  setError('');
  showWorking('Working…', 'Querying public endpoints…');
  try {
    switch (kind.type) {
      case 'wallet-btc':
        await lookupBitcoinWallet(input);
        if (isStale(generation)) return;
        syncUrl(input);
        break;
      case 'wallet-evm':
        await lookupEvmWallet(input);
        if (isStale(generation)) return;
        syncUrl(input);
        break;
      case 'wallet-tron':
        await lookupTronWallet(input);
        if (isStale(generation)) return;
        syncUrl(input);
        break;
      case 'wallet-sol':
        await lookupSolanaWallet(input);
        if (isStale(generation)) return;
        syncUrl(input);
        break;
      case 'wallet-xmr':
        showMoneroAddress(input);
        syncUrl(input);
        break;
      case 'sol-signature':
        await lookupSolanaSignature(input);
        if (isStale(generation)) return;
        syncUrl(input);
        break;
      case 'raw-sol-base64':
        await showSolana(kind.bytes, null);
        break;
    }
  } catch (error) {
    if (isStale(generation)) return;
    hideResults();
    setError(error.message);
  }
}

function clearAll() {
  cancelPending();
  state.tabValues[state.activeTab] = '';
  $('hexInput').value = '';
  clearOutput();
}

function wireEvents() {
  hideExtra();

  $('decodeBtn').addEventListener('click', () => {
    decodeInput().catch(error => setError(error.message));
  });
  $('clearBtn').addEventListener('click', clearAll);
  $('copySummaryBtn').addEventListener('click', event => {
    copySummary(event.currentTarget).catch(() => {});
  });

  document.querySelectorAll('[data-export-summary]').forEach(button => {
    button.addEventListener('click', () => {
      const format = button.dataset.exportSummary === 'csv' ? 'csv' : 'json';
      const render = state.lastRender;
      const chain = render?.context?.chain || 'tx';
      const fields = (render?.segments || []).map(segment => ({
        label: segment.label,
        value: segment.value,
        start: segment.start,
        end: segment.end
      }));
      const summary = state.summaryRows.map(row => ({ label: row[0], value: row[1] }));
      const data = {
        app: 'tungsten-xray',
        kind: 'transaction',
        chain,
        summary,
        fields,
        rawHex: state.fetchedRawHex || null
      };
      const rows = [
        ...summary.map(row => ({ section: 'Summary', field: row.label, value: row.value })),
        ...fields.map(field => ({ section: 'Field', field: field.label, value: field.value }))
      ];
      exportDataFile(format, `tungsten-xray-${chain}-${new Date().toISOString().slice(0, 10)}`, {
        data,
        rows,
        columns: [
          { key: 'section', label: 'Section' },
          { key: 'field', label: 'Field' },
          { key: 'value', label: 'Value' }
        ]
      });
      toast(format === 'csv' ? 'Transaction CSV exported.' : 'Transaction JSON exported.');
    });
  });

  document.querySelectorAll('[data-sample]').forEach(button => {
    button.addEventListener('click', () => {
      const sample = SAMPLES[button.dataset.sample];
      if (!sample) return;
      $('hexInput').value = sample;
      decodeInput().catch(error => setError(error.message));
    });
  });

  document.querySelectorAll('.tab').forEach(button => {
    button.addEventListener('click', () => {
      const wanted = button.dataset.tab;
      if (wanted === state.activeTab) return;
      if (state.activeTab !== 'scanner') {
        state.tabValues[state.activeTab || 'tx'] = $('hexInput').value;
      }
      cancelPending();
      clearOutput();
      setTab(wanted);
      if (wanted === 'scanner') {
        syncScannerTabUrl();
        return;
      }
      clearScannerUrl();
      if (wanted === 'wallets') $('chainSel').value = 'auto';
      $('hexInput').value = state.tabValues[wanted] || '';
    });
  });

  $('fetchedBox').addEventListener('click', event => {
    const button = event.target.closest('[data-copy-fetched]');
    if (button) copyFetched(button).catch(() => {});
  });

  $('extraBox').addEventListener('click', event => {
    const link = event.target.closest('[data-tx]');
    if (link) {
      event.preventDefault();
      $('chainSel').value = link.dataset.chain || 'auto';
      $('hexInput').value = link.dataset.tx;
      decodeInput().catch(error => setError(error.message));
      window.scrollTo({ top: 0, behavior: 'smooth' });
      return;
    }
    if (event.target.closest('[data-sol-rewrite]')) runSolRewrite();
  });

  const input = $('hexInput');
  input.addEventListener('paste', () => setTimeout(() => {
    const target = extractTarget(input.value);
    if (target && target !== input.value.trim()) input.value = target;
    if (input.value.trim()) decodeInput().catch(error => setError(error.message));
  }, 0));
  input.addEventListener('keydown', event => {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      decodeInput().catch(error => setError(error.message));
    }
  });
}

function readUrlTarget() {
  try {
    const parameters = new URLSearchParams(location.search);
    return parameters.get('tx') || parameters.get('hex') || '';
  } catch (error) {
    return '';
  }
}

async function boot() {
  trackPageView();
  shellApi = initShell({
    themeKey: 'xray.theme',
    defaultTheme: 'dark',
    offlineFile: '../version-b/index.html',
    app: 'xray'
  });
  $('settingsBtn')?.addEventListener('click', openSettings);
  if (!window.__TUNGSTEN_SINGLE_FILE__ && 'serviceWorker' in navigator && /^https?:$/.test(location.protocol)) {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  }

  const parameters = new URLSearchParams(location.search);
  const tabParameter = parameters.get('tab');
  const hasTransactionTarget = Boolean(parameters.get('tx') || parameters.get('hex'));
  // Token Analysis is the landing tab for X and Telegram traffic. An explicit
  // tab or a transaction target still wins, so existing links keep working.
  const initialTab = hasTransactionTarget
    ? 'tx'
    : tabParameter === 'tx' || tabParameter === 'wallets'
      ? tabParameter
      : 'scanner';
  setTab(initialTab);
  wireEvents();
  wireScanner();
  wireCopyAnywhere();
  $('hexInput').placeholder = 'Paste a transaction hash, explorer URL, raw hex, or wallet address. Bitcoin, EVM chains, Tron, Solana and Monero are supported.';

  // The scanner reads its own tab, chain and token parameters. Do not decode
  // the default Bitcoin sample behind the hidden decoder panel.
  if (initialTab !== 'tx') return;

  const target = readUrlTarget();
  if (target) {
    $('hexInput').value = extractTarget(target) || target;
  } else {
    $('hexInput').value = SAMPLES.segwit;
    $('chainSel').value = 'btc';
  }

  try {
    await decodeInput();
  } catch (error) {
    setError(error.message);
  }
}

boot();
