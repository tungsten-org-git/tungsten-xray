import { HttpError } from '../errors.js';
import { fetchJson } from '../utils/index.js';
import type { Logger } from '../logger.js';
import { maskUrl } from '../utils/index.js';
import type { Address } from '../types.js';

export interface SourcifySource {
  content?: string;
  keccak256?: string;
  urls?: string[];
}

export interface SourcifyContract {
  abi?: unknown;
  compilation?: {
    language?: string;
    compiler?: string;
    compilerVersion?: string;
    name?: string;
    fullyQualifiedName?: string;
  } | null;
  sources?: Record<string, string | SourcifySource> | null;
  proxyResolution?: {
    isProxy?: boolean;
    proxyType?: string | null;
    implementations?: Array<{ address?: string; name?: string }> | null;
  } | null;
  metadata?: unknown;
  match?: string | null;
  creationMatch?: string | null;
  runtimeMatch?: string | null;
  verifiedAt?: string | null;
  chainId?: number;
  address?: string;
}

export interface SourcifyClientOptions {
  baseUrl: string;
  timeoutMs?: number;
  logger?: Logger;
  userAgent?: string;
}

export class SourcifyClient {
  private readonly baseUrl: string;
  private readonly timeoutMs: number;
  private readonly logger: Logger | undefined;
  private readonly userAgent: string;

  constructor(options: SourcifyClientOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, '');
    this.timeoutMs = options.timeoutMs ?? 20_000;
    this.logger = options.logger;
    this.userAgent = options.userAgent ?? 'erc20-token-scanner/1.0';
  }

  get endpoint(): string {
    return this.baseUrl;
  }

  async getContract(chainId: number, address: Address): Promise<SourcifyContract | null> {
    const fields = 'abi,compilation,sources,proxyResolution,metadata,creationMatch,runtimeMatch,verifiedAt';
    const url = `${this.baseUrl}/v2/contract/${chainId}/${address}?fields=${fields}`;
    try {
      const payload = await fetchJson<SourcifyContract>(url, {
        timeoutMs: this.timeoutMs,
        retries: 1,
        userAgent: this.userAgent,
      });
      if (!payload || !Array.isArray(payload.abi)) return payload ?? null;
      return payload;
    } catch (error) {
      if (error instanceof HttpError && error.status === 404) return null;
      this.logger?.debug('Sourcify request failed', {
        address,
        endpoint: maskUrl(this.baseUrl),
        error: error instanceof Error ? error.message : String(error),
      });
      return null;
    }
  }
}

export function sourcifySources(contract: SourcifyContract | null): Record<string, string> {
  const out: Record<string, string> = {};
  if (!contract?.sources) return out;
  for (const [path, value] of Object.entries(contract.sources)) {
    if (typeof value === 'string') {
      out[path] = value;
    } else if (value && typeof value.content === 'string') {
      out[path] = value.content;
    }
  }
  return out;
}
