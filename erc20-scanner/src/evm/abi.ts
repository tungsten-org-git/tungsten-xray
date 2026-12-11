import {
  concat,
  decodeAbiParameters,
  encodeAbiParameters,
  toFunctionSelector,
} from 'viem';
import type { Abi, AbiFunction, AbiParameter, Address, Hex } from 'viem';
import type { RevertError } from '../errors.js';
import type { JsonRpcClient, BlockTag } from '../rpc.js';
import type { FunctionInfo } from '../types.js';
import { classifyFunction, KNOWN_SELECTORS } from './selectors.js';

export interface AbiFunctionEntry {
  fn: AbiFunction;
  selector: Hex;
  signature: string;
}

export function normalizeAbi(value: unknown): Abi {
  if (Array.isArray(value)) return value as Abi;
  if (typeof value === 'string') {
    try {
      const parsed: unknown = JSON.parse(value);
      return Array.isArray(parsed) ? (parsed as Abi) : [];
    } catch {
      return [];
    }
  }
  return [];
}

export function abiFunctions(abi: Abi): AbiFunctionEntry[] {
  const entries: AbiFunctionEntry[] = [];
  const seen = new Set<string>();
  for (const item of abi) {
    if (!item || item.type !== 'function' || typeof item.name !== 'string') continue;
    const fn = item as AbiFunction;
    if (!Array.isArray(fn.inputs) || !Array.isArray(fn.outputs)) continue;
    try {
      const selector = toFunctionSelector(fn);
      if (seen.has(selector)) continue;
      seen.add(selector);
      entries.push({ fn, selector, signature: functionSignature(fn) });
    } catch {
      // Ignore malformed ABI entries rather than failing the whole scan.
    }
  }
  return entries;
}

export function functionSignature(fn: AbiFunction): string {
  return `${fn.name}(${fn.inputs.map(canonicalType).join(',')})`;
}

export function canonicalType(parameter: AbiParameter): string {
  const type = parameter.type;
  if (type.startsWith('tuple')) {
    const components = 'components' in parameter ? parameter.components : [];
    const inner = (components ?? []).map((component) => canonicalType(component)).join(',');
    return `${type}(${inner})`;
  }
  return type;
}

export function functionInventory(abi: Abi): FunctionInfo[] {
  return abiFunctions(abi).map((entry) => ({
    selector: entry.selector,
    signature: entry.signature,
    name: entry.fn.name,
    category: KNOWN_SELECTORS.get(entry.selector)?.category ?? classifyFunction(entry.fn.name),
    source: 'abi',
    stateMutability: entry.fn.stateMutability ?? null,
    documentedInAbi: true,
    discoveredInBytecode: false,
  }));
}

export function encodeCall(fn: AbiFunction, args: readonly unknown[] = []): Hex {
  const encodedArgs = encodeAbiParameters(fn.inputs, args);
  return concat([toFunctionSelector(fn), encodedArgs]);
}

export function encodeSignatureCall(signature: string, args: readonly unknown[] = []): Hex {
  const open = signature.indexOf('(');
  const close = signature.lastIndexOf(')');
  if (open <= 0 || close <= open) throw new Error(`Invalid function signature: ${signature}`);
  const typeList = signature
    .slice(open + 1, close)
    .split(',')
    .map((type) => type.trim())
    .filter(Boolean);
  const selector = toFunctionSelector(signature);
  if (typeList.length === 0) return selector;
  const parameters = typeList.map((type) => ({ type, name: '' }) as AbiParameter);
  return concat([selector, encodeAbiParameters(parameters, args)]);
}

export function decodeOutputs(fn: AbiFunction, data: Hex): readonly unknown[] {
  if (fn.outputs.length === 0) return [];
  return decodeAbiParameters(fn.outputs, data);
}

export async function readFunction(
  rpc: JsonRpcClient,
  address: Address,
  fn: AbiFunction,
  args: readonly unknown[] = [],
  block: BlockTag = 'latest',
): Promise<readonly unknown[]> {
  const data = await rpc.call({ to: address, data: encodeCall(fn, args) }, block);
  return decodeOutputs(fn, data);
}

export async function tryReadFunction(
  rpc: JsonRpcClient,
  address: Address,
  fn: AbiFunction,
  args: readonly unknown[] = [],
  block: BlockTag = 'latest',
): Promise<{ ok: true; values: readonly unknown[]; data: Hex } | { ok: false; error: RevertError | Error }> {
  try {
    const data = await rpc.call({ to: address, data: encodeCall(fn, args) }, block);
    return { ok: true, values: decodeOutputs(fn, data), data };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error : new Error(String(error)) };
  }
}

export function findFunction(abi: Abi, name: string): AbiFunction | null {
  for (const item of abi) {
    if (item.type === 'function' && item.name === name) return item as AbiFunction;
  }
  return null;
}

export function findFunctions(abi: Abi, nameOrPattern: string | RegExp, exact = false): AbiFunction[] {
  const matcher =
    typeof nameOrPattern === 'string'
      ? exact
        ? (name: string): boolean => name === nameOrPattern
        : (name: string): boolean => name.toLowerCase().includes(nameOrPattern.toLowerCase())
      : (name: string): boolean => nameOrPattern.test(name);
  return abi.filter((item): item is AbiFunction => item.type === 'function' && matcher(item.name));
}

export function hasFunction(abi: Abi, name: string): boolean {
  return abi.some((item) => item.type === 'function' && item.name === name);
}
