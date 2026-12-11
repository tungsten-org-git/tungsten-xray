import { fetchJson } from '../utils/index.js';
import { sleep } from '../utils/index.js';
import type { Hex } from '../types.js';

interface FourByteResponse {
  results?: Array<{ text_signature?: string; hex_signature?: string }>;
}

export class FourByteClient {
  private readonly baseUrl: string;
  private readonly timeoutMs: number;
  private readonly cache = new Map<Hex, string | null>();
  private lastRequestAt = 0;

  constructor(baseUrl: string, timeoutMs = 12_000) {
    this.baseUrl = baseUrl.replace(/\/+$/, '');
    this.timeoutMs = timeoutMs;
  }

  async lookup(selector: Hex): Promise<string | null> {
    const key = selector.toLowerCase() as Hex;
    if (this.cache.has(key)) return this.cache.get(key) ?? null;

    const wait = 250 - (Date.now() - this.lastRequestAt);
    if (wait > 0) await sleep(wait);
    this.lastRequestAt = Date.now();

    try {
      const payload = await fetchJson<FourByteResponse>(
        `${this.baseUrl}/api/v1/signatures/?hex_signature=${encodeURIComponent(selector)}`,
        { timeoutMs: this.timeoutMs, retries: 1 },
      );
      const signatures = (payload.results ?? [])
        .map((row) => row.text_signature?.trim() ?? '')
        .filter((value) => /^[A-Za-z_][A-Za-z0-9_]*\([^)]*\)$/.test(value));
      signatures.sort((a, b) => a.length - b.length || a.localeCompare(b));
      const result = signatures[0] ?? null;
      this.cache.set(key, result);
      return result;
    } catch {
      this.cache.set(key, null);
      return null;
    }
  }
}
