/** Public-endpoint lookups for transaction hashes and Solana signatures. */

import { decodeBitcoin } from './bitcoin.js';
import { EVM_CHAINS, evmRpcs } from './config.js';
import { fieldRows, hideExtra, showExtra } from './dom.js';
import { decodeEvm, decorateEvmSegments, evmChainIdFromSegments, rebuildEthRawHex } from './evm.js';
import { setChain } from './navigation.js';
import { fetchWithTimeout, getJson, rpc, solanaRpc } from './rpc.js';
import { state } from './state.js';
import { showMonero, showSolana, showTron } from './views.js';
import { b2h, hexToBytes } from './utils.js';
import { renderResults, refreshSummary, showOutput } from './ui.js';

export async function lookupEvmHash(hash, selection) {
  const generation = state.generation;
  const normalized = '0x' + hash.replace(/^0x/i, '').toLowerCase();
  const primary = selection === 'bsc' ? 56 : selection === 'eth' ? 1 : null;
  const chainIds = primary ? [primary, ...[1, 56].filter(id => id !== primary)] : [1, 56];
  const errors = [];

  for (const chainId of chainIds) {
    const chain = EVM_CHAINS[chainId];
    try {
      const transaction = await rpc(evmRpcs(chainId), 'eth_getTransactionByHash', [normalized]);
      if (!transaction) {
        errors.push(`${chain.name}: not found`);
        continue;
      }
      if (!['0x0', '0x1', '0x2', '0x3', '0x4'].includes(transaction.type || '0x0')) {
        throw new Error(`tx type ${transaction.type} can't be rebuilt (supported: 0x0 legacy, 0x1 EIP-2930, 0x2 EIP-1559, 0x3 EIP-4844, 0x4 EIP-7702)`);
      }

      const receipt = await rpc(evmRpcs(chainId), 'eth_getTransactionReceipt', [normalized]).catch(() => null);
      if (generation !== state.generation) return;

      const hex = rebuildEthRawHex(transaction);
      state.live = null;
      if (receipt && receipt.gasUsed) {
        try {
          const price = receipt.effectiveGasPrice || transaction.gasPrice || transaction.maxFeePerGas;
          if (price) {
            let feeWei = BigInt(receipt.gasUsed) * BigInt(price);
            if (receipt.blobGasUsed && receipt.blobGasPrice) {
              feeWei += BigInt(receipt.blobGasUsed) * BigInt(receipt.blobGasPrice);
            }
            state.live = {
              feeWei: feeWei.toString(),
              status: receipt.status,
              blob: !!(receipt.blobGasUsed && receipt.blobGasPrice)
            };
          }
        } catch (error) {
          // Keep the gas-limit estimate.
        }
      }

      state.fetchedRawHex = hex;
      const bytes = hexToBytes(hex).bytes;
      const context = { chain: 'evm', gen: generation };
      const segments = decodeEvm(bytes);
      renderResults(bytes, segments, context);
      showOutput();
      decorateEvmLater(bytes, segments, context);

      showExtra(
        `<h2>${chain.name} transaction</h2>`
        + fieldRows([
          ['Network', `${chain.name} (chain ID ${chainId})`],
          ['Status', receipt
            ? (receipt.status === '0x1' ? 'Success' : 'Failed')
            : transaction.blockNumber
              ? 'Included in block ' + parseInt(transaction.blockNumber, 16)
              : 'Pending (mempool)'],
          ['From (recovered by the node from the signature)', transaction.from],
          ['Tx hash', normalized]
        ])
      );

      const key = chainId === 56 ? 'bsc' : 'eth';
      setChain(key, `Found this transaction on ${chain.name}. Chain switched to ${chain.name}.`);
      return;
    } catch (error) {
      errors.push(`${chain.name}: ${error.message}`);
    }
  }

  throw new Error(
    'The EVM lookup failed or the hash was not found on Ethereum or BNB Smart Chain ('
    + errors.join(' · ')
    + '). Check the hash, or paste the raw hex.'
  );
}

async function decorateEvmLater(bytes, segments, context) {
  const chainId = evmChainIdFromSegments(segments);
  if (!Number.isFinite(chainId)) return;
  const changed = await decorateEvmSegments(segments, chainId).catch(() => false);
  if (changed && context.gen === state.generation) renderResults(bytes, segments, context);
}

async function fetchBitcoinRaw(txid) {
  let lastError = 'no response';
  try {
    const response = await fetchWithTimeout('https://bitcoin-rpc.publicnode.com', {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain' },
      body: JSON.stringify({ jsonrpc: '1.0', id: 1, method: 'getrawtransaction', params: [txid] })
    }, 15000);
    if (response.ok) {
      const payload = await response.json();
      if (payload.result) return payload.result;
      lastError = payload.error && payload.error.message || 'tx not found';
    } else {
      lastError = `HTTP ${response.status} from bitcoin-rpc.publicnode.com`;
    }
  } catch (error) {
    lastError = error.message;
  }

  for (const url of [`https://mempool.space/api/tx/${txid}/hex`, `https://blockstream.info/api/tx/${txid}/hex`]) {
    try {
      const response = await fetchWithTimeout(url, {}, 15000);
      if (response.ok) {
        const hex = (await response.text()).trim();
        if (hex) return hex;
      }
    } catch (error) {
      lastError = error.message;
    }
  }

  throw new Error('not found on Bitcoin (' + lastError + ')');
}

export async function lookupBitcoinHash(txid) {
  const generation = state.generation;
  state.live = null;
  const hex = await fetchBitcoinRaw(txid);
  if (generation !== state.generation) return;

  state.fetchedRawHex = hex;
  const bytes = hexToBytes(hex).bytes;
  const context = { chain: 'btc', gen: generation };
  renderResults(bytes, decodeBitcoin(bytes), context);
  showOutput();
  hideExtra();

  for (const url of [`https://mempool.space/api/tx/${txid}`, `https://blockstream.info/api/tx/${txid}`]) {
    try {
      const info = await getJson(url);
      if (generation !== state.generation) return;
      if (info && info.fee != null) {
        state.live = { feeSats: info.fee };
        refreshSummary(generation);
      }
      break;
    } catch (error) {
      // The fee stays unavailable.
    }
  }
}

export async function lookupTronHash(hash) {
  const generation = state.generation;
  const id = hash.replace(/^0x/i, '').toLowerCase();
  const post = endpoint => getJson('https://api.trongrid.io/wallet/' + endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ value: id })
  });

  const [transaction, info] = await Promise.all([
    post('gettransactionbyid'),
    post('gettransactioninfobyid').catch(() => null)
  ]);
  if (generation !== state.generation) return;
  if (!transaction || !transaction.raw_data_hex) throw new Error('not found on Tron');

  state.fetchedRawHex = transaction.raw_data_hex;
  await showTron(hexToBytes(transaction.raw_data_hex).bytes, { tx: transaction, inf: info });
}

export async function lookupSolanaSignature(signature) {
  const generation = state.generation;
  let result;
  try {
    result = await solanaRpc('getTransaction', [
      signature,
      { encoding: 'base64', maxSupportedTransactionVersion: 1 }
    ]);
  } catch (error) {
    // Older nodes can reject the v1 opt-in; retry with their default so legacy
    // and v0 transactions still work there.
    if (/maxSupportedTransactionVersion|version \(1\)/i.test(error.message)) {
      result = await solanaRpc('getTransaction', [signature, { encoding: 'base64' }]);
    } else {
      throw error;
    }
  }

  if (generation !== state.generation) return;
  if (!result) {
    throw new Error('Solana transaction not found (wrong signature, or the public RPC no longer keeps that old history)');
  }

  const bytes = Uint8Array.from(atob(result.transaction[0]), character => character.charCodeAt(0));
  state.fetchedRawHex = b2h(bytes);
  await showSolana(bytes, result);
}

export async function lookupMoneroHash(hash) {
  const generation = state.generation;
  const normalized = hash.replace(/^0x/i, '').toLowerCase();
  const errors = [];
  let hex = null;

  try {
    const response = await fetchWithTimeout(`https://monerospace.org/api/tx/${normalized}/hex`, {}, 15000);
    if (response.ok) {
      const text = (await response.text()).trim();
      if (/^[0-9a-f]+$/i.test(text) && text.length > 200) hex = text;
    }
    if (!hex) errors.push('monerospace.org: not found');
  } catch (error) {
    errors.push('monerospace.org: ' + error.message);
  }

  if (!hex) {
    try {
      const response = await fetchWithTimeout('https://xmr.nodely.dev:18089/get_transactions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ txs_hashes: [normalized], decode_as_json: false })
      }, 15000);
      if (response.ok) {
        const payload = await response.json();
        const transaction = payload.txs && payload.txs[0];
        hex = (transaction && (transaction.as_hex || transaction.txs_as_hex)) || null;
      }
      if (!hex) errors.push('xmr.nodely.dev: not found');
    } catch (error) {
      errors.push('xmr.nodely.dev: ' + error.message);
    }
  }

  if (!hex) {
    throw new Error(
      'lookup failed (' + errors.join(' · ') + '). The public Monero node and explorer can rate-limit, ' +
      'or miss very new or old txs. Paste the raw tx hex instead'
    );
  }
  if (generation !== state.generation) return;

  state.fetchedRawHex = hex;
  showMonero(hexToBytes(hex).bytes);
}

