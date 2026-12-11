import { defineChain, parseEther } from 'viem';
import type { Abi, Account, Address, Chain, Hex, Transport, WalletClient } from 'viem';
import { ETHEREUM } from '../../src/config.js';
import type { ChainConfig } from '../../src/config.js';
import { createLogger } from '../../src/logger.js';
import { startFork, type ForkSession } from '../../src/simulation/fork.js';
import type { LiquidityFacts, LiquidityPool } from '../../src/types.js';
import { mockArtifacts } from '../contracts.generated.js';

export type MockName = keyof typeof mockArtifacts;
type ForkWallet = WalletClient<Transport, Chain, Account>;

export interface MarketOptions {
  token: MockName;
  args: readonly unknown[];
  pairAware?: boolean;
  tokenLiquidity?: bigint;
  ethLiquidity?: bigint;
  beforeSeed?: (market: Omit<TestMarket, 'liquidity' | 'blockNumber' | 'blockTimestamp'>) => Promise<void>;
}

export interface TestMarket {
  chain: ChainConfig;
  token: Address;
  pair: Address;
  router: Address;
  weth: Address;
  liquidity: LiquidityFacts;
  blockNumber: number;
  blockTimestamp: number;
}

/** Starts one empty Anvil chain for a test file. No network access is required. */
export async function startTestChain(): Promise<ForkSession> {
  const session = await startFork({
    sourceRpcUrl: null,
    forkBlockNumber: null,
    chainId: 1,
    logger: createLogger('silent'),
  });
  if (!session) throw new Error('Anvil is required for integration tests');
  return session;
}

export function testChain(weth: Address, router: Address): ChainConfig {
  return {
    ...ETHEREUM,
    wrappedNative: weth,
    v2: [{ name: 'Uniswap V2', factory: router, router }],
    v3: [],
    stablecoins: [],
    chainlinkEthUsd: weth,
    chainlinkDaiUsd: null,
  };
}

export async function deploy(session: ForkSession, name: MockName, args: readonly unknown[] = []): Promise<Address> {
  const artifact = mockArtifacts[name];
  const wallet = session.wallet(0) as ForkWallet;
  const hash = await wallet.deployContract({
    abi: artifact.abi,
    bytecode: artifact.bytecode,
    args: args as never,
    gas: 6_000_000n,
  });
  const receipt = await session.publicClient.waitForTransactionReceipt({ hash, timeout: 60_000 });
  if (!receipt.contractAddress) throw new Error(`Deployment of ${name} produced no address`);
  return receipt.contractAddress;
}

export async function write(
  session: ForkSession,
  address: Address,
  abi: Abi,
  functionName: string,
  args: readonly unknown[] = [],
  value?: bigint,
): Promise<void> {
  const wallet = session.wallet(0) as ForkWallet;
  const hash = await wallet.writeContract({
    address,
    abi,
    functionName,
    args: args as never,
    value,
    gas: 3_000_000n,
  });
  const receipt = await session.publicClient.waitForTransactionReceipt({ hash, timeout: 60_000 });
  if (receipt.status !== 'success') throw new Error(`${functionName} transaction reverted`);
}

export async function read(
  session: ForkSession,
  address: Address,
  abi: Abi,
  functionName: string,
  args: readonly unknown[] = [],
): Promise<unknown> {
  return session.publicClient.readContract({
    address,
    abi,
    functionName,
    args: args as never,
  });
}

const BLOCK_TIME = 12;

/** Deploys a token plus a working WETH/token V2 market on the local chain. */
export async function buildMarket(session: ForkSession, options: MarketOptions): Promise<TestMarket> {
  const tokenLiquidity = options.tokenLiquidity ?? 400_000n * 10n ** 18n;
  const ethLiquidity = options.ethLiquidity ?? 200n * 10n ** 18n;

  const weth = await deploy(session, 'MockWETH');
  const token = await deploy(session, options.token, options.args);
  const pair = await deploy(session, 'MockPair', [token, weth]);
  const router = await deploy(session, 'MockRouter', [weth]);
  const chain = testChain(weth, router);

  const tokenAbi = mockArtifacts[options.token].abi;
  const wethAbi = mockArtifacts.MockWETH.abi;
  const routerAbi = mockArtifacts.MockRouter.abi;

  await write(session, router, routerAbi, 'setPair', [token, weth, pair]);
  await write(session, weth, wethAbi, 'deposit', [], ethLiquidity);
  await write(session, weth, wethAbi, 'transfer', [pair, ethLiquidity]);
  await write(session, token, tokenAbi, 'transfer', [pair, tokenLiquidity]);

  await write(session, pair, mockArtifacts.MockPair.abi, 'sync', []);
  if (options.pairAware) {
    await write(session, token, tokenAbi, 'setPair', [pair]);
  }
  if (options.beforeSeed) {
    await options.beforeSeed({ chain, token, pair, router, weth });
  }

  const block = await session.rpc.getBlock('latest');
  if (!block) throw new Error('No latest block on the test chain');
  const blockNumber = Number(BigInt(block.number ?? '0x0'));
  const blockTimestamp = Number(BigInt(block.timestamp));
  const liquidity = liquidityFacts({
    pair,
    token,
    weth,
    tokenLiquidity,
    ethLiquidity,
    blockNumber,
  });

  return { chain, token, pair, router, weth, liquidity, blockNumber, blockTimestamp };
}

function liquidityFacts(input: {
  pair: Address;
  token: Address;
  weth: Address;
  tokenLiquidity: bigint;
  ethLiquidity: bigint;
  blockNumber: number;
}): LiquidityFacts {
  const pool: LiquidityPool = {
    dex: 'Uniswap V2',
    version: 'v2',
    address: input.pair,
    quoteToken: input.weth,
    quoteSymbol: 'WETH',
    feeTier: null,
    reserveToken: input.tokenLiquidity.toString(),
    reserveQuote: input.ethLiquidity.toString(),
    priceQuotePerToken: Number(input.ethLiquidity) / Number(input.tokenLiquidity),
    liquidityUsd: 60_000,
    lpTotalSupply: null,
    lpBurnedPercent: 100,
    lpLockedPercent: 0,
    lpHolders: [],
    tokenPercentOfSupply: null,
    notes: [],
  };
  return {
    pools: [pool],
    primary: pool,
    totalLiquidityUsd: 60_000,
    quoteUsd: { ETH: 3_000 },
    limitations: [],
  };
}

/** Advances the local chain by a fixed number of blocks. */
export async function mineBlocks(session: ForkSession, count: number): Promise<void> {
  await session.mine(count);
}

export { BLOCK_TIME };
export const ONE_ETH: bigint = parseEther('1');
export const DEFAULT_SUPPLY: bigint = 1_000_000n * 10n ** 18n;
export const WAD: bigint = 10n ** 18n;
export const unixNow = (): bigint => BigInt(Math.floor(Date.now() / 1000) + 300);

export function anvilChain() {
  return defineChain({
    id: 1,
    name: 'anvil-test',
    nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
    rpcUrls: { default: { http: ['http://127.0.0.1:8545'] } },
  });
}

export type { ForkWallet, Hex };
