// Small local stores for X-Ray: last chain, today's scan cache and recent scans.
// All keys use the `xray:` prefix, so the shared backup file includes them.

const LAST_CHAIN_KEY = 'xray:last-chain:v1';
const CACHE_KEY = 'xray:scan-cache:v1';
const RECENT_KEY = 'xray:recent-scans:v1';

const MAX_CACHE = 25;
const MAX_RECENT = 8;

function store() {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null;
  }
}

function readJson(key, fallback) {
  try {
    const raw = store()?.getItem(key);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw);
    return parsed == null ? fallback : parsed;
  } catch {
    return fallback;
  }
}

function writeJson(key, value) {
  try {
    store()?.setItem(key, JSON.stringify(value));
  } catch {
    // Quota or private mode: scanning still works without the cache.
  }
}

export function dayKey(now = new Date()) {
  const date = now instanceof Date ? now : new Date(now);
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function entryKey(chainSlug, address) {
  return `${String(chainSlug || 'ethereum').toLowerCase()}:${String(address || '').toLowerCase()}`;
}

/* ---------- Last chain ---------- */

export function readLastChain(fallback = null) {
  const value = Number(readJson(LAST_CHAIN_KEY, 0));
  return [1, 56, 8453].includes(value) ? value : fallback;
}

export function saveLastChain(chainId) {
  writeJson(LAST_CHAIN_KEY, Number(chainId));
}

/* ---------- Same-day scan cache ---------- */

function cacheBucket(now) {
  const bucket = readJson(CACHE_KEY, null);
  if (!bucket || bucket.day !== dayKey(now) || typeof bucket.entries !== 'object' || bucket.entries === null) {
    return { day: dayKey(now), entries: {} };
  }
  return bucket;
}

/** Saved report for this chain and contract from today, or null. */
export function getCachedReport(chainSlug, address, now = new Date()) {
  const bucket = cacheBucket(now);
  const hit = bucket.entries[entryKey(chainSlug, address)];
  if (!hit || typeof hit !== 'object' || !hit.report) return null;
  return { report: hit.report, savedAt: Number(hit.savedAt) || null };
}

/** Keep a completed report for the rest of the local day. */
export function putCachedReport(chainSlug, address, report, now = new Date()) {
  if (!report) return;
  const bucket = cacheBucket(now);
  const key = entryKey(chainSlug, address);
  delete bucket.entries[key];
  bucket.entries[key] = { report, savedAt: Date.now() };
  const keys = Object.keys(bucket.entries);
  if (keys.length > MAX_CACHE) {
    keys
      .sort((a, b) => (bucket.entries[a].savedAt || 0) - (bucket.entries[b].savedAt || 0))
      .slice(0, keys.length - MAX_CACHE)
      .forEach(old => delete bucket.entries[old]);
  }
  writeJson(CACHE_KEY, bucket);
}

/* ---------- Recent scans ---------- */

export function readRecentScans() {
  const list = readJson(RECENT_KEY, []);
  return Array.isArray(list) ? list.filter(item => item && typeof item.address === 'string' && item.address) : [];
}

export function addRecentScan(item) {
  if (!item || !item.address) return readRecentScans();
  const list = readRecentScans().filter(old => entryKey(old.chainSlug, old.address) !== entryKey(item.chainSlug, item.address));
  list.unshift({
    chainId: Number(item.chainId) || 1,
    chainSlug: String(item.chainSlug || 'ethereum'),
    address: String(item.address),
    symbol: String(item.symbol || '').slice(0, 16),
    name: String(item.name || '').slice(0, 40),
    verdict: String(item.verdict || ''),
    riskScore: Number(item.riskScore) || 0,
    at: Date.now()
  });
  const next = list.slice(0, MAX_RECENT);
  writeJson(RECENT_KEY, next);
  return next;
}
