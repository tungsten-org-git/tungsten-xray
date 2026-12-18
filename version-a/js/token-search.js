/**
 * Token search for the Token Analysis tab.
 *
 * Primary source: DexScreener search (fast, CORS enabled, has live liquidity).
 * Fallback: the Uniswap Labs default token list on jsDelivr, which contains
 * verified tokens for Ethereum and Base, plus a small Base curated list for
 * majors that a name search can otherwise miss.
 */

const DEX_SEARCH_URL = 'https://api.dexscreener.com/latest/dex/search?q=';
const DEX_TOKEN_URL = 'https://api.dexscreener.com/latest/dex/tokens/';
const TOKEN_LIST_URL =
  'https://cdn.jsdelivr.net/npm/@uniswap/default-token-list@latest/build/uniswap-default.tokenlist.json';

const CHAINS = {
  1: { dexChainId: 'ethereum', label: 'Ethereum', listChainId: 1 },
  56: { dexChainId: 'bsc', label: 'BNB Smart Chain', listChainId: 56 },
  8453: { dexChainId: 'base', label: 'Base', listChainId: 8453 }
};

/** Chains with a token search and quick presets in this UI. */
export const SEARCH_CHAIN_IDS = Object.keys(CHAINS).map(Number);

const BSC_CURATED = [
  {
    address: '0x55d398326f99059fF775485246999027B3197955',
    name: 'Binance-Peg BSC-USD',
    symbol: 'USDT',
    decimals: 18
  },
  {
    address: '0x0E09FaBB73Bd3Ade0a17ECC321fD13a19e81cE82',
    name: 'PancakeSwap Token',
    symbol: 'CAKE',
    decimals: 18
  },
  {
    address: '0xbb4CdB9CBd36B01bD1cBaEBF2De08d9173bc095c',
    name: 'Wrapped BNB',
    symbol: 'WBNB',
    decimals: 18
  },
  {
    address: '0x8AC76a51cc950d9822D68b83fE1Ad97B32Cd580d',
    name: 'Binance-Peg USD Coin',
    symbol: 'USDC',
    decimals: 18
  },
  {
    address: '0xe9e7CEA3DedcA5984780Bafc599bD69ADd087D56',
    name: 'Binance-Peg BUSD',
    symbol: 'BUSD',
    decimals: 18
  }
];

const BASE_CURATED = [
  {
    address: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913',
    name: 'USD Coin',
    symbol: 'USDC',
    decimals: 6
  },
  {
    address: '0x940181a94A35A4569E4529A3CDfB74e38FD98631',
    name: 'Aerodrome',
    symbol: 'AERO',
    decimals: 18
  },
  {
    address: '0x532f27101965dd16442E59d40670FaF5eBB142E4',
    name: 'Brett',
    symbol: 'BRETT',
    decimals: 18
  },
  {
    address: '0x4ed4E862860beD51a9570b96d89aF5E1B0Efefed',
    name: 'Degen',
    symbol: 'DEGEN',
    decimals: 18
  },
  {
    address: '0xcbb7c0000ab88b473b1f5afd9ef808440eed33bf',
    name: 'Coinbase Wrapped BTC',
    symbol: 'cbBTC',
    decimals: 8
  },
  {
    address: '0x4200000000000000000000000000000000000006',
    name: 'Wrapped Ether',
    symbol: 'WETH',
    decimals: 18
  }
];

const DEX_LABELS = {
  uniswap: 'Uniswap',
  'uniswap-v2': 'Uniswap V2',
  'uniswap-v3': 'Uniswap V3',
  sushiswap: 'SushiSwap',
  pancakeswap: 'PancakeSwap',
  'pancakeswap-v3': 'PancakeSwap V3',
  'pancakeswap-v2': 'PancakeSwap V2',
  aerodrome: 'Aerodrome',
  'aerodrome-slipstream': 'Slipstream',
  curve: 'Curve',
  balancer: 'Balancer',
  maverick: 'Maverick',
  woofi: 'WOO',
  dodo: 'DODO',
  shibaswap: 'ShibaSwap'
};

let tokenListPromise = null;

export function isEvmAddress(value) {
  return /^0x[0-9a-fA-F]{40}$/.test(String(value || '').trim());
}

/** Kept for callers written before the scanner supported Base. */
export const isEthereumAddress = isEvmAddress;

/** True when a chain has search and presets in this UI. */
export function supportsChain(chainId) {
  return Boolean(CHAINS[Number(chainId)]);
}

/**
 * Start the token-list download early; repeated calls share the same promise.
 * The Uniswap list is filtered per chain when the user searches.
 */
export function loadTokenList() {
  if (!tokenListPromise) {
    tokenListPromise = fetchJson(TOKEN_LIST_URL, undefined, 6000)
      .then((payload) => {
        const tokens = Array.isArray(payload && payload.tokens) ? payload.tokens : [];
        return tokens
          .filter((token) => token && SEARCH_CHAIN_IDS.includes(Number(token.chainId))
            && isEvmAddress(token.address))
          .map((token) => ({
            address: token.address,
            name: cleanText(token.name),
            symbol: cleanText(token.symbol),
            decimals: Number.isInteger(token.decimals) ? token.decimals : null,
            listed: true,
            chainId: Number(token.chainId)
          }));
      })
      .catch(() => {
        tokenListPromise = null;
        return [];
      });
  }
  return tokenListPromise;
}

/**
 * Search tokens by name or symbol on the selected chain. Returns at most eight
 * ranked candidates, enriched with the best DexScreener pair when available.
 */
export async function searchTokens(query, options = {}) {
  const text = String(query || '').trim();
  if (text.length < 2 || isEvmAddress(text)) return [];
  const chainId = supportsChain(options.chainId) ? Number(options.chainId) : 1;
  const chain = CHAINS[chainId];
  const signal = options.signal;
  const lowered = text.toLowerCase();

  const [dexResult, listResult] = await Promise.allSettled([
    searchDex(lowered, signal, chain),
    withSoftTimeout(loadTokenList(), 1800)
  ]);

  const dexItems = dexResult.status === 'fulfilled' ? dexResult.value : [];
  const listItems = (listResult.status === 'fulfilled' ? listResult.value : [])
    .filter((token) => token.chainId === chainId && matches(token, lowered))
    .slice(0, 24);
  const curatedSource = chainId === 8453 ? BASE_CURATED : chainId === 56 ? BSC_CURATED : [];
  const curated = curatedSource
    .filter((token) => matches(token, lowered))
    .map((token) => ({ ...token, listed: true, chainId }));

  const merged = new Map();
  for (const item of [...dexItems, ...listItems, ...curated]) {
    const key = item.address.toLowerCase();
    const current = merged.get(key);
    if (!current) {
      merged.set(key, { ...item, chainId });
      continue;
    }
    current.listed = current.listed || item.listed;
    current.symbol = current.symbol || item.symbol;
    current.name = current.name || item.name;
    current.decimals = current.decimals ?? item.decimals ?? null;
    if (item.liquidityUsd != null && (current.liquidityUsd == null || item.liquidityUsd > current.liquidityUsd)) {
      current.liquidityUsd = item.liquidityUsd;
      current.dex = item.dex;
    }
    current.pairCount = (current.pairCount || 0) + (item.pairCount || 0);
    current.marketUrl = current.marketUrl || item.marketUrl || null;
  }

  // The curated list has no prices. Enrich a few list-only matches so every
  // visible row can show a liquidity/DEX badge.
  const localOnly = [...merged.values()]
    .filter((item) => item.listed && item.liquidityUsd == null)
    .sort((a, b) => rank(b, lowered) - rank(a, lowered))
    .slice(0, 4);
  await Promise.allSettled(localOnly.map((item) => enrichFromTokenEndpoint(item, signal, chain)));

  return [...merged.values()]
    .map((item) => ({ item, score: rank(item, lowered) }))
    .sort((a, b) => b.score - a.score
      || (b.item.liquidityUsd ?? -1) - (a.item.liquidityUsd ?? -1)
      || a.item.symbol.localeCompare(b.item.symbol))
    .slice(0, 8)
    .map(({ item }) => item);
}

function chainLabel(chainId) {
  return (CHAINS[Number(chainId)] || CHAINS[1]).label;
}

async function searchDex(query, signal, chain) {
  const payload = await fetchJson(DEX_SEARCH_URL + encodeURIComponent(query), signal, 3000);
  const pairs = Array.isArray(payload && payload.pairs) ? payload.pairs : [];
  const found = new Map();

  for (const pair of pairs) {
    if (!pair || pair.chainId !== chain.dexChainId) continue;
    for (const side of [pair.baseToken, pair.quoteToken]) {
      if (!side || !isEvmAddress(side.address) || !matches(side, query)) continue;
      const key = side.address.toLowerCase();
      let item = found.get(key);
      if (!item) {
        item = {
          address: side.address,
          name: cleanText(side.name),
          symbol: cleanText(side.symbol),
          decimals: null,
          listed: false,
          chainId: chain.listChainId,
          liquidityUsd: null,
          dex: null,
          pairCount: 0,
          marketUrl: null
        };
        found.set(key, item);
      }
      applyPair(item, pair);
    }
  }
  return [...found.values()];
}

async function enrichFromTokenEndpoint(item, signal, chain) {
  const payload = await fetchJson(DEX_TOKEN_URL + encodeURIComponent(item.address), signal, 2200);
  const pairs = Array.isArray(payload && payload.pairs) ? payload.pairs : [];
  for (const pair of pairs) {
    if (!pair || pair.chainId !== chain.dexChainId) continue;
    for (const side of [pair.baseToken, pair.quoteToken]) {
      if (!side || !sameAddress(side.address, item.address)) continue;
      if (side.name) item.name = cleanText(side.name) || item.name;
      if (side.symbol) item.symbol = cleanText(side.symbol) || item.symbol;
      applyPair(item, pair);
    }
  }
}

function applyPair(item, pair) {
  const liquidity = Number(pair.liquidity && pair.liquidity.usd);
  item.pairCount = (item.pairCount || 0) + 1;
  if (Number.isFinite(liquidity) && liquidity >= 0
    && (item.liquidityUsd == null || liquidity > item.liquidityUsd)) {
    item.liquidityUsd = liquidity;
    item.dex = dexLabel(pair.dexId);
    item.marketUrl = typeof pair.url === 'string' ? pair.url : item.marketUrl;
  }
}

function matches(token, query) {
  const name = String(token.name || '').toLowerCase();
  const symbol = String(token.symbol || '').toLowerCase();
  return name.includes(query) || symbol.includes(query);
}

function rank(token, query) {
  const symbol = String(token.symbol || '').toLowerCase();
  const name = String(token.name || '').toLowerCase();
  let score = 0;
  if (symbol === query) score += 100;
  else if (symbol.startsWith(query)) score += 70;
  else if (symbol.includes(query)) score += 30;
  if (name === query) score += 90;
  else if (name.startsWith(query)) score += 50;
  else if (name.includes(query)) score += 25;
  // A curated listing is the strongest protection against a fake ticker clone.
  if (token.listed) score += 40;
  if (token.liquidityUsd != null) {
    score += Math.min(25, Math.log10(Math.max(1, token.liquidityUsd)) * 5);
  }
  return score;
}

function dexLabel(dexId) {
  const value = String(dexId || '').trim();
  if (!value) return 'DEX';
  return DEX_LABELS[value.toLowerCase()]
    || value.replace(/[-_]+/g, ' ').replace(/\b[a-z]/g, (letter) => letter.toUpperCase());
}

function sameAddress(a, b) {
  return String(a || '').toLowerCase() === String(b || '').toLowerCase();
}

function cleanText(value) {
  return String(value == null ? '' : value).replace(/\s+/g, ' ').trim();
}

function withSoftTimeout(promise, milliseconds) {
  return Promise.race([
    promise,
    new Promise((resolve) => {
      setTimeout(() => resolve([]), milliseconds);
    })
  ]);
}

async function fetchJson(url, signal, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const onAbort = () => controller.abort();
  if (signal) {
    if (signal.aborted) controller.abort();
    else signal.addEventListener('abort', onAbort, { once: true });
  }

  try {
    const response = await fetch(url, {
      signal: controller.signal,
      headers: { accept: 'application/json' }
    });
    if (!response.ok) throw new Error('Token search returned HTTP ' + response.status);
    return await response.json();
  } finally {
    clearTimeout(timer);
    if (signal) signal.removeEventListener('abort', onAbort);
  }
}

export function searchChainLabel(chainId) {
  return chainLabel(chainId);
}
