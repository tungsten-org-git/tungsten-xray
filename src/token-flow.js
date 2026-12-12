/**
 * "Live Token Flow & Whale Activity" card.
 *
 * The report and the PNG card render before this module runs. A slow or
 * rate-limited public RPC can only replace this card with a quiet note.
 */

import { shortAddress, text, tokenAmount } from './scanner-format.js';

const BADGES = {
  BUY: { icon: '🟢', label: 'DEX Buy', tone: 'buy' },
  SELL: { icon: '🔴', label: 'DEX Sell', tone: 'sell' },
  WHALE: { icon: '🐋', label: 'Top-10 Holder', tone: 'whale' },
  TRANSFER: { icon: '📦', label: 'Transfer', tone: 'move' }
};

const EXPLORERS = { 1: 'Etherscan', 56: 'BscScan', 8453: 'Basescan' };
const EXPLORER_BASES = { 1: 'https://etherscan.io', 56: 'https://bscscan.com', 8453: 'https://basescan.org' };

export function flowExplorerLabel(chainId) {
  return EXPLORERS[Number(chainId)] || 'Explorer';
}

export function flowExplorerBase(chainId) {
  return EXPLORER_BASES[Number(chainId)] || 'https://etherscan.io';
}

export function relativeTime(seconds) {
  if (seconds === null || seconds === undefined || seconds === '') return 'recent';
  const value = Number(seconds);
  if (!Number.isFinite(value) || value < 0) return 'recent';
  if (value < 45) return 'just now';
  if (value < 3_600) return `${Math.max(1, Math.round(value / 60))}m ago`;
  if (value < 86_400) return `${Math.round(value / 3_600)}h ago`;
  return `${Math.round(value / 86_400)}d ago`;
}

function percentText(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return '—';
  const places = number >= 10 ? 1 : 2;
  return number.toFixed(places).replace(/\.0+$/, '') + '%';
}

function amountText(raw, decimals, symbol) {
  const amount = tokenAmount(raw, decimals == null ? null : decimals);
  return amount + (symbol ? ' ' + symbol : '');
}

function txHash(value) {
  return /^0x[0-9a-fA-F]{64}$/.test(String(value || '')) ? String(value) : '';
}

export function renderTokenFlowLoading(slot) {
  if (!slot) return;
  slot.innerHTML = '<section class="token-flow is-loading" aria-live="polite">'
    + '<div class="flow-head"><h3>Live Token Flow &amp; Whale Activity</h3>'
    + '<span class="scanner-spinner" aria-hidden="true"></span>'
    + '<span class="muted-note">Reading recent Transfer logs…</span></div>'
    + '</section>';
}

export function renderTokenFlowUnavailable(slot, reason) {
  if (!slot) return;
  slot.innerHTML = '<section class="token-flow is-empty">'
    + '<div class="flow-head"><h3>Live Token Flow &amp; Whale Activity</h3>'
    + '<span class="flow-window">optional</span></div>'
    + '<p class="muted-note">Recent transfer logs are unavailable right now. '
    + escapeText(reason || 'The public RPC timed out or rate-limited the log query.')
    + ' The verdict above does not use this data.</p>'
    + '</section>';
}

function escapeText(value) {
  return text(value);
}

function summaryMarkup(lines) {
  return (lines || []).map((line) => {
    const alert = String(line).startsWith('⚠️');
    return '<p class="flow-verdict' + (alert ? ' flow-alert' : '') + '" data-copy="' + text(line) + '">' + text(line) + '</p>';
  }).join('');
}

function statCell(label, value, sub, tone = '') {
  return '<div class="flow-stat' + (tone ? ' tone-' + tone : '') + '">'
    + '<span class="flow-stat-label">' + text(label) + '</span>'
    + '<strong class="flow-stat-value" data-copy="' + text(value) + '">' + text(value) + '</strong>'
    + (sub ? '<span class="flow-stat-sub">' + text(sub) + '</span>' : '')
    + '</div>';
}

function rowMarkup(transfer, context) {
  const badge = BADGES[transfer.badge] || BADGES.TRANSFER;
  const hash = txHash(transfer.transactionHash);
  const link = hash
    ? '<a class="accent-link flow-tx" target="_blank" rel="noopener" href="'
      + flowExplorerBase(context.chainId) + '/tx/' + encodeURIComponent(hash)
      + '" title="Open this transfer on ' + flowExplorerLabel(context.chainId) + '">Tx ↗</a>'
    : '<span class="flow-tx muted">Tx</span>';
  const holder = transfer.holderRank ? ' · #' + transfer.holderRank : '';
  return '<li class="flow-row">'
    + '<span class="flow-badge tone-' + badge.tone + '">' + badge.icon + ' ' + text(badge.label) + holder + '</span>'
    + '<span class="flow-amount"><strong data-copy="' + text(amountText(transfer.amount, context.decimals, context.symbol)) + '">'
    + text(amountText(transfer.amount, context.decimals, context.symbol)) + '</strong>'
    + '<span>' + percentText(transfer.percentOfSupply) + ' of supply</span></span>'
    + '<span class="flow-route" title="' + text(transfer.from + ' to ' + transfer.to) + '">'
    + '<span class="copy-address" data-copy="' + text(transfer.from) + '" title="Click to copy ' + text(transfer.from) + '">'
    + text(shortAddress(transfer.from)) + '</span> → '
    + '<span class="copy-address" data-copy="' + text(transfer.to) + '" title="Click to copy ' + text(transfer.to) + '">'
    + text(shortAddress(transfer.to)) + '</span></span>'
    + '<span class="flow-age">~' + text(relativeTime(transfer.ageSeconds)) + '</span>'
    + link
    + '</li>';
}

/**
 * Paint a ready flow fact. `context` carries chainId, symbol and decimals from
 * the completed report so the amounts match the rest of the page.
 */
export function renderTokenFlow(slot, flow, context = {}) {
  if (!slot || !flow) return;
  if (flow.status !== 'READY') {
    renderTokenFlowUnavailable(slot, flow.reason);
    return;
  }

  const decimals = context.decimals == null ? null : Number(context.decimals);
  const symbol = context.symbol || '';
  const rows = Array.isArray(flow.largest) ? flow.largest : [];
  const analyzed = Number(flow.analyzedTransfers) || 0;
  const total = Number(flow.totalTransfers) || 0;
  const whale = flow.whaleMovedPercent;

  slot.innerHTML = '<section class="token-flow">'
    + '<div class="flow-head">'
    + '<h3>Live Token Flow &amp; Whale Activity</h3>'
    + '<span class="flow-window">last ' + Number(flow.windowBlocks || 0).toLocaleString('en-US') + ' blocks</span>'
    + '<span class="muted-note">' + Number(flow.fromBlock || 0).toLocaleString('en-US')
    + '–' + Number(flow.toBlock || 0).toLocaleString('en-US') + '</span>'
    + '</div>'
    + '<div class="flow-summary">' + summaryMarkup(flow.summary) + '</div>'
    + '<div class="flow-stats">'
    + statCell('Buy volume', flow.buyPercent == null ? '—' : percentText(flow.buyPercent), flow.buyCount + ' swaps', 'buy')
    + statCell('Sell volume', flow.sellPercent == null ? '—' : percentText(flow.sellPercent), flow.sellCount + ' swaps', 'sell')
    + statCell('Top-10 moved', whale == null ? '—' : percentText(whale), 'of total supply', flow.whaleAlert ? 'whale' : '')
    + '</div>'
    + (rows.length
      ? '<ol class="flow-list">' + rows.map((row) => rowMarkup(row, { chainId: context.chainId, decimals, symbol })).join('') + '</ol>'
      : '<p class="muted-note">No Transfer events in this window.</p>')
    + (total > analyzed
      ? '<p class="muted-note">Largest 5 of the newest ' + analyzed + ' transfers in this window (' + total
        + ' Transfer events in total).</p>'
      : '')
    + '<p class="muted-note flow-foot">Transfer logs from the public RPC. Buy and sell sides use the DEX pools found by this scan. '
    + 'Amounts are token units, not USD.</p>'
    + '</section>';
}
