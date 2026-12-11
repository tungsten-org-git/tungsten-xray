import { encodeAbiParameters, toFunctionSelector } from 'viem';
import type { Abi, AbiFunction, Address } from 'viem';
import type { JsonRpcClient, BlockTag } from '../rpc.js';
import { hasCode } from '../rpc.js';
import type {
  Capability,
  CapabilityFacts,
  FunctionInfo,
  NamedValue,
  OwnerKind,
  PrivilegeFacts,
  ProxyFacts,
  RoleFacts,
  SourceFacts,
  TaxWalletFacts,
  TokenMetadata,
} from '../types.js';
import {
  DEAD_ADDRESS,
  ZERO_ADDRESS,
} from '../config.js';
import {
  decodeSingleAddress,
  decodeSingleBool,
  decodeSingleUint,
  decodeStringFlexible,
  percent,
  sameAddress,
} from '../utils/index.js';

const NAME_SELECTOR = '0x06fdde03' as const;
const SYMBOL_SELECTOR = '0x95d89b41' as const;
const DECIMALS_SELECTOR = '0x313ce567' as const;
const TOTAL_SUPPLY_SELECTOR = '0x18160ddd' as const;
const OWNER_SELECTOR = '0x8da5cb5b' as const;
const PENDING_OWNER_SELECTOR = toFunctionSelector('pendingOwner()');
const ADMIN_SELECTOR = toFunctionSelector('admin()');
const BALANCE_OF_SELECTOR = toFunctionSelector('balanceOf(address)');
const HAS_ROLE_SELECTOR = toFunctionSelector('hasRole(bytes32,address)');
const ROLE_MEMBER_COUNT_SELECTOR = toFunctionSelector('getRoleMemberCount(bytes32)');
const PAUSED_SELECTOR = '0x5c975abb' as const;
const ZERO_ROLE_HASH = `0x${'0'.repeat(64)}` as const;

export interface TokenStateResult {
  metadata: TokenMetadata;
  privileges: PrivilegeFacts;
}

export interface TokenStateInputs {
  rpc: JsonRpcClient;
  address: Address;
  block: BlockTag;
  abi: Abi;
  functions: FunctionInfo[];
  source: SourceFacts | null;
  proxy: ProxyFacts;
  deployer: Address | null;
  /** Metadata already read by a fast browser pipeline. */
  metadata?: TokenMetadata;
  tokenNameHint?: string | null;
  tokenSymbolHint?: string | null;
  totalSupplyHint?: string | null;
  decimalsHint?: number | null;
}

export async function readTokenState(inputs: TokenStateInputs): Promise<TokenStateResult> {
  const { rpc, address, block, abi, functions, source, proxy, deployer } = inputs;

  const metadata = inputs.metadata ?? await readMetadata(rpc, address, block, inputs);
  const totalSupply = metadata.totalSupply ? BigInt(metadata.totalSupply) : 0n;

  const [ownerRaw, pendingOwnerRaw, adminRaw, pausedRaw] = await Promise.all([
    tryCall(rpc, address, OWNER_SELECTOR, block),
    tryCall(rpc, address, PENDING_OWNER_SELECTOR, block),
    tryCall(rpc, address, ADMIN_SELECTOR, block),
    tryCall(rpc, address, PAUSED_SELECTOR, block),
  ]);

  const owner = decodeAddressAllowZero(ownerRaw);
  const pendingOwner = decodeAddressAllowZero(pendingOwnerRaw);
  const admin = proxy.admin ?? decodeAddressAllowZero(adminRaw);
  const paused = pausedRaw ? decodeSingleBool(pausedRaw) : null;

  const ownerKindPromise = owner ? classifyAddress(rpc, owner, block) : Promise.resolve<OwnerKind>('UNKNOWN');
  const adminKindPromise = admin
    ? sameAddress(admin, proxy.admin)
      ? Promise.resolve(proxy.adminKind)
      : classifyAddress(rpc, admin, block)
    : Promise.resolve<OwnerKind>('UNKNOWN');
  const ownerBalancePromise = owner && !sameAddress(owner, ZERO_ADDRESS)
    ? tryCall(
        rpc,
        address,
        encodeCallData(BALANCE_OF_SELECTOR, encodeAbiParameters([{ type: 'address' }], [owner])),
        block,
      ).then((raw) => (raw ? decodeSingleUint(raw) : null))
    : Promise.resolve<bigint | null>(null);

  const [ownerKind, adminKind, ownerBalance, roles, readouts] = await Promise.all([
    ownerKindPromise,
    adminKindPromise,
    ownerBalancePromise,
    readRoles(rpc, address, block, abi, owner, admin),
    readNamedStateValues(rpc, address, block, abi, metadata),
  ]);
  const taxWallets = await readTaxWallets(rpc, readouts, block);
  const capabilities = buildCapabilities(functions, source, proxy);

  const notes: string[] = [];
  if (owner && ownerKind === 'DEAD') notes.push('Owner is a burn address; verify that privileges were actually removed.');
  if (owner && ownerKind === 'ZERO') notes.push('owner() returns zero; this usually means ownership was renounced.');
  if (admin && sameAddress(admin, proxy.admin)) notes.push('Proxy admin is reported from the EIP-1967 admin slot.');
  if (proxy.isProxy) notes.push(`Proxy pattern: ${proxy.pattern}. Privileged calls execute against ${proxy.implementation ?? 'an unknown implementation'}.`);
  if (readouts.skipped > 0) notes.push(`${readouts.skipped} state getters reverted or returned unsupported types.`);

  const privileges: PrivilegeFacts = {
    owner,
    ownerKind,
    pendingOwner,
    admin,
    adminKind,
    ownerIsDeployer: Boolean(owner && deployer && sameAddress(owner, deployer)),
    ownerTokenBalance: ownerBalance !== null ? ownerBalance.toString() : null,
    ownerTokenPercent: ownerBalance !== null && totalSupply > 0n ? percent(ownerBalance, totalSupply) : null,
    roles,
    paused,
    capabilities,
    taxReadouts: readouts.tax,
    limitReadouts: readouts.limits,
    statusReadouts: readouts.status,
    taxWallets,
    notes,
  };

  return { metadata, privileges };
}

export async function readMetadata(
  rpc: JsonRpcClient,
  address: Address,
  block: BlockTag,
  hints: {
    tokenNameHint?: string | null;
    tokenSymbolHint?: string | null;
    decimalsHint?: number | null;
    totalSupplyHint?: string | null;
  } = {},
): Promise<TokenMetadata> {
  const [nameRaw, symbolRaw, decimalsRaw, supplyRaw] = await Promise.all([
    tryCall(rpc, address, NAME_SELECTOR, block),
    tryCall(rpc, address, SYMBOL_SELECTOR, block),
    tryCall(rpc, address, DECIMALS_SELECTOR, block),
    tryCall(rpc, address, TOTAL_SUPPLY_SELECTOR, block),
  ]);

  const decimalsValue = decimalsRaw ? decodeSingleUint(decimalsRaw) : null;
  const decimals =
    decimalsValue !== null && decimalsValue <= 36n
      ? Number(decimalsValue)
      : hints.decimalsHint ?? null;
  const totalSupply = supplyRaw && supplyRaw !== '0x' ? decodeSingleUint(supplyRaw) : null;

  return {
    name: decodeStringFlexible(nameRaw ?? '0x') ?? cleanHint(hints.tokenNameHint),
    symbol: decodeStringFlexible(symbolRaw ?? '0x') ?? cleanHint(hints.tokenSymbolHint),
    decimals,
    totalSupply: totalSupply !== null ? totalSupply.toString() : hints.totalSupplyHint ?? null,
  };
}

async function readRoles(
  rpc: JsonRpcClient,
  address: Address,
  block: BlockTag,
  abi: Abi,
  owner: Address | null,
  admin: Address | null,
): Promise<RoleFacts[]> {
  const hasRole = abi.find(
    (item): item is AbiFunction =>
      item.type === 'function' &&
      item.name === 'hasRole' &&
      item.inputs.length === 2 &&
      item.inputs[0]?.type === 'bytes32' &&
      item.inputs[1]?.type === 'address',
  );
  if (!hasRole) return [];

  const members = [...new Set([owner, admin].filter((value): value is Address => Boolean(value)))];
  const results: RoleFacts[] = [];
  const roleHash = ZERO_ROLE_HASH;
  const checks = await Promise.all(
    members.map(async (member) => {
      try {
        const data = await rpc.call(
          {
            to: address,
            data: encodeCallData(
              HAS_ROLE_SELECTOR,
              encodeAbiParameters(
                [
                  { type: 'bytes32', name: 'role' },
                  { type: 'address', name: 'account' },
                ],
                [roleHash, member],
              ),
            ),
          },
          block,
        );
        return { member, has: decodeSingleBool(data) === true };
      } catch {
        return { member, has: false };
      }
    }),
  );

  const active = checks.filter((check) => check.has).map((check) => check.member);
  if (active.length === 0) return [];

  let memberCount: number | null = null;
  try {
    const data = await rpc.call(
      { to: address, data: encodeCallData(ROLE_MEMBER_COUNT_SELECTOR, encodeAbiParameters([{ type: 'bytes32' }], [roleHash])) },
      block,
    );
    const count = decodeSingleUint(data);
    memberCount = count !== null ? Number(count) : null;
  } catch {
    memberCount = null;
  }

  results.push({
    role: roleHash,
    name: 'DEFAULT_ADMIN_ROLE',
    members: active,
    memberCount,
  });
  return results;
}

interface ReadoutResult {
  tax: NamedValue[];
  limits: NamedValue[];
  status: NamedValue[];
  skipped: number;
}

async function readNamedStateValues(
  rpc: JsonRpcClient,
  address: Address,
  block: BlockTag,
  abi: Abi,
  metadata: TokenMetadata,
): Promise<ReadoutResult> {
  const skipNames = new Set([
    'name',
    'symbol',
    'decimals',
    'totalSupply',
    'owner',
    'getOwner',
    'admin',
    'pendingOwner',
    'balanceOf',
    'allowance',
  ]);
  const candidates: Array<{ fn: AbiFunction; bucket: 'tax' | 'limits' | 'status' }> = [];

  for (const item of abi) {
    if (item.type !== 'function') continue;
    if (skipNames.has(item.name)) continue;
    if (item.inputs.length !== 0 || item.outputs.length !== 1) continue;
    if (!isViewLike(item)) continue;
    const outputType = item.outputs[0]?.type ?? '';
    if (!/^(uint\d*|int\d*|bool|address)$/.test(outputType)) continue;

    if (/(tax|fee|marketing|treasury|liquidity|dev|team|wallet)/i.test(item.name)) {
      candidates.push({ fn: item, bucket: 'tax' });
    } else if (/(max|limit|cooldown|txamount|wallet)/i.test(item.name)) {
      candidates.push({ fn: item, bucket: 'limits' });
    } else if (/(pause|paused|trading|open|enabled|swap|blacklist|bot|launch|cap)/i.test(item.name)) {
      candidates.push({ fn: item, bucket: 'status' });
    }
  }

  const limited = dedupeFunctions(candidates).slice(0, 48);
  const calls = limited.map(({ fn }) => ({
    method: 'eth_call',
    params: [{ to: address, data: encodeFunctionCall(fn) }, normalizeBlock(block)],
  }));
  const responses = calls.length > 0 ? await rpc.batch<`0x${string}`>(calls) : [];

  const tax: NamedValue[] = [];
  const limits: NamedValue[] = [];
  const status: NamedValue[] = [];
  let skipped = 0;

  for (let index = 0; index < limited.length; index += 1) {
    const candidate = limited[index];
    const response = responses[index];
    if (!candidate || !response || response.error || !response.result) {
      skipped += 1;
      continue;
    }
    const value = decodeOutputValue(response.result, candidate.fn.outputs[0]?.type ?? '');
    if (value === null) {
      skipped += 1;
      continue;
    }
    if (metadata.totalSupply !== null && candidate.fn.name === 'totalSupply') continue;
    const entry: NamedValue = {
      name: candidate.fn.name,
      value: typeof value === 'bigint' ? value.toString() : value,
      rawType: valueKind(candidate.fn.outputs[0]?.type ?? ''),
      source: 'contract',
    };
    if (candidate.bucket === 'tax') tax.push(entry);
    else if (candidate.bucket === 'limits') limits.push(entry);
    else status.push(entry);
  }

  return {
    tax: tax.slice(0, 24),
    limits: limits.slice(0, 24),
    status: status.slice(0, 24),
    skipped,
  };
}

async function readTaxWallets(
  rpc: JsonRpcClient,
  readouts: ReadoutResult,
  block: BlockTag,
): Promise<TaxWalletFacts[]> {
  const addresses = [...readouts.tax, ...readouts.status]
    .filter(
      (entry) =>
        entry.rawType === 'address' &&
        /(wallet|receiver|treasury|marketing|team|dev)/i.test(entry.name) &&
        typeof entry.value === 'string',
    )
    .slice(0, 8);

  const unique = new Map<string, TaxWalletFacts>();
  await Promise.all(
    addresses.map(async (entry) => {
      const address = entry.value as Address;
      if (unique.has(address.toLowerCase())) return;
      unique.set(address.toLowerCase(), {
        name: entry.name,
        address,
        isContract: await hasCode(rpc, address, block),
      });
    }),
  );
  return [...unique.values()];
}

// Exported for focused unit tests.
export function buildCapabilities(
  functions: FunctionInfo[],
  source: SourceFacts | null,
  proxy: ProxyFacts,
): Record<Capability, CapabilityFacts> {
  const capabilities = emptyCapabilities();

  for (const fn of functions) {
    if (isViewMutability(fn.stateMutability)) continue;
    const capability = capabilityForFunction(fn);
    if (!capability) continue;
    addCapability(capabilities, capability, fn.signature ?? fn.name ?? fn.selector, 'abi', null);
  }

  if (source) {
    for (const name of source.mintFunctions) addCapability(capabilities, 'MINT', name, 'source', 'Mint path found in verified source');
    for (const name of source.ownerRestoreFunctions) {
      addCapability(capabilities, 'RESTORE_OWNER', name, 'source', 'Owner-restoring function exists in source');
    }
    const balanceWriters = new Set(
      source.writes
        .filter((write) => /balance/i.test(write.variable))
        .flatMap((write) => write.functions),
    );
    for (const name of source.unguardedPrivilegedFunctions.slice(0, 20)) {
      // An unguarded tax or limit setter is a critical finding of its own. It is
      // not a balance-rewrite capability unless it actually writes balances.
      if (!balanceWriters.has(name)) continue;
      addCapability(capabilities, 'MUTATE_BALANCES', name, 'source', 'Unguarded balance write');
    }
    for (const name of source.taxMutations) addCapability(capabilities, 'CHANGE_TAXES', name, 'source', 'Tax/fee state is mutable');
    if (source.hasBlacklistLogic) {
      const guard = source.transferGuards.find((entry) => entry.kind === 'BLACKLIST');
      // The ABI already names the privileged setters. The transfer guard shows
      // enforcement, not another entry point, so list it only as detail.
      const entryPoint = capabilities.BLACKLIST.present ? '' : guard?.function ?? '';
      addCapability(capabilities, 'BLACKLIST', entryPoint, 'source', guard?.detail ?? 'Blacklist state exists in verified source');
    }
    if (source.hasCooldownLogic) {
      const guard = source.transferGuards.find((entry) => entry.kind === 'COOLDOWN');
      const entryPoint = capabilities.CHANGE_LIMITS.present ? '' : guard?.function ?? '';
      addCapability(capabilities, 'CHANGE_LIMITS', entryPoint, 'source', guard?.detail ?? 'Cooldown state exists in verified source');
    }
    if (source.hasTradingGate) {
      const guard = source.transferGuards.find((entry) => entry.kind === 'TRADING_DISABLED');
      const entryPoint = capabilities.TOGGLE_TRADING.present ? '' : guard?.function ?? '';
      addCapability(capabilities, 'TOGGLE_TRADING', entryPoint, 'source', guard?.detail ?? 'Trading gate exists in verified source');
    }
    for (const danger of source.dangerousCalls) {
      if (danger.kind === 'SELFDESTRUCT') addCapability(capabilities, 'SELFDESTRUCT', danger.function ?? 'source', 'source', danger.detail);
      if (danger.kind === 'DELEGATECALL' || danger.kind === 'LOW_LEVEL_CALL') {
        addCapability(capabilities, 'EXTERNAL_CALL', danger.function ?? 'source', 'source', danger.detail);
      }
    }
  }

  if (proxy.isProxy || proxy.upgradeFunctions.length > 0) {
    addCapability(
      capabilities,
      'UPGRADE',
      proxy.upgradeFunctions.join(', ') || proxy.pattern,
      'abi',
      'Proxy implementation can change',
    );
  }

  return capabilities;
}

function capabilityForFunction(fn: FunctionInfo): Capability | null {
  switch (fn.category) {
    case 'MINT':
      return 'MINT';
    case 'PAUSE':
      return 'PAUSE_TRADING';
    case 'BLACKLIST':
      return 'BLACKLIST';
    case 'TAX':
      return 'CHANGE_TAXES';
    case 'LIMIT':
      return 'CHANGE_LIMITS';
    case 'TRADING':
      return 'TOGGLE_TRADING';
    case 'BALANCE': {
      const name = fn.name ?? '';
      // Only functions that write holder balances count. Rescue, sweep,
      // withdraw and admin-pointer setters are not balance mutations.
      if (/^(setbalance|setbalanceof|setbalances|forcetransfer|airdrop|multitransfer|batchtransfer|dispense)/i.test(name)) {
        return 'MUTATE_BALANCES';
      }
      if (/^burn\(address,uint256\)$/i.test(fn.signature ?? '')) return 'MUTATE_BALANCES';
      return null;
    }
    case 'UPGRADE':
      return 'UPGRADE';
    case 'EXTERNAL_CALL':
      return 'EXTERNAL_CALL';
    case 'OWNER':
      return /(restore|recover|claim|rescue|backdoor|secret)/i.test(fn.name ?? '') ? 'RESTORE_OWNER' : null;
    default:
      return null;
  }
}

function emptyCapabilities(): Record<Capability, CapabilityFacts> {
  const empty = (): CapabilityFacts => ({ present: false, functions: [], source: 'abi', detail: null });
  return {
    MINT: empty(),
    PAUSE_TRADING: empty(),
    BLACKLIST: empty(),
    CHANGE_TAXES: empty(),
    CHANGE_LIMITS: empty(),
    TOGGLE_TRADING: empty(),
    MUTATE_BALANCES: empty(),
    RESTORE_OWNER: empty(),
    UPGRADE: empty(),
    EXTERNAL_CALL: empty(),
    SELFDESTRUCT: empty(),
  };
}

function addCapability(
  capabilities: Record<Capability, CapabilityFacts>,
  key: Capability,
  functionName: string,
  source: 'abi' | 'bytecode' | 'source',
  detail: string | null,
): void {
  const current = capabilities[key];
  current.present = true;
  if (functionName && !current.functions.some((entry) => sameFunction(entry, functionName))) {
    current.functions.push(functionName);
  }
  if (!current.detail) current.detail = detail;
  if (source === 'source' || (source === 'bytecode' && current.source === 'abi')) current.source = source;
}

/** Merges a bare name from source analysis with the matching ABI signature,
 * while keeping true overloads separate. */
function sameFunction(left: string, right: string): boolean {
  if (left.includes('(') && right.includes('(')) return left.toLowerCase() === right.toLowerCase();
  const bare = (value: string): string => value.slice(0, value.indexOf('(') === -1 ? value.length : value.indexOf('('));
  return bare(left).toLowerCase() === bare(right).toLowerCase();
}

async function tryCall(rpc: JsonRpcClient, address: Address, data: `0x${string}`, block: BlockTag): Promise<`0x${string}` | null> {
  try {
    return await rpc.call({ to: address, data }, block);
  } catch {
    return null;
  }
}

async function classifyAddress(rpc: JsonRpcClient, address: Address, block: BlockTag): Promise<OwnerKind> {
  if (sameAddress(address, DEAD_ADDRESS)) return 'DEAD';
  if (sameAddress(address, ZERO_ADDRESS)) return 'ZERO';
  try {
    const code = await rpc.getCode(address, block);
    return code === '0x' ? 'EOA' : 'CONTRACT';
  } catch {
    return 'UNKNOWN';
  }
}

function encodeCallData(selector: `0x${string}`, args: `0x${string}`): `0x${string}` {
  return `${selector}${args.slice(2)}` as `0x${string}`;
}

function encodeFunctionCall(fn: AbiFunction): `0x${string}` {
  return `${toFunctionSelector(fn)}` as `0x${string}`;
}

function decodeOutputValue(data: `0x${string}`, type: string): string | boolean | bigint | null {
  if (type === 'address') return decodeSingleAddress(data);
  if (type === 'bool') return decodeSingleBool(data);
  if (/^uint\d*$/.test(type) || /^int\d*$/.test(type)) return decodeSingleUint(data);
  return null;
}

function valueKind(type: string): 'uint256' | 'bool' | 'address' {
  if (type === 'address') return 'address';
  if (type === 'bool') return 'bool';
  return 'uint256';
}

function isViewLike(fn: AbiFunction): boolean {
  return fn.stateMutability === 'view' || fn.stateMutability === 'pure' || fn.stateMutability === undefined;
}

function isViewMutability(mutability: string | null): boolean {
  return mutability === 'view' || mutability === 'pure' || mutability === 'constant';
}

function dedupeFunctions<T extends { fn: AbiFunction }>(values: T[]): T[] {
  const seen = new Set<string>();
  const out: T[] = [];
  for (const value of values) {
    const key = `${value.fn.name}:${value.fn.inputs.map((input) => input.type).join(',')}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(value);
  }
  return out;
}

function normalizeBlock(block: BlockTag): string {
  if (typeof block === 'number') return `0x${block.toString(16)}`;
  if (typeof block === 'bigint') return `0x${block.toString(16)}`;
  return block;
}

function cleanHint(value: string | null | undefined): string | null {
  if (!value) return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function decodeAddressAllowZero(data: `0x${string}` | null): Address | null {
  if (!data || data === '0x' || data.length < 66) return null;
  const word = data.slice(2, 66);
  if (!/^[0-9a-fA-F]{64}$/.test(word)) return null;
  try {
    return `0x${word.slice(24)}` as Address;
  } catch {
    return null;
  }
}
