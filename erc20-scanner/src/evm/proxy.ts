import { getAddress } from 'viem';
import type { Address, Hex } from 'viem';
import {
  CENTRE_IMPLEMENTATION_SLOT,
  EIP1822_IMPLEMENTATION_SLOT,
  EIP1967_ADMIN_SLOT,
  EIP1967_BEACON_SLOT,
  EIP1967_IMPLEMENTATION_SLOT,
  MAX_PROXY_DEPTH,
} from '../config.js';
import type { Logger } from '../logger.js';
import { isZeroAddress } from '../utils/index.js';
import type { JsonRpcClient, BlockTag } from '../rpc.js';
import { hasCode, storageToAddress } from '../rpc.js';
import type { Address as AddressType } from '../types.js';
import type { FunctionInfo, ProxyFacts, ProxyPattern } from '../types.js';
import { analyzeBytecode } from './bytecode.js';
import { encodeSignatureCall } from './abi.js';

const OWNER_SELECTOR = '0x8da5cb5b' as Hex;
const IMPLEMENTATION_SELECTOR = '0x5c60da1b' as Hex;
const GET_IMPLEMENTATION_SELECTOR = '0xaaf10f42' as Hex;

interface SlotRead {
  implementation: Address | null;
  admin: Address | null;
  beacon: Address | null;
  pattern: ProxyPattern | null;
}

export interface ProxyDetectionResult {
  facts: ProxyFacts;
  implementationCode: Hex | null;
}

export async function detectProxy(
  rpc: JsonRpcClient,
  address: AddressType,
  code: Hex,
  block: BlockTag,
  options: { logger?: Logger; functions?: FunctionInfo[] } = {},
): Promise<ProxyDetectionResult> {
  const notes: string[] = [];
  if (code === '0x') {
    return {
      facts: emptyProxyFacts(notes),
      implementationCode: null,
    };
  }

  const bytecode = analyzeBytecode(code);
  if (bytecode.minimalProxy && bytecode.minimalProxyImplementation) {
    const implCode = await safeGetCode(rpc, bytecode.minimalProxyImplementation, block);
    const implFacts = implCode && implCode !== '0x' ? analyzeBytecode(implCode) : null;
    const upgradeFunctions = upgradeSelectors(options.functions, implCode);
    const admin = await readAdminSlot(rpc, address, block);
    return {
      facts: {
        isProxy: true,
        pattern: 'EIP-1167_MINIMAL',
        implementation: bytecode.minimalProxyImplementation,
        implementationChain: [bytecode.minimalProxyImplementation],
        admin,
        adminKind: admin ? await classifyAddress(rpc, admin, block) : 'UNKNOWN',
        adminOwner: admin ? await readOwnerOf(rpc, admin, block) : null,
        beacon: null,
        upgradeFunctions,
        implementationHasSelfdestruct: implFacts?.hasSelfdestruct ?? false,
        implementationHasDelegatecall: implFacts?.hasDelegatecall ?? false,
        notes: [...notes, 'Runtime code is an EIP-1167 minimal proxy.'],
      },
      implementationCode: implCode,
    };
  }

  const slotRead = await readProxySlots(rpc, address, block);
  let pattern = slotRead.pattern;
  let implementation = slotRead.implementation;
  const beacon = slotRead.beacon;
  const admin = slotRead.admin;

  if (!implementation && beacon) {
    implementation = await readBeaconImplementation(rpc, beacon, block);
    if (implementation) notes.push(`Beacon ${beacon} points to implementation ${implementation}.`);
  }

  if (!implementation) {
    const getter = await readImplementationGetter(rpc, address, block, bytecode.selectors);
    if (getter) {
      implementation = getter;
      pattern = 'IMPLEMENTATION_GETTER';
      notes.push('Implementation resolved through an EIP-897 style getter.');
    }
  }

  if (!implementation) {
    return {
      facts: {
        ...emptyProxyFacts(notes),
        admin,
        adminKind: admin ? await classifyAddress(rpc, admin, block) : 'UNKNOWN',
        adminOwner: admin ? await readOwnerOf(rpc, admin, block) : null,
      },
      implementationCode: null,
    };
  }

  if (!pattern) {
    pattern = admin && !isZeroAddress(admin) ? 'EIP-1967_TRANSPARENT' : 'CUSTOM_IMPLEMENTATION_SLOT';
  }

  const implCode = await safeGetCode(rpc, implementation, block);
  const implFacts = implCode && implCode !== '0x' ? analyzeBytecode(implCode) : null;
  const upgradeFunctions = upgradeSelectors(options.functions, implCode);

  if (pattern === 'EIP-1967_TRANSPARENT' && upgradeFunctions.length > 0) {
    notes.push('Admin slot and upgrade functions are both present; the proxy is upgradeable.');
  }
  if (pattern === 'EIP-1967_UUPS') {
    notes.push('UUPS proxy: upgrade authorization usually lives in the implementation owner.');
  }

  const chain: Address[] = [implementation];
  let cursor = implementation;
  for (let depth = 0; depth < MAX_PROXY_DEPTH; depth += 1) {
    const nestedCode = await safeGetCode(rpc, cursor, block);
    if (!nestedCode || nestedCode === '0x') break;
    const nested = await readProxySlots(rpc, cursor, block);
    const next = nested.implementation ?? (nested.beacon ? await readBeaconImplementation(rpc, nested.beacon, block) : null);
    if (!next || next.toLowerCase() === cursor.toLowerCase() || chain.some((item) => item.toLowerCase() === next.toLowerCase())) {
      break;
    }
    chain.push(next);
    cursor = next;
    if (nested.pattern) notes.push(`Nested proxy depth ${depth + 1}: ${nested.pattern}.`);
  }

  return {
    facts: {
      isProxy: true,
      pattern,
      implementation,
      implementationChain: chain,
      admin,
      adminKind: admin ? await classifyAddress(rpc, admin, block) : 'UNKNOWN',
      adminOwner: admin ? await readOwnerOf(rpc, admin, block) : null,
      beacon,
      upgradeFunctions,
      implementationHasSelfdestruct: implFacts?.hasSelfdestruct ?? false,
      implementationHasDelegatecall: implFacts?.hasDelegatecall ?? false,
      notes,
    },
    implementationCode: implCode,
  };
}

async function readProxySlots(rpc: JsonRpcClient, address: Address, block: BlockTag): Promise<SlotRead> {
  const slots = [
    EIP1967_IMPLEMENTATION_SLOT,
    EIP1967_ADMIN_SLOT,
    EIP1967_BEACON_SLOT,
    EIP1822_IMPLEMENTATION_SLOT,
    CENTRE_IMPLEMENTATION_SLOT,
  ] as const;
  const values = await rpc.getStorageSlots(address, [...slots], block);
  const [eip1967Impl, eip1967Admin, beaconSlot, eip1822Impl, centreImpl] = values;

  const implementationCandidates: Array<[Address | null, ProxyPattern]> = [
    [toAddressOrNull(eip1967Impl), 'EIP-1967_UUPS'],
    [toAddressOrNull(eip1822Impl), 'EIP-1822_UUPS'],
    [toAddressOrNull(centreImpl), 'CUSTOM_IMPLEMENTATION_SLOT'],
  ];

  let implementation: Address | null = null;
  let pattern: ProxyPattern | null = null;
  for (const [candidate, candidatePattern] of implementationCandidates) {
    if (candidate && (await hasCode(rpc, candidate, block))) {
      implementation = candidate;
      pattern = candidatePattern;
      break;
    }
  }

  const beacon = toAddressOrNull(beaconSlot);
  const admin = toAddressOrNull(eip1967Admin);
  if (implementation && pattern === 'EIP-1967_UUPS' && admin && !isZeroAddress(admin)) {
    pattern = 'EIP-1967_TRANSPARENT';
  }
  if (beacon && (await hasCode(rpc, beacon, block))) {
    return { implementation, admin, beacon, pattern: 'EIP-1967_BEACON' };
  }
  return { implementation, admin, beacon, pattern };
}

async function readBeaconImplementation(
  rpc: JsonRpcClient,
  beacon: Address,
  block: BlockTag,
): Promise<Address | null> {
  try {
    const data = await rpc.call(
      { to: beacon, data: encodeSignatureCall('implementation()') },
      block,
    );
    return decodeAddressWord(data);
  } catch {
    return null;
  }
}

async function readImplementationGetter(
  rpc: JsonRpcClient,
  address: Address,
  block: BlockTag,
  selectors: Hex[],
): Promise<Address | null> {
  const candidates: Hex[] = [];
  if (selectors.includes(IMPLEMENTATION_SELECTOR)) candidates.push(IMPLEMENTATION_SELECTOR);
  if (selectors.includes(GET_IMPLEMENTATION_SELECTOR)) candidates.push(GET_IMPLEMENTATION_SELECTOR);
  if (candidates.length === 0) return null;
  for (const selector of candidates) {
    try {
      const data = await rpc.call({ to: address, data: selector }, block);
      const implementation = decodeAddressWord(data);
      if (implementation && (await hasCode(rpc, implementation, block))) return implementation;
    } catch {
      // A getter may intentionally revert on the implementation itself.
    }
  }
  return null;
}

async function readAdminSlot(rpc: JsonRpcClient, address: Address, block: BlockTag): Promise<Address | null> {
  try {
    const value = await rpc.getStorageAt(address, EIP1967_ADMIN_SLOT, block);
    const admin = toAddressOrNull(value);
    return admin;
  } catch {
    return null;
  }
}

async function readOwnerOf(rpc: JsonRpcClient, address: Address, block: BlockTag): Promise<Address | null> {
  try {
    const data = await rpc.call({ to: address, data: OWNER_SELECTOR }, block);
    return decodeAddressWord(data);
  } catch {
    return null;
  }
}

async function classifyAddress(
  rpc: JsonRpcClient,
  address: Address,
  block: BlockTag,
): Promise<'EOA' | 'CONTRACT' | 'ZERO' | 'UNKNOWN'> {
  if (isZeroAddress(address)) return 'ZERO';
  try {
    const code = await rpc.getCode(address, block);
    return code === '0x' ? 'EOA' : 'CONTRACT';
  } catch {
    return 'UNKNOWN';
  }
}

async function safeGetCode(rpc: JsonRpcClient, address: Address, block: BlockTag): Promise<Hex | null> {
  try {
    return await rpc.getCode(address, block);
  } catch {
    return null;
  }
}

function upgradeSelectors(functions: FunctionInfo[] | undefined, implementationCode: Hex | null): string[] {
  const names = new Set<string>();
  for (const fn of functions ?? []) {
    if (fn.category === 'UPGRADE' && fn.name) names.add(fn.name);
  }
  const code = implementationCode?.toLowerCase() ?? '';
  if (code.includes('3659cfe6')) names.add('upgradeTo(address)');
  if (code.includes('4f1ef286')) names.add('upgradeToAndCall(address,bytes)');
  return [...names];
}

function toAddressOrNull(value: Hex | null | undefined): Address | null {
  if (!value) return null;
  const word = value.slice(2).padStart(64, '0');
  if (/^0+$/.test(word)) return null;
  try {
    const address = storageToAddress(value);
    if (isZeroAddress(address)) return null;
    return getAddress(address);
  } catch {
    return null;
  }
}

function decodeAddressWord(data: Hex): Address | null {
  if (!data || data === '0x' || data.length < 66) return null;
  const word = data.slice(2, 66);
  if (/^0+$/.test(word)) return null;
  try {
    return getAddress(`0x${word.slice(24)}`);
  } catch {
    return null;
  }
}

function emptyProxyFacts(notes: string[]): ProxyFacts {
  return {
    isProxy: false,
    pattern: 'NONE',
    implementation: null,
    implementationChain: [],
    admin: null,
    adminKind: 'UNKNOWN',
    adminOwner: null,
    beacon: null,
    upgradeFunctions: [],
    implementationHasSelfdestruct: false,
    implementationHasDelegatecall: false,
    notes,
  };
}
