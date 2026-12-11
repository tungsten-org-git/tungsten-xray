import type { Address } from 'viem';
import { fetchJson } from '../utils/index.js';
import type { BlockscoutHolderItem } from './blockscout.js';
import type { Logger } from '../logger.js';

interface RoutescanHolder {
  chainId?: string | number;
  address?: string;
  balance?: string;
}

interface RoutescanResponse {
  items?: RoutescanHolder[];
}

export interface RoutescanClientOptions {
  /** Chain to query. Base is requested as 8453 and returns no rows if unindexed. */
  chainId?: number;
  baseUrl?: string;
  timeoutMs?: number;
  logger?: Logger;
  userAgent?: string;
}

const ADDRESS_PATTERN = /^0x[0-9a-fA-F]{40}$/;

/**
 * Public Routescan holder index. It is much faster and more consistent than
 * Blockscout's holder page for busy tokens, and it sends CORS headers. The
 * browser still re-reads every balance from the token contract, so an
 * indexer value is never trusted as final.
 */
export class RoutescanClient {
  private readonly chainId: number;
  private readonly baseUrl: string;
  private readonly timeoutMs: number;
  private readonly logger: Logger | undefined;
  private readonly userAgent: string;

  constructor(options: RoutescanClientOptions = {}) {
    this.chainId = options.chainId ?? 1;
    this.baseUrl = (options.baseUrl ?? 'https://api.routescan.io').replace(/\/+$/, '');
    this.timeoutMs = options.timeoutMs ?? 3_000;
    this.logger = options.logger;
    this.userAgent = options.userAgent ?? 'erc20-token-scanner/1.0';
  }

  async getTokenHolders(address: Address, limit = 50): Promise<BlockscoutHolderItem[]> {
    const safeLimit = Math.min(100, Math.max(1, Math.floor(limit)));
    const url =
      `${this.baseUrl}/v2/network/mainnet/evm/${this.chainId}/erc20/${address}/holders?limit=${safeLimit}`;

    try {
      const payload = await fetchJson<RoutescanResponse>(url, {
        timeoutMs: this.timeoutMs,
        retries: 0,
        userAgent: this.userAgent,
      });
      const items = Array.isArray(payload?.items) ? payload.items : [];
      return items
        .filter((item) => item
          && String(item.chainId ?? this.chainId) === String(this.chainId)
          && typeof item.address === 'string'
          && ADDRESS_PATTERN.test(item.address)
          && typeof item.balance === 'string'
          && /^\d+$/.test(item.balance))
        .map((item) => ({
          address: { hash: item.address as Address, is_contract: false },
          value: item.balance as string,
        }));
    } catch (error) {
      this.logger?.debug('Routescan holder request failed', {
        error: error instanceof Error ? error.message : String(error),
      });
      return [];
    }
  }
}
