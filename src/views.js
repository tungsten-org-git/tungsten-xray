/** Detail panels shown above the byte map after a transaction is decoded. */

import { EVM_CHAINS } from './config.js';
import {
  $,
  fieldRows,
  html,
  note,
  sectionTitle,
  showExtra,
  table
} from './dom.js';
import { decorateEvmSegments, describeEvmNetwork, evmChainIdFromSegments } from './evm.js';
import { RINGCT_TYPES, decodeMonero, decodeMoneroAddress } from './monero.js';
import {
  SOLANA_PROGRAM_NAMES,
  decodeSolana,
  decorateSolana,
  parseSolana,
  rewriteSolana,
  solInstructionKind
} from './solana.js';
import { state } from './state.js';
import { decodeTron } from './tron.js';
import { renderResults, showOutput } from './ui.js';
import {
  b2h,
  escapeHtml,
  findSegment,
  formatTimestamp,
  formatUnits,
  readUInt64LE,
  toBase64
} from './utils.js';

export function showEvmInfo(bytes) {
  const network = describeEvmNetwork(bytes);
  showExtra(
    '<h2>EVM transaction</h2>'
    + fieldRows([
      ['Network', network.name],
      ['Why this matters', 'The chain ID is covered by the signature, so a tx signed for one EVM chain (Ethereum = 1) cannot be replayed on another (BNB Smart Chain = 56). The byte layout is otherwise identical on all EVM chains.']
    ])
  );
}

/** Render an EVM byte map, then add token transfer text when the calldata is a known token call. */
export function renderEvm(bytes, segments, context) {
  renderResults(bytes, segments, context);
  const id = evmChainIdFromSegments(segments);
  if (!Number.isFinite(id) || !EVM_CHAINS[id]) return;

  decorateEvmSegments(segments, id)
    .then(changed => {
      if (changed && (context.gen == null || context.gen === state.generation)) {
        renderResults(bytes, segments, context);
      }
    })
    .catch(() => {});
}

export async function showTron(bytes, meta) {
  const generation = state.generation;
  const decoded = await decodeTron(bytes);
  if (generation !== state.generation) return;

  state.live = meta && meta.inf && meta.inf.fee != null ? { feeSun: meta.inf.fee } : null;
  renderResults(bytes, decoded.segments, { chain: 'tron', gen: generation });
  showOutput();

  const rows = [['TxID = SHA-256(raw_data)', decoded.id]];
  const amount = findSegment(decoded.segments, /^Token Transfer$/)
    || findSegment(decoded.segments, /^Amount$/)
    || findSegment(decoded.segments, /^Call Value$/);
  if (amount) rows.push(['Amount', amount]);

  if (meta && meta.tx) {
    if (meta.tx.txID && meta.tx.txID !== decoded.id) {
      rows.push(['WARNING', 'Computed TxID differs from the one the server reported']);
    }
    rows.push(
      ['Result', (meta.tx.ret && meta.tx.ret[0] && meta.tx.ret[0].contractRet) || 'unknown'],
      ['Signatures', String((meta.tx.signature || []).length)]
    );
  }

  const info = meta && meta.inf;
  if (info && info.id) {
    rows.push(
      ['Block', String(info.blockNumber)],
      ['Block time', formatTimestamp((info.blockTimeStamp || 0) / 1000)],
      ['Fee paid', ((info.fee || 0) / 1e6) + ' TRX'],
      ['Energy used', String((info.receipt && info.receipt.energy_usage_total) || 0)],
      ['Bandwidth used', String((info.receipt && info.receipt.net_usage) || 0)]
    );
  }

  showExtra(
    '<h2>Tron transaction</h2>'
    + fieldRows(rows)
    + note('Tron signs SHA-256 of the raw_data bytes, so the TxID can be recomputed locally from the hex alone.')
  );
}

function renderSolanaRewritePanel(bytes, decoded) {
  const options = [];
  const instructionMeta = {};

  decoded.ixs.forEach((instruction, index) => {
    const kind = solInstructionKind(instruction.prog, instruction.data);
    if (!kind) return;
    const metadata = decoded.ixMeta && decoded.ixMeta[index] ? decoded.ixMeta[index] : null;
    const decimals = kind.kind === 'sol'
      ? 9
      : (metadata && metadata.dec != null ? metadata.dec : (kind.dec != null ? kind.dec : null));
    const symbol = kind.kind === 'sol' ? 'SOL' : ((metadata && metadata.sym) || 'token units');
    instructionMeta[index] = { dec: decimals };
    const current = kind.kind === 'sol'
      ? formatUnits(readUInt64LE(instruction.data, 4).toString(), 9) + ' SOL'
      : decimals != null
        ? formatUnits(readUInt64LE(instruction.data, 1).toString(), decimals) + ' ' + symbol
        : readUInt64LE(instruction.data, 1) + ' raw units';
    options.push(
      '<option value="' + index + '">#' + index + ' '
      + escapeHtml(SOLANA_PROGRAM_NAMES[instruction.prog] || 'program') + ' transfer: '
      + escapeHtml(current) + '</option>'
    );
  });

  if (!options.length) {
    return note('No SOL or SPL token transfer instruction here, so there is no amount to rewrite.');
  }

  state.solTransaction = {
    bytes,
    hex: b2h(bytes),
    instructionMeta,
    signatureCount: parseSolana(bytes).sigs.length
  };

  return sectionTitle('Rewrite this transaction')
    + '<div class="inline-controls">'
    + '<select id="solIx" class="inline-control">' + options.join('') + '</select>'
    + '<input id="solAmt" class="inline-control amount" placeholder="New amount (optional)">'
    + '<input id="solTo" class="inline-control recipient" placeholder="New recipient key (optional)">'
    + '<button data-sol-rewrite>Rewrite</button>'
    + '</div>'
    + '<div id="solOut" class="sol-output"></div>'
    + note('The amount uses the unit shown in the list: SOL for a System transfer, the token decimals for an SPL transfer. A new recipient must be a base58 public key (for an SPL transfer it must be the token account, not the wallet). The rewrite clears all signatures, so the result is unsigned: sign it with the fee payer key, and expect a fresh blockhash, before you broadcast.');
}

function decimalToRaw(text, decimals) {
  const value = String(text).trim();
  if (!/^\d+(\.\d+)?$/.test(value)) throw new Error('Put the amount as a plain number, for example 0.5');
  const [whole, fraction = ''] = value.split('.');
  const places = decimals == null ? 0 : decimals;
  if (fraction.length > places) throw new Error('That amount has more than ' + places + ' decimal places');
  return BigInt(whole || '0') * (10n ** BigInt(places)) + BigInt(fraction.padEnd(places, '0') || '0');
}

export function runSolRewrite() {
  const output = $('solOut');
  const stored = state.solTransaction;
  if (!output || !stored) return;

  try {
    const index = Number(($('solIx') || {}).value || 0);
    const amountText = (($('solAmt') || {}).value || '').trim();
    const recipient = (($('solTo') || {}).value || '').trim();
    if (!amountText && !recipient) throw new Error('Put a new amount, a new recipient, or both.');

    const edit = { index };
    if (amountText) {
      const decimals = stored.instructionMeta[index] && stored.instructionMeta[index].dec != null
        ? stored.instructionMeta[index].dec
        : 0;
      edit.amount = decimalToRaw(amountText, decimals);
    }
    if (recipient) edit.recipient = recipient;

    const rewritten = rewriteSolana(stored.bytes, edit);
    output.innerHTML = fieldRows([
      ['Original size', stored.bytes.length + ' bytes'],
      ['New size', rewritten.length + ' bytes'],
      ['Signature state', 'cleared: all ' + stored.signatureCount + ' signature(s) are zero bytes'],
      ['Base64 (unsigned)', html('<span class="user-select-all">' + escapeHtml(toBase64(rewritten)) + '</span>')],
      ['Hex (unsigned)', html('<span class="user-select-all break-all">' + escapeHtml(b2h(rewritten)) + '</span>')]
    ]) + note('Nothing is signed or sent here. Sign this message with the fee payer key before you broadcast it.');
  } catch (error) {
    output.innerHTML = '<div class="field-val error-text">' + escapeHtml(error.message) + '</div>';
  }
}

export async function showSolana(bytes, rpcResult) {
  const generation = state.generation;
  if (generation !== state.generation) return;

  const fee = rpcResult && rpcResult.meta && rpcResult.meta.fee != null ? rpcResult.meta.fee : null;
  state.live = fee != null
    ? { feeLamports: fee, status: rpcResult.meta && rpcResult.meta.err ? 'failed' : 'success' }
    : null;

  const decoded = decodeSolana(bytes);
  renderResults(bytes, decoded.segs, { chain: 'sol', gen: generation });
  showOutput();

  try {
    const changed = await decorateSolana(bytes, decoded);
    if (changed && generation === state.generation) {
      renderResults(bytes, decoded.segs, { chain: 'sol', gen: generation });
    }
  } catch (error) {
    // Amounts stay in raw units.
  }
  if (generation !== state.generation) return;

  const rewritePanel = renderSolanaRewritePanel(bytes, decoded);
  if (!rpcResult) {
    showExtra(
      '<h2>Solana transaction</h2>'
      + note('Decoded from raw bytes only. Paste the signature to also see fee, status and balance changes.')
      + rewritePanel
    );
    return;
  }

  const hasMeta = !!rpcResult.meta;
  const meta = rpcResult.meta || {};
  const name = index => decoded.keys[index] ? decoded.keys[index] : 'lookup-table account #' + (index - decoded.keys.length);
  const changes = [];
  (meta.postBalances || []).forEach((balance, index) => {
    const delta = balance - (meta.preBalances || [])[index];
    if (delta) changes.push([name(index), (delta > 0 ? '+' : '') + (delta / 1e9).toFixed(9) + ' SOL']);
  });

  const tokenChanges = [];
  const previous = meta.preTokenBalances || [];
  (meta.postTokenBalances || []).forEach(entry => {
    const before = previous.find(item => item.accountIndex === entry.accountIndex && item.mint === entry.mint);
    const delta = Number(entry.uiTokenAmount.uiAmountString) - Number(before ? before.uiTokenAmount.uiAmountString : 0);
    if (delta) tokenChanges.push([entry.owner || name(entry.accountIndex), entry.mint, (delta > 0 ? '+' : '') + delta]);
  });

  showExtra(
    '<h2>Solana transaction</h2>'
    + fieldRows([
      ['Status', hasMeta ? (meta.err ? 'Failed: ' + JSON.stringify(meta.err) : 'Success') : 'Not returned by the RPC'],
      ['Slot', String(rpcResult.slot)],
      ['Block time', formatTimestamp(rpcResult.blockTime)],
      ['Fee', hasMeta && meta.fee != null ? formatUnits(String(meta.fee), 9) + ' SOL' : 'Not returned by the RPC'],
      ['Compute units used', meta.computeUnitsConsumed != null ? String(meta.computeUnitsConsumed) : '—'],
      ['Fee payer', decoded.keys[0]]
    ])
    + sectionTitle('SOL balance changes')
    + (changes.length ? table(['Account', 'Change'], changes) : note('none'))
    + (tokenChanges.length ? sectionTitle('Token balance changes') + table(['Owner', 'Mint', 'Change'], tokenChanges) : '')
    + rewritePanel
  );
}

function moneroPanel(facts, size) {
  const rings = facts.inputs.filter(input => !input.coinbase);
  const outputCount = facts.outputs.length;
  const shortKey = value => escapeHtml(value.slice(0, 20)) + '…';

  const visible = [
    ['Shape', `${facts.inputs.length} input(s), ${outputCount} output(s)${outputCount === 2 ? '. The standard "payment + change" shape: a fingerprint of normal wallet behaviour.' : ''}`],
    rings.length ? ['Ring size', `${[...new Set(rings.map(input => input.ringN))].join(', ')}. The real sender is one of these candidates. All candidates (and their histories) are public.`] : null,
    rings.length ? ['Ring spread', html(rings.map((input, index) => `Input #${index}: indices ${input.abs[0]} … ${input.abs[input.abs.length - 1]}. Youngest member: ${input.abs[input.abs.length - 1]}`).join('<br>') + '<br><span style="color:var(--muted)">Published research ("guess the newest member") showed the youngest ring member is statistically over-represented as the real spend. Newer decoy selection reduced but did not eliminate that bias.</span>')] : null,
    rings.length ? ['Key images', html(rings.map(input => shortKey(input.keyImage)).join('<br>') + '<br><span style="color:var(--muted)">One per spent output; reveals "this output is now spent", not who spent it.</span>')] : null,
    facts.fee != null ? ['Fee (plaintext)', `${(Number(facts.fee) / 1e12).toFixed(12)} XMR${size ? ` ≈ ${Math.round(Number(facts.fee) / size).toLocaleString()} piconero/byte. Wallet software and priority choices leave characteristic fee patterns.` : ''}`] : null,
    ['Output keys', `${outputCount} one-time (stealth) key(s). They don't map to any address without the recipient's view key.`],
    facts.outputs.some(output => output.vt != null) ? ['View tags', 'Present: 1 byte per output so wallets can skip ~255/256 of outputs when scanning. Reveals nothing usable about the recipient by itself.'] : null,
    facts.txPub ? ['Tx public key R', facts.txPub] : null,
    facts.addPub ? ['Additional tx keys', `${facts.addPub}: the sender paid at least one subaddress (one extra key per output).`] : null,
    facts.pid ? ['Payment ID', facts.pid === 'plain' ? 'UNENCRYPTED payment ID: ties this tx to an invoice or service (deprecated).' : 'Encrypted 8-byte payment ID (wallets add a dummy one to 2-output txs so they blend in).'] : null,
    facts.unlock !== 0n ? ['Unlock time', String(facts.unlock) + ': unusual, so it stands out.'] : null,
    ['Tx format', `v${facts.version}${facts.rct != null ? ', RingCT ' + (RINGCT_TYPES[facts.rct] || facts.rct) : ''}, ${size} bytes, ${facts.extraLen} extra bytes. Narrows the wallet version era.`],
    ['Not in the bytes, still observable', 'Block time, mempool arrival time, and the broadcasting node\'s IP address (mitigated by Dandelion++, Tor or I2P).']
  ];

  const hidden = [
    ['Amounts', 'Hidden in Pedersen commitments with range proofs. Only the fee is plaintext.'],
    ['Recipient address', 'Never on-chain; only a one-time stealth key per output.'],
    ['Which input is real', 'Hidden among the ring decoys (but see "Ring spread").'],
    ['Sender identity / balance / history', 'No address exists to look up; wallet balances are not visible on-chain.']
  ];

  return '<h2>Monero: what an observer can see vs. what is hidden</h2>'
    + sectionTitle('Visible on-chain')
    + fieldRows(visible)
    + sectionTitle('Hidden')
    + fieldRows(hidden)
    + note('Fair summary: Monero hides amounts, receivers and the exact sender by default, which Bitcoin, Ethereum, Tron and Solana do not. But the sender anonymity set is only the ring (16 today), and the metadata above is public, so analysts get statistical hints, not a direct readout. The trade-off is probabilistic privacy, not absolute.');
}

export function showMonero(bytes) {
  const decoded = decodeMonero(bytes);
  renderResults(bytes, decoded.segs, { chain: 'xmr' });
  showOutput();
  showExtra(moneroPanel(decoded.facts, bytes.length));
}

export function showMoneroAddress(address) {
  const decoded = decodeMoneroAddress(address);
  const integrated = decoded.length === 77;
  const networks = {
    18: 'Mainnet, standard address',
    19: 'Mainnet, integrated address',
    42: 'Mainnet, subaddress',
    53: 'Testnet, standard',
    54: 'Testnet, integrated',
    63: 'Testnet, subaddress',
    24: 'Stagenet, standard',
    25: 'Stagenet, integrated',
    36: 'Stagenet, subaddress'
  };

  showExtra(
    '<h2>Monero address</h2>'
    + fieldRows([
      ['Type', networks[decoded[0]] || 'unknown network byte ' + decoded[0]],
      ['Public spend key', b2h(decoded.slice(1, 33))],
      ['Public view key', b2h(decoded.slice(33, 65))],
      integrated ? ['Embedded payment ID', b2h(decoded.slice(65, 73))] : null,
      ['Checksum (4 bytes)', b2h(decoded.slice(-4)) + ' (not verified here; that needs Keccak-256)']
    ])
    + sectionTitle('Wallet analysis')
    + fieldRows([
      ['Balance, history, counterparties', 'Not available to anyone. Monero outputs go to one-time stealth keys, so nothing on-chain is tied to this address.'],
      ['Who can see incoming payments', 'Only someone holding the private view key (they can scan the chain for outputs addressed to it).'],
      ['Who can see outgoing payments', 'Even with the view key, spends are not identifiable on their own; the private spend key or exported key images are needed.']
    ])
    + note('This is the one chain here where "paste an address, see its activity" is deliberately impossible. To inspect a payment, paste a tx hash or raw tx hex instead.')
  );
}
