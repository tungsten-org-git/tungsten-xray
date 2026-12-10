/** Ethereum and BNB Smart Chain transaction layout and RLP handling. */

import { CHAIN_NAMES } from './config.js';
import { evmTokenMeta } from './tokens.js';
import {
  bytesToBigIntBE,
  b2h,
  decodeRLP,
  encodeRLP,
  findSegment,
  formatUnits
} from './utils.js';

const EVM_SCHEMAS = {
  0x00: {
    name: 'Legacy',
    fields: [
      ['Nonce', 'u'], ['Gas Price (wei)', 'u'], ['Gas Limit', 'u'], ['To Address', 'a'],
      ['Value (wei)', 'u'], ['Calldata', 'h'], ['v', 'u'], ['r', 'sig'], ['s', 'sig']
    ]
  },
  0x01: {
    name: 'EIP-2930 (access list)',
    fields: [
      ['Chain ID', 'u'], ['Nonce', 'u'], ['Gas Price (wei)', 'u'], ['Gas Limit', 'u'],
      ['To Address', 'a'], ['Value (wei)', 'u'], ['Calldata', 'h'], ['Access List', 'al'],
      ['v', 'u'], ['r', 'sig'], ['s', 'sig']
    ]
  },
  0x02: {
    name: 'EIP-1559',
    fields: [
      ['Chain ID', 'u'], ['Nonce', 'u'], ['Max Priority Fee (wei)', 'u'], ['Max Fee (wei)', 'u'],
      ['Gas Limit', 'u'], ['To Address', 'a'], ['Value (wei)', 'u'], ['Calldata', 'h'],
      ['Access List', 'al'], ['v', 'u'], ['r', 'sig'], ['s', 'sig']
    ]
  },
  0x03: {
    name: 'EIP-4844 (blob)',
    fields: [
      ['Chain ID', 'u'], ['Nonce', 'u'], ['Max Priority Fee (wei)', 'u'], ['Max Fee (wei)', 'u'],
      ['Gas Limit', 'u'], ['To Address', 'a'], ['Value (wei)', 'u'], ['Calldata', 'h'],
      ['Access List', 'al'], ['Max Fee Per Blob Gas (wei)', 'u'], ['Blob Versioned Hashes', 'blob'],
      ['v', 'u'], ['r', 'sig'], ['s', 'sig']
    ]
  },
  0x04: {
    name: 'EIP-7702 (delegation)',
    fields: [
      ['Chain ID', 'u'], ['Nonce', 'u'], ['Max Priority Fee (wei)', 'u'], ['Max Fee (wei)', 'u'],
      ['Gas Limit', 'u'], ['To Address', 'a'], ['Value (wei)', 'u'], ['Calldata', 'h'],
      ['Access List', 'al'], ['Authorization List', 'auth'], ['v', 'u'], ['r', 'sig'], ['s', 'sig']
    ]
  }
};

const EVM_COLORS = {
  u: 'var(--c-in)',
  a: 'var(--c-out)',
  h: 'var(--c-out)',
  al: 'var(--c-wit)',
  blob: 'var(--c-wit)',
  auth: 'var(--c-flag)',
  sig: 'var(--c-lock)'
};

const TOKEN_CALLS = {
  a9059cbb: { name: 'transfer', amountIndex: 1 },
  '095ea7b3': { name: 'approve', amountIndex: 1 },
  '23b872dd': { name: 'transferFrom', amountIndex: 2 }
};

function evmSchema(type) {
  return EVM_SCHEMAS[type] || { name: `type 0x0${type}`, fields: [] };
}

export function decodeEvm(bytes) {
  const type = bytes[0];
  const isTyped = type <= 0x04;
  const schema = evmSchema(isTyped ? type : 0x00);
  const segments = [];

  if (isTyped) {
    segments.push({
      id: 0,
      label: 'ETH Tx Type',
      value: `0x0${type} (${schema.name})`,
      start: 0,
      end: 1,
      color: 'var(--c-flag)'
    });
  }

  const root = decodeRLP(bytes, isTyped ? 1 : 0);
  if (root.end !== bytes.length) {
    throw new Error(
      `This is not a complete EVM transaction: the RLP data ends at byte ${root.end}, ` +
      `but the input has ${bytes.length} bytes.`
    );
  }
  if (root.items.length !== schema.fields.length) {
    throw new Error(
      `An EVM ${schema.name} transaction needs ${schema.fields.length} RLP fields, ` +
      `but this input has ${root.items.length}. It is truncated or not an EVM transaction.`
    );
  }

  root.items.forEach((item, index) => {
    const [label, kind] = schema.fields[index] || [`Field #${index}`, 'h'];
    let color = EVM_COLORS[kind] || 'var(--c-in)';
    if (label === 'Chain ID') color = 'var(--c-ver)';
    if (label === 'To Address') color = 'var(--c-out)';

    let value;
    if (item.type === 'list') {
      const length = item.items.length;
      if (kind === 'auth') {
        value = length ? `${length} delegation(s)` : 'empty';
      } else if (kind === 'blob') {
        value = length
          ? `${length} versioned hash(es): ${item.items.map(entry => '0x' + b2h(entry.data).slice(0, 10) + '…').join(', ')}`
          : 'empty';
      } else {
        value = length ? `${length} address(es)` : 'empty';
      }
    } else if (kind === 'a') {
      value = item.data.length ? '0x' + b2h(item.data) : '(no To address: this is a contract creation)';
    } else if (kind === 'h') {
      value = item.data.length ? '0x' + b2h(item.data) : '(empty)';
    } else if (kind === 'sig') {
      value = '0x' + (b2h(item.data) || '0');
    } else {
      value = bytesToBigIntBE(item.data).toString();
    }

    segments.push({
      id: segments.length,
      label,
      value,
      start: item.start,
      end: item.end,
      color
    });
  });

  return segments;
}

export function evmChainIdFromSegments(segments) {
  const chainId = Number(findSegment(segments, /^Chain ID$/) || NaN);
  if (Number.isFinite(chainId)) return chainId;
  const v = Number(findSegment(segments, /^v$/) || NaN);
  return v >= 35 ? Math.floor((v - 35) / 2) : NaN;
}

export function evmChainId(bytes) {
  const typed = bytes[0] <= 0x04;
  const root = decodeRLP(bytes, typed ? 1 : 0);
  if (typed) return Number(bytesToBigIntBE(root.items[0].data));
  const v = bytesToBigIntBE(root.items[6].data);
  return v >= 35n ? Number((v - 35n) / 2n) : null;
}

export function describeEvmNetwork(bytes) {
  const id = evmChainId(bytes);
  return {
    id,
    name: id == null
      ? 'Unknown (pre-EIP-155 legacy tx, no chain ID, no replay protection)'
      : `${CHAIN_NAMES[id] || 'Unknown EVM chain'} (chain ID ${id})`
  };
}

export function rebuildEthRawHex(transaction) {
  const quantity = value => (!value || value === '0x0' || value === '0x00')
    ? '0x'
    : '0x' + BigInt(value).toString(16);
  const hex = value => (!value || value === '0x') ? '0x' : value;
  const accessList = (transaction.accessList || []).map(entry => [entry.address, entry.storageKeys || []]);
  const type = parseInt(transaction.type || '0x0', 16);
  const signature = [
    quantity(transaction.yParity != null ? transaction.yParity : transaction.v),
    quantity(transaction.r),
    quantity(transaction.s)
  ];

  if (type === 4) {
    const authorizationList = (transaction.authorizationList || []).map(entry => [
      quantity(entry.chainId),
      entry.address,
      quantity(entry.nonce),
      quantity(entry.yParity != null ? entry.yParity : entry.v),
      quantity(entry.r),
      quantity(entry.s)
    ]);
    return '0x04' + encodeRLP([
      quantity(transaction.chainId || '0x1'),
      quantity(transaction.nonce),
      quantity(transaction.maxPriorityFeePerGas),
      quantity(transaction.maxFeePerGas),
      quantity(transaction.gas),
      transaction.to || '0x',
      quantity(transaction.value),
      hex(transaction.input),
      accessList,
      authorizationList,
      ...signature
    ]);
  }

  if (type === 3) {
    const blobHashes = (transaction.blobVersionedHashes || []).map(hex);
    return '0x03' + encodeRLP([
      quantity(transaction.chainId || '0x1'),
      quantity(transaction.nonce),
      quantity(transaction.maxPriorityFeePerGas),
      quantity(transaction.maxFeePerGas),
      quantity(transaction.gas),
      transaction.to || '0x',
      quantity(transaction.value),
      hex(transaction.input),
      accessList,
      quantity(transaction.maxFeePerBlobGas),
      blobHashes,
      ...signature
    ]);
  }

  if (type === 2) {
    return '0x02' + encodeRLP([
      quantity(transaction.chainId || '0x1'),
      quantity(transaction.nonce),
      quantity(transaction.maxPriorityFeePerGas),
      quantity(transaction.maxFeePerGas),
      quantity(transaction.gas),
      transaction.to || '0x',
      quantity(transaction.value),
      hex(transaction.input),
      accessList,
      ...signature
    ]);
  }

  if (type === 1) {
    return '0x01' + encodeRLP([
      quantity(transaction.chainId || '0x1'),
      quantity(transaction.nonce),
      quantity(transaction.gasPrice),
      quantity(transaction.gas),
      transaction.to || '0x',
      quantity(transaction.value),
      hex(transaction.input),
      accessList,
      ...signature
    ]);
  }

  return '0x' + encodeRLP([
    quantity(transaction.nonce),
    quantity(transaction.gasPrice),
    quantity(transaction.gas),
    transaction.to || '0x',
    quantity(transaction.value),
    hex(transaction.input),
    quantity(transaction.v),
    quantity(transaction.r),
    quantity(transaction.s)
  ]);
}

function tokenCallInfo(data) {
  const hex = String(data || '').replace(/^0x/i, '').toLowerCase();
  const call = TOKEN_CALLS[hex.slice(0, 8)];
  return call && hex.length >= 8 + 64 * (call.amountIndex + 1)
    ? { ...call, hex }
    : null;
}

/**
 * Add token symbol, decimals and transfer text to an EVM segment list.
 * @returns {Promise<boolean>} true when a segment was added or updated.
 */
export async function decorateEvmSegments(segments, chainId) {
  const data = (findSegment(segments, /^Calldata$/) || '').replace(/^0x/i, '').toLowerCase();
  const call = tokenCallInfo(data);
  if (!call) return false;

  const to = (findSegment(segments, /^To Address$/) || '').replace(/^0x/i, '');
  if (!/^[0-9a-f]{40}$/.test(to)) return false;

  const token = await evmTokenMeta(chainId, '0x' + to);
  const raw = BigInt('0x' + (data.slice(8 + 64 * call.amountIndex, 72 + 64 * call.amountIndex) || '0'));
  const symbol = token ? (token.sym || 'token') : 'token';
  const amount = raw >= (1n << 255n)
    ? 'an unlimited amount of ' + symbol
    : token
      ? formatUnits(raw.toString(), token.dec) + ' ' + symbol
      : raw.toString() + ' raw units';
  const word = index => '0x' + data.slice(8 + 64 * index + 24, 8 + 64 * index + 64);

  let text = call.name === 'transfer'
    ? `Sends ${amount} to ${word(0)}`
    : call.name === 'transferFrom'
      ? `Moves ${amount} from ${word(0)} to ${word(1)}`
      : `Approves ${amount} for ${word(0)} (no tokens move now)`;
  if (!token) text += '. The contract did not return a symbol and decimals';

  const existing = segments.findIndex(segment => segment.label === 'Token Transfer');
  if (existing >= 0) {
    segments[existing].value = text;
    return true;
  }

  const calldata = segments.find(segment => segment.label === 'Calldata');
  const start = calldata ? calldata.start : 0;
  const end = calldata ? calldata.end : start;
  segments.push({
    id: segments.length,
    label: 'Token Contract',
    value: `0x${to}${token ? ' (' + (token.sym || 'token') + ', ' + token.dec + ' decimals)' : ' (symbol and decimals unread)'}`,
    start,
    end,
    color: 'var(--c-wit)'
  });
  segments.push({
    id: segments.length,
    label: 'Token Transfer',
    value: text,
    start,
    end,
    color: 'var(--c-out)'
  });
  return true;
}

/** Chain keys used by the auto-detector when an EVM raw transaction is found. */
export function evmChainKey(chainId) {
  return chainId === 56 || chainId === 97 ? 'bsc' : 'eth';
}
