/** Accessible copy controls with a Clipboard API fallback and visible feedback. */

import { escapeHtml } from './utils.js';

const RESET_MS = 1500;
const timers = new WeakMap();

function copyControl(attributes, label, buttonText = 'Copy') {
  const safeLabel = escapeHtml(label);
  return '<button type="button" class="copy-btn" ' + attributes
    + ' aria-label="' + safeLabel + '" title="' + safeLabel + '">' + escapeHtml(buttonText) + '</button>';
}

export function copyButton(value, label = 'address') {
  return copyControl('data-copy-value="' + escapeHtml(value) + '"', 'Copy ' + label);
}

export function copyKindButton(kind, label, buttonText = 'Copy') {
  return copyControl('data-copy-kind="' + escapeHtml(kind) + '"', label, buttonText);
}

export async function copyText(value) {
  if (typeof value !== 'string' || value.length === 0) {
    throw new Error('There is nothing to copy.');
  }
  if (navigator.clipboard && window.isSecureContext) {
    try {
      await navigator.clipboard.writeText(value);
      return;
    } catch {
      // Fall through to the legacy selection method.
    }
  }

  const area = document.createElement('textarea');
  area.value = value;
  area.setAttribute('readonly', '');
  area.style.position = 'fixed';
  area.style.top = '-1000px';
  area.style.opacity = '0';
  document.body.appendChild(area);
  area.select();
  try {
    if (!document.execCommand('copy')) throw new Error('Copy failed.');
  } finally {
    area.remove();
  }
}

function announce(message) {
  const live = document.getElementById('copyAnnouncement');
  if (live) live.textContent = message;
}

function feedback(button, message, copied) {
  const priorTimer = timers.get(button);
  if (priorTimer) clearTimeout(priorTimer);
  if (!button.dataset.copyOriginalLabel) {
    button.dataset.copyOriginalLabel = button.textContent || 'Copy';
  }
  if (!button.dataset.copyOriginalAria) {
    button.dataset.copyOriginalAria = button.getAttribute('aria-label') || 'Copy';
  }
  const originalLabel = button.dataset.copyOriginalLabel;
  const originalAria = button.dataset.copyOriginalAria;
  button.textContent = message;
  button.classList.toggle('copied', copied);
  button.setAttribute('aria-label', copied ? 'Copied' : 'Copy failed');
  announce(copied ? 'Copied to clipboard.' : 'Copy failed. Select the text and copy it manually.');
  timers.set(button, setTimeout(() => {
    button.textContent = originalLabel;
    button.classList.remove('copied');
    button.setAttribute('aria-label', originalAria);
    timers.delete(button);
  }, RESET_MS));
}

/**
 * Resolve a button's value (direct or report kind), copy it, and show feedback.
 * The caller supplies the report resolver so this module stays UI-agnostic.
 */
export async function copyFromButton(button, resolveKind) {
  const kind = button.dataset.copyKind;
  const value = kind ? resolveKind(kind) : button.dataset.copyValue;
  try {
    await copyText(value);
    feedback(button, 'Copied!', true);
  } catch {
    feedback(button, 'Copy failed', false);
  }
}
