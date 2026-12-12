/**
 * Click-to-copy for visible values.
 *
 * A single delegated listener copies the full value behind the text the user
 * clicks. It never copies a drag selection, a link, a button or a form control.
 * The explicit copy buttons stay in place for keyboard and screen-reader users.
 */

import { copyText } from './clipboard.js';

const COPY_TARGETS = [
  '[data-copy]',
  '.summary-v',
  '.field-val',
  '.scan-summary li',
  '.metric-value',
  '.metric-card',
  '.verdict-chip',
  '.scan-verdict-line strong',
  '.scan-token-name',
  '.axis-value',
  '.axis-inline strong',
  '.finding p',
  '.finding-rec',
  '.scan-note-list li',
  '.evidence li',
  '.holder-stats b',
  '.health-chip',
  '.cap-pill',
  '.report-card .muted-note',
  '.scan-details .muted-note',
  '.scan-details li',
  '.scan-warning',
  '.scan-notice',
  '.blue-chip-note p',
  '.scan-hero-meta',
  '.scan-live-name',
  '.scan-live-note',
  '.flow-verdict',
  '.flow-stat-value',
  '.data-table td'
].join(',');

const BLOCKED = 'a, button, input, textarea, select, summary, label, [role="button"], [contenteditable="true"], .no-copy';

let bubble = null;
let bubbleTimer = null;

function clean(value) {
  return String(value || '')
    .replace(/↗/g, ' ')
    .replace(/\b(Copied!|Copy failed|Copy)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Resolve the clipboard value for a clicked node.
 *
 * An explicit data-copy wins. A transaction link keeps its full hash from
 * data-tx. A nested address keeps its full value. Only then does the visible
 * text become the fallback. Anchors stay in the text so a hash in a table cell
 * can still be copied when the click lands beside the link.
 */
export function readableValue(element) {
  if (!element) return '';
  const own = element.getAttribute && element.getAttribute('data-copy');
  if (own) return clean(own);

  if (element.querySelector) {
    const tx = element.querySelector('[data-tx]');
    const hash = tx && tx.getAttribute('data-tx');
    if (hash && /^0x[0-9a-fA-F]{64}$/.test(hash)) return hash;

    const inner = element.querySelector('[data-copy]');
    const innerValue = inner && inner.getAttribute('data-copy');
    if (innerValue) return clean(innerValue);
  }

  const clone = element.cloneNode(true);
  clone.querySelectorAll('button, svg, .copy-btn, .flow-tx').forEach(node => node.remove());
  return clean(clone.textContent || '');
}

function ensureBubble() {
  if (bubble && bubble.isConnected) return bubble;
  bubble = document.createElement('span');
  bubble.className = 'copy-bubble';
  bubble.setAttribute('aria-hidden', 'true');
  document.body.appendChild(bubble);
  return bubble;
}

function showBubble(event, message, ok) {
  const node = ensureBubble();
  const x = Math.min(window.innerWidth - 56, Math.max(56, event.clientX));
  const y = Math.max(44, event.clientY);
  node.textContent = message;
  node.classList.toggle('is-error', !ok);
  node.style.left = x + 'px';
  node.style.top = y + 'px';
  node.classList.remove('show');
  // Restart the entry animation for two fast clicks in a row.
  void node.offsetWidth;
  node.classList.add('show');
  clearTimeout(bubbleTimer);
  bubbleTimer = setTimeout(() => node.classList.remove('show'), 1400);

  const live = document.getElementById('copyAnnouncement');
  if (live) live.textContent = ok ? 'Copied to clipboard.' : 'Copy failed. Select the text and copy it manually.';
}

function flash(element) {
  if (!element || !element.classList) return;
  element.classList.remove('copy-flash');
  void element.offsetWidth;
  element.classList.add('copy-flash');
  setTimeout(() => element.classList.remove('copy-flash'), 700);
}

function handleClick(event) {
  if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey) return;
  if (window.getSelection && String(window.getSelection()).trim().length > 0) return;
  const target = event.target instanceof Element ? event.target : null;
  if (!target) return;
  if (target.closest(BLOCKED)) return;
  if (target.closest('.pro-modal-backdrop, #toast, #scannerSuggestions')) return;

  const source = target.closest(COPY_TARGETS);
  if (!source) return;
  const value = readableValue(source);
  if (!value || value === '—' || value === '…') return;

  // The DOM keeps the value the user sees; the clipboard gets the full text.
  event.preventDefault();
  copyText(value)
    .then(() => {
      showBubble(event, 'Copied!', true);
      flash(source);
    })
    .catch(() => showBubble(event, 'Copy failed', false));
}

/** Enable the hover affordance and the global copy listener. */
export function wireCopyAnywhere() {
  document.body.classList.add('copy-ready');
  document.addEventListener('click', handleClick);
}
