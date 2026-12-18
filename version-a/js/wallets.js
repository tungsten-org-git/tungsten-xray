/** Wallet address lookups and account overviews. */

import { EVM_CHAINS, SOLANA_PROGRAMS } from './config.js';
import {
  fieldRows,
  html,
  note,
  sectionTitle,
  showExtra,
  table,
  txLink
} from './dom.js';
import { getJson, rpc, solanaRpc } from './rpc.js';
import { state } from './state.js';
import {
  escapeHtml,
  formatTimestamp,
  h2b,
  tronBase58
} from './utils.js';

export async function lookupBitcoinWallet(address) {
  const generation = state.generation;
  let info;
  let transactions;
  let lastError;

  for (const base of ['https://mempool.space/api', 'https://blockstream.info/api']) {
    try {
      [info, transactions] = await Promise.all([
        getJson(`${base}/address/${address}`),
        getJson(`${base}/address/${address}/txs`)
      ]);
      break;
    } catch (error) {
      lastError = error;
    }
  }
  if (!info) throw new Error('Bitcoin address lookup failed: ' + (lastError && lastError.message));

  const chainStats = info.chain_stats;
  const mempoolStats = info.mempool_stats;
  const btc = satoshis => (satoshis / 1e8).toFixed(8) + ' BTC';
  const received = chainStats.funded_txo_sum + mempoolStats.funded_txo_sum;
  const sent = chainStats.spent_txo_sum + mempoolStats.spent_txo_sum;
  const transactionCount = chainStats.tx_count + mempoolStats.tx_count;
  const fundedCount = chainStats.funded_txo_count + mempoolStats.funded_txo_count;
  const utxos = fundedCount - chainStats.spent_txo_count - mempoolStats.spent_txo_count;
  const addressType = /^bc1p/i.test(address)
    ? 'P2TR (Taproot)'
    : /^bc1q/i.test(address)
      ? (address.length > 50 ? 'P2WSH (SegWit script hash)' : 'P2WPKH (native SegWit)')
      : address[0] === '3'
        ? 'P2SH (wrapped SegWit or multisig)'
        : 'P2PKH (legacy)';

  const counterparties = {};
  const rows = [];
  for (const transaction of transactions) {
    const inputValue = transaction.vin.reduce((sum, input) => (
      sum + (input.prevout && input.prevout.scriptpubkey_address === address ? input.prevout.value : 0)
    ), 0);
    const outputValue = transaction.vout.reduce((sum, output) => (
      sum + (output.scriptpubkey_address === address ? output.value : 0)
    ), 0);

    (inputValue
      ? transaction.vout.map(output => output.scriptpubkey_address)
      : transaction.vin.map(input => input.prevout && input.prevout.scriptpubkey_address)
    ).forEach(other => {
      if (other && other !== address) counterparties[other] = (counterparties[other] || 0) + 1;
    });

    const net = outputValue - inputValue;
    rows.push([
      txLink(transaction.txid, 'btc'),
      inputValue ? (outputValue ? 'sent (change back to self)' : 'sent') : 'received',
      (net >= 0 ? '+' : '') + (net / 1e8).toFixed(8),
      transaction.status.confirmed ? formatTimestamp(transaction.status.block_time) : 'unconfirmed',
      `${transaction.vin.length} in / ${transaction.vout.length} out`
    ]);
  }

  const top = Object.entries(counterparties).sort((left, right) => right[1] - left[1]).slice(0, 5);
  if (generation !== state.generation) return;

  showExtra(
    '<h2>Bitcoin wallet</h2>'
    + fieldRows([
      ['Address type', addressType],
      ['Balance', btc(received - sent)],
      ['Total received', btc(received)],
      ['Total sent', btc(sent)],
      ['Transactions', String(transactionCount)],
      ['Unspent outputs (UTXOs)', String(utxos)],
      ['Address reuse', fundedCount > 1
        ? `Yes: funded ${fundedCount} separate times. Reuse lets anyone link all of those payments to one owner.`
        : 'No (funded once)'],
      ['Activity profile', transactionCount === 0
        ? 'No history'
        : transactionCount > 5000
          ? 'Very high volume: likely an exchange, pool or payment service (heuristic)'
          : sent === 0
            ? 'Receive-only so far (never spent)'
            : 'Normal wallet-like activity'],
      ['History shown', transactions.length >= transactionCount ? 'complete' : `latest ${transactions.length} of ${transactionCount}`],
      ['Top counterparties (in shown txs)', top.length ? html(top.map(([value, count]) => `${escapeHtml(value)} ×${count}`).join('<br>')) : 'none']
    ])
    + sectionTitle('Recent transactions')
    + (rows.length ? table(['TxID', 'Direction', 'Net effect', 'Time', 'Shape'], rows) : note('none'))
    + note('Click a TxID to decode it. Net effect includes the miner fee when this address paid it.')
  );
}

export async function lookupEvmWallet(address) {
  const generation = state.generation;
  const results = await Promise.all([1, 56].map(async chainId => {
    const chain = EVM_CHAINS[chainId];
    try {
      const [balance, nonce, code] = await Promise.all([
        rpc(chain.rpcs, 'eth_getBalance', [address, 'latest']),
        rpc(chain.rpcs, 'eth_getTransactionCount', [address, 'latest']),
        rpc(chain.rpcs, 'eth_getCode', [address, 'latest'])
      ]);
      return {
        chain,
        row: [
          chain.name,
          (Number(BigInt(balance)) / 1e18).toFixed(6) + ' ' + chain.sym,
          String(parseInt(nonce, 16)),
          code && code !== '0x' ? 'Contract' : 'EOA (normal wallet)'
        ],
        nonce: parseInt(nonce, 16)
      };
    } catch (error) {
      return {
        chain,
        row: [chain.name, 'lookup failed: ' + error.message, '—', '—'],
        nonce: 0
      };
    }
  }));

  let blockscout = null;
  try {
    const [counters, transactions] = await Promise.all([
      getJson(`https://eth.blockscout.com/api/v2/addresses/${address}/counters`),
      getJson(`https://eth.blockscout.com/api/v2/addresses/${address}/transactions`)
    ]);
    blockscout = { counters, items: (transactions.items || []).slice(0, 15) };
  } catch (error) {
    // Optional history.
  }

  const onBothChains = results.every(result => result.nonce > 0);
  const normalized = address.toLowerCase();
  if (generation !== state.generation) return;

  showExtra(
    '<h2>EVM wallet (Ethereum + BNB Smart Chain)</h2>'
    + table(['Chain', 'Balance', 'Txs sent (nonce)', 'Type'], results.map(result => result.row))
    + fieldRows([
      ['Cross-chain footprint', onBothChains
        ? 'Has sent transactions on BOTH chains. The same key controls the same address everywhere, so that activity is publicly linkable.'
        : 'Sent transactions on at most one of the two chains checked.'],
      blockscout
        ? ['Ethereum totals (Blockscout)', `${blockscout.counters.transactions_count} transactions, ${blockscout.counters.token_transfers_count} token transfers`]
        : null
    ])
    + (blockscout
      ? sectionTitle('Recent Ethereum transactions')
        + table(['Tx', 'Dir', 'Value', 'Method', 'Time'], blockscout.items.map(transaction => [
          txLink(transaction.hash, 'eth'),
          transaction.from && transaction.from.hash.toLowerCase() === normalized ? 'out' : 'in',
          (Number(BigInt(transaction.value)) / 1e18).toFixed(6) + ' ETH',
          transaction.method || 'transfer',
          (transaction.timestamp || '').replace('T', ' ').slice(0, 19)
        ]))
      : '')
    + note('The nonce counts transactions this address has SENT. Plain RPC cannot list incoming transfers or BSC history; that needs an indexer. History shown comes from Blockscout (Ethereum only) when reachable.')
  );
}

export async function lookupTronWallet(address) {
  try {
    await renderTronGridWallet(address);
  } catch (error) {
    try {
      await renderTronScanWallet(address, error.message);
    } catch (fallbackError) {
      throw new Error('TronGrid: ' + error.message + ' · TronScan: ' + fallbackError.message);
    }
  }
}

async function renderTronGridWallet(address) {
  const generation = state.generation;
  const endpoint = 'https://api.trongrid.io/v1/accounts/' + address;
  const [accounts, transactions, transfers] = await Promise.all([
    getJson(endpoint),
    getJson(endpoint + '/transactions?limit=20').catch(() => null),
    getJson(endpoint + '/transactions/trc20?limit=20').catch(() => null)
  ]);

  const account = accounts.data && accounts.data[0];
  if (generation !== state.generation) return;
  if (!account) {
    showExtra('<h2>Tron wallet</h2>' + fieldRows([
      ['Status', 'Not activated on-chain (has never received TRX or tokens)']
    ]));
    return;
  }

  const normalize = async value => {
    if (!value) return '—';
    return /^41[0-9a-f]{40}$/i.test(value) ? tronBase58(h2b(value)) : value;
  };
  const knownTokens = { TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t: ['USDT', 6] };
  const ownerPermission = account.owner_permission;
  const keyCount = ownerPermission && ownerPermission.keys ? ownerPermission.keys.length : 1;
  const balances = (account.trc20 || []).slice(0, 8).map(entry => {
    const [contract, value] = Object.entries(entry)[0];
    const known = knownTokens[contract];
    return known
      ? `${known[0]}: ${(Number(value) / 10 ** known[1]).toLocaleString()}`
      : `${contract}: ${value} (raw units)`;
  });

  const rows = [];
  for (const transaction of (transactions && transactions.data) || []) {
    const contract = transaction.raw_data.contract[0];
    const value = contract.parameter.value;
    const from = await normalize(value.owner_address);
    const to = await normalize(value.to_address || value.contract_address);
    rows.push([
      txLink(transaction.txID, 'tron'),
      contract.type.replace('Contract', ''),
      from === address ? 'out' : 'in',
      value.amount != null
        ? (value.amount / 1e6) + ' TRX'
        : (value.call_value ? value.call_value / 1e6 + ' TRX' : '—'),
      to === address ? 'self/this wallet' : to,
      (transaction.ret && transaction.ret[0] && transaction.ret[0].contractRet) || '',
      formatTimestamp(transaction.block_timestamp / 1000)
    ]);
  }

  const flows = {};
  const transferRows = ((transfers && transfers.data) || []).map(transaction => {
    const decimals = Number(transaction.token_info.decimals);
    const amount = Number(transaction.value) / 10 ** decimals;
    const outgoing = transaction.from === address;
    const symbol = transaction.token_info.symbol;
    flows[symbol] = flows[symbol] || { in: 0, out: 0 };
    flows[symbol][outgoing ? 'out' : 'in'] += amount;
    return [
      txLink(transaction.transaction_id, 'tron'),
      symbol,
      outgoing ? 'out' : 'in',
      amount.toLocaleString(undefined, { maximumFractionDigits: 6 }),
      outgoing ? transaction.to : transaction.from,
      formatTimestamp(transaction.block_timestamp / 1000)
    ];
  });

  if (generation !== state.generation) return;
  showExtra(
    '<h2>Tron wallet</h2>'
    + fieldRows([
      ['Address', address],
      ['TRX balance', ((account.balance || 0) / 1e6).toLocaleString() + ' TRX'],
      ['Created', formatTimestamp((account.create_time || 0) / 1000)],
      ['Last operation', formatTimestamp((account.latest_opration_time || 0) / 1000)],
      ['Key setup', keyCount > 1 ? `${ownerPermission.threshold}-of-${keyCount} multisig` : 'single key'],
      ['Token balances (TRC20)', balances.length ? balances.join('  ·  ') : 'none'],
      Object.keys(flows).length
        ? ['Net flow in last 20 token transfers', Object.entries(flows).map(([symbol, flow]) =>
          `${symbol}: +${flow.in.toLocaleString()} / -${flow.out.toLocaleString()}`
        ).join('  ·  ')]
        : null
    ])
    + sectionTitle('Recent TRX / contract transactions')
    + (rows.length ? table(['TxID', 'Type', 'Dir', 'Value', 'Counterparty / contract', 'Result', 'Time'], rows) : note('none returned'))
    + sectionTitle('Recent TRC20 transfers')
    + (transferRows.length ? table(['TxID', 'Token', 'Dir', 'Amount', 'Counterparty', 'Time'], transferRows) : note('none returned'))
    + note('Click a TxID to decode it. Public TronGrid is rate-limited; if lists are empty, retry in a few seconds.')
  );
}

async function renderTronScanWallet(address, reason) {
  const generation = state.generation;
  const base = 'https://apilist.tronscanapi.com/api/';
  const [account, transactions, transfers] = await Promise.all([
    getJson(base + 'account?address=' + address),
    getJson(base + 'transaction?sort=-timestamp&count=true&limit=20&start=0&address=' + address).catch(() => null),
    getJson(base + 'token_trc20/transfers?limit=20&start=0&sort=-timestamp&relatedAddress=' + address).catch(() => null)
  ]);

  if (generation !== state.generation) return;
  if (!account || !account.address) {
    showExtra('<h2>Tron wallet</h2>' + fieldRows([
      ['Status', 'Not activated on-chain (has never received TRX or tokens)']
    ]));
    return;
  }

  const contractTypes = {
    1: 'Transfer', 2: 'TransferAsset', 4: 'Vote', 11: 'Freeze', 12: 'Unfreeze',
    13: 'Withdraw', 30: 'Deploy', 31: 'Contract call', 54: 'FreezeV2', 55: 'UnfreezeV2'
  };
  const balances = (account.trc20token_balances || []).slice(0, 8).map(token =>
    `${token.tokenAbbr || token.tokenId}: ${(Number(token.balance) / 10 ** (token.tokenDecimal || 0)).toLocaleString()}`
  );

  const rows = [];
  for (const transaction of (transactions && transactions.data) || []) {
    const outgoing = transaction.ownerAddress === address;
    const amount = transaction.contractData && transaction.contractData.amount;
    rows.push([
      txLink(transaction.hash, 'tron'),
      contractTypes[transaction.contractType] || String(transaction.contractType),
      outgoing ? 'out' : 'in',
      amount != null ? (Number(amount) / 1e6) + ' TRX' : '—',
      outgoing ? transaction.toAddress : transaction.ownerAddress,
      transaction.revert ? 'REVERT' : transaction.confirmed ? 'SUCCESS' : 'pending',
      formatTimestamp(transaction.timestamp / 1000)
    ]);
  }

  const flows = {};
  const transferRows = ((transfers && transfers.token_transfers) || []).map(transaction => {
    const decimals = Number(transaction.tokenInfo && transaction.tokenInfo.tokenDecimal) || 0;
    const amount = Number(transaction.quant) / 10 ** decimals;
    const outgoing = transaction.from_address === address;
    const symbol = (transaction.tokenInfo && transaction.tokenInfo.tokenAbbr) || 'TRC20';
    flows[symbol] = flows[symbol] || { in: 0, out: 0 };
    flows[symbol][outgoing ? 'out' : 'in'] += amount;
    return [
      txLink(transaction.transaction_id, 'tron'),
      symbol,
      outgoing ? 'out' : 'in',
      amount.toLocaleString(undefined, { maximumFractionDigits: 6 }),
      outgoing ? transaction.to_address : transaction.from_address,
      formatTimestamp(transaction.block_ts / 1000)
    ];
  });

  if (generation !== state.generation) return;
  showExtra(
    '<h2>Tron wallet</h2>'
    + fieldRows([
      ['Address', address],
      ['TRX balance', ((account.balance || 0) / 1e6).toLocaleString() + ' TRX'],
      ['Created', account.date_created ? formatTimestamp(account.date_created / 1000) : 'unknown'],
      ['Last operation', account.latest_operation_time ? formatTimestamp(account.latest_operation_time / 1000) : 'unknown'],
      ['Key setup', 'Not reported by TronScan'],
      ['Token balances (TRC20)', balances.length ? balances.join('  ·  ') : 'none'],
      Object.keys(flows).length
        ? ['Net flow in last 20 token transfers', Object.entries(flows).map(([symbol, flow]) =>
          `${symbol}: +${flow.in.toLocaleString()} / -${flow.out.toLocaleString()}`
        ).join('  ·  ')]
        : null
    ])
    + sectionTitle('Recent TRX / contract transactions')
    + (rows.length ? table(['TxID', 'Type', 'Dir', 'Value', 'Counterparty / contract', 'Result', 'Time'], rows) : note('none returned'))
    + sectionTitle('Recent TRC20 transfers')
    + (transferRows.length ? table(['TxID', 'Token', 'Dir', 'Amount', 'Counterparty', 'Time'], transferRows) : note('none returned'))
    + note('TronGrid failed (' + escapeHtml(reason) + '), so this data comes from TronScan. Click a TxID to decode it.')
  );
}

export async function lookupSolanaWallet(address) {
  const generation = state.generation;
  const tokenProgram = SOLANA_PROGRAMS.token;
  const [balance, account, signatures, tokens] = await Promise.all([
    solanaRpc('getBalance', [address]),
    solanaRpc('getAccountInfo', [address, { encoding: 'base64', dataSlice: { offset: 0, length: 0 } }]),
    solanaRpc('getSignaturesForAddress', [address, { limit: 25 }]),
    solanaRpc('getTokenAccountsByOwner', [
      address,
      { programId: tokenProgram },
      { encoding: 'jsonParsed' }
    ]).catch(() => null)
  ]);

  const value = account && account.value;
  const tokenValue = tokens && tokens.value;
  const accountType = !value
    ? 'No account on-chain (never funded, or closed)'
    : value.executable
      ? 'Executable program'
      : value.owner === SOLANA_PROGRAMS.system
        ? 'Normal wallet (System-owned)'
        : 'Data account owned by program ' + value.owner;

  if (generation !== state.generation) return;
  const failed = signatures.filter(signature => signature.err).length;
  const count = signatures.length;
  const span = count > 1 && signatures[0].blockTime && signatures[count - 1].blockTime
    ? signatures[0].blockTime - signatures[count - 1].blockTime
    : 0;
  const rate = span >= 3600
    ? `, about ${((count - 1) / span * 86400).toFixed(1)} tx/day recently`
    : (span > 0 ? ', all within one minute' : '');

  showExtra(
    '<h2>Solana wallet</h2>'
    + fieldRows([
      ['Address', address],
      ['SOL balance', (balance.value / 1e9).toLocaleString(undefined, { maximumFractionDigits: 9 }) + ' SOL'],
      ['Account type', accountType],
      ['SPL token accounts', tokenValue
        ? `${tokenValue.length} (${tokenValue.filter(token => token.account.data.parsed.info.tokenAmount.amount !== '0').length} with a balance)`
        : 'unavailable'],
      ['Recent activity', count
        ? `${count} latest signatures${count === 25 ? ' (more history exists)' : ''}, ${failed} failed${rate}`
        : 'no transactions'],
      count
        ? ['Latest / oldest shown', `${formatTimestamp(signatures[0].blockTime)}  /  ${formatTimestamp(signatures[count - 1].blockTime)}`]
        : null
    ])
    + sectionTitle('Recent transactions')
    + (count
      ? table(['Signature', 'Time', 'Status', 'Slot'], signatures.map(signature => [
        txLink(signature.signature, 'sol'),
        formatTimestamp(signature.blockTime),
        signature.err ? 'failed' : (signature.confirmationStatus || 'ok'),
        String(signature.slot)
      ]))
      : note('none'))
    + note('Click a signature to decode it. Public RPCs are rate-limited and only keep recent history.')
  );
}
