import type { Address } from 'viem';
import type { BlueChipCategory } from './types.js';
import { normalizeAddress } from './utils/index.js';

export interface BlueChipAsset {
  chainId: number;
  address: Address;
  name: string;
  symbol: string;
  category: BlueChipCategory;
  note: string;
  /** Known launch date, used when a browser index lacks the creation block. */
  launchedAt?: string;
}

/**
 * Canonical assets that are widely audited and have deep on-chain history.
 * Matching is by full contract address after EIP-55 normalisation. A symbol
 * alone must never be enough: clones copy tickers, not canonical addresses.
 */
const ETHEREUM_ASSETS: readonly BlueChipAsset[] = [
  {
    chainId: 1,
    address: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48',
    name: 'USD Coin',
    symbol: 'USDC',
    category: 'Stablecoin',
    note: 'Verified stablecoin issued by Circle. The issuer keeps standard regulatory freeze and mint controls, but there are zero trading restrictions.',
    launchedAt: '2018-09-26',
  },
  {
    chainId: 1,
    address: '0xdAC17F958D2ee523a2206206994597C13D831ec7',
    name: 'Tether USD',
    symbol: 'USDT',
    category: 'Stablecoin',
    note: 'Verified stablecoin issued by Tether. The issuer keeps standard freeze and mint controls, but there are zero trading taxes.',
    launchedAt: '2017-11-28',
  },
  {
    chainId: 1,
    address: '0x6B175474E89094C44Da98b954EedeAC495271d0F',
    name: 'Dai Stablecoin',
    symbol: 'DAI',
    category: 'Stablecoin',
    note: 'Verified decentralized stablecoin. Governance can mint and upgrade the system, but trading is unrestricted.',
    launchedAt: '2019-11-22',
  },
  {
    chainId: 1,
    address: '0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2',
    name: 'Wrapped Ether',
    symbol: 'WETH',
    category: 'Wrapped asset',
    note: 'Verified canonical wrapped ETH. Mint and burn follow deposits, with no admin freeze and no trading tax.',
    launchedAt: '2017-12-13',
  },
  {
    chainId: 1,
    address: '0x2260FAC5E5542a773Aa44fBCfeDf7C193bc2C599',
    name: 'Wrapped BTC',
    symbol: 'WBTC',
    category: 'Wrapped asset',
    note: 'Verified wrapped Bitcoin. Mint and burn are custodian-controlled, with no trading tax.',
    launchedAt: '2019-01-31',
  },
  {
    chainId: 1,
    address: '0x1f9840a85d5aF5bf1D1762F925BDADdC4201F984',
    name: 'Uniswap',
    symbol: 'UNI',
    category: 'Governance',
    note: 'Verified Uniswap governance token. Standard governance and upgrade powers exist, with no trading tax.',
    launchedAt: '2020-09-16',
  },
  {
    chainId: 1,
    address: '0x514910771AF9Ca656af840dff83E8264EcF986CA',
    name: 'ChainLink Token',
    symbol: 'LINK',
    category: 'Governance',
    note: 'Verified Chainlink token. The issuer keeps mint and upgrade powers, with no trading tax.',
    launchedAt: '2017-09-16',
  },
  {
    chainId: 1,
    address: '0x7Fc66500c84A76Ad7e9c93437bFc5Ac33E2DDaE9',
    name: 'Aave Token',
    symbol: 'AAVE',
    category: 'Governance',
    note: 'Verified Aave governance token. Standard governance and upgrade powers exist, with no trading tax.',
    launchedAt: '2020-10-01',
  },
  {
    chainId: 1,
    address: '0x6982508145454Ce325dDbE47a25d4ec3d2311933',
    name: 'Pepe',
    symbol: 'PEPE',
    category: 'Meme',
    note: 'Verified Ethereum meme token. Ownership is renounced and no trading tax was found.',
    launchedAt: '2023-04-14',
  },
];

const BASE_ASSETS: readonly BlueChipAsset[] = [
  {
    chainId: 8453,
    address: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913',
    name: 'USD Coin',
    symbol: 'USDC',
    category: 'Stablecoin',
    note: 'Verified stablecoin issued by Circle. The issuer keeps standard regulatory freeze and mint controls, but there are zero trading restrictions.',
    launchedAt: '2023-08-09',
  },
  {
    chainId: 8453,
    address: '0xd9aAEc86B65D86f6A7B5B1b0c42FFA531710b6CA',
    name: 'USD Base Coin',
    symbol: 'USDbC',
    category: 'Stablecoin',
    note: 'Verified bridged USDC. Bridge and issuer controls exist, with no trading tax.',
    launchedAt: '2023-08-09',
  },
  {
    chainId: 8453,
    address: '0x4200000000000000000000000000000000000006',
    name: 'Wrapped Ether',
    symbol: 'WETH',
    category: 'Wrapped asset',
    note: 'Verified canonical Base wrapped ETH. Mint and burn follow deposits, with no admin freeze and no trading tax.',
    launchedAt: '2023-08-09',
  },
  {
    chainId: 8453,
    address: '0x2Ae3F1Ec7F1F5012CFEab0185bfc7aa3cf0DEc22',
    name: 'Coinbase Wrapped Staked ETH',
    symbol: 'cbETH',
    category: 'Wrapped asset',
    note: 'Verified Coinbase staked ETH. The issuer keeps standard mint, pause and upgrade controls, with no trading tax.',
    launchedAt: '2023-08-09',
  },
  {
    chainId: 8453,
    address: '0x940181a94A35A4569E4529A3CDfB74e38FD98631',
    name: 'Aerodrome',
    symbol: 'AERO',
    category: 'Governance',
    note: 'Verified Aerodrome governance token. Mint and voter-escrow controls exist, with no trading tax.',
    launchedAt: '2023-08-28',
  },
  {
    chainId: 8453,
    address: '0x532f27101965dd16442E59d40670FaF5eBB142E4',
    name: 'Brett',
    symbol: 'BRETT',
    category: 'Meme',
    note: 'Verified Base meme token. No owner and no trading tax were found.',
    launchedAt: '2024-02-01',
  },
];

const BSC_ASSETS: readonly BlueChipAsset[] = [
  {
    chainId: 56,
    address: '0xbb4CdB9CBd36B01bD1cBaEBF2De08d9173bc095c',
    name: 'Wrapped BNB',
    symbol: 'WBNB',
    category: 'Wrapped asset',
    note: 'Verified canonical wrapped BNB. Mint and burn follow deposits, with no admin freeze and no trading tax.',
    launchedAt: '2020-09-01',
  },
  {
    chainId: 56,
    address: '0x55d398326f99059fF775485246999027B3197955',
    name: 'Binance-Peg BSC-USD',
    symbol: 'USDT',
    category: 'Stablecoin',
    note: 'Verified Binance-Peg stablecoin. The issuer keeps standard mint and freeze controls, but there are zero trading taxes.',
    launchedAt: '2020-09-01',
  },
  {
    chainId: 56,
    address: '0x8AC76a51cc950d9822D68b83fE1Ad97B32Cd580d',
    name: 'Binance-Peg USD Coin',
    symbol: 'USDC',
    category: 'Stablecoin',
    note: 'Verified Binance-Peg stablecoin. The issuer keeps standard mint and freeze controls, but there are zero trading taxes.',
    launchedAt: '2021-04-01',
  },
  {
    chainId: 56,
    address: '0x0E09FaBB73Bd3Ade0a17ECC321fD13a19e81cE82',
    name: 'PancakeSwap Token',
    symbol: 'CAKE',
    category: 'Governance',
    note: 'Verified PancakeSwap governance token. Mint and farming controls exist, and transfers include a small deflationary burn.',
    launchedAt: '2020-09-01',
  },
];

export const BLUE_CHIP_ASSETS: Readonly<Record<number, readonly BlueChipAsset[]>> = {
  1: ETHEREUM_ASSETS,
  56: BSC_ASSETS,
  8453: BASE_ASSETS,
};

/** Exact-address lookup. The input is normalised to EIP-55 before comparison. */
export function findBlueChip(chainId: number, address: string): BlueChipAsset | null {
  const assets = BLUE_CHIP_ASSETS[chainId];
  if (!assets) return null;
  let normalized: Address;
  try {
    normalized = normalizeAddress(address);
  } catch {
    return null;
  }
  return assets.find((asset) => asset.address === normalized) ?? null;
}

export function listBlueChipAssets(chainId: number): readonly BlueChipAsset[] {
  return BLUE_CHIP_ASSETS[chainId] ?? [];
}
