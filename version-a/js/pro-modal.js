/**
 * Two-step Pro intent modal. Step 1 records the intent and switches the same
 * dialog to the invite form. No payment is taken and no wallet is requested.
 */

import { getByokRpcs, setByokRpcs } from './config.js';
import { toast } from './dom.js';
import {
  buildIntentPayload,
  buildInvitePayload,
  hasRequestedInvite,
  markInviteRequested,
  readProHandle,
  submitWeb3Forms
} from './pro-gate.js';

const $ = (id) => document.getElementById(id);

let wired = false;
let lastFocus = null;
let context = { reason: 'scan', chain: 'ethereum', token: '' };
let submitting = false;

function setStep(step) {
  const stepOne = $('proModalStepOne');
  const stepTwo = $('proModalStepTwo');
  const stepDone = $('proModalDone');
  if (!stepOne || !stepTwo || !stepDone) return;
  stepOne.hidden = step !== 1;
  stepTwo.hidden = step !== 2;
  stepDone.hidden = step !== 3;
  const dialog = $('proModalDialog');
  if (dialog) {
    dialog.setAttribute('aria-labelledby', step === 1 ? 'proModalTitle' : step === 2 ? 'proInviteTitle' : 'proDoneTitle');
  }
  if (step === 2) {
    setTimeout(() => $('proHandleInput')?.focus(), 30);
  } else if (step === 3) {
    setTimeout(() => $('proDoneClose')?.focus(), 30);
  }
}

function setInlineError(message) {
  const box = $('proInviteError');
  if (!box) return;
  box.textContent = message || '';
  box.hidden = !message;
}

function openAtStep(step) {
  const modal = $('proModal');
  if (!modal) return;
  lastFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  modal.hidden = false;
  modal.classList.add('open');
  document.body.classList.add('pro-modal-open');
  setStep(step);
  if (step === 1) {
    setTimeout(() => $('proCtaButton')?.focus(), 30);
  } else if (step === 3) {
    $('proDoneMessage').textContent = hasRequestedInvite()
      ? 'You are already on the Pro invite list. We will email or DM you when a spot opens.'
      : 'Your request is saved. We will reach out when a Pro spot opens.';
  }
}

export function openProModal(options = {}) {
  context = {
    reason: options.reason || 'scan',
    chain: options.chain || 'ethereum',
    token: options.token || ''
  };
  const intro = $('proModalIntro');
  if (intro) {
    intro.textContent = context.reason === 'scan'
      ? 'You have used all 10 free token scans for today. They reset tomorrow. Pro unlocks unlimited scans now and deep probes.'
      : 'Deep probes run 6 extra block and time-offset simulations. They are part of Pro.';
  }
  const byokInput = $('proByokInput');
  if (byokInput) byokInput.value = getByokRpcs().join(', ');
  const byokStatus = $('proByokStatus');
  if (byokStatus) {
    byokStatus.hidden = true;
    byokStatus.textContent = '';
  }
  if (hasRequestedInvite()) {
    openAtStep(3);
  } else {
    setInlineError('');
    openAtStep(1);
  }
}

export function closeProModal() {
  const modal = $('proModal');
  if (!modal || modal.hidden) return;
  modal.classList.remove('open');
  modal.hidden = true;
  document.body.classList.remove('pro-modal-open');
  if (lastFocus && typeof lastFocus.focus === 'function') lastFocus.focus();
  lastFocus = null;
}

async function onIntentClick() {
  const button = $('proCtaButton');
  if (button) button.disabled = true;
  try {
    // Fire and forget: the user moves to Step 2 immediately.
    submitWeb3Forms(buildIntentPayload(context)).catch(() => {});
    setStep(2);
  } finally {
    if (button) button.disabled = false;
  }
}

async function onInviteSubmit(event) {
  event.preventDefault();
  if (submitting) return;
  const input = $('proHandleInput');
  const button = $('proInviteButton');
  const handle = String(input?.value || '').trim();
  if (handle.length < 2) {
    setInlineError('Enter an X @handle or an email address so we can send the invite.');
    input?.focus();
    return;
  }
  setInlineError('');
  submitting = true;
  if (button) {
    button.disabled = true;
    button.textContent = 'Sending…';
  }
  try {
    const result = await submitWeb3Forms(buildInvitePayload({ ...context, handle }));
    if (!result.delivered) {
      setInlineError('The request could not be sent. Check your connection and try again.');
      return;
    }
    markInviteRequested(undefined, handle);
    if (input) input.value = '';
    setStep(3);
  } catch {
    // submitWeb3Forms never throws, but keep the UI usable if it ever does.
    setInlineError('The request could not be sent. Try again in a moment.');
  } finally {
    submitting = false;
    if (button) {
      button.disabled = false;
      button.textContent = 'Request Invite';
    }
  }
}

/** Wire once during app boot. Safe to call from the scanner module. */
export function wireProModal() {
  if (wired) return;
  const modal = $('proModal');
  if (!modal) return;
  wired = true;

  $('proCtaButton')?.addEventListener('click', () => {
    onIntentClick().catch(() => setStep(2));
  });
  $('proInviteForm')?.addEventListener('submit', (event) => {
    onInviteSubmit(event).catch(() => setInlineError('The request could not be sent. Try again in a moment.'));
  });
  $('proByokSave')?.addEventListener('click', () => {
    const input = $('proByokInput');
    const status = $('proByokStatus');
    const urls = String(input?.value || '').split(/[\s,]+/).map((value) => value.trim()).filter(Boolean);
    const fail = (message) => {
      if (!status) return;
      status.hidden = false;
      status.textContent = message;
    };
    if (!urls.length) {
      fail('Enter at least one RPC endpoint URL, for example https://your-rpc.example.');
      return;
    }
    const invalid = urls.find((value) => !/^https?:\/\//i.test(value));
    if (invalid) {
      fail('RPC endpoints must start with http:// or https://: ' + invalid);
      return;
    }
    setByokRpcs(urls.join(', '));
    const scannerRpc = $('scannerRpc');
    if (scannerRpc) scannerRpc.value = urls.join(', ');
    if (status) {
      status.hidden = false;
      status.textContent = 'Saved. Token scans are now unlimited with your RPC.';
    }
    toast('Custom RPC saved. Token scans are now unlimited with your RPC.');
    closeProModal();
  });
  $('proInviteSkip')?.addEventListener('click', closeProModal);
  $('proModalClose')?.addEventListener('click', closeProModal);
  $('proDoneClose')?.addEventListener('click', closeProModal);
  $('proModalBackdrop')?.addEventListener('click', closeProModal);

  modal.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      closeProModal();
      return;
    }
    if (event.key !== 'Tab') return;
    const focusable = [...modal.querySelectorAll('button:not([disabled]), input:not([disabled]), [href]')]
      .filter((element) => !element.hidden && element.offsetParent !== null);
    if (focusable.length === 0) return;
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  });

  const saved = readProHandle();
  const input = $('proHandleInput');
  if (input && saved) input.value = saved;
}
