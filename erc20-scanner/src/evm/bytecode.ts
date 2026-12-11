import { bytesToHex, getAddress, hexToBytes, keccak256 } from 'viem';
import type { Address, Hex } from 'viem';
import type { BytecodeFacts } from '../types.js';

const PUSH1 = 0x60;
const PUSH4 = 0x63;
const PUSH32 = 0x7f;
const EQ = 0x14;

const OPCODE_NAMES: Readonly<Record<number, string>> = {
  0x32: 'ORIGIN',
  0x41: 'COINBASE',
  0x42: 'TIMESTAMP',
  0x43: 'NUMBER',
  0x44: 'PREVRANDAO',
  0x48: 'BASEFEE',
  0x55: 'SSTORE',
  0xf2: 'CALLCODE',
  0xf4: 'DELEGATECALL',
  0xf5: 'CREATE2',
  0xfa: 'STATICCALL',
  0xfd: 'REVERT',
  0xfe: 'INVALID',
  0xff: 'SELFDESTRUCT',
};

export interface OpcodeScan {
  selectors: Hex[];
  counts: Record<string, number>;
  hasSelfdestruct: boolean;
  hasDelegatecall: boolean;
  hasCallcode: boolean;
  hasCreate2: boolean;
  usesOrigin: boolean;
  usesBlockNumber: boolean;
  usesBlockTimestamp: boolean;
}

export function analyzeBytecode(code: Hex): BytecodeFacts {
  if (code === '0x' || code.length <= 2) {
    return {
      codeSize: 0,
      bytecodeHash: keccak256('0x'),
      selectors: [],
      metadataBytes: 0,
      hasSelfdestruct: false,
      hasDelegatecall: false,
      hasCallcode: false,
      hasCreate2: false,
      usesOrigin: false,
      usesBlockNumber: false,
      usesBlockTimestamp: false,
      minimalProxy: false,
      minimalProxyImplementation: null,
      opcodeCounts: {},
    };
  }

  const { runtime, metadataBytes } = stripSolidityMetadata(code);
  const scan = scanOpcodes(runtime);
  const minimal = detectMinimalProxy(runtime);

  return {
    codeSize: hexToBytes(code).length,
    bytecodeHash: keccak256(code),
    selectors: scan.selectors,
    metadataBytes,
    hasSelfdestruct: scan.hasSelfdestruct,
    hasDelegatecall: scan.hasDelegatecall,
    hasCallcode: scan.hasCallcode,
    hasCreate2: scan.hasCreate2,
    usesOrigin: scan.usesOrigin,
    usesBlockNumber: scan.usesBlockNumber,
    usesBlockTimestamp: scan.usesBlockTimestamp,
    minimalProxy: minimal !== null,
    minimalProxyImplementation: minimal,
    opcodeCounts: scan.counts,
  };
}

export function stripSolidityMetadata(code: Hex): { runtime: Hex; metadataBytes: number } {
  const bytes = hexToBytes(code);
  if (bytes.length < 12) return { runtime: code, metadataBytes: 0 };
  const metadataLength = (bytes[bytes.length - 2] ?? 0) * 256 + (bytes[bytes.length - 1] ?? 0);
  if (metadataLength < 9 || metadataLength > 2000 || metadataLength + 2 > bytes.length) {
    return { runtime: code, metadataBytes: 0 };
  }
  const start = bytes.length - metadataLength - 2;
  const first = bytes[start];
  if (first === undefined || first < 0xa1 || first > 0xa5) {
    return { runtime: code, metadataBytes: 0 };
  }
  let metadata = '';
  for (const byte of bytes.subarray(start, start + metadataLength)) {
    metadata += String.fromCharCode(byte);
  }
  if (!/(solc|ipfs|bzzr0|bzzr1|bzzr)/i.test(metadata)) {
    return { runtime: code, metadataBytes: 0 };
  }
  return {
    runtime: bytesToHex(bytes.subarray(0, start)),
    metadataBytes: metadataLength + 2,
  };
}

export function scanOpcodes(runtime: Hex): OpcodeScan {
  const bytes = hexToBytes(runtime);
  const selectorSet = new Set<Hex>();
  const counts: Record<string, number> = {};
  let hasSelfdestruct = false;
  let hasDelegatecall = false;
  let hasCallcode = false;
  let hasCreate2 = false;
  let usesOrigin = false;
  let usesBlockNumber = false;
  let usesBlockTimestamp = false;

  for (let pc = 0; pc < bytes.length; pc += 1) {
    const opcode = bytes[pc];
    if (opcode === undefined) break;

    const name = OPCODE_NAMES[opcode];
    if (name) counts[name] = (counts[name] ?? 0) + 1;

    switch (opcode) {
      case 0xff:
        hasSelfdestruct = true;
        break;
      case 0xf4:
        hasDelegatecall = true;
        break;
      case 0xf2:
        hasCallcode = true;
        break;
      case 0xf5:
        hasCreate2 = true;
        break;
      case 0x32:
        usesOrigin = true;
        break;
      case 0x43:
        usesBlockNumber = true;
        break;
      case 0x42:
        usesBlockTimestamp = true;
        break;
      default:
        break;
    }

    if (opcode === PUSH4 && pc + 5 < bytes.length) {
      const selectorBytes = bytes.subarray(pc + 1, pc + 5);
      const selector = bytesToHex(selectorBytes) as Hex;
      if (hasEqWithin(bytes, pc + 5, 12)) selectorSet.add(selector);
    }

    if (opcode >= PUSH1 && opcode <= PUSH32) {
      pc += opcode - PUSH1 + 1;
    }
  }

  return {
    selectors: [...selectorSet],
    counts,
    hasSelfdestruct,
    hasDelegatecall,
    hasCallcode,
    hasCreate2,
    usesOrigin,
    usesBlockNumber,
    usesBlockTimestamp,
  };
}

function hasEqWithin(bytes: Uint8Array, start: number, window: number): boolean {
  let pc = start;
  const end = Math.min(bytes.length, start + window);
  while (pc < end) {
    const opcode = bytes[pc];
    if (opcode === undefined) return false;
    if (opcode === EQ) return true;
    if (opcode === PUSH4) {
      pc += 5;
      continue;
    }
    if (opcode >= PUSH1 && opcode <= PUSH32) {
      pc += opcode - PUSH1 + 2;
      continue;
    }
    pc += 1;
  }
  return false;
}

export function detectMinimalProxy(runtime: Hex): Address | null {
  const lower = runtime.toLowerCase().replace(/^0x/, '');
  const match = /363d3d373d3d3d363d73([0-9a-f]{40})5af43d82803e903d91602b57fd5bf3/.exec(lower);
  if (!match?.[1]) return null;
  try {
    return getAddress(`0x${match[1]}`);
  } catch {
    return null;
  }
}

export function bytecodeContains(runtime: Hex, needle: Hex): boolean {
  return runtime.toLowerCase().includes(needle.toLowerCase().replace(/^0x/, ''));
}

export function countOpcode(runtime: Hex, opcode: number): number {
  const bytes = hexToBytes(runtime);
  let count = 0;
  for (let pc = 0; pc < bytes.length; pc += 1) {
    const current = bytes[pc];
    if (current === undefined) break;
    if (current === opcode) count += 1;
    if (current >= PUSH1 && current <= PUSH32) pc += current - PUSH1 + 1;
  }
  return count;
}
