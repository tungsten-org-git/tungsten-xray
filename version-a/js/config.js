/** Chain metadata shared by decoders, summaries and lookups. */

export const CHAIN_LABELS = {
  auto: 'Auto-detect chain',
  btc: 'Bitcoin',
  eth: 'Ethereum',
  bsc: 'BNB Smart Chain',
  tron: 'Tron',
  sol: 'Solana',
  xmr: 'Monero'
};

export const CHAIN_NAMES = {
  1: 'Ethereum',
  10: 'Optimism',
  56: 'BNB Smart Chain',
  97: 'BSC Testnet',
  100: 'Gnosis',
  137: 'Polygon',
  250: 'Fantom',
  324: 'zkSync Era',
  8453: 'Base',
  42161: 'Arbitrum One',
  43114: 'Avalanche C-Chain',
  59144: 'Linea',
  11155111: 'Sepolia (testnet)'
};

const NATIVE_TOKENS = {
  1: ['ETH', 18],
  10: ['ETH', 18],
  56: ['BNB', 18],
  97: ['tBNB', 18],
  100: ['xDAI', 18],
  137: ['POL', 18],
  250: ['FTM', 18],
  324: ['ETH', 18],
  1101: ['ETH', 18],
  8453: ['ETH', 18],
  42161: ['ETH', 18],
  43113: ['AVAX', 18],
  43114: ['AVAX', 18],
  59144: ['ETH', 18],
  534352: ['ETH', 18],
  84532: ['ETH', 18],
  11155111: ['ETH', 18],
  11155420: ['ETH', 18],
  421614: ['ETH', 18]
};

export const EVM_CHAINS = {
  1: {
    name: 'Ethereum',
    sym: 'ETH',
    rpcs: ['https://ethereum-rpc.publicnode.com', 'https://eth.drpc.org']
  },
  56: {
    name: 'BNB Smart Chain',
    sym: 'BNB',
    rpcs: ['https://bsc-rpc.publicnode.com', 'https://bsc-dataseed.binance.org', 'https://bsc.drpc.org']
  }
};

export const SOLANA_RPCS = [
  'https://solana-rpc.publicnode.com',
  'https://api.mainnet-beta.solana.com'
];

export const SOLANA_PROGRAMS = {
  system: '11111111111111111111111111111111',
  token: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA',
  token2022: 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb',
  computeBudget: 'ComputeBudget111111111111111111111111111111',
  memo: 'MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr'
};

export const LEGENDS = {
  btc: [
    ['var(--c-ver)', 'Version'],
    ['var(--c-flag)', 'SegWit Flag'],
    ['var(--c-in)', 'Inputs'],
    ['var(--c-out)', 'Outputs'],
    ['var(--c-wit)', 'Witness'],
    ['var(--c-lock)', 'Locktime'],
    ['var(--muted)', 'Extra bytes']
  ],
  evm: [
    ['var(--c-flag)', 'Tx Type'],
    ['var(--c-ver)', 'Chain ID'],
    ['var(--c-in)', 'Nonce, Fees, Gas'],
    ['var(--c-out)', 'To, Value, Calldata'],
    ['var(--c-wit)', 'Access List'],
    ['var(--c-lock)', 'Signature']
  ],
  tron: [
    ['var(--c-ver)', 'Block reference'],
    ['var(--c-flag)', 'Memo'],
    ['var(--c-in)', 'Contract'],
    ['var(--c-out)', 'Contract fields'],
    ['var(--c-lock)', 'Time & fee limit'],
    ['var(--muted)', 'Other']
  ],
  sol: [
    ['var(--c-ver)', 'Header'],
    ['var(--c-in)', 'Accounts'],
    ['var(--c-out)', 'Instructions'],
    ['var(--c-wit)', 'Signatures'],
    ['var(--c-lock)', 'Blockhash'],
    ['var(--muted)', 'Other']
  ],
  xmr: [
    ['var(--c-ver)', 'Version'],
    ['var(--c-in)', 'Inputs'],
    ['var(--c-out)', 'Outputs'],
    ['var(--c-flag)', 'Extra'],
    ['var(--c-wit)', 'RingCT'],
    ['var(--c-lock)', 'Unlock time']
  ]
};

export function nativeToken(chainId) {
  const token = NATIVE_TOKENS[Number(chainId)];
  return token ? { sym: token[0], dec: token[1] } : { sym: 'ETH', dec: 18 };
}

/* ---------- Bring-your-own RPC (BYOK) ---------- */
// Stored locally in the browser. When set, token scans use these endpoints and
// do not consume the 10 free daily hosted-RPC scans. Deep probes stay Pro.
export const BYOK_RPC_KEY = 'xray.rpc.v1';

function byokStorage(storage) {
  if (storage) return storage;
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null;
  }
}

/** List of custom RPC URLs saved on this device. */
export function getByokRpcs(storage) {
  const store = byokStorage(storage);
  if (!store) return [];
  try {
    const raw = store.getItem(BYOK_RPC_KEY);
    if (!raw) return [];
    let parsed = raw;
    try {
      parsed = JSON.parse(raw);
    } catch {
      // Older plain comma-separated value.
    }
    const list = Array.isArray(parsed) ? parsed : String(parsed).split(/[\s,]+/);
    return list.map(value => String(value || '').trim()).filter(value => /^https?:\/\//i.test(value));
  } catch {
    return [];
  }
}

/** Save custom RPC URLs. Pass an empty value to clear them. */
export function setByokRpcs(value, storage) {
  const store = byokStorage(storage);
  if (!store) return [];
  const list = (Array.isArray(value) ? value : String(value || '').split(/[\s,]+/))
    .map(item => String(item || '').trim())
    .filter(Boolean);
  try {
    if (list.length) store.setItem(BYOK_RPC_KEY, JSON.stringify(list));
    else store.removeItem(BYOK_RPC_KEY);
  } catch {
    // Private mode: the setting still applies for this page.
  }
  return list;
}

export function hasByokRpc(storage) {
  return getByokRpcs(storage).length > 0;
}

/** RPC list for an EVM chain: custom BYOK endpoints first, then the defaults. */
export function evmRpcs(chainId, storage) {
  const byok = getByokRpcs(storage);
  if (byok.length) return byok;
  return EVM_CHAINS[Number(chainId)]?.rpcs || [];
}
