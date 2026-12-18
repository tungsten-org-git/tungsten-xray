/** Small, pure formatting helpers shared by the scanner report and live view. */

import { escapeHtml } from './utils.js';

export const text = value => escapeHtml(value == null ? '' : String(value));

export function shortAddress(address) {
  if (!address || address.length < 12) return address || '—';
  return address.slice(0, 6) + '…' + address.slice(-4);
}

export function percent(value, digits = 2) {
  return value == null || !Number.isFinite(Number(value)) ? '—' : Number(value).toFixed(digits) + '%';
}

export function usd(value) {
  if (value == null || !Number.isFinite(Number(value))) return '—';
  const number = Number(value);
  if (number >= 1e9) return '$' + (number / 1e9).toFixed(2) + 'B';
  if (number >= 1e6) return '$' + (number / 1e6).toFixed(2) + 'M';
  if (number >= 1e3) return '$' + (number / 1e3).toFixed(2) + 'K';
  return '$' + number.toFixed(2);
}

export function tokenAmount(raw, decimals) {
  if (raw == null) return '—';
  let value;
  try {
    value = BigInt(raw);
  } catch {
    return text(raw);
  }
  if (decimals == null) return value.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const base = 10n ** BigInt(decimals);
  const whole = value / base;
  const fraction = (value % base).toString().padStart(decimals, '0').slice(0, 4).replace(/0+$/, '');
  const wholeText = whole.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return fraction ? wholeText + '.' + fraction : wholeText;
}

export function taxText(bps) {
  if (bps == null) return 'not measured';
  return (bps / 100).toFixed(2) + '%';
}

export function durationText(milliseconds) {
  const seconds = Math.max(0, Number(milliseconds) || 0) / 1000;
  return seconds.toFixed(1) + ' s';
}

function decodeEntities(value) {
  return String(value)
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
}

/**
 * Plain text for a clipboard value. An address-cell or transaction link
 * carries its full value in data-copy/data-tx, so a row keeps the whole hash
 * or address instead of the shortened label the user sees.
 */
function plainValue(markup) {
  const source = String(markup);
  const explicit = source.match(/\bdata-copy="([^"]*)"/i);
  const transaction = source.match(/\bdata-tx="(0x[0-9a-fA-F]{64})"/);
  const value = explicit
    ? explicit[1]
    : transaction
      ? transaction[1]
      : source
        .replace(/<button\b[\s\S]*?<\/button>/gi, '')
        .replace(/<[^>]*>/g, '');
  return decodeEntities(value)
    .replace(/↗/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function rows(items) {
  return '<div class="scan-rows">' + items.filter(Boolean).map(item => {
    const value = plainValue(item[1]);
    return '<div class="scan-row"' + (value ? ' data-copy="' + text(value) + '"' : '') + '>'
      + '<span>' + text(item[0]) + '</span><span>' + item[1] + '</span></div>';
  }).join('') + '</div>';
}

export function metric(label, value, sub, tone) {
  return '<div class="metric-card tone-' + tone + '" data-copy="' + text(value) + '">'
    + '<div class="metric-label">' + text(label) + '</div>'
    + '<div class="metric-value">' + text(value) + '</div>'
    + '<div class="metric-sub">' + text(sub) + '</div>'
    + '</div>';
}

export function taxTone(bps) {
  if (bps == null) return 'neutral';
  if (bps >= 1000) return 'bad';
  if (bps > 0) return 'warn';
  return 'good';
}

export function lpHealth(pool) {
  if (pool.version === 'v3') {
    return {
      label: 'Concentrated liquidity',
      tone: 'neutral',
      detail: 'V3 liquidity is not an LP token, so burn and lock percentages do not apply.'
    };
  }
  if (pool.lpBurnedPercent != null && pool.lpBurnedPercent >= 95) {
    return { label: 'LP burned', tone: 'good', detail: percent(pool.lpBurnedPercent) + ' of the LP supply is burned.' };
  }
  if (pool.lpBurnedPercent != null && pool.lpBurnedPercent > 0) {
    return { label: 'LP partly burned', tone: 'warn', detail: percent(pool.lpBurnedPercent) + ' of the LP supply is burned.' };
  }
  if (pool.lpLockedPercent != null && pool.lpLockedPercent >= 95) {
    return { label: 'LP locked', tone: 'good', detail: percent(pool.lpLockedPercent) + ' of the LP supply is in a tagged locker.' };
  }
  if (pool.lpLockedPercent == null) {
    return { label: 'Lock status unknown', tone: 'neutral', detail: 'Locker tags were not checked in this browser scan.' };
  }
  return { label: 'LP not burned or locked', tone: 'bad', detail: 'The pool owner can remove this liquidity.' };
}
