/** Results rendering: byte map, decoded fields, summary and fetched raw hex. */

import { LEGENDS } from './config.js';
import { $, clearError } from './dom.js';
import { buildSummary } from './summary.js';
import { state } from './state.js';
import { b2h, escapeHtml } from './utils.js';

let activeSegment = null;

function renderSummary(segments, context) {
  const card = $('summaryCard');
  const rowsElement = $('summaryRows');
  if (!card || !rowsElement) return;

  let rows = [];
  try {
    rows = buildSummary(segments, context);
  } catch (error) {
    rows = [['Summary', 'Could not build a summary for this transaction.']];
  }

  state.summaryRows = rows;
  card.style.display = rows.length ? 'block' : 'none';
  rowsElement.innerHTML = rows.map(row =>
    '<div class="summary-row"><div class="summary-k">'
    + escapeHtml(row[0])
    + '</div><div class="summary-v">'
    + escapeHtml(row[1])
    + '</div></div>'
  ).join('');
}

export function refreshSummary(generation) {
  if (generation != null && generation !== state.generation) return;
  if (state.lastRender) renderSummary(state.lastRender.segments, state.lastRender.context);
}

function highlight(id, active) {
  if (active) activeSegment = id;
  document.querySelectorAll(`[data-seg-id="${id}"]`).forEach(element => {
    element.classList.toggle('active', active);
  });
}

function toggleSegment(id) {
  const activate = activeSegment !== id;
  document.querySelectorAll('.byte-span.active, .field-row.active').forEach(element => {
    element.classList.remove('active');
  });
  activeSegment = activate ? id : null;
  if (activate) {
    document.querySelectorAll(`[data-seg-id="${id}"]`).forEach(element => {
      element.classList.add('active');
    });
  }
}

function renderFetchedHex() {
  const box = $('fetchedBox');
  if (!box) return;

  if (!state.fetchedRawHex) {
    box.style.display = 'none';
    return;
  }

  const hex = state.fetchedRawHex;
  box.innerHTML = '<h2>Fetched Raw Hex ('
    + hex.replace(/^0x/i, '').length / 2
    + ' bytes) <button class="copy-btn fetched-copy" data-copy-fetched>Copy</button></h2>'
    + '<div class="hex-map fetched-hex">' + escapeHtml(hex) + '</div>';
  box.style.display = 'block';
}

export function renderResults(bytes, segments, context = { chain: 'btc' }) {
  if (context.gen != null && context.gen !== state.generation) return;
  clearError();
  state.lastRender = { bytes, segments, context };

  $('byteCount').textContent = bytes.length;
  const hexMap = $('hexMap');
  const fieldList = $('fieldList');
  hexMap.innerHTML = '';
  fieldList.innerHTML = '';

  renderFetchedHex();

  const legend = $('legend');
  if (legend) {
    const availableColors = new Set(
      segments.filter(segment => segment.end > segment.start).map(segment => segment.color)
    );
    const entries = (LEGENDS[context.chain] || LEGENDS.btc)
      .filter(entry => availableColors.has(entry[0]));
    legend.innerHTML = entries.map(entry =>
      '<span><i class="dot" style="background:' + entry[0] + '"></i>' + entry[1] + '</span>'
    ).join('');
  }

  segments.forEach(segment => {
    if (segment.end > segment.start) {
      const span = document.createElement('span');
      span.className = 'byte-span';
      span.dataset.segId = segment.id;
      span.style.color = segment.color;
      span.textContent = b2h(bytes.slice(segment.start, segment.end));
      span.addEventListener('mouseenter', () => highlight(segment.id, true));
      span.addEventListener('mouseleave', () => highlight(segment.id, false));
      span.addEventListener('click', () => toggleSegment(segment.id));
      hexMap.appendChild(span);
    }

    const row = document.createElement('div');
    row.className = 'field-row';
    row.dataset.segId = segment.id;
    row.innerHTML = '<div class="field-top"><span class="field-name" style="color:'
      + segment.color
      + '">'
      + escapeHtml(segment.label)
      + '</span><span class="field-bytes">bytes ['
      + segment.start
      + '..'
      + segment.end
      + ')</span></div><div class="field-val">'
      + escapeHtml(segment.value)
      + '</div>';
    row.addEventListener('mouseenter', () => highlight(segment.id, true));
    row.addEventListener('mouseleave', () => highlight(segment.id, false));
    row.addEventListener('click', () => toggleSegment(segment.id));
    fieldList.appendChild(row);
  });

  renderSummary(segments, context);
}

export function showOutput() {
  const grid = $('outputGrid');
  if (grid) grid.style.display = 'grid';
}

async function copyText(text) {
  let copied = false;
  try {
    await navigator.clipboard.writeText(text);
    copied = true;
  } catch (error) {
    copied = false;
  }

  if (!copied) {
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.style.position = 'fixed';
    textarea.style.opacity = '0';
    document.body.appendChild(textarea);
    textarea.select();
    try {
      copied = document.execCommand('copy');
    } catch (error) {
      copied = false;
    }
    textarea.remove();
  }
  return copied;
}

function flashButton(button, label) {
  if (!button) return;
  const isFetchedButton = button.hasAttribute('data-copy-fetched');
  const original = button.textContent;
  button.textContent = label;
  setTimeout(() => {
    button.textContent = isFetchedButton ? 'Copy' : original;
  }, 1500);
}

export async function copySummary(button) {
  if (!state.summaryRows.length) return;
  const text = state.summaryRows.map(row => `${row[0]}: ${row[1]}`).join('\n');
  const copied = await copyText(text);
  flashButton(button, copied ? 'Copied!' : 'Copy failed');
}

export async function copyFetched(button) {
  if (!state.fetchedRawHex) return;
  const copied = await copyText(state.fetchedRawHex);
  flashButton(button, copied ? 'Copied!' : 'Copy failed');
}

