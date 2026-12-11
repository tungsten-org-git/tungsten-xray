import type { Address } from 'viem';
import { fetchJson } from '../utils/index.js';
import type { Logger } from '../logger.js';

interface GeckoTokenResponse {
  data?: {
    attributes?: {
      holders?: {
        count?: number;
        distribution_percentage?: {
          top_10?: string;
        } | null;
      } | null;
      developer_address?: string | null;
      developer_holding_percentage?: string | null;
      is_honeypot?: boolean | null;
    };
  };
}

interface GeckoPoolsResponse {
  data?: Array<{
    attributes?: {
      pool_created_at?: string | null;
    };
  }>;
}

export interface GeckoTokenInfo {
  totalHolders: number | null;
  top10Percent: number | null;
  developerAddress: Address | null;
  developerHoldingPercent: number | null;
  isHoneypot: boolean | null;
  /** Earliest indexed pool creation time; used when no explorer creation index exists. */
  firstPoolCreatedAt: string | null;
}

export interface GeckoTerminalClientOptions {
  timeoutMs?: number;
  logger?: Logger;
  userAgent?: string;
}

/**
 * Keyless GeckoTerminal token metadata. It supplies holder count and the
 * indexed top-10 distribution when a full holder API needs a paid key. Every
 * balance that the scanner prints is still re-read from the token contract.
 */
export class GeckoTerminalClient {
  private readonly timeoutMs: number;
  private readonly logger: Logger | undefined;
  private readonly userAgent: string;

  constructor(options: GeckoTerminalClientOptions = {}) {
    this.timeoutMs = options.timeoutMs ?? 3_000;
    this.logger = options.logger;
    this.userAgent = options.userAgent ?? 'erc20-token-scanner/1.0';
  }

  async getTokenInfo(network: string, address: Address): Promise<GeckoTokenInfo | null> {
    const base =
      `https://api.geckoterminal.com/api/v2/networks/${encodeURIComponent(network)}` +
      `/tokens/${address}`;
    try {
      // The info endpoint has holder breadth; the pools endpoint has the first
      // pool date. BSC has no public creation index, so this date is the only
      // keyless age signal for non-blue-chip tokens.
      const [infoResult, poolsResult] = await Promise.allSettled([
        fetchJson<GeckoTokenResponse>(`${base}/info`, {
          timeoutMs: this.timeoutMs,
          retries: 0,
          userAgent: this.userAgent,
        }),
        fetchJson<GeckoPoolsResponse>(`${base}/pools?page=1`, {
          timeoutMs: this.timeoutMs,
          retries: 0,
          userAgent: this.userAgent,
        }),
      ]);
      const attributes = infoResult.status === 'fulfilled'
        ? infoResult.value?.data?.attributes
        : null;
      const pools = poolsResult.status === 'fulfilled' && Array.isArray(poolsResult.value?.data)
        ? poolsResult.value.data
        : [];
      const createdTimes = pools
        .map((pool) => Date.parse(pool.attributes?.pool_created_at ?? ''))
        .filter((time) => Number.isFinite(time));
      const firstPoolCreatedAt = createdTimes.length > 0
        ? new Date(Math.min(...createdTimes)).toISOString()
        : null;
      if (!attributes) {
        return {
          totalHolders: null,
          top10Percent: null,
          developerAddress: null,
          developerHoldingPercent: null,
          isHoneypot: null,
          firstPoolCreatedAt,
        };
      }
      const holderCount = Number(attributes.holders?.count);
      const top10 = Number(attributes.holders?.distribution_percentage?.top_10);
      const developer = attributes.developer_address;
      const developerPercent = Number(attributes.developer_holding_percentage);
      return {
        totalHolders: Number.isFinite(holderCount) && holderCount >= 0 ? holderCount : null,
        top10Percent: Number.isFinite(top10) && top10 >= 0 && top10 <= 100 ? top10 : null,
        developerAddress:
          typeof developer === 'string' && /^0x[0-9a-fA-F]{40}$/.test(developer)
            ? (developer as Address)
            : null,
        developerHoldingPercent:
          Number.isFinite(developerPercent) && developerPercent >= 0 ? developerPercent : null,
        isHoneypot: typeof attributes.is_honeypot === 'boolean' ? attributes.is_honeypot : null,
        firstPoolCreatedAt,
      };
    } catch (error) {
      this.logger?.debug('GeckoTerminal request failed', {
        error: error instanceof Error ? error.message : String(error),
      });
      return null;
    }
  }
}
