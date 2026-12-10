/** Solana transaction formats: legacy, v0 and the v1 (SIMD-0385) message layout. */

import { SOLANA_PROGRAMS } from './config.js';
import { solanaRpc } from './rpc.js';
import { solMintMeta } from './tokens.js';
import {
  COLORS,
  b2h,
  base58Decode,
  base58Encode,
  formatUnits,
  readLeb128,
  readUInt32LE
} from './utils.js';

const SYSTEM = SOLANA_PROGRAMS.system;
const TOKEN = SOLANA_PROGRAMS.token;
const TOKEN_2022 = SOLANA_PROGRAMS.token2022;
const COMPUTE_BUDGET = SOLANA_PROGRAMS.computeBudget;
const MEMO = SOLANA_PROGRAMS.memo;
const ASSOCIATED_TOKEN_ACCOUNT = 'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL';

export const SOLANA_PROGRAM_NAMES = {
  [SYSTEM]: 'System Program',
  [TOKEN]: 'SPL Token',
  [TOKEN_2022]: 'Token-2022',
  [ASSOCIATED_TOKEN_ACCOUNT]: 'Associated Token Account',
  [COMPUTE_BUDGET]: 'Compute Budget',
  [MEMO]: 'Memo'
};

const readU64 = (data, offset) => {
  let value = 0n;
  for (let index = 7; index >= 0; index--) {
    value = (value << 8n) | BigInt(data[offset + index]);
  }
  return value;
};

const readU32 = (data, offset) => (
  data[offset] | (data[offset + 1] << 8) | (data[offset + 2] << 16) | (data[offset + 3] << 24)
) >>> 0;

function describeSolanaInstruction(program, data) {
  if (program === SYSTEM && data.length === 12 && readU32(data, 0) === 2) {
    return `Transfer ${formatUnits(readU64(data, 4).toString(), 9)} SOL (${readU64(data, 4)} lamports)`;
  }
  if (program === SYSTEM && data.length === 52 && readU32(data, 0) === 0) {
    return `Create account with ${formatUnits(readU64(data, 44).toString(), 9)} SOL and ${readU64(data, 36)} bytes of space`;
  }
  if (program === SYSTEM && data.length === 12 && readU32(data, 0) === 8) {
    return `Allocate ${readU64(data, 4)} bytes`;
  }
  if ((program === TOKEN || program === TOKEN_2022) && data[0] === 3 && data.length === 9) {
    return `Token Transfer, ${readU64(data, 1)} raw units`;
  }
  if ((program === TOKEN || program === TOKEN_2022) && data[0] === 12 && data.length === 10) {
    return `Token TransferChecked, ${readU64(data, 1)} raw units, ${data[9]} decimals`;
  }
  if ((program === TOKEN || program === TOKEN_2022) && data[0] === 7 && data.length === 10) {
    return `Token MintTo, ${readU64(data, 1)} raw units`;
  }
  if ((program === TOKEN || program === TOKEN_2022) && data[0] === 8 && data.length === 10) {
    return `Token Burn, ${readU64(data, 1)} raw units`;
  }
  if ((program === TOKEN || program === TOKEN_2022) && data[0] === 9 && data.length === 2) {
    return 'Token CloseAccount';
  }
  if (program === COMPUTE_BUDGET && data[0] === 2 && data.length === 5) {
    return `Set compute unit limit: ${readU32(data, 1)}`;
  }
  if (program === COMPUTE_BUDGET && data[0] === 3 && data.length === 9) {
    return `Set compute unit price: ${readU64(data, 1)} micro-lamports per CU (priority fee)`;
  }
  if (program === MEMO) return 'Memo: ' + new TextDecoder().decode(data);
  return data.length ? '0x' + b2h(data) : '(empty)';
}

export function decodeSolana(bytes) {
  if (!bytes.length) throw new Error('The Solana transaction is empty.');

  const segments = [];
  const keys = [];
  const instructions = [];
  let offset = 0;

  const add = (label, value, length, color) => {
    if (offset + length > bytes.length) {
      throw new Error('Unexpected end of Solana tx while reading ' + label);
    }
    segments.push({ id: segments.length, label, value, start: offset, end: offset + length, color });
    offset += length;
  };
  const readCount = (label, color) => {
    const result = readLeb128(bytes, offset);
    add(label, String(result.value), result.length, color);
    return Number(result.value);
  };

  if (bytes[0] === 0x81) {
    // Solana v1: message first (0x81 prefix), signatures last. Instruction
    // headers are grouped before their payloads, and compute-budget values live
    // in a config list instead of in ComputeBudget instructions.
    add('Version Prefix', 'v1 (0x81) — signatures come last', 1, COLORS.flag);
    if (offset + 3 > bytes.length) throw new Error('The bytes end before the Solana v1 message header');

    const requiredSigners = bytes[offset];
    const readonlySigners = bytes[offset + 1];
    const readonlyUnsigned = bytes[offset + 2];
    add(
      'Message Header',
      `${requiredSigners} signer(s) · ${readonlySigners} read-only signer(s) · ${readonlyUnsigned} read-only non-signer(s)`,
      3,
      COLORS.version
    );

    if (offset + 4 > bytes.length) throw new Error('The bytes end before the Solana v1 config mask');
    const mask = (bytes[offset] | (bytes[offset + 1] << 8) | (bytes[offset + 2] << 16) | (bytes[offset + 3] << 24)) >>> 0;
    if (mask & ~0x1f) throw new Error('Unsupported Solana v1 config mask 0x' + mask.toString(16));
    if ((mask & 3) === 1 || (mask & 3) === 2) throw new Error('Invalid Solana v1 priority-fee mask 0x' + mask.toString(16));

    const maskParts = [];
    if (mask & 3) maskParts.push('priority fee (total lamports)');
    if (mask & 4) maskParts.push('compute unit limit');
    if (mask & 8) maskParts.push('loaded account data size limit');
    if (mask & 16) maskParts.push('heap size');
    add(
      'Config Mask',
      `0x${mask.toString(16).padStart(8, '0')}${maskParts.length ? ' (' + maskParts.join(', ') + ')' : ' (no values)'}`,
      4,
      COLORS.flag
    );
    add('Recent Blockhash', base58Encode(bytes.slice(offset, offset + 32)), 32, COLORS.lock);

    if (offset + 2 > bytes.length) throw new Error('The bytes end before the Solana v1 counts');
    const instructionCount = bytes[offset];
    const addressCount = bytes[offset + 1];
    add('Instruction Count', String(instructionCount), 1, COLORS.output);
    add('Address Count', String(addressCount), 1, COLORS.input);

    if (addressCount > 64) throw new Error('A Solana v1 message cannot have more than 64 addresses');
    if (instructionCount > 64) throw new Error('A Solana v1 message cannot have more than 64 instructions');
    if (
      requiredSigners < 1
      || requiredSigners > addressCount
      || readonlySigners >= requiredSigners
      || readonlyUnsigned > addressCount - requiredSigners
    ) {
      throw new Error('Invalid Solana v1 message header');
    }

    for (let index = 0; index < addressCount; index++) {
      const key = base58Encode(bytes.slice(offset, offset + 32));
      keys.push(key);
      const signer = index < requiredSigners;
      const writable = signer
        ? index < requiredSigners - readonlySigners
        : index < addressCount - readonlyUnsigned;
      add(
        `Account #${index}`,
        `${key} (${signer ? 'signer' : 'non-signer'}, ${writable ? 'writable' : 'read-only'}${index === 0 ? ', fee payer' : ''})`,
        32,
        COLORS.input
      );
    }

    if (mask & 3) {
      let fee = 0n;
      for (let index = 7; index >= 0; index--) fee = (fee << 8n) | BigInt(bytes[offset + index]);
      add('Priority Fee (total)', `${fee} lamports`, 8, COLORS.lock);
    }
    if (mask & 4) {
      const limit = readUInt32LE(bytes, offset);
      add('Compute Unit Limit', String(limit), 4, COLORS.witness);
    }
    if (mask & 8) {
      const limit = readUInt32LE(bytes, offset);
      add('Loaded Accounts Data Size Limit', `${limit} bytes`, 4, COLORS.witness);
    }
    if (mask & 16) {
      const size = readUInt32LE(bytes, offset);
      add('Heap Size', `${size} bytes`, 4, COLORS.witness);
    }

    const headers = [];
    for (let index = 0; index < instructionCount; index++) {
      if (offset + 4 > bytes.length) throw new Error('Instruction header #' + index + ' runs past the end of the bytes');
      const programIndex = bytes[offset];
      const accountCount = bytes[offset + 1];
      const dataLength = bytes[offset + 2] | (bytes[offset + 3] << 8);
      add(`Instruction #${index} Program Index`, String(programIndex), 1, COLORS.output);
      add(`Instruction #${index} Account Count`, String(accountCount), 1, COLORS.output);
      add(`Instruction #${index} Data Length`, String(dataLength), 2, COLORS.output);
      headers.push({ programIndex, accountCount, dataLength });
    }

    for (let index = 0; index < instructionCount; index++) {
      const header = headers[index];
      const program = keys[header.programIndex];
      const accounts = Array.from(bytes.slice(offset, offset + header.accountCount));
      add(
        `Instruction #${index} Account Indices`,
        accounts.map(value => keys[value] ? keys[value].slice(0, 6) + '…' : 'unknown#' + value).join(', ') || '(none)',
        header.accountCount,
        COLORS.output
      );
      const data = bytes.slice(offset, offset + header.dataLength);
      add(`Instruction #${index} Data`, describeSolanaInstruction(program, data), header.dataLength, COLORS.output);
      instructions.push({ prog: program, progIdx: header.programIndex, accts: accounts, data });
    }

    for (let index = 0; index < requiredSigners; index++) {
      add(`Signature #${index}`, base58Encode(bytes.slice(offset, offset + 64)), 64, COLORS.witness);
    }
    if (offset < bytes.length) add('Trailing Bytes', b2h(bytes.slice(offset)), bytes.length - offset, COLORS.muted);

    return { segs: segments, keys, ixs: instructions, version: 1 };
  }

  const signatureCount = readCount('Signature Count', COLORS.version);
  for (let index = 0; index < signatureCount; index++) {
    add(`Signature #${index}`, base58Encode(bytes.slice(offset, offset + 64)), 64, COLORS.witness);
  }

  let version = 'legacy';
  if (bytes[offset] & 0x80) {
    version = 'v' + (bytes[offset] & 0x7f);
    add('Message Version', version, 1, COLORS.flag);
  }

  const requiredSigners = bytes[offset];
  const readonlySigners = bytes[offset + 1];
  const readonlyUnsigned = bytes[offset + 2];
  add(
    'Message Header',
    `${requiredSigners} signer(s) · ${readonlySigners} read-only signer(s) · ${readonlyUnsigned} read-only non-signer(s)`,
    3,
    COLORS.version
  );

  const accountCount = readCount('Account Count', COLORS.input);
  for (let index = 0; index < accountCount; index++) {
    const key = base58Encode(bytes.slice(offset, offset + 32));
    keys.push(key);
    const signer = index < requiredSigners;
    const writable = signer
      ? index < requiredSigners - readonlySigners
      : index < accountCount - readonlyUnsigned;
    add(
      `Account #${index}`,
      `${key} (${signer ? 'signer' : 'non-signer'}, ${writable ? 'writable' : 'read-only'}${index === 0 ? ', fee payer' : ''})`,
      32,
      COLORS.input
    );
  }

  add('Recent Blockhash', base58Encode(bytes.slice(offset, offset + 32)), 32, COLORS.lock);

  const instructionCount = readCount('Instruction Count', COLORS.output);
  for (let index = 0; index < instructionCount; index++) {
    const programIndex = bytes[offset];
    const program = keys[programIndex];
    add(
      `Instruction #${index} Program`,
      `${program || 'lookup-table account'}${SOLANA_PROGRAM_NAMES[program] ? ' (' + SOLANA_PROGRAM_NAMES[program] + ')' : ''}`,
      1,
      COLORS.output
    );

    const accountCount = readCount(`Instruction #${index} Account Count`, COLORS.output);
    const accounts = Array.from(bytes.slice(offset, offset + accountCount));
    add(
      `Instruction #${index} Account Indices`,
      accounts.map(value => keys[value] ? keys[value].slice(0, 6) + '…' : 'lookup#' + (value - accountCount)).join(', ') || '(none)',
      accountCount,
      COLORS.output
    );

    const dataLength = readCount(`Instruction #${index} Data Length`, COLORS.output);
    const data = bytes.slice(offset, offset + dataLength);
    add(`Instruction #${index} Data`, describeSolanaInstruction(program, data), dataLength, COLORS.output);
    instructions.push({ prog: program, progIdx: programIndex, accts: accounts, data });
  }

  if (version !== 'legacy') {
    const lookupCount = readCount('Address Table Lookup Count', COLORS.witness);
    for (let index = 0; index < lookupCount; index++) {
      add(`Lookup Table #${index}`, base58Encode(bytes.slice(offset, offset + 32)), 32, COLORS.witness);
      const writableCount = readCount(`Lookup #${index} Writable Count`, COLORS.witness);
      add(`Lookup #${index} Writable Indices`, Array.from(bytes.slice(offset, offset + writableCount)).join(', ') || '(none)', writableCount, COLORS.witness);
      const readonlyCount = readCount(`Lookup #${index} Read-only Count`, COLORS.witness);
      add(`Lookup #${index} Read-only Indices`, Array.from(bytes.slice(offset, offset + readonlyCount)).join(', ') || '(none)', readonlyCount, COLORS.witness);
    }
  }

  if (offset < bytes.length) add('Trailing Bytes', b2h(bytes.slice(offset)), bytes.length - offset, COLORS.muted);
  return { segs: segments, keys, ixs: instructions };
}

export async function decorateSolana(bytes, decoded) {
  let transaction;
  try {
    transaction = parseSolana(bytes);
  } catch (error) {
    return false;
  }

  const transferTexts = [];
  decoded.ixMeta = decoded.ixMeta || {};

  for (let index = 0; index < transaction.ixs.length; index++) {
    const instruction = transaction.ixs[index];
    const kind = solInstructionKind(instruction.progKey, instruction.data);
    if (!kind) continue;

    if (kind.kind === 'sol') {
      transferTexts[index] = `Transfer ${formatUnits(readU64(instruction.data, 4).toString(), 9)} SOL`;
      decoded.ixMeta[index] = { dec: 9, sym: 'SOL' };
      continue;
    }

    let mint = null;
    let decimals = kind.dec;
    try {
      if (instruction.data[0] === 12) {
        mint = transaction.keys[instruction.accts[1]]
          ? base58Encode(transaction.keys[instruction.accts[1]])
          : null;
      } else if (transaction.keys[instruction.accts[1]]) {
        const account = await solanaRpc('getAccountInfo', [
          base58Encode(transaction.keys[instruction.accts[1]]),
          { encoding: 'jsonParsed' }
        ]);
        const info = account && account.value && account.value.data && account.value.data.parsed && account.value.data.parsed.info;
        mint = (info && info.mint) || null;
      }
    } catch (error) {
      // Rate limited.
    }

    const metadata = mint ? await solMintMeta(mint) : null;
    if (decimals == null && metadata) decimals = metadata.dec;
    const symbol = (metadata && metadata.sym) || '';
    transferTexts[index] = `${formatUnits(readU64(instruction.data, 1).toString(), decimals == null ? 0 : decimals)} ${symbol || 'SPL token'}`
      + (mint ? ' (mint ' + mint.slice(0, 6) + '…' + mint.slice(-4) + ')' : '')
      + (decimals == null ? ', decimals unknown so this is raw units' : '');
    decoded.ixMeta[index] = { dec: decimals, sym: symbol };
  }

  let changed = false;
  transferTexts.forEach((text, index) => {
    if (!text) return;
    if (decoded.segs.some(segment => segment.label === `Instruction #${index} Transfer`)) return;
    const position = decoded.segs.findIndex(segment => segment.label === `Instruction #${index} Data`);
    if (position < 0) return;
    decoded.segs.splice(position + 1, 0, {
      id: 0,
      label: `Instruction #${index} Transfer`,
      value: text,
      start: decoded.segs[position].end,
      end: decoded.segs[position].end,
      color: COLORS.output
    });
    changed = true;
  });

  if (changed) decoded.segs.forEach((segment, index) => { segment.id = index; });
  return changed;
}

export function parseSolana(bytes) {
  let offset = 0;
  const readCount = () => {
    const result = readLeb128(bytes, offset);
    offset += result.length;
    return Number(result.value);
  };

  if (bytes[0] === 0x81) {
    offset = 1;
    if (offset + 3 > bytes.length) throw new Error('The bytes end before the Solana v1 header');

    const header = { nReq: bytes[offset], roS: bytes[offset + 1], roU: bytes[offset + 2] };
    offset += 3;

    if (offset + 4 > bytes.length) throw new Error('The bytes end before the Solana v1 config mask');
    const mask = (bytes[offset] | (bytes[offset + 1] << 8) | (bytes[offset + 2] << 16) | (bytes[offset + 3] << 24)) >>> 0;
    offset += 4;
    if (mask & ~0x1f) throw new Error('Unsupported Solana v1 config mask 0x' + mask.toString(16));
    if ((mask & 3) === 1 || (mask & 3) === 2) throw new Error('Invalid Solana v1 priority-fee mask');

    if (offset + 32 > bytes.length) throw new Error('The Solana v1 blockhash is missing');
    const blockhash = bytes.slice(offset, offset + 32);
    offset += 32;

    if (offset + 2 > bytes.length) throw new Error('The Solana v1 instruction/address counts are missing');
    const instructionCount = bytes[offset];
    const addressCount = bytes[offset + 1];
    offset += 2;

    if (addressCount > 64) throw new Error('A Solana v1 message cannot have more than 64 addresses');
    if (instructionCount > 64) throw new Error('A Solana v1 message cannot have more than 64 instructions');
    if (header.nReq > 12) throw new Error('A Solana v1 transaction cannot have more than 12 signatures');
    if (
      header.nReq < 1
      || header.nReq > addressCount
      || header.roS >= header.nReq
      || header.roU > addressCount - header.nReq
    ) {
      throw new Error('Invalid Solana v1 message header');
    }

    if (offset + addressCount * 32 > bytes.length) throw new Error('The Solana v1 address list runs past the end of the bytes');
    const keys = [];
    for (let index = 0; index < addressCount; index++) {
      keys.push(bytes.slice(offset, offset + 32));
      offset += 32;
    }

    const configStart = offset;
    if ((mask & 3) === 3) offset += 8;
    if (mask & 4) offset += 4;
    if (mask & 8) offset += 4;
    if (mask & 16) offset += 4;
    if (offset > bytes.length) throw new Error('The Solana v1 config values run past the end of the bytes');
    const config = { mask, bytes: bytes.slice(configStart, offset) };

    if (offset + instructionCount * 4 > bytes.length) throw new Error('The Solana v1 instruction headers run past the end of the bytes');
    const headers = [];
    for (let index = 0; index < instructionCount; index++) {
      headers.push({
        program: bytes[offset],
        accountCount: bytes[offset + 1],
        dataLength: bytes[offset + 2] | (bytes[offset + 3] << 8)
      });
      offset += 4;
    }

    const instructions = [];
    for (let index = 0; index < instructionCount; index++) {
      const header = headers[index];
      if (offset + header.accountCount + header.dataLength > bytes.length) {
        throw new Error('Instruction ' + index + ' runs past the end of the bytes');
      }
      const accounts = Array.from(bytes.slice(offset, offset + header.accountCount));
      offset += header.accountCount;
      const data = bytes.slice(offset, offset + header.dataLength);
      offset += header.dataLength;
      instructions.push({
        prog: header.program,
        progKey: keys[header.program] ? base58Encode(keys[header.program]) : null,
        accts: accounts,
        data
      });
    }

    if (offset + header.nReq * 64 > bytes.length) throw new Error('A Solana v1 signature runs past the end of the bytes');
    const signatures = [];
    for (let index = 0; index < header.nReq; index++) {
      signatures.push(bytes.slice(offset, offset + 64));
      offset += 64;
    }
    if (offset !== bytes.length) throw new Error('Extra bytes after the Solana v1 transaction');

    return {
      sigs: signatures,
      version: 1,
      header,
      keys,
      blockhash,
      ixs: instructions,
      lookups: [],
      config,
      trailing: new Uint8Array(0)
    };
  }

  const signatureCount = readCount();
  const signatures = [];
  for (let index = 0; index < signatureCount; index++) {
    if (offset + 64 > bytes.length) throw new Error('Signature ' + index + ' runs past the end of the bytes');
    signatures.push(bytes.slice(offset, offset + 64));
    offset += 64;
  }

  if (offset + 3 > bytes.length) throw new Error('The bytes end before the message header');
  let version = 'legacy';
  if (bytes[offset] & 0x80) {
    version = bytes[offset] & 0x7f;
    offset += 1;
  }

  const header = { nReq: bytes[offset], roS: bytes[offset + 1], roU: bytes[offset + 2] };
  offset += 3;

  const keyCount = readCount();
  if (header.nReq < 1 || header.nReq > keyCount || header.nReq + header.roS + header.roU > keyCount) {
    throw new Error('Invalid Solana message header');
  }

  const keys = [];
  for (let index = 0; index < keyCount; index++) {
    if (offset + 32 > bytes.length) throw new Error('Account key ' + index + ' runs past the end of the bytes');
    keys.push(bytes.slice(offset, offset + 32));
    offset += 32;
  }

  if (offset + 32 > bytes.length) throw new Error('The recent blockhash is missing');
  const blockhash = bytes.slice(offset, offset + 32);
  offset += 32;

  const instructionCount = readCount();
  const instructions = [];
  for (let index = 0; index < instructionCount; index++) {
    if (offset >= bytes.length) throw new Error('Instruction ' + index + ' is missing');
    const program = bytes[offset];
    offset += 1;
    const accountCount = readCount();
    const accounts = Array.from(bytes.slice(offset, offset + accountCount));
    offset += accountCount;
    const dataLength = readCount();
    const data = bytes.slice(offset, offset + dataLength);
    offset += dataLength;
    instructions.push({
      prog: program,
      progKey: keys[program] ? base58Encode(keys[program]) : null,
      accts: accounts,
      data
    });
  }

  const lookups = [];
  if (version !== 'legacy') {
    const lookupCount = readCount();
    for (let index = 0; index < lookupCount; index++) {
      const table = bytes.slice(offset, offset + 32);
      offset += 32;
      const writableCount = readCount();
      const writable = Array.from(bytes.slice(offset, offset + writableCount));
      offset += writableCount;
      const readonlyCount = readCount();
      const readonly = Array.from(bytes.slice(offset, offset + readonlyCount));
      offset += readonlyCount;
      lookups.push({ table, w: writable, r: readonly });
    }
  }

  if (offset > bytes.length) throw new Error('The bytes end in the middle of the transaction');
  return {
    sigs: signatures,
    version,
    header,
    keys,
    blockhash,
    ixs: instructions,
    lookups,
    trailing: bytes.slice(offset)
  };
}

const encodeCompactU16 = value => {
  const out = [];
  let remaining = value;
  do {
    let byte = remaining & 0x7f;
    remaining >>= 7;
    if (remaining) byte |= 0x80;
    out.push(byte);
  } while (remaining);
  return Uint8Array.from(out);
};

function serializeSolana(transaction) {
  const parts = [];

  if (Number(transaction.version) === 1) {
    if (!transaction.config || !transaction.header) {
      throw new Error('The Solana v1 transaction is missing its header or config');
    }
    if (transaction.keys.length > 64 || transaction.ixs.length > 64) {
      throw new Error('A Solana v1 message allows at most 64 addresses and 64 instructions');
    }
    if (transaction.header.nReq > 12) throw new Error('A Solana v1 transaction allows at most 12 signatures');

    const mask = transaction.config.mask >>> 0;
    parts.push(Uint8Array.from([0x81, transaction.header.nReq, transaction.header.roS, transaction.header.roU]));
    parts.push(Uint8Array.from([mask & 255, (mask >>> 8) & 255, (mask >>> 16) & 255, (mask >>> 24) & 255]));
    parts.push(transaction.blockhash);
    parts.push(Uint8Array.from([transaction.ixs.length, transaction.keys.length]));
    transaction.keys.forEach(key => parts.push(key));
    parts.push(transaction.config.bytes || new Uint8Array(0));

    transaction.ixs.forEach(instruction => {
      if (instruction.prog > 255 || instruction.accts.length > 255 || instruction.data.length > 65535) {
        throw new Error('The rewritten Solana v1 instruction does not fit its header');
      }
      parts.push(Uint8Array.from([
        instruction.prog,
        instruction.accts.length,
        instruction.data.length & 255,
        (instruction.data.length >>> 8) & 255
      ]));
    });
    transaction.ixs.forEach(instruction => {
      parts.push(Uint8Array.from(instruction.accts));
      parts.push(instruction.data);
    });
    for (let index = 0; index < transaction.header.nReq; index++) {
      const signature = transaction.sigs[index];
      parts.push(signature && signature.length === 64 ? signature : new Uint8Array(64));
    }
  } else {
    parts.push(encodeCompactU16(transaction.sigs.length));
    transaction.sigs.forEach(signature => {
      parts.push(signature.length === 64 ? signature : new Uint8Array(64));
    });
    if (transaction.version !== 'legacy') {
      parts.push(Uint8Array.from([0x80 | Number(transaction.version)]));
    }
    parts.push(Uint8Array.from([
      transaction.header.nReq,
      transaction.header.roS,
      transaction.header.roU
    ]));
    parts.push(encodeCompactU16(transaction.keys.length));
    transaction.keys.forEach(key => parts.push(key));
    parts.push(transaction.blockhash);
    parts.push(encodeCompactU16(transaction.ixs.length));
    transaction.ixs.forEach(instruction => {
      parts.push(Uint8Array.from([instruction.prog]));
      parts.push(encodeCompactU16(instruction.accts.length));
      parts.push(Uint8Array.from(instruction.accts));
      parts.push(encodeCompactU16(instruction.data.length));
      parts.push(instruction.data);
    });
    if (transaction.version !== 'legacy') {
      parts.push(encodeCompactU16(transaction.lookups.length));
      transaction.lookups.forEach(lookup => {
        parts.push(lookup.table);
        parts.push(encodeCompactU16(lookup.w.length));
        parts.push(Uint8Array.from(lookup.w));
        parts.push(encodeCompactU16(lookup.r.length));
        parts.push(Uint8Array.from(lookup.r));
      });
    }
  }

  const total = parts.reduce((length, part) => length + part.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  parts.forEach(part => {
    out.set(part, offset);
    offset += part.length;
  });
  return out;
}

const encodeU64LE = value => {
  const out = new Uint8Array(8);
  let number = BigInt(value);
  for (let index = 0; index < 8; index++) {
    out[index] = Number(number & 0xffn);
    number >>= 8n;
  }
  return out;
};

export function solInstructionKind(program, data) {
  if (program === SYSTEM && data.length === 12 && readU32(data, 0) === 2) {
    return { kind: 'sol', at: 4, dec: 9 };
  }
  if ((program === TOKEN || program === TOKEN_2022) && data.length === 9 && data[0] === 3) {
    return { kind: 'token', at: 1, dec: null };
  }
  if ((program === TOKEN || program === TOKEN_2022) && data.length === 10 && data[0] === 12) {
    return { kind: 'token', at: 1, dec: data[9] };
  }
  return null;
}

export function rewriteSolana(bytes, edit) {
  const transaction = parseSolana(bytes);
  const instruction = transaction.ixs[edit.index];
  if (!instruction) throw new Error('Instruction #' + edit.index + ' does not exist');

  const kind = solInstructionKind(instruction.progKey, instruction.data);
  if (!kind) throw new Error('Instruction #' + edit.index + ' is not a SOL or SPL token transfer');

  if (edit.amount != null) {
    const data = Uint8Array.from(instruction.data);
    data.set(encodeU64LE(edit.amount), kind.at);
    instruction.data = data;
  }

  if (edit.recipient) {
    const recipient = base58Decode(edit.recipient);
    if (recipient.length !== 32) throw new Error('The new recipient is not a 32-byte base58 public key');

    const oldLength = transaction.keys.length;
    let index = transaction.keys.findIndex(key => b2h(key) === b2h(recipient));
    if (index < 0) {
      if (Number(transaction.version) === 1 && oldLength >= 64) {
        throw new Error('This Solana v1 transaction already has 64 addresses, the maximum, so a new recipient cannot be added');
      }
      // Insert after the writable unsigned keys: a new recipient must be writable.
      index = oldLength - transaction.header.roS - transaction.header.roU;
      transaction.keys.splice(index, 0, recipient);
      transaction.ixs.forEach(item => {
        if (item.prog >= index) item.prog += 1;
        item.accts = item.accts.map(account => account >= index ? account + 1 : account);
      });
    }

    const destinationPosition = instruction.data[0] === 12 ? 2 : 1;
    if (instruction.accts.length <= destinationPosition) {
      throw new Error('Instruction #' + edit.index + ' has no destination account');
    }
    instruction.accts[destinationPosition] = index;
  }

  transaction.sigs = transaction.sigs.map(() => new Uint8Array(64));
  return serializeSolana(transaction);
}

export function looksLikeSolanaTransaction(bytes) {
  if (bytes.length < 80) return false;
  try {
    const transaction = parseSolana(bytes);
    if (!transaction.sigs.length || transaction.sigs.length > 16) return false;
    if (!transaction.keys.length || transaction.keys.length > 64) return false;
    if (!transaction.ixs.length || transaction.ixs.length > 64) return false;
    if (transaction.version !== 'legacy' && Number(transaction.version) > 1) return false;
    if (
      transaction.header.nReq < 1
      || transaction.header.nReq > transaction.sigs.length
      || transaction.header.nReq > transaction.keys.length
    ) {
      return false;
    }
    if (transaction.header.roS >= transaction.header.nReq || transaction.header.roU > transaction.keys.length - transaction.header.nReq) {
      return false;
    }
    if (transaction.trailing && transaction.trailing.length) return false;
    const maximumKey = transaction.keys.length + 256;
    return transaction.ixs.every(instruction => (
      instruction.prog < maximumKey
      && instruction.accts.every(account => account < maximumKey)
      && instruction.data.length <= 65535
    ));
  } catch (error) {
    return false;
  }
}
