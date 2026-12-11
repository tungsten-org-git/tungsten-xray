import { encodeAbiParameters } from 'viem';
import type { Address, Hex } from 'viem';
import { BURN_ADDRESS_SET, BURN_ADDRESSES, CEX_TAG_PATTERN, LOCKER_TAG_PATTERN, TREASURY_TAG_PATTERN, TRANSFER_TOPIC } from '../config.js';
import type { BlockscoutClient, BlockscoutHolderItem, BlockscoutTag } from '../indexers/blockscout.js';
import type { JsonRpcClient, RpcLog } from '../rpc.js';
import type { CreationFacts, HolderConcentration, HolderEntry, HolderFacts, HolderKind, TokenMetadata } from '../types.js';
import { errorMessage } from '../errors.js';
import { decodeSingleAddress, decodeSingleUint, envValue, percent, sameAddress } from '../utils/index.js';
import { findDeploymentBlock } from './creation.js';

export interface KnownPoolLabel {
  address: Address;
  label: string;
}

export interface HolderAnalysisInputs {
  rpc: JsonRpcClient;
  address: Address;
  blockNumber: number;
  totalSupply: bigint | null;
  metadata: TokenMetadata;
  creation: CreationFacts;
  blockscout: BlockscoutClient | null;
  /** Holder addresses already fetched by a fast indexer such as Routescan. */
  prefetchedHolders?: BlockscoutHolderItem[];
  holderSource?: 'blockscout' | 'routescan' | 'geckoterminal';
  /** Browser scans only need the indexed page count, not a second token call. */
  skipTokenSummary?: boolean;
  knownPools: KnownPoolLabel[];
  owner: Address | null;
  ownerBalance: bigint | null;
  includeHolders: boolean;
  /** Browser scans skip the multi-million-block log scan when Blockscout fails. */
  useLogFallback?: boolean;
  /** Browser scans trust Blockscout's is_contract flag instead of extra getCode calls. */
  verifyHolderCode?: boolean;
  /** Keyless aggregate distribution used when no holder page is available. */
  aggregateHolders?: HolderFacts['aggregate'];
}

interface Candidate {
  address: Address;
  blockscout?: BlockscoutHolderItem['address'];
  value?: bigint;
  isContract?: boolean;
  tags: string[];
}

const BALANCE_OF_SELECTOR = '0x70a08231';
const TOKEN0_SELECTOR = '0x0dfe1681';
const TOKEN1_SELECTOR = '0xd21220a7';

export async function analyzeHolders(inputs: HolderAnalysisInputs): Promise<HolderFacts> {
  const limitations: string[] = [];
  const totalSupply = inputs.totalSupply ?? 0n;

  if (!inputs.includeHolders) {
    return emptyHolders(totalSupply, ['Holder analysis was disabled by the caller.']);
  }

  const [blockscoutToken, initialHolders] = await Promise.all([
    inputs.blockscout && inputs.skipTokenSummary !== true
      ? inputs.blockscout.getToken(inputs.address)
      : Promise.resolve(null),
    inputs.prefetchedHolders !== undefined
      ? Promise.resolve(inputs.prefetchedHolders)
      : inputs.blockscout
        ? inputs.blockscout.getTokenHolders(inputs.address, 1)
        : Promise.resolve([]),
  ]);
  let indexedHolders = initialHolders;
  let holderSource = inputs.holderSource;
  // A fast index can have no row for a chain or token. Fall back to the
  // explorer holder page instead of dropping holder evidence entirely.
  if (indexedHolders.length === 0 && inputs.blockscout && inputs.prefetchedHolders !== undefined) {
    indexedHolders = await inputs.blockscout.getTokenHolders(inputs.address, 1);
    if (indexedHolders.length > 0) holderSource = 'blockscout';
  }
  if (inputs.blockscout && indexedHolders.length === 0) {
    limitations.push('Blockscout returned no holder page for this token.');
  }
  const totalHolders = blockscoutToken?.holders
    ? Number(blockscoutToken.holders)
    : inputs.aggregateHolders?.totalHolders ?? (indexedHolders.length > 0 ? indexedHolders.length : null);

  let candidates: Candidate[] = indexedHolders.map((item) => ({
    address: item.address.hash,
    blockscout: item.address,
    tags: tagNames(item.address.metadata?.tags),
  }));
  let source: HolderFacts['source'] = candidates.length > 0 ? (holderSource ?? 'blockscout') : 'none';
  let coverage: HolderFacts['coverage'] = candidates.length > 0 ? 'full' : 'unavailable';

  if (candidates.length === 0) {
    if (inputs.useLogFallback === false) {
      if (inputs.holderSource === 'geckoterminal') {
        limitations.push(
          'No holder-address index is available for this chain; only the indexed aggregate distribution and on-chain pool, burn and owner balances are shown.',
        );
      } else {
        const sourceName = inputs.holderSource === 'routescan' ? 'Routescan' : 'Blockscout';
        limitations.push(`The ${sourceName} holder lookup returned no rows; the on-chain transfer-log fallback was skipped in browser mode.`);
      }
      source = inputs.aggregateHolders ? 'geckoterminal' : 'none';
      coverage = inputs.aggregateHolders ? 'partial' : 'unavailable';
      if (!inputs.aggregateHolders) return emptyHolders(totalSupply, limitations);
    } else {
      const logResult = await scanTransferLogs(inputs);
      candidates = [...logResult.balances.entries()].map(([address, value]) => ({
        address: address as Address,
        value,
        tags: [],
      }));
      source = candidates.length > 0 ? 'onchain_logs' : 'none';
      coverage = logResult.complete ? 'full' : logResult.scanned ? 'partial' : 'unavailable';
      limitations.push(...logResult.limitations);
      if (logResult.totalHolders > 0) {
        limitations.push(`Log scan observed ${logResult.totalHolders} distinct holders; this is not a full holder registry.`);
      }
    }
  } else if (holderSource === 'routescan') {
    limitations.push('Top holder addresses come from Routescan; every listed balance is re-read from the contract at the pinned block.');
  } else {
    limitations.push('Top holders are indexed by Blockscout, then every listed balance is re-read from the contract at the pinned block.');
  }

  const knownPoolMap = new Map(inputs.knownPools.map((pool) => [pool.address.toLowerCase(), pool.label]));
  const poolAddressSet = new Set(knownPoolMap.keys());
  const candidateMap = new Map<string, Candidate>();
  for (const candidate of candidates) {
    candidateMap.set(candidate.address.toLowerCase(), candidate);
  }

  // Always account for burn addresses, the token contract itself and every discovered pool.
  const extras = [
    ...BURN_ADDRESSES.map((address) => ({ address, label: 'Burn address' })),
    { address: inputs.address, label: 'Token contract' },
    ...inputs.knownPools.map((pool) => ({ address: pool.address, label: pool.label })),
  ];
  for (const extra of extras) {
    if (!candidateMap.has(extra.address.toLowerCase())) {
      candidateMap.set(extra.address.toLowerCase(), { address: extra.address, tags: [] });
    }
  }

  const allCandidates = [...candidateMap.values()];
  const verifyCode = inputs.verifyHolderCode !== false;
  const flagAddresses = allCandidates
    .filter((candidate) => !knownPoolMap.has(candidate.address.toLowerCase()))
    .slice(0, 40)
    .map((item) => item.address);

  const [balanceMap, contractFlags] = await Promise.all([
    readBalances(inputs.rpc, inputs.address, allCandidates.map((item) => item.address), inputs.blockNumber),
    verifyCode
      ? readContractFlags(inputs.rpc, flagAddresses, inputs.blockNumber)
      : Promise.resolve(new Map<string, boolean>()),
  ]);
  for (const candidate of allCandidates) {
    const result = balanceMap.get(candidate.address.toLowerCase());
    if (result && result.ok) {
      candidate.value = result.value ?? 0n;
    }
    const known = contractFlags.get(candidate.address.toLowerCase());
    if (known !== undefined) candidate.isContract = known;
    else candidate.isContract = candidate.blockscout?.is_contract;
  }

  const verifiedResults = [...balanceMap.values()].filter((value) => value.ok).length;
  if (verifiedResults === 0) {
    limitations.push('On-chain balanceOf calls failed; holder percentages are unavailable.');
    return emptyHolders(totalSupply, limitations);
  }

  if (!verifyCode) {
    limitations.push('Fast browser mode uses Blockscout contract labels instead of extra eth_getCode checks.');
  }

  // Detect unlabelled AMM pools among contract holders by their token0()/token1() surface.
  const possiblePools = allCandidates
    .filter((candidate) => candidate.isContract && !poolAddressSet.has(candidate.address.toLowerCase()))
    .slice(0, 12);
  const poolDetections = await detectPools(inputs.rpc, inputs.address, possiblePools.map((item) => item.address), inputs.blockNumber);
  for (const detection of poolDetections) {
    if (detection.isPool) poolAddressSet.add(detection.address.toLowerCase());
  }

  const holders: HolderEntry[] = [];
  const circulatingSupply = computeCirculating(totalSupply, allCandidates, balanceMap);
  const holderRows = allCandidates
    .map((candidate) => {
      const balanceResult = balanceMap.get(candidate.address.toLowerCase());
      const balance = balanceResult?.ok ? balanceResult.value ?? 0n : null;
      return { candidate, balance };
    })
    .filter((row): row is { candidate: Candidate; balance: bigint } => row.balance !== null && row.balance > 0n)
    .sort((a, b) => (a.balance === b.balance ? a.candidate.address.localeCompare(b.candidate.address) : a.balance < b.balance ? 1 : -1));

  const topRows = holderRows.slice(0, 10);
  for (let index = 0; index < topRows.length; index += 1) {
    const row = topRows[index];
    if (!row) continue;
    const classification = classifyHolder(row.candidate, inputs.address, knownPoolMap, poolAddressSet);
    holders.push({
      rank: index + 1,
      address: row.candidate.address,
      balance: row.balance.toString(),
      percentOfTotal: percent(row.balance, totalSupply),
      percentOfCirculating: percent(row.balance, circulatingSupply),
      kind: classification.kind,
      label: classification.label,
      tags: row.candidate.tags,
      isContract: Boolean(row.candidate.isContract),
      isPool: classification.kind === 'AMM_POOL',
      balanceVerifiedOnChain: balanceMap.get(row.candidate.address.toLowerCase())?.ok ?? false,
    });
  }

  const burnedBalances = BURN_ADDRESSES.map((address) => balanceMap.get(address.toLowerCase())?.value ?? 0n);
  const burnedSupply = burnedBalances.reduce((sum, value) => sum + value, 0n);
  const poolSupply = [...poolAddressSet].reduce((sum, address) => {
    const result = balanceMap.get(address);
    return sum + (result?.ok ? result.value ?? 0n : 0n);
  }, 0n);

  if (inputs.aggregateHolders?.top10Percent !== null && inputs.aggregateHolders?.top10Percent !== undefined && source === 'geckoterminal') {
    limitations.push(
      `GeckoTerminal reports the top 10 addresses hold ${inputs.aggregateHolders.top10Percent.toFixed(2)}% of supply; that index includes pools, lockers and burn addresses.`,
    );
    limitations.push('The contract still reads the known pool, burn and owner balances on-chain; smaller holders are not enumerated.');
  }

  const topTenSum = holders.reduce((sum, holder) => sum + BigInt(holder.balance), 0n);
  // Locked supply (veTokens, treasury escrows) is not part of the freely
  // circulating float. Counting it as a whale wallet made AERO look risky even
  // though 90% of its supply sits in the protocol's voting escrow.
  const excludingPoolsBurns = holders
    .filter((holder) => holder.kind !== 'AMM_POOL' && holder.kind !== 'BURN' && holder.kind !== 'LOCKER')
    .reduce((sum, holder) => sum + BigInt(holder.balance), 0n);
  const unlabeled = holders
    .filter((holder) => holder.kind === 'EOA' || holder.kind === 'CONTRACT' || holder.kind === 'UNKNOWN')
    .reduce((sum, holder) => sum + BigInt(holder.balance), 0n);

  const ownerBalance = inputs.owner
    ? balanceMap.get(inputs.owner.toLowerCase())?.value ?? inputs.ownerBalance ?? 0n
    : inputs.ownerBalance ?? 0n;

  const concentration: HolderConcentration = {
    top10PercentOfTotal: percent(topTenSum, totalSupply),
    top10PercentOfCirculating: percent(topTenSum, circulatingSupply),
    top10ExcludingPoolsAndBurnsPercent: percent(excludingPoolsBurns, circulatingSupply),
    unlabeledTop10Percent: percent(unlabeled, circulatingSupply),
    ownerPercentOfCirculating: percent(ownerBalance, circulatingSupply),
    pooledPercentOfCirculating: percent(poolSupply, circulatingSupply),
    burnedPercentOfTotal: percent(burnedSupply, totalSupply),
  };

  if (topRows.length > 0 && source === 'routescan') {
    limitations.push('Only the Routescan holder page (up to 50 addresses) is inspected; smaller holders are not enumerated.');
  } else if (topRows.length > 0 && source === 'blockscout') {
    limitations.push('Only the Blockscout holder page (up to 50 addresses) is inspected; smaller holders are not enumerated.');
  }
  if (burnedSupply === 0n) limitations.push('No tokens are held at known burn addresses.');
  if (poolSupply === 0n) limitations.push('No discovered AMM pool holds tokens at the pinned block.');
  if (holders.some((holder) => holder.kind === 'UNKNOWN')) {
    limitations.push('Some top holders could not be classified. Contract vs EOA was checked on-chain where possible.');
  }

  return {
    source,
    coverage,
    blockNumber: inputs.blockNumber,
    totalHolders,
    holders,
    concentration,
    burnedSupply: burnedSupply.toString(),
    circulatingSupply: circulatingSupply.toString(),
    poolSupply: poolSupply.toString(),
    aggregate: inputs.aggregateHolders ?? null,
    limitations,
  };
}

async function scanTransferLogs(inputs: HolderAnalysisInputs): Promise<{
  balances: Map<string, bigint>;
  complete: boolean;
  scanned: boolean;
  totalHolders: number;
  limitations: string[];
}> {
  const limitations: string[] = [];
  const balances = new Map<string, bigint>();
  const deployment = inputs.creation.blockNumber ?? (await findDeploymentBlock(inputs.rpc, inputs.address, inputs.blockNumber));
  if (deployment === null) {
    return {
      balances,
      complete: false,
      scanned: false,
      totalHolders: 0,
      limitations: ['Deployment block could not be found; Transfer logs cannot be scanned.'],
    };
  }

  const maxSpan = Number(envValue('HOLDER_MAX_BLOCK_SPAN') ?? 2_000_000);
  const start = Math.max(deployment, inputs.blockNumber - maxSpan);
  if (start > deployment) {
    limitations.push(`Log scan starts at block ${start}; ${start - deployment} earlier blocks are skipped.`);
  }

  let from = start;
  let chunk = 100_000;
  let logsSeen = 0;
  let complete = start === deployment;
  const maxLogs = Number(envValue('HOLDER_MAX_LOGS') ?? 250_000);

  while (from <= inputs.blockNumber) {
    const to = Math.min(inputs.blockNumber, from + chunk - 1);
    try {
      const logs = await inputs.rpc.getLogs({
        address: inputs.address,
        fromBlock: from,
        toBlock: to,
        topics: [TRANSFER_TOPIC],
      });
      logsSeen += logs.length;
      for (const log of logs) applyTransferLog(log, balances);
      if (logsSeen > maxLogs) {
        limitations.push(`Transfer log scan stopped after ${logsSeen} events; holder data is partial.`);
        complete = false;
        break;
      }
      from = to + 1;
      chunk = Math.min(200_000, chunk * 2);
    } catch (error) {
      const message = errorMessage(error);
      const tooLarge = /(too many|more than|exceed|limit|response size|query timeout|timeout)/i.test(message);
      if (tooLarge && chunk > 1_000) {
        chunk = Math.floor(chunk / 2);
        limitations.push(`Log query reduced to ${chunk} blocks after provider limit: ${message.slice(0, 120)}`);
        continue;
      }
      limitations.push(`Transfer log scan stopped at block ${from}: ${message.slice(0, 160)}`);
      complete = false;
      break;
    }
  }

  const derivedTotal = [...balances.values()].reduce((sum, value) => sum + value, 0n);
  if (inputs.totalSupply && derivedTotal === inputs.totalSupply) {
    complete = complete && start === deployment;
  } else if (inputs.totalSupply && derivedTotal !== inputs.totalSupply) {
    complete = false;
    limitations.push(
      `Log-derived balances sum to ${derivedTotal.toString()} but totalSupply is ${inputs.totalSupply.toString()}; logs may be incomplete.`,
    );
  }

  return {
    balances,
    complete,
    scanned: logsSeen > 0,
    totalHolders: balances.size,
    limitations,
  };
}

function applyTransferLog(log: RpcLog, balances: Map<string, bigint>): void {
  if (log.topics.length < 3) return;
  const from = topicToAddress(log.topics[1]);
  const to = topicToAddress(log.topics[2]);
  const amount = decodeSingleUint(log.data);
  if (amount === null) return;
  if (from && from !== '0x0000000000000000000000000000000000000000') {
    balances.set(from, (balances.get(from) ?? 0n) - amount);
  }
  if (to && to !== '0x0000000000000000000000000000000000000000') {
    balances.set(to, (balances.get(to) ?? 0n) + amount);
  }
}

function topicToAddress(topic: string | undefined): Address | null {
  if (!topic || topic.length < 42) return null;
  return `0x${topic.slice(26)}` as Address;
}

async function readBalances(
  rpc: JsonRpcClient,
  token: Address,
  addresses: Address[],
  blockNumber: number,
): Promise<Map<string, { ok: boolean; value: bigint | null }>> {
  const unique = [...new Set(addresses.map((address) => address.toLowerCase()))];
  const calls = unique.map((address) => ({
    method: 'eth_call',
    params: [
      {
        to: token,
        data: `${BALANCE_OF_SELECTOR}${encodeAbiParameters([{ type: 'address' }], [address as Address]).slice(2)}`,
      },
      `0x${blockNumber.toString(16)}`,
    ],
  }));
  const results = await rpc.batch<Hex>(calls);
  const map = new Map<string, { ok: boolean; value: bigint | null }>();
  for (let index = 0; index < unique.length; index += 1) {
    const address = unique[index];
    const result = results[index];
    if (!address || !result) {
      if (address) map.set(address, { ok: false, value: null });
      continue;
    }
    if (result.error || typeof result.result !== 'string') {
      map.set(address, { ok: false, value: null });
      continue;
    }
    map.set(address, { ok: true, value: decodeSingleUint(result.result) });
  }
  return map;
}

async function readContractFlags(
  rpc: JsonRpcClient,
  addresses: Address[],
  blockNumber: number,
): Promise<Map<string, boolean>> {
  const unique = [...new Set(addresses.map((address) => address.toLowerCase()))];
  if (unique.length === 0) return new Map();
  const results = await rpc.batch<Hex>(
    unique.map((address) => ({ method: 'eth_getCode', params: [address, `0x${blockNumber.toString(16)}`] })),
  );
  const map = new Map<string, boolean>();
  for (let index = 0; index < unique.length; index += 1) {
    const address = unique[index];
    const result = results[index];
    if (!address) continue;
    map.set(address, Boolean(result?.result && result.result !== '0x'));
  }
  return map;
}

async function detectPools(
  rpc: JsonRpcClient,
  token: Address,
  addresses: Address[],
  blockNumber: number,
): Promise<Array<{ address: Address; isPool: boolean }>> {
  if (addresses.length === 0) return [];
  const calls = addresses.flatMap((address) => [
    { method: 'eth_call', params: [{ to: address, data: TOKEN0_SELECTOR }, `0x${blockNumber.toString(16)}`] },
    { method: 'eth_call', params: [{ to: address, data: TOKEN1_SELECTOR }, `0x${blockNumber.toString(16)}`] },
  ]);
  const results = await rpc.batch<Hex>(calls);
  const out: Array<{ address: Address; isPool: boolean }> = [];
  for (let index = 0; index < addresses.length; index += 1) {
    const address = addresses[index];
    if (!address) continue;
    const token0 = results[index * 2]?.result;
    const token1 = results[index * 2 + 1]?.result;
    const isPool =
      Boolean(token0 && token1) &&
      (sameAddress(decodeSingleAddress(token0 ?? '0x') ?? '', token) ||
        sameAddress(decodeSingleAddress(token1 ?? '0x') ?? '', token));
    out.push({ address, isPool });
  }
  return out;
}

function classifyHolder(
  candidate: Candidate,
  tokenAddress: Address,
  knownPools: Map<string, string>,
  poolSet: Set<string>,
): { kind: HolderKind; label: string | null } {
  const lower = candidate.address.toLowerCase();
  if (BURN_ADDRESS_SET.has(lower)) {
    return { kind: 'BURN', label: 'Burn address' };
  }
  if (sameAddress(candidate.address, tokenAddress)) {
    return { kind: 'CONTRACT', label: 'Token contract' };
  }
  if (poolSet.has(lower)) {
    return { kind: 'AMM_POOL', label: knownPools.get(lower) ?? 'AMM liquidity pool' };
  }

  const tags = candidate.tags;
  const label = tags[0] ?? candidate.blockscout?.name ?? candidate.blockscout?.ens_domain_name ?? null;
  if (tags.some((tag) => LOCKER_TAG_PATTERN.test(tag))) return { kind: 'LOCKER', label };
  if (tags.some((tag) => CEX_TAG_PATTERN.test(tag))) return { kind: 'CEX', label };
  if (tags.some((tag) => TREASURY_TAG_PATTERN.test(tag))) return { kind: 'TREASURY', label };
  if (candidate.isContract) return { kind: 'CONTRACT', label };
  return { kind: 'EOA', label };
}

function computeCirculating(
  totalSupply: bigint,
  candidates: Candidate[],
  balances: Map<string, { ok: boolean; value: bigint | null }>,
): bigint {
  let burned = 0n;
  for (const candidate of candidates) {
    if (!BURN_ADDRESS_SET.has(candidate.address.toLowerCase())) continue;
    const result = balances.get(candidate.address.toLowerCase());
    if (result?.ok && result.value) burned += result.value;
  }
  return totalSupply > burned ? totalSupply - burned : totalSupply;
}

function tagNames(tags: BlockscoutTag[] | null | undefined): string[] {
  if (!tags) return [];
  return tags
    .map((tag) => tag.name)
    .filter((name): name is string => typeof name === 'string' && name.length > 0);
}

export function emptyHolders(totalSupply: bigint, limitations: string[]): HolderFacts {
  return {
    source: 'none',
    coverage: 'unavailable',
    blockNumber: 0,
    totalHolders: null,
    holders: [],
    concentration: {
      top10PercentOfTotal: 0,
      top10PercentOfCirculating: 0,
      top10ExcludingPoolsAndBurnsPercent: 0,
      unlabeledTop10Percent: 0,
      ownerPercentOfCirculating: 0,
      pooledPercentOfCirculating: 0,
      burnedPercentOfTotal: 0,
    },
    burnedSupply: '0',
    circulatingSupply: totalSupply.toString(),
    poolSupply: '0',
    aggregate: null,
    limitations,
  };
}
