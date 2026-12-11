import { HttpError } from '../errors.js';
import { fetchJson } from '../utils/index.js';
import type { Logger } from '../logger.js';
import { maskUrl } from '../utils/index.js';
import type { Address } from '../types.js';

export interface BlockscoutTag {
  name: string;
  slug?: string;
  tagType?: string;
  meta?: Record<string, unknown> | null;
}

export interface BlockscoutAddress {
  hash: Address;
  is_contract: boolean;
  is_verified?: boolean;
  is_scam?: boolean;
  name?: string | null;
  ens_domain_name?: string | null;
  metadata?: { tags?: BlockscoutTag[] | null } | null;
  implementations?: Array<{ address_hash?: string }> | null;
}

export interface BlockscoutHolderItem {
  address: BlockscoutAddress;
  value: string;
  token_id?: string | null;
}

export interface BlockscoutHoldersPage {
  items: BlockscoutHolderItem[];
  next_page_params: Record<string, string | number | boolean> | null;
}

export interface BlockscoutTokenInfo {
  address?: string;
  name?: string | null;
  symbol?: string | null;
  decimals?: string | number | null;
  total_supply?: string | null;
  holders?: string | number | null;
  exchange_rate?: string | null;
  circulating_market_cap?: string | null;
  type?: string | null;
}

export interface BlockscoutSmartContract {
  is_verified?: boolean;
  name?: string | null;
  source_code?: string | null;
  abi?: unknown;
  compiler_version?: string | null;
  language?: string | null;
  proxy_type?: string | null;
  implementations?: Array<{ address?: string; address_hash?: string; name?: string }> | null;
  additional_sources?: Array<{ file_path?: string; source_code?: string }> | null;
}

export interface BlockscoutAddressInfo extends BlockscoutAddress {
  creator_address_hash?: Address | null;
  creation_transaction_hash?: string | null;
  creation_status?: string | null;
  coin_balance?: string | null;
  transactions_count?: string | number | null;
}

export interface BlockscoutTransactionInfo {
  hash?: string | null;
  block_number?: number | string | null;
  timestamp?: string | null;
  status?: string | null;
}

export interface BlockscoutClientOptions {
  timeoutMs?: number;
  retries?: number;
  logger?: Logger;
  userAgent?: string;
}

export class BlockscoutClient {
  private readonly baseUrl: string;
  private readonly timeoutMs: number;
  private readonly retries: number;
  private readonly logger: Logger | undefined;
  private readonly userAgent: string;
  private readonly tokenCache = new Map<string, Promise<BlockscoutTokenInfo | null>>();
  private readonly holdersCache = new Map<string, Promise<BlockscoutHolderItem[]>>();

  constructor(baseUrl: string, options: BlockscoutClientOptions = {}) {
    this.baseUrl = baseUrl.replace(/\/+$/, '');
    this.timeoutMs = options.timeoutMs ?? 20_000;
    this.retries = Math.max(0, options.retries ?? 1);
    this.logger = options.logger;
    this.userAgent = options.userAgent ?? 'erc20-token-scanner/1.0';
  }

  get endpoint(): string {
    return this.baseUrl;
  }

  async getToken(address: Address): Promise<BlockscoutTokenInfo | null> {
    const key = address.toLowerCase();
    const cached = this.tokenCache.get(key);
    if (cached) return cached;
    const pending = this.get<BlockscoutTokenInfo>(`/api/v2/tokens/${address}`);
    this.tokenCache.set(key, pending);
    return pending;
  }

  async getTokenHolders(address: Address, maxPages = 1): Promise<BlockscoutHolderItem[]> {
    const key = `${address.toLowerCase()}:${maxPages}`;
    const cached = this.holdersCache.get(key);
    if (cached) return cached;
    const pending = this.loadTokenHolders(address, maxPages);
    this.holdersCache.set(key, pending);
    return pending;
  }

  private async loadTokenHolders(address: Address, maxPages: number): Promise<BlockscoutHolderItem[]> {
    const items: BlockscoutHolderItem[] = [];
    let query = '';
    for (let page = 0; page < maxPages; page += 1) {
      let payload: BlockscoutHoldersPage | null = null;
      // Blockscout intermittently returns 500 for the holder page when it is
      // requested at the same time as the token summary. A short retry is
      // enough; the browser pipeline starts this call early.
      for (let attempt = 0; attempt < 2; attempt += 1) {
        payload = await this.get<BlockscoutHoldersPage>(`/api/v2/tokens/${address}/holders${query}`);
        if (payload && Array.isArray(payload.items)) break;
        if (attempt === 0) await new Promise((resolve) => setTimeout(resolve, 300));
      }
      if (!payload || !Array.isArray(payload.items)) break;
      items.push(...payload.items);
      const next = payload.next_page_params;
      if (!next || Object.keys(next).length === 0) break;
      const params = new URLSearchParams();
      for (const [key, value] of Object.entries(next)) params.set(key, String(value));
      query = `?${params.toString()}`;
    }
    return items;
  }

  async getAddress(address: Address): Promise<BlockscoutAddressInfo | null> {
    return this.get<BlockscoutAddressInfo>(`/api/v2/addresses/${address}`);
  }

  async getSmartContract(address: Address): Promise<BlockscoutSmartContract | null> {
    return this.get<BlockscoutSmartContract>(`/api/v2/smart-contracts/${address}`);
  }

  async getTransaction(hash: string): Promise<BlockscoutTransactionInfo | null> {
    return this.get<BlockscoutTransactionInfo>(`/api/v2/transactions/${hash}`);
  }

  private async get<T>(path: string): Promise<T | null> {
    const url = `${this.baseUrl}${path}`;
    try {
      const payload = await fetchJson<T | { message?: string }>(url, {
        timeoutMs: this.timeoutMs,
        retries: this.retries,
        userAgent: this.userAgent,
      });
      if (payload && typeof payload === 'object' && 'message' in payload && !('items' in payload)) {
        const message = String((payload as { message?: unknown }).message ?? '');
        if (/not found/i.test(message)) return null;
      }
      return payload as T;
    } catch (error) {
      if (error instanceof HttpError && error.status === 404) return null;
      this.logger?.debug('Blockscout request failed', {
        path,
        endpoint: maskUrl(this.baseUrl),
        error: error instanceof Error ? error.message : String(error),
      });
      return null;
    }
  }
}

export function tagNames(address: BlockscoutAddress | null | undefined): string[] {
  const tags = address?.metadata?.tags ?? [];
  return tags
    .map((tag) => tag.name)
    .filter((name): name is string => typeof name === 'string' && name.length > 0);
}
