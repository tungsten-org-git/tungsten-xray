import { fetchJson } from '../utils/index.js';
import type { Logger } from '../logger.js';
import { maskUrl } from '../utils/index.js';
import type { Address, Hex } from '../types.js';

interface EtherscanResponse<T> {
  status: string;
  message: string;
  result: T | string;
}

export interface EtherscanSourceResult {
  SourceCode: string;
  ABI: string;
  ContractName: string;
  CompilerVersion: string;
  OptimizationUsed: string;
  Runs: string;
  ConstructorArguments: string;
  EVMVersion: string;
  Library: string;
  LicenseType: string;
  Proxy: string;
  Implementation: string;
  SwarmSource: string;
}

export interface EtherscanCreationResult {
  contractAddress: Address;
  contractCreator: Address;
  txHash: Hex;
}

export interface EtherscanSourceBundle {
  primarySource: string;
  additionalSources: Record<string, string>;
  abi: unknown;
  contractName: string;
  compilerVersion: string;
  proxy: boolean;
  implementation: Address | null;
}

export interface EtherscanClientOptions {
  apiKey: string;
  baseUrl?: string;
  chainId?: number;
  timeoutMs?: number;
  logger?: Logger;
}

export class EtherscanClient {
  private readonly apiKey: string;
  private readonly baseUrl: string;
  private readonly chainId: number;
  private readonly timeoutMs: number;
  private readonly logger: Logger | undefined;

  constructor(options: EtherscanClientOptions) {
    this.apiKey = options.apiKey;
    this.baseUrl = (options.baseUrl ?? 'https://api.etherscan.io/v2/api').replace(/\/+$/, '');
    this.chainId = options.chainId ?? 1;
    this.timeoutMs = options.timeoutMs ?? 20_000;
    this.logger = options.logger;
  }

  get enabled(): boolean {
    return this.apiKey.trim().length > 0;
  }

  async getSource(address: Address): Promise<EtherscanSourceBundle | null> {
    if (!this.enabled) return null;
    const payload = await this.query<EtherscanSourceResult[]>({
      module: 'contract',
      action: 'getsourcecode',
      address,
    });
    const first = Array.isArray(payload) ? payload[0] : null;
    if (!first || !first.ABI || first.ABI === 'Contract source code not verified') return null;
    const abi = parseAbiJson(first.ABI);
    if (!abi) return null;
    const extracted = extractEtherscanSources(first.SourceCode);
    return {
      primarySource: extracted.primary,
      additionalSources: extracted.additional,
      abi,
      contractName: first.ContractName || 'Unknown',
      compilerVersion: first.CompilerVersion || 'unknown',
      proxy: first.Proxy === '1',
      implementation:
        first.Implementation && /^0x[0-9a-fA-F]{40}$/.test(first.Implementation)
          ? (first.Implementation as Address)
          : null,
    };
  }

  async getCreation(address: Address): Promise<EtherscanCreationResult | null> {
    if (!this.enabled) return null;
    const payload = await this.query<EtherscanCreationResult[]>({
      module: 'contract',
      action: 'getcontractcreation',
      contractaddresses: address,
    });
    return Array.isArray(payload) ? payload[0] ?? null : null;
  }

  private async query<T>(params: Record<string, string>): Promise<T | null> {
    const query = new URLSearchParams({
      chainid: String(this.chainId),
      ...params,
      apikey: this.apiKey,
    });
    const url = `${this.baseUrl}?${query.toString()}`;
    try {
      const response = await fetchJson<EtherscanResponse<T>>(url, {
        timeoutMs: this.timeoutMs,
        retries: 1,
        userAgent: 'erc20-token-scanner/1.0',
      });
      if (response.status !== '1' || typeof response.result === 'string') {
        this.logger?.debug('Etherscan returned no data', {
          message: response.message,
          result: typeof response.result === 'string' ? response.result.slice(0, 200) : '',
          endpoint: maskUrl(this.baseUrl),
        });
        return null;
      }
      return response.result;
    } catch (error) {
      this.logger?.debug('Etherscan request failed', {
        error: error instanceof Error ? error.message : String(error),
        endpoint: maskUrl(this.baseUrl),
      });
      return null;
    }
  }
}

function parseAbiJson(value: string): unknown[] | null {
  try {
    const parsed: unknown = JSON.parse(value);
    return Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function extractEtherscanSources(source: string): {
  primary: string;
  additional: Record<string, string>;
} {
  if (!source) return { primary: '', additional: {} };
  const trimmed = source.trim();
  if (trimmed.startsWith('{')) {
    const candidates = [trimmed];
    if (trimmed.startsWith('{{') && trimmed.endsWith('}}')) candidates.push(trimmed.slice(1, -1));
    for (const candidate of candidates) {
      try {
        const parsed = JSON.parse(candidate) as {
          sources?: Record<string, { content?: string }>;
        };
        if (parsed.sources) {
          const entries = Object.entries(parsed.sources);
          const additional: Record<string, string> = {};
          for (const [path, item] of entries) {
            if (typeof item.content === 'string') additional[path] = item.content;
          }
          return { primary: '', additional };
        }
      } catch {
        // Fall through to a single-file source.
      }
    }
  }
  return { primary: source, additional: {} };
}
