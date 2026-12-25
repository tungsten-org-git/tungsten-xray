/**
 * Free-scan quota, Pro intent capture and Web3Forms delivery.
 *
 * All state is local. A scan is counted only after a completed report; invalid
 * input and a repeat scan of an already-counted token are always free. The
 * free allowance is 10 scans per local calendar day and resets on the next day.
 * Web3Forms delivery never throws. A missing key or a failed request is logged
 * locally, and the invite form stays open so the user can retry.
 */

import { hasByokRpc } from './config.js';

export const FREE_SCAN_LIMIT = 10;
export const WEB3FORMS_ENDPOINT = 'https://api.web3forms.com/submit';
export const PRO_INTENT_EVENT = 'pro_intent_click';
export const PRO_INVITE_EVENT = 'pro_invite_request';

export const STORAGE_KEYS = {
  scans: 'xray:free-scans:v1',
  scanDay: 'xray:free-scans-day:v1',
  pro: 'xray:pro:v1',
  invite: 'xray:pro-invite:v1',
  handle: 'xray:pro-handle:v1',
  events: 'xray:paywall-events:v1'
};

const MAX_EVENTS = 50;
const EVM_ADDRESS = /^0x[0-9a-fA-F]{40}$/;

function safeStorage(storage) {
  if (storage) return storage;
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null;
  }
}

function readJson(storage, key, fallback) {
  try {
    const raw = storage && storage.getItem(key);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw);
    return parsed == null ? fallback : parsed;
  } catch {
    return fallback;
  }
}

function writeJson(storage, key, value) {
  try {
    storage?.setItem(key, JSON.stringify(value));
  } catch {
    // Quota or private mode: the gate still works in memory for this page.
  }
}

/** Stable key for one contract on one chain. */
export function scanKey(chainSlug, address) {
  return `${String(chainSlug || 'ethereum').toLowerCase()}:${String(address || '').toLowerCase()}`;
}

/** Local calendar day key, for example 2026-12-19. */
export function scanDayKey(now = new Date()) {
  const date = now instanceof Date ? now : new Date(now);
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function readScanDay(store) {
  try {
    return store?.getItem(STORAGE_KEYS.scanDay) || null;
  } catch {
    return null;
  }
}

function writeScanDay(store, now) {
  try {
    store?.setItem(STORAGE_KEYS.scanDay, scanDayKey(now));
  } catch {
    // Quota or private mode: the quota still works for this page.
  }
}

/** Scans recorded today. A list from a past day is ignored, so the cap resets daily. */
export function readScannedKeys(storage, now = new Date()) {
  const store = safeStorage(storage);
  const value = readJson(store, STORAGE_KEYS.scans, []);
  const list = Array.isArray(value)
    ? value.filter((item) => typeof item === 'string' && item.includes(':0x'))
    : [];
  if (!list.length) return [];
  const savedDay = readScanDay(store);
  const today = scanDayKey(now);
  // Lists from older builds have no day key. Stamp them as today, so they reset tomorrow.
  if (!savedDay) {
    writeScanDay(store, now);
    return list;
  }
  if (savedDay !== today) return [];
  return list;
}

export function isPro(storage) {
  try {
    return safeStorage(storage)?.getItem(STORAGE_KEYS.pro) === '1';
  } catch {
    return false;
  }
}

export function hasRequestedInvite(storage) {
  try {
    return safeStorage(storage)?.getItem(STORAGE_KEYS.invite) === '1';
  } catch {
    return false;
  }
}

/**
 * Decide whether a scan may start. Only completed unique scans count, and a
 * token that is already in the log never consumes another free slot.
 */
export function evaluateScan(storage, chainSlug, address, now = new Date()) {
  const store = safeStorage(storage);
  const key = scanKey(chainSlug, address);
  const scanned = readScannedKeys(store, now);
  const known = scanned.includes(key);
  if (!EVM_ADDRESS.test(String(address || ''))) {
    return { allowed: false, reason: 'invalid', duplicate: false, used: scanned.length, remaining: 0 };
  }
  if (isPro(store)) {
    return { allowed: true, reason: 'pro', duplicate: known, used: scanned.length, remaining: Infinity };
  }
  // Bring-your-own RPC: the user pays for the endpoint, so scans are unlimited.
  if (hasByokRpc(store)) {
    return { allowed: true, reason: 'byok', duplicate: known, used: scanned.length, remaining: Infinity };
  }
  const remaining = Math.max(0, FREE_SCAN_LIMIT - scanned.length);
  if (known) {
    return { allowed: true, reason: 'repeat', duplicate: true, used: scanned.length, remaining };
  }
  if (scanned.length < FREE_SCAN_LIMIT) {
    return { allowed: true, reason: 'free', duplicate: false, used: scanned.length, remaining };
  }
  return { allowed: false, reason: 'limit', duplicate: false, used: scanned.length, remaining: 0 };
}

/** Record a scan only after the report completed successfully. */
export function recordCompletedScan(storage, chainSlug, address, now = new Date()) {
  const store = safeStorage(storage);
  if (!EVM_ADDRESS.test(String(address || ''))) return readScannedKeys(store, now);
  const scanned = readScannedKeys(store, now);
  const key = scanKey(chainSlug, address);
  if (!scanned.includes(key)) scanned.push(key);
  writeJson(store, STORAGE_KEYS.scans, scanned);
  writeScanDay(store, now);
  return scanned;
}

/** Deep probes are a Pro feature. Pro is not granted by the invite request. */
export function evaluateDeepProbe(storage) {
  const store = safeStorage(storage);
  if (isPro(store)) return { allowed: true, reason: 'pro' };
  return {
    allowed: false,
    reason: hasRequestedInvite(store) ? 'invite-pending' : 'pro'
  };
}

export function markInviteRequested(storage, handle) {
  const store = safeStorage(storage);
  try {
    store?.setItem(STORAGE_KEYS.invite, '1');
    if (handle) store?.setItem(STORAGE_KEYS.handle, String(handle).slice(0, 120));
  } catch {
    // Local storage is optional; the confirmation still shows.
  }
}

export function readProHandle(storage) {
  try {
    return safeStorage(storage)?.getItem(STORAGE_KEYS.handle) || '';
  } catch {
    return '';
  }
}

export function recordPaywallEvent(storage, event, context = {}) {
  const store = safeStorage(storage);
  const events = readJson(store, STORAGE_KEYS.events, []);
  const next = Array.isArray(events) ? events.slice(-(MAX_EVENTS - 1)) : [];
  next.push({
    event: String(event),
    chain: context.chain ? String(context.chain) : null,
    token: context.token ? String(context.token) : null,
    handle: context.handle ? String(context.handle).slice(0, 120) : null,
    reason: context.reason ? String(context.reason) : null,
    timestamp: context.timestamp || new Date().toISOString(),
    delivered: context.delivered === true
  });
  writeJson(store, STORAGE_KEYS.events, next);
  return next;
}

export function readPaywallEvents(storage) {
  const events = readJson(safeStorage(storage), STORAGE_KEYS.events, []);
  return Array.isArray(events) ? events : [];
}

/**
 * Access key resolution order:
 * 1. Vite: VITE_WEB3FORMS_ACCESS_KEY
 * 2. Host page: window.BLOCKCHAIN_XRAY_CONFIG.web3formsAccessKey
 * 3. Meta tag: <meta name="web3forms-access-key" content="...">
 * The access key is a public routing key, not a private secret. It only tells
 * Web3Forms which inbox receives the form.
 */
export function resolveWeb3FormsKey(options = {}) {
  if (Object.prototype.hasOwnProperty.call(options, 'accessKey')) {
    return String(options.accessKey || '').trim();
  }
  try {
    const viteKey = import.meta.env?.VITE_WEB3FORMS_ACCESS_KEY;
    if (viteKey) return String(viteKey).trim();
  } catch {
    // Not running through Vite.
  }
  try {
    const configured = globalThis.BLOCKCHAIN_XRAY_CONFIG?.web3formsAccessKey;
    if (configured) return String(configured).trim();
  } catch {
    // No host config.
  }
  try {
    const meta = document.querySelector('meta[name="web3forms-access-key"]');
    if (meta?.content) return String(meta.content).trim();
  } catch {
    // No DOM.
  }
  return '';
}

/** The exact Step 1 click payload, ready for the Web3Forms JSON endpoint. */
export function buildIntentPayload(context = {}) {
  const payload = {
    subject: 'Blockchain X-Ray — Pro intent click',
    from_name: 'Blockchain X-Ray',
    event: PRO_INTENT_EVENT,
    chain: context.chain ? String(context.chain) : 'unknown',
    token: context.token ? String(context.token) : '',
    timestamp: context.timestamp || new Date().toISOString(),
    message: `Pro intent click on ${context.chain || 'unknown'} for ${context.token || 'no token'}.`,
    botcheck: false
  };
  const key = context.accessKey === undefined ? resolveWeb3FormsKey() : String(context.accessKey || '').trim();
  if (key) payload.access_key = key;
  return payload;
}

/** The invite payload adds the handle and the full context in one message. */
export function buildInvitePayload(context = {}) {
  const handle = String(context.handle || '').trim().slice(0, 120);
  const payload = {
    subject: 'Blockchain X-Ray — Pro invite request',
    from_name: 'Blockchain X-Ray',
    event: PRO_INVITE_EVENT,
    handle,
    chain: context.chain ? String(context.chain) : 'unknown',
    token: context.token ? String(context.token) : '',
    timestamp: context.timestamp || new Date().toISOString(),
    message: `Pro invite request from ${handle || 'anonymous'}. Chain: ${context.chain || 'unknown'}. Token: ${context.token || 'none'}.`,
    botcheck: false
  };
  // Web3Forms uses `email` as the reply-to. An X handle starts with @ and must
  // stay in `handle`, so only a real email address is duplicated here.
  if (/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(handle)) payload.email = handle;
  const key = context.accessKey === undefined ? resolveWeb3FormsKey() : String(context.accessKey || '').trim();
  if (key) payload.access_key = key;
  return payload;
}

/**
 * Silent delivery. Returns a result; never throws. With no key, or on any
 * network error, the payload is kept in the local event log.
 */
export async function submitWeb3Forms(payload, options = {}) {
  const storage = safeStorage(options.storage);
  const key = String(payload?.access_key || '').trim();
  if (!key) {
    recordPaywallEvent(storage, payload?.event || 'event', {
      ...payload,
      delivered: false,
      reason: 'no-key'
    });
    return { ok: true, delivered: false, stored: true, reason: 'no-key' };
  }

  const fetchImpl = options.fetchImpl || (typeof fetch === 'function' ? fetch : null);
  if (!fetchImpl) {
    recordPaywallEvent(storage, payload.event, { ...payload, delivered: false, reason: 'no-fetch' });
    return { ok: true, delivered: false, stored: true, reason: 'no-fetch' };
  }

  try {
    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), options.timeoutMs || 6000) : null;
    const response = await fetchImpl(WEB3FORMS_ENDPOINT, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify(payload),
      keepalive: true,
      signal: controller ? controller.signal : undefined
    });
    if (timer) clearTimeout(timer);
    let body = null;
    try {
      if (typeof response?.json === 'function') body = await response.json();
    } catch {
      // A non-JSON 2xx response can still be a successful delivery.
    }
    const rejected = Boolean(response?.ok && body && body.success === false);
    const delivered = Boolean(response?.ok && !rejected);
    const reason = delivered ? null : response?.ok ? 'rejected' : 'http';
    recordPaywallEvent(storage, payload.event, { ...payload, delivered, reason });
    return { ok: true, delivered, stored: !delivered, status: response?.status ?? null, reason };
  } catch (error) {
    recordPaywallEvent(storage, payload.event, {
      ...payload,
      delivered: false,
      reason: error && error.name === 'AbortError' ? 'timeout' : 'network'
    });
    return {
      ok: true,
      delivered: false,
      stored: true,
      reason: error && error.name === 'AbortError' ? 'timeout' : 'network'
    };
  }
}
