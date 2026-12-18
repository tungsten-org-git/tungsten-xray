/**
 * Pure encoding and formatting helpers shared by every chain decoder.
 * Nothing in this module reads from or writes to the DOM.
 */

export const COLORS = {
  version: 'var(--c-ver)',
  flag: 'var(--c-flag)',
  input: 'var(--c-in)',
  output: 'var(--c-out)',
  witness: 'var(--c-wit)',
  lock: 'var(--c-lock)',
  muted: 'var(--muted)'
};

const BASE58_ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const HEX_ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

/** Convert a byte array to lowercase hex without a 0x prefix. */
export function b2h(bytes) {
  return Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
}

/** Convert an even-length hex string to bytes. Invalid pairs become NaN, as before. */
export function h2b(hex) {
  return Uint8Array.from(String(hex).match(/../g) || [], pair => parseInt(pair, 16));
}

/**
 * Parse user-provided hex strictly.
 * @returns {{ bytes: Uint8Array, clean: string }}
 */
export function hexToBytes(hex) {
  const clean = String(hex).trim().replace(/^0x/i, '').replace(/\s+/g, '');
  if (!clean || clean.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(clean)) {
    throw new Error('Invalid hex string: must contain an even number of hexadecimal characters.');
  }
  return { bytes: h2b(clean), clean };
}

/** Convert bytes to hex and reverse their order. */
export function reverseHex(bytes) {
  return b2h(Uint8Array.from(bytes).reverse());
}

export function readUInt32LE(bytes, offset) {
  return (bytes[offset] | (bytes[offset + 1] << 8) | (bytes[offset + 2] << 16) | (bytes[offset + 3] << 24)) >>> 0;
}

export function readUInt64LE(bytes, offset) {
  let value = 0n;
  for (let index = 0; index < 8; index++) {
    value += BigInt(bytes[offset + index]) << BigInt(8 * index);
  }
  return value;
}

export function readVarInt(bytes, offset) {
  const first = bytes[offset];
  if (first === undefined) throw new Error('Unexpected end of data while reading a VarInt');
  if (first < 0xfd) return { value: first, size: 1 };
  if (first === 0xfd) return { value: bytes[offset + 1] | (bytes[offset + 2] << 8), size: 3 };
  if (first === 0xfe) return { value: readUInt32LE(bytes, offset + 1), size: 5 };
  return { value: Number(readUInt64LE(bytes, offset + 1)), size: 9 };
}

export function bytesToBigIntBE(bytes) {
  return bytes.reduce((value, byte) => (value << 8n) + BigInt(byte), 0n);
}

/** Decode one RLP item. The returned positions include its header. */
export function decodeRLP(bytes, offset = 0) {
  const prefix = bytes[offset];
  if (prefix === undefined) throw new Error('Unexpected end of RLP data');
  if (prefix <= 0x7f) {
    return { type: 'bytes', data: bytes.slice(offset, offset + 1), start: offset, end: offset + 1 };
  }
  if (prefix <= 0xb7) {
    const end = offset + 1 + (prefix - 0x80);
    return { type: 'bytes', data: bytes.slice(offset + 1, end), start: offset, end };
  }
  if (prefix <= 0xbf) {
    const lengthOfLength = prefix - 0xb7;
    const start = offset + 1 + lengthOfLength;
    const length = Number(bytesToBigIntBE(bytes.slice(offset + 1, start)));
    const end = start + length;
    return { type: 'bytes', data: bytes.slice(start, end), start: offset, end };
  }

  const isShort = prefix <= 0xf7;
  const lengthOfLength = isShort ? 0 : prefix - 0xf7;
  const length = isShort
    ? prefix - 0xc0
    : Number(bytesToBigIntBE(bytes.slice(offset + 1, offset + 1 + lengthOfLength)));
  const start = offset + 1 + lengthOfLength;
  const end = start + length;
  const items = [];
  for (let cursor = start; cursor < end;) {
    const item = decodeRLP(bytes, cursor);
    items.push(item);
    cursor = item.end;
  }
  return { type: 'list', items, start: offset, end };
}

/** Encode hex strings, byte arrays or nested arrays as RLP hex. */
export function encodeRLP(input) {
  if (Array.isArray(input)) {
    const body = input.map(encodeRLP).join('');
    const length = body.length / 2;
    const lengthHex = length.toString(16).padStart(Math.ceil(length.toString(16).length / 2) * 2, '0');
    return (length <= 55 ? (0xc0 + length).toString(16) : (0xf7 + lengthHex.length / 2).toString(16) + lengthHex) + body;
  }

  let hex = (input || '0x').replace(/^0x/i, '');
  if (hex.length % 2) hex = '0' + hex;
  const length = hex.length / 2;
  if (length === 1 && parseInt(hex, 16) <= 0x7f) return hex;
  const lengthHex = length.toString(16).padStart(Math.ceil(length.toString(16).length / 2) * 2, '0');
  return (length <= 55 ? (0x80 + length).toString(16).padStart(2, '0') : (0xb7 + lengthHex.length / 2).toString(16) + lengthHex) + hex;
}

export async function sha256(bytes) {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
}

async function doubleSha256(bytes) {
  return sha256(await sha256(bytes));
}

export function base58Encode(bytes) {
  let value = 0n;
  for (const byte of bytes) value = (value << 8n) | BigInt(byte);
  let encoded = '';
  while (value > 0n) {
    encoded = BASE58_ALPHABET[Number(value % 58n)] + encoded;
    value /= 58n;
  }
  for (const byte of bytes) {
    if (byte) break;
    encoded = '1' + encoded;
  }
  return encoded;
}

export function base58Decode(text) {
  let value = 0n;
  for (const character of text) {
    const digit = BASE58_ALPHABET.indexOf(character);
    if (digit < 0) throw new Error('Invalid base58 character');
    value = value * 58n + BigInt(digit);
  }
  let hex = value ? value.toString(16) : '';
  if (hex.length % 2) hex = '0' + hex;
  const body = h2b(hex);
  let leadingZeros = 0;
  while (leadingZeros < text.length && text[leadingZeros] === '1') leadingZeros++;
  const result = new Uint8Array(leadingZeros + body.length);
  result.set(body, leadingZeros);
  return result;
}

export async function hasValidBase58Checksum(bytes) {
  return bytes.length === 25
    && b2h((await doubleSha256(bytes.slice(0, 21))).slice(0, 4)) === b2h(bytes.slice(21));
}

export async function tronBase58(addressBytes) {
  const payload = new Uint8Array(25);
  payload.set(addressBytes);
  payload.set((await doubleSha256(addressBytes)).slice(0, 4), 21);
  return base58Encode(payload);
}

/** Read an unsigned LEB128 value. */
export function readLeb128(bytes, offset) {
  let value = 0n;
  let shift = 0n;
  let length = 0;
  for (;;) {
    if (offset + length >= bytes.length) {
      throw new Error('Unexpected end of data while reading a varint');
    }
    const byte = bytes[offset + length++];
    value |= BigInt(byte & 0x7f) << shift;
    if (!(byte & 0x80)) return { value, length };
    shift += 7n;
  }
}

/** Read length-delimited protobuf fields in a byte range. */
export function readProtobufFields(bytes, start, end) {
  const fields = [];
  let offset = start;
  while (offset < end) {
    const fieldStart = offset;
    const key = readLeb128(bytes, offset);
    offset += key.length;
    const fieldNumber = Number(key.value >> 3n);
    const wireType = Number(key.value & 7n);
    let valueStart;
    let valueEnd;
    let value;

    if (wireType === 0) {
      const item = readLeb128(bytes, offset);
      valueStart = offset;
      offset += item.length;
      valueEnd = offset;
      value = item.value;
    } else if (wireType === 2) {
      const item = readLeb128(bytes, offset);
      offset += item.length;
      valueStart = offset;
      valueEnd = offset + Number(item.value);
      offset = valueEnd;
    } else if (wireType === 1) {
      valueStart = offset;
      offset += 8;
      valueEnd = offset;
    } else if (wireType === 5) {
      valueStart = offset;
      offset += 4;
      valueEnd = offset;
    } else {
      throw new Error('Not valid Tron protobuf (wire type ' + wireType + ')');
    }
    if (offset > end) throw new Error('Truncated protobuf data');
    fields.push({ number: fieldNumber, wireType, start: fieldStart, valueStart, valueEnd, value });
  }
  return fields;
}

export function formatTimestamp(seconds) {
  if (!seconds) return '—';
  return new Date(seconds * 1000).toISOString().replace('T', ' ').slice(0, 19) + ' UTC';
}

export function formatUnits(raw, decimals) {
  const places = decimals == null ? 0 : Number(decimals);
  let number;
  try {
    number = Number(BigInt(raw == null ? 0 : raw)) / Math.pow(10, places);
  } catch (error) {
    return String(raw) + ' raw units';
  }
  if (!Number.isFinite(number)) return String(raw) + ' raw units';
  if (Math.abs(number) >= 1e15) return String(raw) + ' raw units (too large to show exactly)';
  if (number !== 0 && Math.abs(number) < 0.01) {
    return number.toLocaleString('en-US', { maximumSignificantDigits: 6 });
  }
  const maximumFractionDigits = Math.min(places, 8);
  return number.toLocaleString('en-US', {
    minimumFractionDigits: Math.min(2, maximumFractionDigits),
    maximumFractionDigits
  });
}

export function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, character => HEX_ESCAPES[character]);
}

export function findSegment(segments, pattern) {
  const segment = segments.find(item => pattern.test(item.label));
  return segment ? segment.value : null;
}

export function isEvmRawBytes(bytes) {
  return bytes.length > 1 && ((bytes[0] <= 0x04 && bytes[1] >= 0xc0) || bytes[0] >= 0xf7);
}

export function toBase64(bytes) {
  let binary = '';
  for (let index = 0; index < bytes.length; index += 0x8000) {
    binary += String.fromCharCode.apply(null, bytes.subarray(index, index + 0x8000));
  }
  return btoa(binary);
}
