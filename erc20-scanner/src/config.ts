import type { Address, Hex } from 'viem';

export const ZERO_ADDRESS: Address = '0x0000000000000000000000000000000000000000';
export const DEAD_ADDRESS: Address = '0x000000000000000000000000000000000000dEaD';

/** EIP-1967 implementation, admin and beacon storage slots. */
export const EIP1967_IMPLEMENTATION_SLOT: Hex =
  '0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc';
export const EIP1967_ADMIN_SLOT: Hex = '0xb53127684a568b3173ae13b9f8a6016e243e63b6e8ee1178d6a717850b5d6103';
export const EIP1967_BEACON_SLOT: Hex = '0xa3f0ad74e5423aebfd80d3ef4346578335a9a72aeaee59ff6cb3582b35133d50';

/** EIP-1822 (UUPS) and Centre (USDC) implementation slots. */
export const EIP1822_IMPLEMENTATION_SLOT: Hex =
  '0xc5f16f0fcc639fa48a6947836d985a44bfe6249ab6d4f0f9f3c8ce6c80e4b4';
export const CENTRE_IMPLEMENTATION_SLOT: Hex =
  '0x7050c9e0f4ca769c69bd3a8ef740bc37934f8e2c036e5a723fd8ee048ed3f8c3';

export const BURN_ADDRESSES: readonly Address[] = [
  ZERO_ADDRESS,
  DEAD_ADDRESS,
  '0x0000000000000000000000000000000000000001',
];

export const BURN_ADDRESS_SET: ReadonlySet<string> = new Set(
  BURN_ADDRESSES.map((address) => address.toLowerCase()),
);

/** Four-byte selector for Transfer(address,address,uint256). */
export const TRANSFER_TOPIC: Hex = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';

/** Common lockers/labels are discovered from Blockscout tags. These strings only
 * classify tags; no hard-coded contracts are trusted as lockers without a tag or
 * on-chain verification. */
export const LOCKER_TAG_PATTERN =
  /(lock|unicrypt|team\s*finance|pink(?:sale|lock)|gempad|mudra|trustswap|dxsale|bundlr|vesting|escrow)/i;

export const CEX_TAG_PATTERN =
  /(binance|coinbase|kraken|okx|huobi|kucoin|bybit|gate\.io|bitfinex|crypto\.com|bitstamp|exchange|custody)/i;

export const TREASURY_TAG_PATTERN = /(treasury|timelock|foundation|dao|multisig|gnosis\s*safe)/i;

export const MAX_PROXY_DEPTH = 5;

export interface V2Deployment {
  name: string;
  factory: Address;
  router: Address;
}

export interface V3Deployment {
  name: string;
  factory: Address;
  router02: Address;
  quoterV2: Address;
  feeTiers: readonly number[];
}

export interface StablecoinConfig {
  symbol: string;
  address: Address;
  decimals: number;
}

export interface ChainConfig {
  chainId: number;
  name: string;
  nativeSymbol: string;
  wrappedNative: Address;
  stablecoins: readonly StablecoinConfig[];
  v2: readonly V2Deployment[];
  v3: readonly V3Deployment[];
  chainlinkEthUsd: Address;
  chainlinkDaiUsd: Address | null;
  blockscoutBaseUrl: string;
  explorerBaseUrl: string;
  sourcifyBaseUrl: string;
  etherscanApiBaseUrl: string;
  fourbyteBaseUrl: string;
}

export const ETHEREUM: ChainConfig = {
  chainId: 1,
  name: 'Ethereum',
  nativeSymbol: 'ETH',
  wrappedNative: '0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2',
  stablecoins: [
    { symbol: 'USDC', address: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48', decimals: 6 },
    { symbol: 'USDT', address: '0xdAC17F958D2ee523a2206206994597C13D831ec7', decimals: 6 },
    { symbol: 'DAI', address: '0x6B175474E89094C44Da98b954EedeAC495271d0F', decimals: 18 },
  ],
  v2: [
    {
      name: 'Uniswap V2',
      factory: '0x5C69bEe701ef814a2B6a3EDD4B1652CB9cc5aA6f',
      router: '0x7a250d5630B4cF539739dF2C5dAcb4c659F2488D',
    },
    {
      name: 'SushiSwap V2',
      factory: '0xC0AEe478e3658e2610c5F7A4A2E1777cE9e4f2Ac',
      router: '0xd9e1cE17f2641f24aE83637ab66a2cca9C378B9F',
    },
  ],
  v3: [
    {
      name: 'Uniswap V3',
      factory: '0x1F98431c8aD98523631AE4a59f267346ea31F984',
      router02: '0x68b3465833fb72A70ecDF485E0e4C7bD8665Fc45',
      quoterV2: '0x61fFE014bA17989E743c5F6cB21bF9697530B21e',
      feeTiers: [100, 500, 3000, 10000],
    },
  ],
  chainlinkEthUsd: '0x5f4eC3Df9cbd43714FE2740f5E3616155c5B8419',
  chainlinkDaiUsd: '0xAed0c38402a5d19df6E4c03F4E2DceD6e29c1ee9',
  blockscoutBaseUrl: 'https://eth.blockscout.com',
  explorerBaseUrl: 'https://etherscan.io',
  sourcifyBaseUrl: 'https://sourcify.dev/server',
  etherscanApiBaseUrl: 'https://api.etherscan.io/v2/api',
  fourbyteBaseUrl: 'https://www.4byte.directory',
};

const CHAINS: Readonly<Record<number, ChainConfig>> = {
  1: ETHEREUM,
};

export function getChainConfig(chainId = 1): ChainConfig {
  const chain = CHAINS[chainId];
  if (!chain) {
    throw new Error(`Chain ${chainId} is not configured. Add it to src/config.ts.`);
  }
  return chain;
}

export function listChains(): readonly ChainConfig[] {
  return Object.values(CHAINS);
}

export const SUPPORTED_CHAIN_IDS: readonly number[] = Object.keys(CHAINS).map(Number);
