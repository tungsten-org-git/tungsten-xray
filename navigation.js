/** Chain-selector and tab navigation with user-facing reminders. */

import { CHAIN_LABELS } from './config.js';
import { $, setTab, toast } from './dom.js';
import { state } from './state.js';

export function setChain(value, message) {
  const current = ($('chainSel') || {}).value || 'auto';
  if (!value || value === current) return false;
  $('chainSel').value = value;
  toast(message || `Chain switched from ${CHAIN_LABELS[current] || current} to ${CHAIN_LABELS[value] || value}.`);
  return true;
}

export function tabFor(kind) {
  const wanted = kind.startsWith('wallet-') ? 'wallets' : 'tx';
  if (state.activeTab !== wanted) {
    setTab(wanted);
    toast(wanted === 'wallets'
      ? 'This looks like a wallet address, so the Wallets tab is open.'
      : 'This is a transaction, so the Transactions tab is open.');
  }
}
