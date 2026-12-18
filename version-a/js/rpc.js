/** Network helpers with bounded waits and HTTP status checks. */

import { SOLANA_RPCS } from './config.js';

export async function fetchWithTimeout(url, options = {}, timeoutMs = 15000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

export async function getJson(url, options = {}) {
  const response = await fetchWithTimeout(url, options, 15000);
  if (!response.ok) throw new Error(`HTTP ${response.status} from ${new URL(url).host}`);
  return response.json();
}

export async function rpc(urls, method, params, contentType = 'text/plain') {
  let lastError;
  let sawNullResult = false;

  for (const url of urls) {
    try {
      const response = await fetchWithTimeout(url, {
        method: 'POST',
        headers: { 'Content-Type': contentType },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params })
      }, 12000);

      if (!response.ok) {
        lastError = new Error(`HTTP ${response.status} from ${new URL(url).host}`);
        continue;
      }

      const payload = await response.json();
      if (payload.error) {
        lastError = new Error(payload.error.message || 'RPC error');
        continue;
      }
      if (payload.result == null) {
        sawNullResult = true;
        lastError = null;
        continue;
      }
      return payload.result;
    } catch (error) {
      lastError = error && error.name === 'AbortError'
        ? new Error(`timeout from ${new URL(url).host}`)
        : error;
    }
  }

  if (lastError == null && sawNullResult) return null;
  throw lastError || new Error('no RPC response');
}

export function solanaRpc(method, params) {
  return rpc(SOLANA_RPCS, method, params, 'application/json');
}
