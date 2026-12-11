/** DOM primitives used by the interface and the lookup panels. */

import { escapeHtml } from './utils.js';
import { state } from './state.js';

export const $ = id => document.getElementById(id);

/** Mark trusted markup so it is not escaped a second time. */
export const html = value => ({ html: value });
const renderValue = value => (value && value.html !== undefined) ? value.html : escapeHtml(value);

export function fieldRows(rows) {
  return '<div class="field-list">' + rows.filter(Boolean).map(([key, value]) =>
    '<div class="field-row static"><div class="field-top"><span class="field-name">'
    + escapeHtml(key)
    + '</span></div><div class="field-val">'
    + renderValue(value)
    + '</div></div>'
  ).join('') + '</div>';
}

export function table(headers, rows) {
  return '<div class="table-scroll"><table class="data-table"><tr>'
    + headers.map(header => '<th>' + escapeHtml(header) + '</th>').join('')
    + '</tr>'
    + rows.map(row => '<tr>' + row.map(cell => '<td>' + renderValue(cell) + '</td>').join('') + '</tr>').join('')
    + '</table></div>';
}

export const sectionTitle = title => '<h2 class="section-title">' + escapeHtml(title) + '</h2>';
export const note = text => '<p class="muted-note">' + text + '</p>';
export const txLink = (id, chain, label) => html(
  '<a href="#" data-tx="' + escapeHtml(id) + '" data-chain="' + chain + '" class="accent-link">'
  + escapeHtml(label || (id.slice(0, 10) + '…' + id.slice(-6)))
  + '</a>'
);

function extraBox() {
  let element = $('extraBox');
  if (!element) {
    element = document.createElement('div');
    element.id = 'extraBox';
    element.className = 'card';
    element.style.cssText = 'display:none;margin-top:16px';
    const anchor = $('fetchedBox') || $('errorBox');
    anchor.after(element);
  }
  return element;
}

export function showExtra(markup) {
  const element = extraBox();
  element.innerHTML = markup;
  element.style.display = 'block';
}

export function hideExtra() {
  extraBox().style.display = 'none';
}

let toastTimer = null;
let toastLines = [];

export function resetToast() {
  toastLines = [];
  clearTimeout(toastTimer);
  const element = $('toast');
  if (element) {
    element.classList.remove('show');
    element.innerHTML = '';
  }
}

export function toast(message) {
  if (!message) return;
  if (toastLines.indexOf(message) < 0) toastLines.push(message);
  if (toastLines.length > 3) toastLines.shift();

  const element = $('toast');
  if (!element) return;
  element.innerHTML = toastLines.map(line => '<span class="toast-line">' + escapeHtml(line) + '</span>').join('');
  element.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    element.classList.remove('show');
    toastLines = [];
  }, 5600);
}

export function setTab(name) {
  const wanted = name === 'wallets' ? 'wallets' : name === 'scanner' ? 'scanner' : 'tx';
  document.querySelectorAll('.tab').forEach(button => {
    const active = button.dataset.tab === wanted;
    button.classList.toggle('active', active);
    button.setAttribute('aria-selected', active ? 'true' : 'false');
  });
  document.querySelectorAll('.tabpanel').forEach(panel => {
    panel.classList.toggle('active', panel.dataset.panel === wanted);
  });

  const decoder = $('decoderPanel');
  if (decoder) decoder.hidden = wanted === 'scanner';

  const input = $('hexInput');
  if (input) {
    input.placeholder = wanted === 'wallets'
      ? 'Paste a wallet address. Bitcoin, EVM, Tron, Solana and Monero are supported.'
      : wanted === 'scanner'
        ? 'Paste an ERC-20 contract address.'
        : 'Paste a transaction hash, explorer URL, or raw hex. Bitcoin, EVM chains, Tron, Solana and Monero are supported.';
  }
  state.activeTab = wanted;
}

export function setError(message) {
  const box = $('errorBox');
  if (!box) return;
  box.textContent = message;
  box.style.display = message ? 'block' : 'none';
}

export function clearError() {
  setError('');
}

export function clearOutput() {
  const grid = $('outputGrid');
  if (grid) grid.style.display = 'none';
  clearError();
  const summary = $('summaryCard');
  if (summary) summary.style.display = 'none';
  state.summaryRows = [];
  hideExtra();
  const extra = $('extraBox');
  if (extra) extra.innerHTML = '';
  const fetched = $('fetchedBox');
  if (fetched) fetched.style.display = 'none';
  const hexMap = $('hexMap');
  if (hexMap) hexMap.innerHTML = '';
  const fields = $('fieldList');
  if (fields) fields.innerHTML = '';
  resetToast();
}
