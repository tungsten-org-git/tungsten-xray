import {
  decodeRevertData,
  errorMessage,
  ProviderExhaustedError,
  RevertError,
  RpcError,
} from './errors.js';
import type { Logger } from './logger.js';
import { getChainConfig } from './config.js';
import { envValue, maskUrl, sleep, sleepWithSignal } from './utils/index.js';
import type { Address, Hex } from './types.js';

export type BlockTag = number | bigint | Hex | 'latest' | 'earliest' | 'pending' | 'safe' | 'finalized';

export interface RpcCallRequest {
  from?: Address;
  to?: Address;
  data?: Hex;
  value?: Hex;
  gas?: Hex;
  gasPrice?: Hex;
  maxFeePerGas?: Hex;
  maxPriorityFeePerGas?: Hex;
  nonce?: Hex;
  chainId?: Hex;
  accessList?: unknown[];
}

export interface StateOverrideAccount {
  code?: Hex;
  balance?: Hex;
  nonce?: Hex;
  state?: Record<Hex, Hex>;
  stateDiff?: Record<Hex, Hex>;
}

export type StateOverride = Record<string, StateOverrideAccount>;

export interface BlockOverrides {
  number?: Hex;
  time?: Hex;
  gasLimit?: Hex;
  baseFeePerGas?: Hex;
  coinbase?: Address;
  random?: Hex;
}

export interface RpcLog {
  address: Address;
  topics: Hex[];
  data: Hex;
  blockNumber: Hex | null;
  blockHash: Hex | null;
  transactionHash: Hex | null;
  transactionIndex: Hex | null;
  logIndex: Hex | null;
  removed?: boolean;
}

export interface RpcBlock {
  number: Hex | null;
  hash: Hex | null;
  parentHash: Hex;
  timestamp: Hex;
  baseFeePerGas?: Hex;
  gasLimit: Hex;
  gasUsed: Hex;
  miner?: Address;
}

export interface RpcTransaction {
  hash: Hex;
  from: Address;
  to: Address | null;
  blockNumber: Hex | null;
  blockHash: Hex | null;
  nonce: Hex;
  input: Hex;
  value: Hex;
  gas: Hex;
  gasPrice?: Hex;
  maxFeePerGas?: Hex;
  maxPriorityFeePerGas?: Hex;
  chainId?: Hex;
  transactionIndex: Hex | null;
}

export interface RpcReceipt {
  transactionHash: Hex;
  transactionIndex: Hex | null;
  blockHash: Hex;
  blockNumber: Hex;
  from: Address;
  to: Address | null;
  contractAddress: Address | null;
  status: Hex | null;
  gasUsed: Hex;
  effectiveGasPrice?: Hex;
  logs: RpcLog[];
  type?: Hex;
}

export interface LogFilter {
  address?: Address | Address[];
  fromBlock?: BlockTag;
  toBlock?: BlockTag;
  topics?: Array<Hex | Hex[] | null>;
  blockHash?: Hex;
}

export interface RpcRequestItem {
  method: string;
  params: unknown[];
}

export interface RpcBatchItem<T = unknown> {
  result: T | null;
  error: RpcError | RevertError | null;
}

export interface JsonRpcClientOptions {
  timeoutMs?: number;
  retries?: number;
  requestsPerSecond?: number;
  breakerCooldownMs?: number;
  maxBatchSize?: number;
  logger?: Logger;
  userAgent?: string;
  /** Use the first healthy endpoint and fail over only when it fails. */
  preferPrimary?: boolean;
}

interface EndpointState {
  url: string;
  failures: number;
  openUntil: number;
  nextRequestAt: number;
}

interface JsonRpcPayload {
  jsonrpc: '2.0';
  id: number;
  method: string;
  params: unknown[];
}

interface JsonRpcResponse {
  jsonrpc?: string;
  id?: number | string | null;
  result?: unknown;
  error?: { code?: number; message?: string; data?: unknown };
}

/** True when the bundle is running in a browser rather than Node. */
function isBrowser(): boolean {
  return typeof (globalThis as unknown as { window?: unknown }).window !== 'undefined';
}

/** Per-chain environment override, for example BASE_RPC_URLS for chain 8453. */
const RPC_ENV_KEYS: Readonly<Record<number, readonly string[]>> = {
  1: ['ETH_RPC_URLS', 'ETH_RPC_URL'],
  56: ['BSC_RPC_URLS', 'BSC_RPC_URL'],
  8453: ['BASE_RPC_URLS', 'BASE_RPC_URL'],
};

/**
 * Reads the default endpoints from the central chain registry. The registry is
 * loaded lazily so a browser bundle never parses chain data it does not use.
 */
export function defaultRpcUrls(chainId = 1): string[] {
  const keys = RPC_ENV_KEYS[chainId] ?? [`CHAIN_${chainId}_RPC_URLS`, `CHAIN_${chainId}_RPC_URL`];
  for (const key of keys) {
    const fromEnv = envValue(key);
    if (fromEnv && fromEnv.trim().length > 0) {
      return fromEnv
        .split(',')
        .map((value) => value.trim())
        .filter(Boolean);
    }
  }
  return [...getChainConfig(chainId).rpcUrls];
}

export class JsonRpcClient {
  private readonly endpoints: EndpointState[];
  private readonly timeoutMs: number;
  private readonly retries: number;
  private readonly requestsPerSecond: number;
  private readonly breakerCooldownMs: number;
  private readonly maxBatchSize: number;
  private readonly logger: Logger | undefined;
  private readonly userAgent: string;
  private readonly preferPrimary: boolean;
  private nextId = 1;
  private cursor = 0;

  constructor(urls: string[], options: JsonRpcClientOptions = {}) {
    const uniqueUrls = [...new Set(urls.map((url) => url.trim()).filter(Boolean))];
    if (uniqueUrls.length === 0) throw new Error('At least one RPC URL is required');
    for (const url of uniqueUrls) {
      try {
        const parsed = new URL(url);
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
          throw new Error('RPC URL must use http or https');
        }
      } catch (error) {
        throw new Error(`Invalid RPC URL "${maskUrl(url)}": ${errorMessage(error)}`);
      }
    }
    this.endpoints = uniqueUrls.map((url) => ({ url, failures: 0, openUntil: 0, nextRequestAt: 0 }));
    this.timeoutMs = options.timeoutMs ?? 20_000;
    this.retries = Math.max(0, options.retries ?? 2);
    this.requestsPerSecond = normalizedRps(options.requestsPerSecond ?? Number(envValue('RPC_RPS') ?? 12));
    this.breakerCooldownMs = options.breakerCooldownMs ?? 20_000;
    this.maxBatchSize = Math.max(1, options.maxBatchSize ?? 50);
    this.logger = options.logger;
    this.userAgent = options.userAgent ?? 'erc20-token-scanner/1.0';
    this.preferPrimary = options.preferPrimary ?? false;
  }

  get endpointLabels(): string[] {
    return this.endpoints.map((endpoint) => maskUrl(endpoint.url));
  }

  get primaryEndpoint(): string {
    return this.endpoints[0]?.url ?? '';
  }

  async request<T>(method: string, params: unknown[] = [], options: { retries?: number } = {}): Promise<T> {
    const maxAttempts = Math.max(1, (options.retries ?? this.retries) + 1) * this.endpoints.length;
    let lastError: unknown;
    let attempts = 0;
    const excluded = new Set<string>();

    while (attempts < maxAttempts) {
      const endpoint = this.pickEndpoint(excluded);
      excluded.add(endpoint.url);
      await this.acquireSlot(endpoint);
      attempts += 1;
      try {
        const response = await this.postSingle(endpoint, method, params);
        endpoint.failures = 0;
        if (response.error) {
          throw this.toRpcError(endpoint, method, response.error);
        }
        return response.result as T;
      } catch (error) {
        lastError = error;
        if (error instanceof RevertError) throw error;
        if (error instanceof RpcError && !error.retryable) throw error;
        this.recordFailure(endpoint);
        this.logger?.debug(`RPC attempt ${attempts} failed`, {
          method,
          endpoint: maskUrl(endpoint.url),
          error: errorMessage(error),
        });
        // Fail over immediately once; only back off after every endpoint has
        // had a turn. This keeps a dead primary from stalling the scan.
        if (attempts < maxAttempts && attempts >= this.endpoints.length) {
          await sleep(backoffMs(Math.floor(attempts / this.endpoints.length)));
        }
      }
    }

    throw new ProviderExhaustedError(
      `All RPC endpoints failed for ${method} after ${attempts} attempts: ${errorMessage(lastError)}`,
      attempts,
      lastError,
    );
  }

  async batch<T = unknown>(
    calls: RpcRequestItem[],
    options: { retries?: number } = {},
  ): Promise<Array<RpcBatchItem<T>>> {
    if (calls.length === 0) return [];
    if (calls.length > this.maxBatchSize) {
      const results: Array<RpcBatchItem<T>> = [];
      for (let index = 0; index < calls.length; index += this.maxBatchSize) {
        const slice = calls.slice(index, index + this.maxBatchSize);
        results.push(...(await this.batch<T>(slice, options)));
      }
      return results;
    }

    const payload: JsonRpcPayload[] = calls.map((call) => ({
      jsonrpc: '2.0',
      id: this.nextId++,
      method: call.method,
      params: call.params,
    }));

    const endpoint = this.pickEndpoint();
    await this.acquireSlot(endpoint);
    try {
      const responses = await this.postBatch(endpoint, payload);
      endpoint.failures = 0;
      const byId = new Map<number, JsonRpcResponse>();
      for (const response of responses) {
        if (typeof response.id === 'number') byId.set(response.id, response);
      }
      return payload.map((request) => {
        const response = byId.get(request.id);
        if (!response) {
          return {
            result: null,
            error: new RpcError({
              message: 'Missing response in JSON-RPC batch',
              method: request.method,
              endpoint: maskUrl(endpoint.url),
              retryable: true,
            }),
          };
        }
        if (response.error) {
          return { result: null, error: this.toRpcError(endpoint, request.method, response.error) };
        }
        return { result: (response.result ?? null) as T, error: null };
      });
    } catch (error) {
      this.logger?.debug('JSON-RPC batch failed; falling back to single requests', {
        error: errorMessage(error),
      });
      this.recordFailure(endpoint);
      const results: Array<RpcBatchItem<T>> = [];
      for (const call of calls) {
        try {
          const result = await this.request<T>(call.method, call.params, options);
          results.push({ result, error: null });
        } catch (singleError) {
          results.push({ result: null, error: toRpcErrorObject(singleError) });
        }
      }
      return results;
    }
  }

  async call(
    tx: RpcCallRequest,
    block: BlockTag = 'latest',
    stateOverride?: StateOverride,
    blockOverrides?: BlockOverrides,
  ): Promise<Hex> {
    const params: unknown[] = [tx, normalizeBlockTag(block)];
    if (stateOverride || blockOverrides) params.push(stateOverride ?? {});
    if (blockOverrides) params.push(blockOverrides);
    const result = await this.request<Hex | null>('eth_call', params);
    return result ?? '0x';
  }

  async estimateGas(tx: RpcCallRequest, block: BlockTag = 'latest'): Promise<bigint> {
    const result = await this.request<Hex>('eth_estimateGas', [tx, normalizeBlockTag(block)]);
    return BigInt(result);
  }

  async getCode(address: Address, block: BlockTag = 'latest'): Promise<Hex> {
    const result = await this.request<Hex | null>('eth_getCode', [address, normalizeBlockTag(block)]);
    return result ?? '0x';
  }

  async getBalance(address: Address, block: BlockTag = 'latest'): Promise<bigint> {
    const result = await this.request<Hex>('eth_getBalance', [address, normalizeBlockTag(block)]);
    return BigInt(result);
  }

  async getTransactionCount(address: Address, block: BlockTag = 'latest'): Promise<number> {
    const result = await this.request<Hex>('eth_getTransactionCount', [address, normalizeBlockTag(block)]);
    return Number(BigInt(result));
  }

  async getStorageAt(address: Address, slot: Hex, block: BlockTag = 'latest'): Promise<Hex> {
    const result = await this.request<Hex | null>('eth_getStorageAt', [address, slot, normalizeBlockTag(block)]);
    return padWord(result ?? '0x0');
  }

  async getStorageSlots(address: Address, slots: Hex[], block: BlockTag = 'latest'): Promise<Hex[]> {
    const batch = await this.batch<Hex | null>(
      slots.map((slot) => ({ method: 'eth_getStorageAt', params: [address, slot, normalizeBlockTag(block)] })),
    );
    return batch.map((item): Hex => {
      if (item.error) {
        if (item.error instanceof RevertError) throw item.error;
        if (!item.error.retryable) throw item.error;
        return padWord('0x0');
      }
      if (item.result === null) return padWord('0x0');
      return padWord(item.result);
    });
  }

  async getBlockNumber(): Promise<number> {
    const result = await this.request<Hex>('eth_blockNumber', []);
    return Number(BigInt(result));
  }

  async getBlock(block: BlockTag = 'latest', includeTransactions = false): Promise<RpcBlock | null> {
    return this.request<RpcBlock | null>('eth_getBlockByNumber', [normalizeBlockTag(block), includeTransactions]);
  }

  async getTransaction(hash: Hex): Promise<RpcTransaction | null> {
    return this.request<RpcTransaction | null>('eth_getTransactionByHash', [hash]);
  }

  async getTransactionReceipt(hash: Hex): Promise<RpcReceipt | null> {
    return this.request<RpcReceipt | null>('eth_getTransactionReceipt', [hash]);
  }

  async getLogs(filter: LogFilter): Promise<RpcLog[]> {
    const params: Record<string, unknown> = {};
    if (filter.address) params.address = filter.address;
    if (filter.blockHash) {
      params.blockHash = filter.blockHash;
    } else {
      params.fromBlock = normalizeBlockTag(filter.fromBlock ?? 'earliest');
      params.toBlock = normalizeBlockTag(filter.toBlock ?? 'latest');
    }
    if (filter.topics) params.topics = filter.topics;
    const result = await this.request<RpcLog[] | null>('eth_getLogs', [params]);
    return result ?? [];
  }

  async sendRawTransaction(raw: Hex): Promise<Hex> {
    return this.request<Hex>('eth_sendRawTransaction', [raw]);
  }

  close(): void {
    // fetch keeps no pooled state that we own.
  }

  private pickEndpoint(excluded?: Set<string>): EndpointState {
    const now = Date.now();
    const healthy = this.endpoints.filter((endpoint) => endpoint.openUntil <= now);
    const available = healthy.filter((endpoint) => !excluded?.has(endpoint.url));

    if (available.length > 0) {
      if (this.preferPrimary) return available[0] as EndpointState;
      const start = this.cursor;
      const ordered = [...available].sort((a, b) => {
        const aIndex = (this.endpoints.indexOf(a) - start + this.endpoints.length) % this.endpoints.length;
        const bIndex = (this.endpoints.indexOf(b) - start + this.endpoints.length) % this.endpoints.length;
        return aIndex - bIndex;
      });
      const chosen = ordered[0] as EndpointState;
      this.cursor = (this.endpoints.indexOf(chosen) + 1) % this.endpoints.length;
      return chosen;
    }

    // Every healthy endpoint was already tried for this request. Allow a
    // second pass rather than giving up on a transient application error.
    if (healthy.length > 0) {
      if (this.preferPrimary) return healthy[0] as EndpointState;
      const fallback = healthy[this.cursor % healthy.length] as EndpointState;
      this.cursor = (this.cursor + 1) % this.endpoints.length;
      return fallback;
    }

    return this.endpoints.reduce(
      (best, endpoint) => (endpoint.openUntil < best.openUntil ? endpoint : best),
      this.endpoints[0] as EndpointState,
    );
  }

  private async acquireSlot(endpoint: EndpointState): Promise<void> {
    const interval = 1000 / this.requestsPerSecond;
    const now = Date.now();
    const earliest = Math.max(now, endpoint.nextRequestAt);
    endpoint.nextRequestAt = earliest + interval;
    if (earliest > now) await sleep(earliest - now);
  }

  private recordFailure(endpoint: EndpointState): void {
    endpoint.failures += 1;
    if (endpoint.failures >= 3) {
      endpoint.openUntil = Date.now() + this.breakerCooldownMs;
      endpoint.failures = 0;
    }
  }

  private async postSingle(
    endpoint: EndpointState,
    method: string,
    params: unknown[],
  ): Promise<JsonRpcResponse> {
    const payload: JsonRpcPayload = { jsonrpc: '2.0', id: this.nextId++, method, params };
    const body = await this.fetchJson(endpoint, payload);
    if (Array.isArray(body)) {
      const first = body[0] as JsonRpcResponse | undefined;
      if (!first) throw new RpcError({ message: 'Empty JSON-RPC response', method, endpoint: maskUrl(endpoint.url) });
      return first;
    }
    return body;
  }

  private async postBatch(
    endpoint: EndpointState,
    payload: JsonRpcPayload[],
  ): Promise<JsonRpcResponse[]> {
    const body = await this.fetchJson(endpoint, payload);
    if (!Array.isArray(body)) {
      throw new RpcError({
        message: 'JSON-RPC batch response was not an array',
        method: payload[0]?.method ?? 'batch',
        endpoint: maskUrl(endpoint.url),
        retryable: true,
      });
    }
    return body as JsonRpcResponse[];
  }

  private async fetchJson(
    endpoint: EndpointState,
    payload: JsonRpcPayload | JsonRpcPayload[],
  ): Promise<JsonRpcResponse | JsonRpcResponse[]> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new Error(`RPC timeout after ${this.timeoutMs} ms`)), this.timeoutMs);
    try {
      const headers: Record<string, string> = { 'content-type': 'application/json' };
      // User-Agent is a forbidden header in browsers; sending it is ignored or
      // rejected. Keep it for Node clients only.
      if (!isBrowser()) headers['user-agent'] = this.userAgent;
      const response = await fetch(endpoint.url, {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
      const text = await response.text();
      if (!response.ok) {
        const retryable = response.status === 408 || response.status === 429 || response.status === 403 || response.status >= 500;
        throw new RpcError({
          message: `HTTP ${response.status} from ${maskUrl(endpoint.url)}: ${text.slice(0, 200)}`,
          method: Array.isArray(payload) ? 'batch' : payload.method,
          endpoint: maskUrl(endpoint.url),
          retryable,
          httpStatus: response.status,
        });
      }
      let parsed: unknown;
      try {
        parsed = JSON.parse(text);
      } catch (error) {
        throw new RpcError({
          message: `Invalid JSON from ${maskUrl(endpoint.url)}: ${text.slice(0, 200)}`,
          method: Array.isArray(payload) ? 'batch' : payload.method,
          endpoint: maskUrl(endpoint.url),
          retryable: true,
          cause: error,
        });
      }
      return parsed as JsonRpcResponse | JsonRpcResponse[];
    } catch (error) {
      if (error instanceof RpcError) throw error;
      if (controller.signal.aborted) {
        throw new RpcError({
          message: `RPC timeout after ${this.timeoutMs} ms (${maskUrl(endpoint.url)})`,
          method: Array.isArray(payload) ? 'batch' : payload.method,
          endpoint: maskUrl(endpoint.url),
          retryable: true,
          cause: error,
        });
      }
      throw new RpcError({
        message: `Network error for ${maskUrl(endpoint.url)}: ${errorMessage(error)}`,
        method: Array.isArray(payload) ? 'batch' : payload.method,
        endpoint: maskUrl(endpoint.url),
        retryable: true,
        cause: error,
      });
    } finally {
      clearTimeout(timer);
    }
  }

  private toRpcError(
    endpoint: EndpointState,
    method: string,
    error: { code?: number; message?: string; data?: unknown },
  ): RpcError | RevertError {
    const message = error.message ?? 'Unknown JSON-RPC error';
    const data = extractRevertData(error.data);
    if (isRevertMessage(message, error.code, data)) {
      const reasonFromMessage = /execution reverted:\s*(.+)$/i.exec(message)?.[1]?.trim();
      const reason = data ? decodeRevertData(data) : reasonFromMessage ?? 'execution reverted';
      return new RevertError(reason, data);
    }

    const retryable =
      error.code === -32603 ||
      error.code === -32005 ||
      error.code === -32601 ||
      /(rate limit|too many requests|try again|header not found|timeout|temporar|busy|overload|capacity)/i.test(
        message,
      );
    return new RpcError({
      message,
      method,
      endpoint: maskUrl(endpoint.url),
      rpcCode: error.code ?? null,
      data: error.data,
      retryable,
    });
  }
}

export function normalizeBlockTag(block: BlockTag): string {
  if (typeof block === 'number') return `0x${Math.max(0, Math.trunc(block)).toString(16)}`;
  if (typeof block === 'bigint') return `0x${block.toString(16)}`;
  return block;
}

export function padWord(value: string): Hex {
  const stripped = value.startsWith('0x') ? value.slice(2) : value;
  if (stripped.length === 0) return `0x${'0'.repeat(64)}`;
  if (stripped.length > 64) return `0x${stripped.slice(-64)}`;
  return `0x${stripped.padStart(64, '0')}`;
}

export function storageToAddress(value: Hex): Address {
  const clean = value.slice(2).padStart(64, '0');
  return `0x${clean.slice(24)}` as Address;
}

function extractRevertData(data: unknown): Hex | null {
  if (typeof data === 'string' && data.startsWith('0x')) return data as Hex;
  if (data && typeof data === 'object') {
    const record = data as Record<string, unknown>;
    if (typeof record.data === 'string' && record.data.startsWith('0x')) return record.data as Hex;
    if (typeof record.result === 'string' && record.result.startsWith('0x')) return record.result as Hex;
  }
  return null;
}

function isRevertMessage(message: string, code: number | undefined, data: Hex | null): boolean {
  if (code === 3) return true;
  if (data) return true;
  if (/rate limit|too many requests|header not found|timeout|temporar|busy/i.test(message)) return false;
  return /execution reverted|revert(ed)?\b/i.test(message);
}

function toRpcErrorObject(error: unknown): RpcError | RevertError {
  if (error instanceof RpcError || error instanceof RevertError) return error;
  return new RpcError({
    message: errorMessage(error),
    method: 'unknown',
    endpoint: 'unknown',
    retryable: false,
  });
}

function normalizedRps(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return 1;
  return Math.max(0.5, Math.min(value, 100));
}

function backoffMs(attempt: number): number {
  return Math.min(3000, 250 * 2 ** attempt) + Math.floor(Math.random() * 200);
}

/** True when the address has code at the given block. RPC failures count as no code. */
export async function hasCode(
  rpc: JsonRpcClient,
  address: Address,
  block: BlockTag = 'latest',
): Promise<boolean> {
  try {
    return (await rpc.getCode(address, block)) !== '0x';
  } catch {
    return false;
  }
}

export async function waitForRpc(
  client: JsonRpcClient,
  options: { attempts?: number; intervalMs?: number; signal?: AbortSignal } = {},
): Promise<number> {
  const attempts = options.attempts ?? 40;
  const intervalMs = options.intervalMs ?? 250;
  let lastError: unknown;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      return await client.getBlockNumber();
    } catch (error) {
      lastError = error;
      await sleepWithSignal(intervalMs, options.signal);
    }
  }
  throw lastError instanceof Error ? lastError : new Error('RPC did not become ready');
}
