/** Build the plain-English summary rows from decoded segments. */

import { CHAIN_NAMES, nativeToken } from './config.js';
import { state } from './state.js';
import { findSegment, formatUnits } from './utils.js';

function evmSummary(segments, live) {
  const rows = [];
  const chainIdHex = findSegment(segments, /^Chain ID$/);
  let chainId = chainIdHex ? Number(chainIdHex) : null;
  if (chainId == null) {
    const v = Number(findSegment(segments, /^v$/) || NaN);
    if (v >= 35) chainId = Math.floor((v - 35) / 2);
  }

  const token = nativeToken(chainId);
  rows.push([
    'Chain',
    chainId != null
      ? `${CHAIN_NAMES[chainId] || 'EVM chain'} (chain ID ${chainId})`
      : 'EVM transaction with no chain ID (legacy, no replay protection)'
  ]);

  const toRaw = findSegment(segments, /^To Address$/) || '';
  const to = /^0x[0-9a-fA-F]{8,}/.test(toRaw) ? toRaw : '';
  const wei = findSegment(segments, /^Value \(wei\)$/);
  const dataRaw = findSegment(segments, /^Calldata$/) || '';
  const data = /^0x[0-9a-fA-F]+$/.test(dataRaw) ? dataRaw.slice(2) : '';
  const gas = findSegment(segments, /^Gas Limit$/);
  const maxFee = findSegment(segments, /^Max Fee \(wei\)$/) || findSegment(segments, /^Gas Price \(wei\)$/);
  let movedWei = 0n;
  try {
    movedWei = BigInt(wei || 0);
  } catch (error) {
    movedWei = 0n;
  }

  const valueText = formatUnits(movedWei.toString(), token.dec) + ' ' + token.sym;
  const tokenMove = findSegment(segments, /^Token Transfer$/);
  const action = tokenMove
    ? tokenMove + (movedWei > 0n ? ', and it also sends ' + valueText + ' to the same contract' : '')
    : !to
      ? `Deploys a new contract with ${data.length / 2} bytes of init code${movedWei > 0n ? ' and sends ' + valueText : ''}`
      : data
        ? `Calls a contract with ${data.length / 2} bytes of data${movedWei > 0n ? ' and sends ' + valueText : ' and sends no ' + token.sym}`
        : `Sends ${valueText} to ${to.slice(0, 10)}…${to.slice(-6)}`;
  rows.push(['Action', action]);

  let feeText = 'Not shown in this transaction.';
  try {
    const blobHashes = findSegment(segments, /^Blob Versioned Hashes$/) || '';
    const blobCount = Number((blobHashes.match(/^(\d+)/) || [])[1] || 0);
    const maxBlobFee = findSegment(segments, /^Max Fee Per Blob Gas \(wei\)$/);
    let upperBound = BigInt(gas) * BigInt(maxFee);
    if (blobCount && maxBlobFee) upperBound += BigInt(blobCount) * 131072n * BigInt(maxBlobFee);
    feeText = `Up to ${formatUnits(upperBound.toString(), token.dec)} ${token.sym} (gas limit × max fee${blobCount ? ' + blob gas' : ''}). The real fee is usually lower.`;
  } catch (error) {
    // Keep the generic text.
  }

  if (live.feeWei != null) {
    try {
      feeText = `${formatUnits(live.feeWei, token.dec)} ${token.sym} (actual fee: gas used × effective gas price${live.blob ? ' + blob gas' : ''}, read from the chain)`;
    } catch (error) {
      // Keep the upper bound.
    }
  }
  rows.push(['Fees paid', feeText]);

  const flags = [];
  const tokenName = chainId === 56 || chainId === 97 ? 'BEP-20' : 'ERC-20';
  if (!to) flags.push('Contract creation: this transaction deploys code.');
  if (tokenMove) {
    flags.push(`It moves a token, not ${token.sym}. The token contract sets the real amount and decimals.`);
  } else if (data.startsWith('095ea7b3')) {
    flags.push('Token approval: it lets a contract spend your tokens. Check the amount, because unlimited approval is risky.');
  } else if (data.startsWith('a9059cbb')) {
    flags.push(`${tokenName} token transfer. The token symbol and decimals could not be read from the chain.`);
  }
  if (data && movedWei === 0n) {
    flags.push(`No ${token.sym} moves here, only contract data. Read the calldata before you trust it.`);
  }
  if (gas && Number(gas) > 1000000) {
    flags.push('High gas limit (' + Number(gas).toLocaleString() + '), which is unusual for a simple transfer.');
  }

  const plainNote = live.feeWei != null
    ? 'Nothing unusual in the bytes. Status and the actual fee were read from the chain.'
    : 'Nothing unusual in the bytes. Status and the real fee need a block explorer.';
  rows.push([flags.length ? 'Red flags' : 'Notes', flags.length ? flags.join(' ') : plainNote]);
  return rows;
}

function tronSummary(segments, live) {
  const contractType = findSegment(segments, /^Contract Type$/);
  const from = findSegment(segments, /^From \(owner\)$/);
  const to = findSegment(segments, /^To$/);
  const token = findSegment(segments, /^Token Transfer$/);
  const amount = findSegment(segments, /^Amount$/) || findSegment(segments, /^Call Value$/);
  const contract = findSegment(segments, /^Token Contract$/);
  const callTo = findSegment(segments, /^Contract Address$/);
  const feeLimit = findSegment(segments, /^Fee Limit$/);

  const fee = live.feeSun != null
    ? `${(Number(live.feeSun) / 1e6).toLocaleString('en-US', { maximumFractionDigits: 6 })} TRX (fee paid, from the block result)`
    : feeLimit
      ? 'Fee limit ' + feeLimit + '. The real cost is bandwidth and energy.'
      : 'Not in the raw bytes. The fee comes from the block result.';

  return [
    ['Chain', 'Tron'],
    ['Asset', token ? (contract || 'TRC-20 token') : 'TRX (native coin)'],
    ['Amount', token || amount || 'No transfer amount in this contract call.'],
    [
      'Action',
      (contractType || 'Contract call')
      + (from ? ' · from ' + from : '')
      + (to && to !== from ? ' · to ' + to : '')
      + (callTo ? ' · contract ' + callTo : '')
    ],
    ['Fees paid', fee],
    ['Notes', 'Tron signs SHA-256 of the raw data, so the TxID can be recomputed from these bytes.']
  ];
}

function solanaSummary(segments, live) {
  const instructionCount = segments.filter(segment => /^Instruction #\d+ Data$/.test(segment.label)).length;
  const first = findSegment(segments, /^Instruction #0 Data$/);
  const moved = segments
    .filter(segment => /^Instruction #\d+ Transfer$/.test(segment.label))
    .map(segment => segment.value);
  const fee = live.feeLamports != null
    ? `${(Number(live.feeLamports) / 1e9).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 9 })} SOL (fee paid, from the RPC; the raw bytes do not carry it)`
    : null;

  return [
    ['Chain', 'Solana'],
    ['Action', moved.length
      ? `${instructionCount} instruction(s). ${moved.join('; ')}`
      : `${instructionCount} instruction(s). First: ${first || 'unknown'}`],
    ['Fees paid', fee || 'Not in the bytes. The fee and the status come from the RPC when you paste a signature.'],
    ['Notes', 'Account keys are public, so anyone can see which programs and wallets this transaction touches.']
  ];
}

function moneroSummary(segments) {
  const inputCount = segments.filter(segment => /^Input #\d+ Type$/.test(segment.label)).length;
  const outputCount = segments.filter(segment => /^Output #\d+ One-time Public Key \(stealth\)$/.test(segment.label)).length;
  return [
    ['Chain', 'Monero'],
    ['Action', `${inputCount} input(s) and ${outputCount} output(s). Amounts are hidden.`],
    ['Fees paid', findSegment(segments, /^Transaction Fee/) || 'Hidden in this transaction format.'],
    ['Notes', 'The sender is hidden in a ring of decoys. The fee, ring shape and timing are public.']
  ];
}

function bitcoinSummary(segments, live) {
  const inputCount = segments.filter(segment => /^Input #\d+ Previous TXID$/.test(segment.label)).length;
  const outputCount = segments.filter(segment => /^Output #\d+ Value$/.test(segment.label)).length;
  const segwit = segments.some(segment => /^SegWit Marker/.test(segment.label));

  let total = 0;
  segments.forEach(segment => {
    if (/^Output #\d+ Value$/.test(segment.label)) {
      const match = segment.value.match(/^(\d+) sats/);
      if (match) total += Number(match[1]);
    }
  });

  const fee = live.feeSats != null
    ? `${(Number(live.feeSats) / 1e8).toFixed(8)} BTC (miner fee, from the explorer; not in the raw bytes)`
    : null;

  const scripts = segments
    .filter(segment => /^Output #\d+ ScriptPubKey$/.test(segment.label))
    .map(segment => segment.value);
  const outputType = script => (
    script.startsWith('6a') ? 'OP_RETURN data'
      : script.startsWith('0014') ? 'P2WPKH (SegWit)'
        : script.startsWith('0020') ? 'P2WSH (SegWit)'
          : script.startsWith('5120') ? 'P2TR (Taproot)'
            : script.startsWith('a914') ? 'P2SH'
              : script.startsWith('76a914') ? 'P2PKH (legacy)'
                : 'non-standard script'
  );
  const kinds = [...new Set(scripts.map(outputType))];

  const flags = [];
  if (kinds.indexOf('OP_RETURN data') >= 0) flags.push('Has an OP_RETURN output: someone wrote data on-chain.');
  if (outputCount > 5) flags.push(`${outputCount} outputs: looks like a batch payment or a consolidation.`);
  if (inputCount > 5) flags.push(`${inputCount} inputs: a large spend or a UTXO consolidation.`);

  return [
    ['Chain', 'Bitcoin' + (segwit ? ' (SegWit)' : ' (legacy)')],
    ['Action', `${inputCount} input(s) to ${outputCount} output(s), ${(total / 1e8).toFixed(8)} BTC in the outputs`],
    ['Fees paid', fee || 'Not in the raw bytes. Fee = value of the spent outputs minus value of these outputs.'],
    [
      flags.length ? 'Red flags' : 'Notes',
      flags.length
        ? flags.join(' ')
        : 'Output types: ' + (kinds.join(', ') || 'unknown') + '. Nothing unusual in the bytes.'
    ]
  ];
}

export function buildSummary(segments, context) {
  const live = state.live || {};
  if (context.chain === 'evm') return evmSummary(segments, live);
  if (context.chain === 'tron') return tronSummary(segments, live);
  if (context.chain === 'sol') return solanaSummary(segments, live);
  if (context.chain === 'xmr') return moneroSummary(segments);
  if (context.chain === 'btc') return bitcoinSummary(segments, live);
  return [
    ['Chain', context.label || 'Transaction'],
    ['Summary', `${segments.length} fields decoded.`]
  ];
}
