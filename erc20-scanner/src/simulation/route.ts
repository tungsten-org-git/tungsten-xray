import { concat, decodeAbiParameters, encodeAbiParameters, parseEther, toFunctionSelector } from 'viem';
import type { Abi, AbiFunction, Address, Hex } from 'viem';
import type { ChainConfig, DexKind, V2Deployment, V3Deployment } from '../config.js';
import type { JsonRpcClient, BlockTag } from '../rpc.js';
import type { LiquidityFacts, LiquidityPool } from '../types.js';
import { sameAddress } from '../utils/index.js';

const V2_ROUTER_ABI: Abi = [
  {
    type: 'function',
    name: 'getAmountsOut',
    stateMutability: 'view',
    inputs: [
      { name: 'amountIn', type: 'uint256' },
      { name: 'path', type: 'address[]' },
    ],
    outputs: [{ name: 'amounts', type: 'uint256[]' }],
  },
  {
    type: 'function',
    name: 'swapExactETHForTokens',
    stateMutability: 'payable',
    inputs: [
      { name: 'amountOutMin', type: 'uint256' },
      { name: 'path', type: 'address[]' },
      { name: 'to', type: 'address' },
      { name: 'deadline', type: 'uint256' },
    ],
    outputs: [{ name: 'amounts', type: 'uint256[]' }],
  },
  {
    type: 'function',
    name: 'swapExactTokensForETH',
    stateMutability: 'nonpayable',
    inputs: [
      { name: 'amountIn', type: 'uint256' },
      { name: 'amountOutMin', type: 'uint256' },
      { name: 'path', type: 'address[]' },
      { name: 'to', type: 'address' },
      { name: 'deadline', type: 'uint256' },
    ],
    outputs: [{ name: 'amounts', type: 'uint256[]' }],
  },
  {
    type: 'function',
    name: 'swapExactTokensForETHSupportingFeeOnTransferTokens',
    stateMutability: 'nonpayable',
    inputs: [
      { name: 'amountIn', type: 'uint256' },
      { name: 'amountOutMin', type: 'uint256' },
      { name: 'path', type: 'address[]' },
      { name: 'to', type: 'address' },
      { name: 'deadline', type: 'uint256' },
    ],
    outputs: [],
  },
];

const AERODROME_ROUTE_COMPONENTS = [
  { name: 'from', type: 'address' },
  { name: 'to', type: 'address' },
  { name: 'stable', type: 'bool' },
  { name: 'factory', type: 'address' },
] as const;

const AERODROME_ROUTER_ABI: Abi = [
  {
    type: 'function',
    name: 'getAmountsOut',
    stateMutability: 'view',
    inputs: [
      { name: 'amountIn', type: 'uint256' },
      { name: 'routes', type: 'tuple[]', components: AERODROME_ROUTE_COMPONENTS },
    ],
    outputs: [{ name: 'amounts', type: 'uint256[]' }],
  },
  {
    type: 'function',
    name: 'swapExactETHForTokens',
    stateMutability: 'payable',
    inputs: [
      { name: 'amountOutMin', type: 'uint256' },
      { name: 'routes', type: 'tuple[]', components: AERODROME_ROUTE_COMPONENTS },
      { name: 'to', type: 'address' },
      { name: 'deadline', type: 'uint256' },
    ],
    outputs: [{ name: 'amounts', type: 'uint256[]' }],
  },
  {
    type: 'function',
    name: 'swapExactTokensForETH',
    stateMutability: 'nonpayable',
    inputs: [
      { name: 'amountIn', type: 'uint256' },
      { name: 'amountOutMin', type: 'uint256' },
      { name: 'routes', type: 'tuple[]', components: AERODROME_ROUTE_COMPONENTS },
      { name: 'to', type: 'address' },
      { name: 'deadline', type: 'uint256' },
    ],
    outputs: [{ name: 'amounts', type: 'uint256[]' }],
  },
  {
    type: 'function',
    name: 'swapExactTokensForETHSupportingFeeOnTransferTokens',
    stateMutability: 'nonpayable',
    inputs: [
      { name: 'amountIn', type: 'uint256' },
      { name: 'amountOutMin', type: 'uint256' },
      { name: 'routes', type: 'tuple[]', components: AERODROME_ROUTE_COMPONENTS },
      { name: 'to', type: 'address' },
      { name: 'deadline', type: 'uint256' },
    ],
    outputs: [],
  },
];

const QUOTE_SELECTOR = toFunctionSelector(
  'quoteExactInputSingle((address,address,uint256,uint24,uint160))',
);
const SWAP_V3_SELECTOR = toFunctionSelector(
  'exactInputSingle((address,address,uint24,address,uint256,uint256,uint160))',
);
const SLIPSTREAM_QUOTE_SELECTOR = toFunctionSelector(
  'quoteExactInputSingle((address,address,uint256,int24,uint160))',
);
const SLIPSTREAM_SWAP_SELECTOR = toFunctionSelector(
  'exactInputSingle((address,address,int24,address,uint256,uint256,uint160))',
);

export interface AerodromeRoute {
  from: Address;
  to: Address;
  stable: boolean;
  factory: Address;
}

export interface SimulationRoute {
  pool: LiquidityPool;
  version: 'v2' | 'v3';
  kind: DexKind;
  token: Address;
  weth: Address;
  quote: Address;
  quoteSymbol: string;
  quoteDecimals: number;
  router: Address;
  quoter: Address | null;
  v2?: V2Deployment;
  v3?: V3Deployment;
  feeTier: number | null;
  tickSpacing: number | null;
  stable: boolean | null;
  buyPath: Address[];
  sellPath: Address[];
  buyRoutes: AerodromeRoute[];
  sellRoutes: AerodromeRoute[];
  amountInWei: bigint;
  amountInEth: string;
  transferProbeAmount: bigint;
}

export function chooseSimulationRoute(
  liquidity: LiquidityFacts,
  chain: ChainConfig,
  token: Address,
  options: { amountEth?: number } = {},
): SimulationRoute | null {
  const pools = [...liquidity.pools].sort((a, b) => routeScore(b, chain, token) - routeScore(a, chain, token));
  for (const pool of pools) {
    const route = buildRoute(pool, chain, token, options.amountEth);
    if (route) return route;
  }
  return null;
}

function routeScore(pool: LiquidityPool, chain: ChainConfig, token: Address): number {
  let score = 0;
  const isWeth = sameAddress(pool.quoteToken, chain.wrappedNative);
  if (isWeth) score += 100;
  if (pool.version === 'v2') score += 40;
  if (pool.version === 'v3' && isWeth) score += 20;
  // A direct WETH pool is required for every non-Uniswap family. Stable pools
  // for two volatile assets are not a useful trading route.
  if (pool.poolKind === 'aerodrome-v2' && pool.stable === true) score -= 30;
  if (pool.liquidityUsd !== null) score += Math.min(20, Math.log10(Math.max(1, pool.liquidityUsd)));
  if (sameAddress(pool.address, token)) score -= 1000;
  return score;
}

function buildRoute(
  pool: LiquidityPool,
  chain: ChainConfig,
  token: Address,
  amountEthOption?: number,
): SimulationRoute | null {
  if (pool.version === 'v2') {
    const v2 = findV2(chain, pool);
    if (!v2) return null;
    const kind: DexKind = v2.kind ?? 'uniswap-v2';
    const isWeth = sameAddress(pool.quoteToken, chain.wrappedNative);
    const stable = pool.stable ?? (kind === 'aerodrome-v2' ? false : null);
    if (kind === 'aerodrome-v2' && !isWeth) return null;
    const quote = chain.stablecoins.find((coin) => sameAddress(coin.address, pool.quoteToken));
    const quoteDecimals = isWeth ? 18 : quote?.decimals ?? 18;
    const buyPath: Address[] = isWeth
      ? [chain.wrappedNative, token]
      : [chain.wrappedNative, pool.quoteToken, token];
    const sellPath = [...buyPath].reverse();
    const amountInEth = chooseAmountEth(pool, amountEthOption);
    const amountInWei = parseEther(amountInEth);
    const buyRoutes: AerodromeRoute[] =
      kind === 'aerodrome-v2'
        ? [{ from: chain.wrappedNative, to: token, stable: Boolean(stable), factory: v2.factory }]
        : [];
    const sellRoutes: AerodromeRoute[] =
      kind === 'aerodrome-v2'
        ? [{ from: token, to: chain.wrappedNative, stable: Boolean(stable), factory: v2.factory }]
        : [];
    return {
      pool,
      version: 'v2',
      kind,
      token,
      weth: chain.wrappedNative,
      quote: pool.quoteToken,
      quoteSymbol: pool.quoteSymbol,
      quoteDecimals,
      router: v2.router,
      quoter: null,
      v2,
      feeTier: null,
      tickSpacing: null,
      stable,
      buyPath,
      sellPath,
      buyRoutes,
      sellRoutes,
      amountInWei,
      amountInEth,
      transferProbeAmount: 0n,
    };
  }

  const v3 = findV3(chain, pool);
  if (!v3) return null;
  if (!sameAddress(pool.quoteToken, chain.wrappedNative)) return null;
  const kind: DexKind = v3.kind ?? 'uniswap-v3';
  const tickSpacing = pool.tickSpacing ?? null;
  if (kind === 'slipstream-v3') {
    if (tickSpacing === null) return null;
  } else if (pool.feeTier === null) {
    return null;
  }
  const amountInEth = chooseAmountEth(pool, amountEthOption);
  const amountInWei = parseEther(amountInEth);
  return {
    pool,
    version: 'v3',
    kind,
    token,
    weth: chain.wrappedNative,
    quote: pool.quoteToken,
    quoteSymbol: pool.quoteSymbol,
    quoteDecimals: 18,
    router: v3.router02,
    quoter: v3.quoterV2,
    v3,
    feeTier: pool.feeTier,
    tickSpacing,
    stable: null,
    buyPath: [chain.wrappedNative, token],
    sellPath: [token, chain.wrappedNative],
    buyRoutes: [],
    sellRoutes: [],
    amountInWei,
    amountInEth,
    transferProbeAmount: 0n,
  };
}

function findV2(chain: ChainConfig, pool: LiquidityPool): V2Deployment | undefined {
  return chain.v2.find(
    (dex) =>
      dex.name === pool.dex ||
      pool.dex === `${dex.name} (stable)` ||
      pool.dex === `${dex.name} (volatile)`,
  );
}

function findV3(chain: ChainConfig, pool: LiquidityPool): V3Deployment | undefined {
  return chain.v3.find((dex) => dex.name === pool.dex || pool.dex.startsWith(`${dex.name} (`));
}

function chooseAmountEth(pool: LiquidityPool, override?: number): string {
  if (override !== undefined && Number.isFinite(override) && override > 0) return String(override);
  const usd = pool.liquidityUsd;
  if (usd === null) return '0.02';
  if (usd < 2_000) return '0.0005';
  if (usd < 10_000) return '0.002';
  if (usd < 50_000) return '0.01';
  return '0.05';
}

export async function getV2AmountsOut(
  rpc: JsonRpcClient,
  router: Address,
  amountIn: bigint,
  path: Address[],
  block: BlockTag,
): Promise<bigint[]> {
  const data = encodeV2Call('getAmountsOut', [amountIn, path]);
  const result = await rpc.call({ to: router, data }, block);
  const [amounts] = decodeAbiParameters([{ type: 'uint256[]' }], result) as [readonly bigint[]];
  return [...amounts];
}

export async function getAerodromeAmountsOut(
  rpc: JsonRpcClient,
  router: Address,
  amountIn: bigint,
  routes: AerodromeRoute[],
  block: BlockTag,
): Promise<bigint[]> {
  const data = encodeAerodromeCall('getAmountsOut', [amountIn, routes]);
  const result = await rpc.call({ to: router, data }, block);
  const [amounts] = decodeAbiParameters([{ type: 'uint256[]' }], result) as [readonly bigint[]];
  return [...amounts];
}

export function encodeV2Call(
  functionName:
    | 'getAmountsOut'
    | 'swapExactETHForTokens'
    | 'swapExactTokensForETH'
    | 'swapExactTokensForETHSupportingFeeOnTransferTokens',
  args: readonly unknown[],
): Hex {
  return encodeAbiCall(V2_ROUTER_ABI, functionName, args);
}

export function encodeAerodromeCall(
  functionName:
    | 'getAmountsOut'
    | 'swapExactETHForTokens'
    | 'swapExactTokensForETH'
    | 'swapExactTokensForETHSupportingFeeOnTransferTokens',
  args: readonly unknown[],
): Hex {
  return encodeAbiCall(AERODROME_ROUTER_ABI, functionName, args);
}

function encodeAbiCall(abi: Abi, functionName: string, args: readonly unknown[]): Hex {
  const item = abi.find(
    (entry): entry is AbiFunction => entry.type === 'function' && entry.name === functionName,
  );
  if (!item) throw new Error(`Unknown router function ${functionName}`);
  return concat([toFunctionSelector(item), encodeAbiParameters(item.inputs, args)]);
}

export function encodeV3Quote(
  tokenIn: Address,
  tokenOut: Address,
  amountIn: bigint,
  fee: number,
): Hex {
  const encoded = encodeAbiParameters(
    [
      {
        type: 'tuple',
        components: [
          { name: 'tokenIn', type: 'address' },
          { name: 'tokenOut', type: 'address' },
          { name: 'amountIn', type: 'uint256' },
          { name: 'fee', type: 'uint24' },
          { name: 'sqrtPriceLimitX96', type: 'uint160' },
        ],
      },
    ],
    [{ tokenIn, tokenOut, amountIn, fee, sqrtPriceLimitX96: 0n }],
  );
  return `${QUOTE_SELECTOR}${encoded.slice(2)}`;
}

export function encodeV3Swap(
  tokenIn: Address,
  tokenOut: Address,
  fee: number,
  recipient: Address,
  amountIn: bigint,
): Hex {
  const encoded = encodeAbiParameters(
    [
      {
        type: 'tuple',
        components: [
          { name: 'tokenIn', type: 'address' },
          { name: 'tokenOut', type: 'address' },
          { name: 'fee', type: 'uint24' },
          { name: 'recipient', type: 'address' },
          { name: 'amountIn', type: 'uint256' },
          { name: 'amountOutMinimum', type: 'uint256' },
          { name: 'sqrtPriceLimitX96', type: 'uint160' },
        ],
      },
    ],
    [{ tokenIn, tokenOut, fee, recipient, amountIn, amountOutMinimum: 0n, sqrtPriceLimitX96: 0n }],
  );
  return `${SWAP_V3_SELECTOR}${encoded.slice(2)}`;
}

export function encodeSlipstreamQuote(
  tokenIn: Address,
  tokenOut: Address,
  amountIn: bigint,
  tickSpacing: number,
): Hex {
  const encoded = encodeAbiParameters(
    [
      {
        type: 'tuple',
        components: [
          { name: 'tokenIn', type: 'address' },
          { name: 'tokenOut', type: 'address' },
          { name: 'amountIn', type: 'uint256' },
          { name: 'tickSpacing', type: 'int24' },
          { name: 'sqrtPriceLimitX96', type: 'uint160' },
        ],
      },
    ],
    [{ tokenIn, tokenOut, amountIn, tickSpacing, sqrtPriceLimitX96: 0n }],
  );
  return `${SLIPSTREAM_QUOTE_SELECTOR}${encoded.slice(2)}`;
}

export function encodeSlipstreamSwap(
  tokenIn: Address,
  tokenOut: Address,
  tickSpacing: number,
  recipient: Address,
  amountIn: bigint,
): Hex {
  const encoded = encodeAbiParameters(
    [
      {
        type: 'tuple',
        components: [
          { name: 'tokenIn', type: 'address' },
          { name: 'tokenOut', type: 'address' },
          { name: 'tickSpacing', type: 'int24' },
          { name: 'recipient', type: 'address' },
          { name: 'amountIn', type: 'uint256' },
          { name: 'amountOutMinimum', type: 'uint256' },
          { name: 'sqrtPriceLimitX96', type: 'uint160' },
        ],
      },
    ],
    [{ tokenIn, tokenOut, tickSpacing, recipient, amountIn, amountOutMinimum: 0n, sqrtPriceLimitX96: 0n }],
  );
  return `${SLIPSTREAM_SWAP_SELECTOR}${encoded.slice(2)}`;
}

export async function quoteV3(
  rpc: JsonRpcClient,
  quoter: Address,
  tokenIn: Address,
  tokenOut: Address,
  amountIn: bigint,
  fee: number,
  block: BlockTag,
): Promise<bigint | null> {
  try {
    const data = await rpc.call({ to: quoter, data: encodeV3Quote(tokenIn, tokenOut, amountIn, fee) }, block);
    if (data.length < 66) return null;
    return BigInt(`0x${data.slice(2, 66)}`);
  } catch {
    return null;
  }
}

export async function quoteSlipstream(
  rpc: JsonRpcClient,
  quoter: Address,
  tokenIn: Address,
  tokenOut: Address,
  amountIn: bigint,
  tickSpacing: number,
  block: BlockTag,
): Promise<bigint | null> {
  try {
    const data = await rpc.call(
      { to: quoter, data: encodeSlipstreamQuote(tokenIn, tokenOut, amountIn, tickSpacing) },
      block,
    );
    if (data.length < 66) return null;
    return BigInt(`0x${data.slice(2, 66)}`);
  } catch {
    return null;
  }
}

export async function readTokenBalance(
  rpc: JsonRpcClient,
  token: Address,
  owner: Address,
  block: BlockTag,
): Promise<bigint> {
  const data = await rpc.call(
    {
      to: token,
      data: `0x70a08231${encodeAbiParameters([{ type: 'address' }], [owner]).slice(2)}` as Hex,
    },
    block,
  );
  if (data === '0x') return 0n;
  return BigInt(`0x${data.slice(2, 66).padStart(64, '0')}`);
}
