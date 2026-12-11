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

/**
 * Pool factories do not share one ABI. A deployment names its family so pool
 * discovery and trade simulation can encode the correct call without guessing
 * from the DEX name.
 */
export type DexKind = 'uniswap-v2' | 'aerodrome-v2' | 'uniswap-v3' | 'slipstream-v3';

export interface V2Deployment {
  name: string;
  factory: Address;
  router: Address;
  kind?: Extract<DexKind, 'uniswap-v2' | 'aerodrome-v2'>;
  /** Aerodrome V2 needs one lookup per pool type. Defaults to [false]. */
  stableVariants?: readonly boolean[];
}

export interface V3Deployment {
  name: string;
  factory: Address;
  router02: Address;
  quoterV2: Address;
  kind?: Extract<DexKind, 'uniswap-v3' | 'slipstream-v3'>;
  /** Uniswap V3 fee tiers, in hundredths of a bip. */
  feeTiers?: readonly number[];
  /** Slipstream tick spacings, in ticks. */
  tickSpacings?: readonly number[];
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
  multicall3: Address;
  stablecoins: readonly StablecoinConfig[];
  v2: readonly V2Deployment[];
  v3: readonly V3Deployment[];
  chainlinkEthUsd: Address;
  chainlinkDaiUsd: Address | null;
  /** Public endpoints that allow browser CORS and eth_call state overrides. */
  rpcUrls: readonly string[];
  blockscoutBaseUrl: string;
  explorerBaseUrl: string;
  explorerName: string;
  sourcifyBaseUrl: string;
  etherscanApiBaseUrl: string;
  fourbyteBaseUrl: string;
  /** Optional holder index. A chain that is not indexed returns no rows. */
  routescanBaseUrl: string | null;
  /** Fast free index used for browser top-holder candidates on this chain. */
  holderIndex: 'routescan' | 'blockscout' | 'geckoterminal';
  /** Keyless token metadata and holder-distribution fallback. */
  geckoterminalNetwork: string | null;
}

export const ETHEREUM: ChainConfig = {
  chainId: 1,
  name: 'Ethereum',
  nativeSymbol: 'ETH',
  wrappedNative: '0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2',
  multicall3: '0xcA11bde05977b3631167028862bE2a173976CA11',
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
      kind: 'uniswap-v2',
    },
    {
      name: 'SushiSwap V2',
      factory: '0xC0AEe478e3658e2610c5F7A4A2E1777cE9e4f2Ac',
      router: '0xd9e1cE17f2641f24aE83637ab66a2cca9C378B9F',
      kind: 'uniswap-v2',
    },
  ],
  v3: [
    {
      name: 'Uniswap V3',
      factory: '0x1F98431c8aD98523631AE4a59f267346ea31F984',
      router02: '0x68b3465833fb72A70ecDF485E0e4C7bD8665Fc45',
      quoterV2: '0x61fFE014bA17989E743c5F6cB21bF9697530B21e',
      kind: 'uniswap-v3',
      feeTiers: [100, 500, 3000, 10000],
    },
  ],
  chainlinkEthUsd: '0x5f4eC3Df9cbd43714FE2740f5E3616155c5B8419',
  chainlinkDaiUsd: '0xAed0c38402a5d19df6E4c03F4E2DceD6e29c1ee9',
  rpcUrls: [
    'https://ethereum-rpc.publicnode.com',
    'https://gateway.tenderly.co/public/mainnet',
  ],
  blockscoutBaseUrl: 'https://eth.blockscout.com',
  explorerBaseUrl: 'https://etherscan.io',
  explorerName: 'Etherscan',
  sourcifyBaseUrl: 'https://sourcify.dev/server',
  etherscanApiBaseUrl: 'https://api.etherscan.io/v2/api',
  fourbyteBaseUrl: 'https://www.4byte.directory',
  routescanBaseUrl: 'https://api.routescan.io',
  holderIndex: 'routescan',
  geckoterminalNetwork: 'eth',
};

/**
 * Base mainnet. Addresses are the canonical deployments published by Uniswap,
 * Aerodrome and Circle. PublicNode and dRPC were tested live for browser CORS,
 * eth_call state overrides and latency; Coinbase's public endpoint is kept as a
 * last-resort fallback because it rate-limits aggressively.
 */
export const BASE: ChainConfig = {
  chainId: 8453,
  name: 'Base',
  nativeSymbol: 'ETH',
  wrappedNative: '0x4200000000000000000000000000000000000006',
  multicall3: '0xcA11bde05977b3631167028862bE2a173976CA11',
  stablecoins: [
    { symbol: 'USDC', address: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913', decimals: 6 },
    { symbol: 'USDbC', address: '0xd9aAEc86B65D86f6A7B5B1b0c42FFA531710b6CA', decimals: 6 },
  ],
  v2: [
    {
      name: 'Uniswap V2',
      factory: '0x8909Dc15e40173Ff4699343b6eB8132c65e18eC6',
      router: '0x4752ba5DBc23f44D87826276BF6Fd6b1C372aD24',
      kind: 'uniswap-v2',
    },
    {
      name: 'Aerodrome V2',
      factory: '0x420DD381b31aEf6683db6B902084cB0FFECe40Da',
      router: '0xcF77a3Ba9A5CA399B7c97c74d54e5b1Beb874E43',
      kind: 'aerodrome-v2',
      stableVariants: [false, true],
    },
  ],
  v3: [
    {
      name: 'Uniswap V3',
      factory: '0x33128a8fC17869897dcE68Ed026d694621f6FDfD',
      router02: '0x2626664c2603336E57B271c5C0b26F421741e481',
      quoterV2: '0x3d4e44Eb1374240CE5F1B871ab261CD16335B76a',
      kind: 'uniswap-v3',
      feeTiers: [100, 500, 3000, 10000],
    },
    {
      name: 'Aerodrome Slipstream',
      factory: '0x5e7BB104d84c7CB9B682AaC2F3d509f5F406809A',
      router02: '0xBE6D8f0d05cC4be24d5167a3eF062215bE6D18a5',
      quoterV2: '0x254cF9E1E6e233aa1AC962CB9B05b2cfeAaE15b0',
      kind: 'slipstream-v3',
      // Live tickSpacings() on the CLFactory: 1, 10, 50, 100, 200, 2000.
      tickSpacings: [1, 10, 50, 100, 200, 2000],
    },
  ],
  chainlinkEthUsd: '0x71041dddad3595F9CEd3DcCFBe3D1F4b0a16Bb70',
  chainlinkDaiUsd: null,
  rpcUrls: [
    'https://base-rpc.publicnode.com',
    'https://base.drpc.org',
    'https://mainnet.base.org',
  ],
  blockscoutBaseUrl: 'https://base.blockscout.com',
  explorerBaseUrl: 'https://basescan.org',
  explorerName: 'Basescan',
  sourcifyBaseUrl: 'https://sourcify.dev/server',
  etherscanApiBaseUrl: 'https://api.etherscan.io/v2/api',
  fourbyteBaseUrl: 'https://www.4byte.directory',
  routescanBaseUrl: 'https://api.routescan.io',
  // Routescan returns HTTP 400 for Base holder pages; Blockscout's works from
  // the browser and supplies OLI tags for pools, lockers and CEX addresses.
  holderIndex: 'blockscout',
  geckoterminalNetwork: 'base',
};

/**
 * BNB Smart Chain mainnet. PancakeSwap is the canonical venue: V2 for most
 * fee-on-transfer assets and V3 for concentrated liquidity. BSC has no public
 * Blockscout instance and Routescan does not index chain 56, so holder counts
 * come from GeckoTerminal and token age falls back to the first indexed pool.
 * PublicNode and BNB Chain's dataseed were tested live for browser CORS and
 * eth_call state overrides; dRPC is kept as a third failover.
 */
export const BSC: ChainConfig = {
  chainId: 56,
  name: 'BNB Smart Chain',
  nativeSymbol: 'BNB',
  wrappedNative: '0xbb4CdB9CBd36B01bD1cBaEBF2De08d9173bc095c',
  multicall3: '0xcA11bde05977b3631167028862bE2a173976CA11',
  stablecoins: [
    { symbol: 'USDT', address: '0x55d398326f99059fF775485246999027B3197955', decimals: 18 },
    { symbol: 'USDC', address: '0x8AC76a51cc950d9822D68b83fE1Ad97B32Cd580d', decimals: 18 },
    { symbol: 'BUSD', address: '0xe9e7CEA3DedcA5984780Bafc599bD69ADd087D56', decimals: 18 },
  ],
  v2: [
    {
      name: 'PancakeSwap V2',
      factory: '0xcA143Ce32Fe78f1f7019d7d551a6402fC5350c73',
      router: '0x10ED43C718714eb63d5aA57B78B54704E256024E',
      kind: 'uniswap-v2',
    },
  ],
  v3: [
    {
      name: 'PancakeSwap V3',
      factory: '0x0BFbCF9fa4f9C56B0F40a671Ad40E0805A091865',
      // SmartRouter exposes the 7-field SwapRouter02 exactInputSingle selector.
      router02: '0x13f4EA83D0bd40E75C8222255bc855a974568Dd4',
      quoterV2: '0xB048Bbc1Ee6b733FFfCFb9e9CeF7375518e25997',
      kind: 'uniswap-v3',
      feeTiers: [100, 500, 2500, 10000],
    },
  ],
  // Chainlink BNB/USD. The field also values the wrapped native token on every chain.
  chainlinkEthUsd: '0x0567F2323251f0Aab15c8dFb1967E4e8A7D42aeE',
  chainlinkDaiUsd: null,
  rpcUrls: [
    'https://bsc-rpc.publicnode.com',
    'https://bsc-dataseed.binance.org',
    'https://bsc.drpc.org',
  ],
  // No public Blockscout instance exists for chain 56. Contract source comes
  // from Sourcify; holder counts come from GeckoTerminal aggregate data.
  blockscoutBaseUrl: '',
  explorerBaseUrl: 'https://bscscan.com',
  explorerName: 'BscScan',
  sourcifyBaseUrl: 'https://sourcify.dev/server',
  etherscanApiBaseUrl: 'https://api.etherscan.io/v2/api',
  fourbyteBaseUrl: 'https://www.4byte.directory',
  routescanBaseUrl: null,
  holderIndex: 'geckoterminal',
  geckoterminalNetwork: 'bsc',
};

const CHAINS: Readonly<Record<number, ChainConfig>> = {
  1: ETHEREUM,
  56: BSC,
  8453: BASE,
};

export function getChainConfig(chainId = 1): ChainConfig {
  const chain = CHAINS[chainId];
  if (!chain) {
    throw new Error(`Chain ${chainId} is not configured. Add it to the chain registry in src/config.ts.`);
  }
  return chain;
}

export function listChains(): readonly ChainConfig[] {
  return Object.values(CHAINS);
}

export const SUPPORTED_CHAIN_IDS: readonly number[] = Object.keys(CHAINS).map(Number);

export function explorerAddressUrl(chain: ChainConfig, address: string): string {
  return `${chain.explorerBaseUrl}/address/${encodeURIComponent(address)}`;
}

export function explorerTokenUrl(chain: ChainConfig, address: string): string {
  return `${chain.explorerBaseUrl}/token/${encodeURIComponent(address)}`;
}
