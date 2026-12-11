import { encodeAbiParameters, formatUnits } from 'viem';
import type { Address, Hex } from 'viem';
import type { ChainConfig, DexKind, StablecoinConfig, V2Deployment, V3Deployment } from '../config.js';
import { BURN_ADDRESSES, BURN_ADDRESS_SET, LOCKER_TAG_PATTERN } from '../config.js';
import { decodeSingleAddress, decodeSingleUint, percent, round, sameAddress } from '../utils/index.js';
import type { BlockscoutClient } from '../indexers/blockscout.js';
import type { JsonRpcClient } from '../rpc.js';
import type { LpHolder, LiquidityFacts, LiquidityPool, TokenMetadata } from '../types.js';

const GET_PAIR_SELECTOR = '0xe6a43905';
const AERODROME_GET_POOL_SELECTOR = '0x79bc57d5';
const GET_POOL_SELECTOR = '0x1698ee82';
const SLIPSTREAM_GET_POOL_SELECTOR = '0x28af8d0b';
const TOKEN0_SELECTOR = '0x0dfe1681';
const TOKEN1_SELECTOR = '0xd21220a7';
const GET_RESERVES_SELECTOR = '0x0902f1ac';
const TOTAL_SUPPLY_SELECTOR = '0x18160ddd';
const BALANCE_OF_SELECTOR = '0x70a08231';
const LIQUIDITY_SELECTOR = '0x1a686502';
const SLOT0_SELECTOR = '0x3850c7bd';
const LATEST_ROUND_DATA_SELECTOR = '0xfeaf968c';

export interface LiquidityInputs {
  rpc: JsonRpcClient;
  chain: ChainConfig;
  address: Address;
  blockNumber: number;
  totalSupply: bigint | null;
  metadata: TokenMetadata;
  blockscout: BlockscoutClient | null;
  /** Browser scans skip LP holder tags to avoid rate-limiting Blockscout. */
  includeLpHolders?: boolean;
}

interface CandidatePool {
  dex: V2Deployment | V3Deployment;
  version: 'v2' | 'v3';
  kind: DexKind;
  address: Address;
  quote: StablecoinConfig | { symbol: 'WETH'; address: Address; decimals: 18 };
  feeTier: number | null;
  tickSpacing: number | null;
  stable: boolean | null;
}

export async function analyzeLiquidity(inputs: LiquidityInputs): Promise<LiquidityFacts> {
  const limitations: string[] = [];
  const { chain, address, blockNumber, rpc } = inputs;
  const quotes = buildQuoteTokens(chain);
  const [candidates, quoteUsd] = await Promise.all([
    discoverPools(rpc, chain, address, quotes, blockNumber),
    readQuotePrices(rpc, chain, blockNumber),
  ]);

  const pools: LiquidityPool[] = [];
  // Every discovered pool is independent. Read them concurrently instead of
  // walking the list one RPC round trip at a time.
  const settledPools = await Promise.allSettled(
    candidates.map((candidate) =>
      candidate.version === 'v2'
        ? readV2Pool(inputs, candidate, quoteUsd)
        : readV3Pool(inputs, candidate, quoteUsd),
    ),
  );
  for (let index = 0; index < settledPools.length; index += 1) {
    const result = settledPools[index];
    const candidate = candidates[index];
    if (!result || !candidate) continue;
    if (result.status === 'fulfilled') {
      if (result.value) pools.push(result.value);
    } else {
      limitations.push(`Failed to read ${candidate.dex.name} pool ${candidate.address}.`);
    }
  }

  pools.sort((a, b) => (b.liquidityUsd ?? -1) - (a.liquidityUsd ?? -1));
  const primary = pools[0] ?? null;
  const totalLiquidityUsd = pools.reduce((sum, pool) => sum + (pool.liquidityUsd ?? 0), 0) || null;

  if (pools.length === 0) {
    const discovered = [...chain.v2, ...chain.v3].map((dex) => dex.name).join(', ');
    limitations.push(`No configured pool was found for WETH or a configured stablecoin on ${discovered}.`);
  } else {
    limitations.push('Pool discovery covers only the configured factories and quote tokens; long-tail DEXes are not enumerated.');
  }
  if (pools.some((pool) => pool.version === 'v3')) {
    limitations.push('V3 and Slipstream liquidity is estimated from the pool quote balance; it is not a locked-liquidity measurement.');
  }
  if (quoteUsd.ETH === undefined) {
    limitations.push('Chainlink ETH/USD was unavailable; USD liquidity for WETH pairs is unknown.');
  }
  limitations.push('Stablecoin quotes are valued at $1.00 unless a Chainlink DAI/USD feed is available.');

  return {
    pools,
    primary,
    totalLiquidityUsd,
    quoteUsd,
    limitations,
  };
}

function buildQuoteTokens(chain: ChainConfig): Array<StablecoinConfig | { symbol: 'WETH'; address: Address; decimals: 18 }> {
  return [
    { symbol: 'WETH', address: chain.wrappedNative, decimals: 18 },
    ...chain.stablecoins,
  ];
}

async function discoverPools(
  rpc: JsonRpcClient,
  chain: ChainConfig,
  token: Address,
  quotes: Array<{ address: Address; symbol: string; decimals: number }>,
  blockNumber: number,
): Promise<CandidatePool[]> {
  const v2Requests: Array<{
    dex: V2Deployment;
    quote: (typeof quotes)[number];
    stable: boolean | null;
    callIndex: number;
  }> = [];
  const v3Requests: Array<{
    dex: V3Deployment;
    quote: (typeof quotes)[number];
    feeTier: number | null;
    tickSpacing: number | null;
    callIndex: number;
  }> = [];
  const calls: Array<{ method: string; params: unknown[] }> = [];

  for (const dex of chain.v2) {
    const kind = dex.kind ?? 'uniswap-v2';
    for (const quote of quotes) {
      if (sameAddress(token, quote.address)) continue;
      if (kind === 'aerodrome-v2') {
        for (const stable of dex.stableVariants ?? [false, true]) {
          const callIndex = calls.length;
          calls.push({
            method: 'eth_call',
            params: [
              {
                to: dex.factory,
                data: `${AERODROME_GET_POOL_SELECTOR}${encodeAbiParameters(
                  [{ type: 'address' }, { type: 'address' }, { type: 'bool' }],
                  [token, quote.address, stable],
                ).slice(2)}`,
              },
              blockTag(blockNumber),
            ],
          });
          v2Requests.push({ dex, quote, stable, callIndex });
        }
        continue;
      }
      const callIndex = calls.length;
      calls.push({
        method: 'eth_call',
        params: [
          {
            to: dex.factory,
            data: `${GET_PAIR_SELECTOR}${encodeAbiParameters(
              [{ type: 'address' }, { type: 'address' }],
              [token, quote.address],
            ).slice(2)}`,
          },
          blockTag(blockNumber),
        ],
      });
      v2Requests.push({ dex, quote, stable: null, callIndex });
    }
  }

  for (const dex of chain.v3) {
    const kind = dex.kind ?? 'uniswap-v3';
    for (const quote of quotes) {
      if (sameAddress(token, quote.address)) continue;
      if (kind === 'slipstream-v3') {
        for (const tickSpacing of dex.tickSpacings ?? []) {
          const callIndex = calls.length;
          calls.push({
            method: 'eth_call',
            params: [
              {
                to: dex.factory,
                data: `${SLIPSTREAM_GET_POOL_SELECTOR}${encodeAbiParameters(
                  [{ type: 'address' }, { type: 'address' }, { type: 'int24' }],
                  [token, quote.address, tickSpacing],
                ).slice(2)}`,
              },
              blockTag(blockNumber),
            ],
          });
          v3Requests.push({ dex, quote, feeTier: null, tickSpacing, callIndex });
        }
        continue;
      }
      for (const feeTier of dex.feeTiers ?? []) {
        const callIndex = calls.length;
        calls.push({
          method: 'eth_call',
          params: [
            {
              to: dex.factory,
              data: `${GET_POOL_SELECTOR}${encodeAbiParameters(
                [{ type: 'address' }, { type: 'address' }, { type: 'uint24' }],
                [token, quote.address, feeTier],
              ).slice(2)}`,
            },
            blockTag(blockNumber),
          ],
        });
        v3Requests.push({ dex, quote, feeTier, tickSpacing: null, callIndex });
      }
    }
  }

  if (calls.length === 0) return [];
  const results = await rpc.batch<Hex>(calls);
  const candidates: CandidatePool[] = [];

  for (const request of v2Requests) {
    const result = results[request.callIndex]?.result;
    const pair = result ? decodeSingleAddress(result) : null;
    if (pair && !isZero(pair)) {
      candidates.push({
        dex: request.dex,
        version: 'v2',
        kind: request.dex.kind ?? 'uniswap-v2',
        address: pair,
        quote: request.quote as CandidatePool['quote'],
        feeTier: null,
        tickSpacing: null,
        stable: request.stable,
      });
    }
  }
  for (const request of v3Requests) {
    const result = results[request.callIndex]?.result;
    const pool = result ? decodeSingleAddress(result) : null;
    if (pool && !isZero(pool)) {
      candidates.push({
        dex: request.dex,
        version: 'v3',
        kind: request.dex.kind ?? 'uniswap-v3',
        address: pool,
        quote: request.quote as CandidatePool['quote'],
        feeTier: request.feeTier,
        tickSpacing: request.tickSpacing,
        stable: null,
      });
    }
  }

  const codeResults = await rpc.batch<Hex>(
    candidates.map((candidate) => ({
      method: 'eth_getCode',
      params: [candidate.address, blockTag(blockNumber)],
    })),
  );
  return candidates.filter((_candidate, index) => {
    const code = codeResults[index]?.result;
    return Boolean(code && code !== '0x');
  });
}

async function readV2Pool(
  inputs: LiquidityInputs,
  candidate: CandidatePool,
  quoteUsd: Record<string, number>,
): Promise<LiquidityPool | null> {
  const calls = [
    { method: 'eth_call', params: [poolCall(candidate.address, TOKEN0_SELECTOR), blockTag(inputs.blockNumber)] },
    { method: 'eth_call', params: [poolCall(candidate.address, TOKEN1_SELECTOR), blockTag(inputs.blockNumber)] },
    { method: 'eth_call', params: [poolCall(candidate.address, GET_RESERVES_SELECTOR), blockTag(inputs.blockNumber)] },
    { method: 'eth_call', params: [poolCall(candidate.address, TOTAL_SUPPLY_SELECTOR), blockTag(inputs.blockNumber)] },
  ];
  const results = await inputs.rpc.batch<Hex>(calls);
  const token0 = results[0]?.result ? decodeSingleAddress(results[0].result) : null;
  const token1 = results[1]?.result ? decodeSingleAddress(results[1].result) : null;
  if (!token0 || !token1) return null;
  if (!sameAddress(token0, inputs.address) && !sameAddress(token1, inputs.address)) return null;
  if (!sameAddress(token0, candidate.quote.address) && !sameAddress(token1, candidate.quote.address)) return null;

  const reserves = results[2]?.result ?? '0x';
  const reserve0 = decodeWord(reserves, 0);
  const reserve1 = decodeWord(reserves, 1);
  const tokenIs0 = sameAddress(token0, inputs.address);
  const reserveToken = tokenIs0 ? reserve0 : reserve1;
  const reserveQuote = tokenIs0 ? reserve1 : reserve0;
  const lpTotalSupply = results[3]?.result ? decodeSingleUint(results[3].result) : null;

  const quotePrice = quotePriceFor(candidate.quote.symbol, quoteUsd);
  const liquidityUsd =
    reserveQuote !== null && quotePrice !== undefined
      ? round((Number(formatUnits(reserveQuote, candidate.quote.decimals)) * quotePrice * 2), 2)
      : null;
  const tokenPrice =
    reserveToken && reserveQuote && reserveToken > 0n
      ? Number(formatUnits(reserveQuote, candidate.quote.decimals)) /
        Number(formatUnits(reserveToken, inputs.metadata.decimals ?? 18))
      : null;

  const lp = lpTotalSupply
    ? await analyzeLpToken(inputs, candidate.address, lpTotalSupply, inputs.includeLpHolders !== false)
    : { burnedPercent: null, lockedPercent: null, holders: [], notes: ['LP total supply is unavailable.'] };

  const stableLabel = candidate.stable === true ? ' (stable)' : candidate.stable === false ? ' (volatile)' : '';
  const notes = [...lp.notes, 'V2 reserves are read from getReserves() at the pinned block.'];
  if (candidate.stable !== null) {
    notes.push(`Aerodrome pool type: ${candidate.stable ? 'stable' : 'volatile'}.`);
  }

  return {
    dex: `${candidate.dex.name}${stableLabel}`,
    version: 'v2',
    address: candidate.address,
    quoteToken: candidate.quote.address,
    quoteSymbol: candidate.quote.symbol,
    feeTier: null,
    reserveToken: (reserveToken ?? 0n).toString(),
    reserveQuote: (reserveQuote ?? 0n).toString(),
    priceQuotePerToken: tokenPrice,
    liquidityUsd,
    lpTotalSupply: lpTotalSupply ? lpTotalSupply.toString() : null,
    lpBurnedPercent: lp.burnedPercent,
    lpLockedPercent: lp.lockedPercent,
    lpHolders: lp.holders,
    tokenPercentOfSupply:
      reserveToken !== null && inputs.totalSupply && inputs.totalSupply > 0n
        ? percent(reserveToken, inputs.totalSupply)
        : null,
    notes,
    poolKind: candidate.kind,
    stable: candidate.stable,
    tickSpacing: null,
  };
}

async function readV3Pool(
  inputs: LiquidityInputs,
  candidate: CandidatePool,
  quoteUsd: Record<string, number>,
): Promise<LiquidityPool | null> {
  const calls = [
    { method: 'eth_call', params: [poolCall(candidate.address, TOKEN0_SELECTOR), blockTag(inputs.blockNumber)] },
    { method: 'eth_call', params: [poolCall(candidate.address, TOKEN1_SELECTOR), blockTag(inputs.blockNumber)] },
    { method: 'eth_call', params: [poolCall(candidate.address, LIQUIDITY_SELECTOR), blockTag(inputs.blockNumber)] },
    { method: 'eth_call', params: [poolCall(candidate.address, SLOT0_SELECTOR), blockTag(inputs.blockNumber)] },
    {
      method: 'eth_call',
      params: [
        {
          to: candidate.quote.address,
          data: `${BALANCE_OF_SELECTOR}${encodeAbiParameters([{ type: 'address' }], [candidate.address]).slice(2)}`,
        },
        blockTag(inputs.blockNumber),
      ],
    },
    {
      method: 'eth_call',
      params: [
        {
          to: inputs.address,
          data: `${BALANCE_OF_SELECTOR}${encodeAbiParameters([{ type: 'address' }], [candidate.address]).slice(2)}`,
        },
        blockTag(inputs.blockNumber),
      ],
    },
  ];
  const results = await inputs.rpc.batch<Hex>(calls);
  const token0 = results[0]?.result ? decodeSingleAddress(results[0].result) : null;
  const token1 = results[1]?.result ? decodeSingleAddress(results[1].result) : null;
  if (!token0 || !token1) return null;
  if (!sameAddress(token0, inputs.address) && !sameAddress(token1, inputs.address)) return null;
  if (!sameAddress(token0, candidate.quote.address) && !sameAddress(token1, candidate.quote.address)) return null;

  const reserveQuote = results[4]?.result ? decodeSingleUint(results[4].result) : null;
  const reserveToken = results[5]?.result ? decodeSingleUint(results[5].result) : null;
  const liquidity = results[2]?.result ? decodeSingleUint(results[2].result) : null;
  const quotePrice = quotePriceFor(candidate.quote.symbol, quoteUsd);
  const liquidityUsd =
    reserveQuote !== null && quotePrice !== undefined
      ? round(Number(formatUnits(reserveQuote, candidate.quote.decimals)) * quotePrice * 2, 2)
      : null;
  const tokenPrice =
    reserveToken && reserveQuote && reserveToken > 0n
      ? Number(formatUnits(reserveQuote, candidate.quote.decimals)) /
        Number(formatUnits(reserveToken, inputs.metadata.decimals ?? 18))
      : null;

  if ((liquidity === 0n || liquidity === null) && (reserveQuote ?? 0n) === 0n) return null;

  const dexLabel =
    candidate.kind === 'slipstream-v3'
      ? `${candidate.dex.name} (tick spacing ${candidate.tickSpacing ?? '?'})`
      : `${candidate.dex.name} (${((candidate.feeTier ?? 0) / 10_000).toFixed(2)}% fee)`;

  return {
    dex: dexLabel,
    version: 'v3',
    address: candidate.address,
    quoteToken: candidate.quote.address,
    quoteSymbol: candidate.quote.symbol,
    feeTier: candidate.feeTier,
    reserveToken: (reserveToken ?? 0n).toString(),
    reserveQuote: (reserveQuote ?? 0n).toString(),
    priceQuotePerToken: tokenPrice,
    liquidityUsd,
    lpTotalSupply: null,
    lpBurnedPercent: null,
    lpLockedPercent: null,
    lpHolders: [],
    tokenPercentOfSupply:
      reserveToken !== null && inputs.totalSupply && inputs.totalSupply > 0n
        ? percent(reserveToken, inputs.totalSupply)
        : null,
    notes: [
      `Active liquidity: ${(liquidity ?? 0n).toString()} units.`,
      'Concentrated liquidity has no transferable LP token; burn/lock percentages do not apply.',
    ],
    poolKind: candidate.kind,
    stable: null,
    tickSpacing: candidate.tickSpacing,
  };
}

async function analyzeLpToken(
  inputs: LiquidityInputs,
  pair: Address,
  lpTotalSupply: bigint,
  includeLpHolders: boolean,
): Promise<{
  burnedPercent: number | null;
  lockedPercent: number | null;
  holders: LpHolder[];
  notes: string[];
}> {
  const notes: string[] = [];
  if (lpTotalSupply === 0n) {
    return { burnedPercent: 0, lockedPercent: 0, holders: [], notes: ['LP total supply is zero.'] };
  }

  const burnCalls = BURN_ADDRESSES.map((address) => ({
    method: 'eth_call',
    params: [
      {
        to: pair,
        data: `${BALANCE_OF_SELECTOR}${encodeAbiParameters([{ type: 'address' }], [address]).slice(2)}`,
      },
      blockTag(inputs.blockNumber),
    ],
  }));
  const escrowCall = {
    method: 'eth_call',
    params: [
      {
        to: pair,
        data: `${BALANCE_OF_SELECTOR}${encodeAbiParameters([{ type: 'address' }], [inputs.address]).slice(2)}`,
      },
      blockTag(inputs.blockNumber),
    ],
  };

  let burns: Array<{ address: Address; balance: bigint }> = [];
  let escrowBalance = 0n;
  try {
    // Burn balances and the token-contract escrow balance share one batch.
    const lpBalances = await inputs.rpc.batch<Hex>([...burnCalls, escrowCall]);
    burns = BURN_ADDRESSES.map((address, index) => ({
      address,
      balance: lpBalances[index]?.result ? decodeSingleUint(lpBalances[index]?.result ?? '0x') ?? 0n : 0n,
    }));
    escrowBalance = lpBalances[BURN_ADDRESSES.length]?.result
      ? decodeSingleUint(lpBalances[BURN_ADDRESSES.length]?.result ?? '0x') ?? 0n
      : 0n;
  } catch {
    notes.push('LP burn and escrow balances could not be read.');
  }

  const holderRows: Array<{ address: Address; balance: bigint; tags: string[]; kind: LpHolder['kind']; label: string | null }> = [];
  const indexed = includeLpHolders && inputs.blockscout ? await inputs.blockscout.getTokenHolders(pair, 1) : [];
  if (!includeLpHolders) {
    notes.push('LP holder tags were skipped in browser mode; burned and escrow balances were still checked.');
  } else if (indexed.length === 0) {
    notes.push('Blockscout did not return LP holders; only burn addresses were checked.');
  }

  const indexedRows = indexed.slice(0, 20);
  const verifiedBalances = await inputs.rpc.batch<Hex>(
    indexedRows.map((item) => ({
      method: 'eth_call',
      params: [
        {
          to: pair,
          data: `${BALANCE_OF_SELECTOR}${encodeAbiParameters([{ type: 'address' }], [item.address.hash]).slice(2)}`,
        },
        blockTag(inputs.blockNumber),
      ],
    })),
  );

  for (let index = 0; index < indexedRows.length; index += 1) {
    const item = indexedRows[index];
    if (!item) continue;
    const balance = verifiedBalances[index]?.result
      ? decodeSingleUint(verifiedBalances[index]?.result ?? '0x') ?? 0n
      : BigInt(item.value || '0');
    if (balance <= 0n) continue;
    const tags = (item.address.metadata?.tags ?? [])
      .map((tag) => tag.name)
      .filter((name): name is string => typeof name === 'string');
    const isBurn = BURN_ADDRESS_SET.has(item.address.hash.toLowerCase());
    const isLocker = tags.some((tag) => LOCKER_TAG_PATTERN.test(tag));
    holderRows.push({
      address: item.address.hash,
      balance,
      tags,
      kind: isBurn ? 'BURN' : isLocker ? 'LOCKER' : item.address.is_contract ? 'CONTRACT' : 'EOA',
      label: tags[0] ?? null,
    });
  }

  for (const burn of burns) {
    if (burn.balance > 0n && !holderRows.some((row) => sameAddress(row.address, burn.address))) {
      holderRows.push({ address: burn.address, balance: burn.balance, tags: [], kind: 'BURN', label: 'Burn address' });
    }
  }
  if (escrowBalance > 0n) {
    // Blockscout usually lists the token contract as a holder too. Merge the
    // two rows so the same balance is not shown twice or counted twice.
    const existing = holderRows.find((row) => sameAddress(row.address, inputs.address));
    if (existing) {
      existing.balance = escrowBalance;
      existing.kind = 'CONTRACT';
    } else {
      holderRows.push({
        address: inputs.address,
        balance: escrowBalance,
        tags: [],
        kind: 'CONTRACT',
        label: 'LP held by token contract',
      });
    }
  }

  const burned = burns.reduce((sum, item) => sum + item.balance, 0n);
  const locked = includeLpHolders
    ? holderRows.filter((row) => row.kind === 'LOCKER').reduce((sum, row) => sum + row.balance, 0n)
    : 0n;
  if (holderRows.some((row) => row.kind === 'LOCKER')) {
    notes.push('Locker labels come from Blockscout address tags, not a locker contract call.');
  }
  if (holderRows.some((row) => sameAddress(row.address, inputs.address))) {
    notes.push('The token contract holds LP tokens; whether they are withdrawable depends on its privileged functions.');
  }

  holderRows.sort((a, b) => (a.balance === b.balance ? 0 : a.balance < b.balance ? 1 : -1));
  const holders: LpHolder[] = holderRows.slice(0, 10).map((row) => ({
    address: row.address,
    balance: row.balance.toString(),
    percent: percent(row.balance, lpTotalSupply),
    label: row.label,
    kind: row.kind === 'BURN' || row.kind === 'LOCKER' ? row.kind : row.kind === 'CONTRACT' ? 'CONTRACT' : 'EOA',
  }));

  if (includeLpHolders) {
    const unaccountedPercent = round(
      Math.max(0, 100 - percent(burned, lpTotalSupply) - percent(locked, lpTotalSupply)),
      2,
    );
    notes.push(`Unburned and untagged LP: ${unaccountedPercent.toFixed(2)}% of total LP supply.`);
  } else {
    notes.push('Locker-tag analysis was skipped; unburned LP may be locked or unlocked.');
  }

  return {
    burnedPercent: percent(burned, lpTotalSupply),
    lockedPercent: includeLpHolders ? percent(locked, lpTotalSupply) : null,
    holders,
    notes,
  };
}

async function readQuotePrices(
  rpc: JsonRpcClient,
  chain: ChainConfig,
  blockNumber: number,
): Promise<Record<string, number>> {
  const prices: Record<string, number> = { USDC: 1, USDT: 1, DAI: 1, USDbC: 1 };
  try {
    const [ethData, daiData] = await Promise.all([
      readChainlink(rpc, chain.chainlinkEthUsd, blockNumber),
      chain.chainlinkDaiUsd ? readChainlink(rpc, chain.chainlinkDaiUsd, blockNumber) : Promise.resolve(null),
    ]);
    if (ethData !== null) prices.ETH = ethData;
    if (daiData !== null) prices.DAI = daiData;
  } catch {
    // Callers add a limitation when ETH is unknown.
  }
  return prices;
}

async function readChainlink(rpc: JsonRpcClient, feed: Address, blockNumber: number): Promise<number | null> {
  try {
    const data = await rpc.call({ to: feed, data: LATEST_ROUND_DATA_SELECTOR }, blockNumber);
    if (data.length < 2 + 64 * 5) return null;
    const answer = decodeWord(data, 1);
    const updatedAt = decodeWord(data, 3);
    if (answer === null || updatedAt === null) return null;
    if (Date.now() / 1000 - Number(updatedAt) > 3 * 86_400) return null;
    return Number(answer) / 1e8;
  } catch {
    return null;
  }
}

function poolCall(pool: Address, selector: string): { to: Address; data: Hex } {
  return { to: pool, data: selector as Hex };
}

function quotePriceFor(symbol: string, quoteUsd: Record<string, number>): number | undefined {
  if (symbol === 'WETH') return quoteUsd.ETH;
  return quoteUsd[symbol] ?? 1;
}

function blockTag(blockNumber: number): string {
  return `0x${blockNumber.toString(16)}`;
}

function decodeWord(data: Hex, index: number): bigint | null {
  const start = 2 + index * 64;
  if (data.length < start + 64) return null;
  try {
    return BigInt(`0x${data.slice(start, start + 64)}`);
  } catch {
    return null;
  }
}

function isZero(address: Address): boolean {
  return /^0x0{40}$/i.test(address);
}
