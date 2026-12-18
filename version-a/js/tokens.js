/** ERC-20, BEP-20, TRC-20 and SPL token metadata with a small session cache. */

import { EVM_CHAINS } from './config.js';
import { getJson, rpc, solanaRpc } from './rpc.js';
import { h2b, b2h } from './utils.js';
import { state } from './state.js';

const KNOWN_TOKENS = {
  '1:0xdac17f958d2ee523a2206206994597c13d831ec7': ['USDT', 6],
  '1:0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48': ['USDC', 6],
  '1:0x6b175474e89094c44da98b954eedeac495271d0f': ['DAI', 18],
  '1:0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2': ['WETH', 18],
  '1:0x2260fac5e5542a773aa44fbcfedf7c193bc2c599': ['WBTC', 8],
  '1:0x514910771af9ca656af840dff83e8264ecf986ca': ['LINK', 18],
  '1:0x1f9840a85d5af5bf1d1762f925bdaddc4201f984': ['UNI', 18],
  '56:0x55d398326f99059ff775485246999027b3197955': ['USDT', 18],
  '56:0x8ac76a51cc950d9822d68b83fe1ad97b32cd580d': ['USDC', 18],
  '56:0xe9e7cea3dedca5984780bafc599bd69add087d56': ['BUSD', 18],
  '56:0xbb4cdb9cbd36b01bd1cbaebf2de08d9173bc095c': ['WBNB', 18],
  '56:0x0e09fabb73bd3ade0a17ecc321fd13a19e81ce82': ['CAKE', 18],
  '56:0x7130d2a12b9bcbfae4f2634d864a1ee1ce3ead9c': ['BTCB', 18],
  '137:0x3c499c542cef5e3811e1192ce70d8cc03d5c3359': ['USDC', 6],
  '137:0xc2132d05d31c914a87c6611c10748aeb04b58e8f': ['USDT', 6],
  '8453:0x833589fcd6edb6e08f4c7c32d4f71b54bda02913': ['USDC', 6],
  '42161:0xaf88d065e77c8cc2239327c5edb3a432268e5831': ['USDC', 6],
  '43114:0xb97ef9ef8734c71904d8002f8b6bc66dd9c48a6e': ['USDC', 6],
  'tron:TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t': ['USDT', 6],
  'tron:TEkxiTehnzSmSe2XqrBj4w32RUN966rdz8': ['USDC', 6],
  'sol:EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v': ['USDC', 6],
  'sol:Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB': ['USDT', 6],
  'sol:So11111111111111111111111111111111111111112': ['WSOL', 9],
  'sol:DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263': ['BONK', 5]
};

function tokenKey(chainId, address) {
  const chain = String(chainId).toLowerCase();
  const normalizedAddress = chain === 'tron' || chain === 'sol'
    ? String(address || '')
    : String(address || '').toLowerCase();
  return chain + ':' + normalizedAddress;
}

function knownToken(chainId, address) {
  const token = KNOWN_TOKENS[tokenKey(chainId, address)];
  return token ? { sym: token[0], dec: token[1], src: 'known token list' } : null;
}

function cachedToken(chainId, address) {
  return state.tokenMeta[tokenKey(chainId, address)] || knownToken(chainId, address) || null;
}

function rememberToken(chainId, address, symbol, decimals, source) {
  const token = {
    sym: String(symbol || ''),
    dec: Number(decimals),
    src: source || 'lookup'
  };
  state.tokenMeta[tokenKey(chainId, address)] = token;
  return token;
}

function decodeAbiString(value) {
  const bytes = h2b((value || '').replace(/^0x/i, ''));
  if (bytes.length >= 64) {
    try {
      const offset = Number(BigInt('0x' + (b2h(bytes.slice(0, 32)) || '0')));
      if (offset + 32 <= bytes.length) {
        const length = Number(BigInt('0x' + (b2h(bytes.slice(offset, offset + 32)) || '0')));
        if (offset + 32 + length <= bytes.length) {
          return new TextDecoder().decode(bytes.slice(offset + 32, offset + 32 + length))
            .replace(/\u0000+/g, '')
            .trim();
        }
      }
    } catch (error) {
      // Fall through to the bytes32 form.
    }
  }
  return new TextDecoder().decode(bytes).replace(/\u0000+/g, '').trim();
}

export async function evmTokenMeta(chainId, address) {
  const cached = cachedToken(chainId, address);
  if (cached) return cached;
  const chain = EVM_CHAINS[chainId];
  if (!chain) return null;
  try {
    const [symbolResult, decimalsResult] = await Promise.all([
      rpc(chain.rpcs, 'eth_call', [{ to: address, data: '0x95d89b41' }, 'latest']),
      rpc(chain.rpcs, 'eth_call', [{ to: address, data: '0x313ce567' }, 'latest'])
    ]);
    const symbol = decodeAbiString(symbolResult || '');
    const decimals = Number(BigInt(decimalsResult || '0x0'));
    if (!symbol || !Number.isFinite(decimals) || decimals > 36) return null;
    return rememberToken(chainId, address, symbol.slice(0, 24), decimals, 'symbol()/decimals() call');
  } catch (error) {
    return null;
  }
}

export async function tronTokenMeta(address) {
  const cached = cachedToken('tron', address);
  if (cached) return cached;

  const call = async selector => {
    const result = await getJson('https://api.trongrid.io/wallet/triggerconstantcontract', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        owner_address: address,
        contract_address: address,
        function_selector: selector,
        parameter: '',
        visible: true
      })
    });
    const value = result && result.constant_result && result.constant_result[0];
    return value ? '0x' + String(value).replace(/^0x/i, '') : null;
  };

  try {
    const [symbolResult, decimalsResult] = await Promise.all([call('symbol()'), call('decimals()')]);
    const symbol = symbolResult ? decodeAbiString(symbolResult) : '';
    const decimals = decimalsResult ? Number(BigInt(decimalsResult)) : NaN;
    if (symbol && Number.isFinite(decimals) && decimals <= 36) {
      return rememberToken('tron', address, symbol.slice(0, 24), decimals, 'symbol()/decimals() call');
    }
  } catch (error) {
    // Rate limited or the contract has no ABI.
  }
  return null;
}

export async function solMintMeta(mint) {
  const cached = cachedToken('sol', mint);
  if (cached) return cached;
  try {
    const result = await solanaRpc('getAccountInfo', [mint, { encoding: 'jsonParsed' }]);
    const info = result && result.value && result.value.data && result.value.data.parsed && result.value.data.parsed.info;
    if (info && info.decimals != null) {
      return rememberToken('sol', mint, '', Number(info.decimals), 'mint account');
    }
  } catch (error) {
    // Rate limited.
  }
  return null;
}

