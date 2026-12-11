/**
 * Ethereum token search for the Token Analysis tab.
 *
 * Primary source: DexScreener search (fast, CORS enabled, has live liquidity).
 * Fallback: the Uniswap default token list on jsDelivr (covers majors such as
 * USDC and UNI that DexScreener's 30-pair search sometimes omits).
 */

const DEX_SEARCH_URL = 'https://api.dexscreener.com/latest/dex/search?q=';
const DEX_TOKEN_URL = 'https://api.dexscreener.com/latest/dex/tokens/';
const TOKEN_LIST_URL =
  'https://cdn.jsdelivr.net/npm/@uniswap/default-token-list@latest/build/uniswap-default.tokenlist.json';

const DEX_LABELS = {
  uniswap: 'Uniswap',
  sushiswap: 'SushiSwap',
  pancakeswap: 'PancakeSwap',
  curve: 'Curve',
  balancer: 'Balancer',
  maverick: 'Maverick',
  woofi: 'WOO',
  dodo: 'DODO',
  shibaswap: 'ShibaSwap'
};

let tokenListPromise = null;

export function isEthereumAddress(value) {
  return /^0x[0-9a-fA-F]{40}$/.test(String(value || '').trim());
}

/** Start the token-list download early; repeated calls share the same promise. */
export function loadTokenList() {
  if (!tokenListPromise) {
    tokenListPromise = fetchJson(TOKEN_LIST_URL, undefined, 6000)
      .then((payload) => {
        const tokens = Array.isArray(payload && payload.tokens) ? payload.tokens : [];
        return tokens
          .filter((token) => token && Number(token.chainId) === 1 && isEthereumAddress(token.address))
          .map((token) => ({
            address: token.address,
            name: cleanText(token.name),
            symbol: cleanText(token.symbol),
            decimals: Number.isInteger(token.decimals) ? token.decimals : null,
            listed: true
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
 * Search Ethereum tokens by name or symbol. Returns at most eight ranked
 * candidates, enriched with the best DexScreener pair when available.
 */
export async function searchTokens(query, options = {}) {
  const text = String(query || '').trim();
  if (text.length < 2 || isEthereumAddress(text)) return [];
  const signal = options.signal;
  const lowered = text.toLowerCase();

  const [dexResult, listResult] = await Promise.allSettled([
    searchDex(lowered, signal),
    withSoftTimeout(loadTokenList(), 1800)
  ]);

  const dexItems = dexResult.status === 'fulfilled' ? dexResult.value : [];
  const listItems = (listResult.status === 'fulfilled' ? listResult.value : [])
    .filter((token) => matches(token, lowered))
    .slice(0, 24);

  const merged = new Map();
  for (const item of [...dexItems, ...listItems]) {
    const key = item.address.toLowerCase();
    const current = merged.get(key);
    if (!current) {
      merged.set(key, { ...item });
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
  await Promise.allSettled(localOnly.map((item) => enrichFromTokenEndpoint(item, signal)));

  return [...merged.values()]
    .map((item) => ({ item, score: rank(item, lowered) }))
    .sort((a, b) => b.score - a.score
      || (b.item.liquidityUsd ?? -1) - (a.item.liquidityUsd ?? -1)
      || a.item.symbol.localeCompare(b.item.symbol))
    .slice(0, 8)
    .map(({ item }) => item);
}

async function searchDex(query, signal) {
  const payload = await fetchJson(DEX_SEARCH_URL + encodeURIComponent(query), signal, 3000);
  const pairs = Array.isArray(payload && payload.pairs) ? payload.pairs : [];
  const found = new Map();

  for (const pair of pairs) {
    if (!pair || pair.chainId !== 'ethereum') continue;
    for (const side of [pair.baseToken, pair.quoteToken]) {
      if (!side || !isEthereumAddress(side.address) || !matches(side, query)) continue;
      const key = side.address.toLowerCase();
      let item = found.get(key);
      if (!item) {
        item = {
          address: side.address,
          name: cleanText(side.name),
          symbol: cleanText(side.symbol),
          decimals: null,
          listed: false,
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

async function enrichFromTokenEndpoint(item, signal) {
  const payload = await fetchJson(DEX_TOKEN_URL + encodeURIComponent(item.address), signal, 2200);
  const pairs = Array.isArray(payload && payload.pairs) ? payload.pairs : [];
  for (const pair of pairs) {
    if (!pair || pair.chainId !== 'ethereum') continue;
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
