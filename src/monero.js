/** Monero transaction prefix and RingCT metadata. */

import { COLORS, b2h, readLeb128 } from './utils.js';

export const RINGCT_TYPES = [
  'Null (coinbase)',
  'Full',
  'Simple',
  'Bulletproof',
  'Bulletproof v2',
  'CLSAG',
  'Bulletproof+'
];

const BASE58_ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';

export function decodeMonero(bytes) {
  const segments = [];
  const facts = { inputs: [], outputs: [] };
  let offset = 0;

  const add = (label, value, length, color) => {
    if (offset + length > bytes.length) {
      throw new Error('Unexpected end of Monero tx while reading ' + label);
    }
    segments.push({ id: segments.length, label, value, start: offset, end: offset + length, color });
    offset += length;
  };
  const readVarInt = (label, color, format) => {
    const result = readLeb128(bytes, offset);
    add(label, format ? format(result.value) : String(result.value), result.length, color);
    return result.value;
  };

  facts.version = Number(readVarInt('Version', COLORS.version));
  if (facts.version !== 1 && facts.version !== 2) {
    throw new Error('Not a Monero transaction (version ' + facts.version + ')');
  }

  facts.unlock = readVarInt('Unlock Time', COLORS.lock, value =>
    value === 0n ? '0 (spendable normally)' : String(value)
  );

  const inputCount = Number(readVarInt('Input Count', COLORS.input));
  if (!inputCount || inputCount > 256) throw new Error('Implausible Monero input count: ' + inputCount);

  for (let index = 0; index < inputCount; index++) {
    const type = bytes[offset];
    if (type === 0xff) {
      add(`Input #${index} Type`, '0xff coinbase (miner reward)', 1, COLORS.input);
      facts.inputs.push({
        coinbase: true,
        height: readVarInt(`Input #${index} Block Height`, COLORS.input)
      });
      continue;
    }
    if (type !== 0x02) {
      throw new Error(`Unknown Monero input type 0x${(type || 0).toString(16)} at byte ${offset}`);
    }

    add(`Input #${index} Type`, '0x02 (spend, hidden in a ring)', 1, COLORS.input);
    readVarInt(`Input #${index} Amount`, COLORS.input, value =>
      value === 0n ? '0 (hidden, RingCT)' : value + ' piconero (pre-RingCT, visible!)'
    );

    const ringSize = Number(readVarInt(`Input #${index} Ring Size`, COLORS.input, value =>
      `${value} members (1 real + ${value - 1n} decoys)`
    ));
    if (ringSize > 1000) throw new Error('Implausible ring size');

    const ringStart = offset;
    const absoluteIndices = [];
    let cumulative = 0n;
    for (let member = 0; member < ringSize; member++) {
      const result = readLeb128(bytes, offset);
      offset += result.length;
      cumulative += result.value;
      absoluteIndices.push(cumulative);
    }
    segments.push({
      id: segments.length,
      label: `Input #${index} Ring Member Indices`,
      value: absoluteIndices.join(', ') + '  (global output indices, decoded from relative offsets)',
      start: ringStart,
      end: offset,
      color: COLORS.input
    });

    const keyImage = b2h(bytes.slice(offset, offset + 32));
    add(`Input #${index} Key Image`, keyImage, 32, COLORS.input);
    facts.inputs.push({ ringN: ringSize, abs: absoluteIndices, keyImage });
  }

  const outputCount = Number(readVarInt('Output Count', COLORS.output));
  for (let index = 0; index < outputCount; index++) {
    readVarInt(`Output #${index} Amount`, COLORS.output, value =>
      value === 0n ? '0 (hidden, RingCT)' : value + ' piconero (visible!)'
    );

    const type = bytes[offset];
    if (type !== 2 && type !== 3) {
      throw new Error(`Unknown Monero output type 0x${(type || 0).toString(16)} at byte ${offset}`);
    }

    add(
      `Output #${index} Type`,
      type === 3 ? '0x03 (one-time key + view tag)' : '0x02 (one-time key)',
      1,
      COLORS.output
    );
    add(`Output #${index} One-time Public Key (stealth)`, b2h(bytes.slice(offset, offset + 32)), 32, COLORS.output);

    let viewTag = null;
    if (type === 3) {
      viewTag = bytes[offset];
      add(`Output #${index} View Tag`, '0x' + b2h([viewTag]), 1, COLORS.output);
    }
    facts.outputs.push({ vt: viewTag });
  }

  const extraLength = Number(readVarInt('Extra Length', COLORS.flag));
  if (offset + extraLength > bytes.length) throw new Error('Extra field runs past the end of the data');

  const extra = bytes.slice(offset, offset + extraLength);
  const tags = [];
  let position = 0;
  try {
    while (position < extra.length) {
      const tag = extra[position++];
      if (tag === 0) {
        continue;
      } else if (tag === 1) {
        facts.txPub = b2h(extra.slice(position, position + 32));
        position += 32;
        tags.push('tx public key R');
      } else if (tag === 2) {
        const length = readLeb128(extra, position);
        position += length.length;
        const nonceLength = Number(length.value);
        const nonce = extra.slice(position, position + nonceLength);
        position += nonceLength;
        if (nonce[0] === 1 && nonceLength === 9) {
          facts.pid = 'encrypted';
          tags.push('encrypted payment ID (8 bytes)');
        } else if (nonce[0] === 0 && nonceLength === 33) {
          facts.pid = 'plain';
          tags.push('UNENCRYPTED payment ID (32 bytes)');
        } else {
          tags.push(`nonce (${nonceLength} bytes)`);
        }
      } else if (tag === 4) {
        const count = readLeb128(extra, position);
        position += count.length;
        facts.addPub = Number(count.value);
        position += 32 * facts.addPub;
        tags.push(`${count.value} additional tx public key(s)`);
      } else {
        tags.push('unknown tag 0x' + tag.toString(16) + ' (stopped parsing)');
        break;
      }
    }
  } catch (error) {
    tags.push('(unparsed remainder)');
  }

  facts.extraLen = extraLength;
  add('Extra', tags.join(' · ') || '(empty)', extraLength, COLORS.flag);

  if (facts.version >= 2) {
    const ringctType = bytes[offset];
    facts.rct = ringctType;
    add('RingCT Type', `${ringctType} (${RINGCT_TYPES[ringctType] || 'unknown'})`, 1, COLORS.witness);

    if (ringctType !== 0) {
      facts.fee = readVarInt('Transaction Fee (plaintext)', COLORS.witness, value =>
        `${value} piconero (${(Number(value) / 1e12).toFixed(12)} XMR)`
      );
      if (ringctType === 2) {
        add('Pseudo Commitments', `${inputCount} × 32 bytes`, 32 * inputCount, COLORS.witness);
      }
      const ecdhSize = ringctType === 4 || ringctType === 5 || ringctType === 6 ? 8 : 64;
      add('ECDH Info (encrypted amounts)', `${outputCount} × ${ecdhSize} bytes`, ecdhSize * outputCount, COLORS.witness);
      add('Output Commitments (Pedersen)', `${outputCount} × 32 bytes`, 32 * outputCount, COLORS.witness);
    }
  }

  if (offset < bytes.length) {
    facts.prunable = bytes.length - offset;
    add(
      facts.version >= 2 ? 'Prunable: range proofs, ring signatures, pseudo-outs' : 'Ring signatures (v1)',
      `${facts.prunable} bytes`,
      facts.prunable,
      COLORS.flag
    );
  } else if (facts.version >= 2 && facts.rct != null && facts.rct !== 0) {
    segments.push({
      id: segments.length,
      label: 'Prunable data (missing)',
      value: 'This hex ends before the range proofs and ring signatures. The explorer returned only the prunable prefix, so this is not the full raw transaction and the TxID will not match the hash.',
      start: offset,
      end: offset,
      color: COLORS.flag
    });
  }

  return { segs: segments, facts };
}

/** Decode Monero's grouped base58 address words. */
export function decodeMoneroAddress(address) {
  const sizes = [0, 2, 3, 5, 6, 7, 9, 10, 11];
  const output = [];

  for (let index = 0; index < address.length; index += 11) {
    const block = address.slice(index, index + 11);
    const byteLength = sizes.indexOf(block.length);
    if (byteLength < 0) throw new Error('Bad Monero address length');

    let value = 0n;
    for (const character of block) {
      const digit = BASE58_ALPHABET.indexOf(character);
      if (digit < 0) throw new Error('Invalid base58 character');
      value = value * 58n + BigInt(digit);
    }

    const bytes = [];
    for (let byteIndex = 0; byteIndex < byteLength; byteIndex++) {
      bytes.unshift(Number(value & 0xffn));
      value >>= 8n;
    }
    output.push(...bytes);
  }

  return Uint8Array.from(output);
}
