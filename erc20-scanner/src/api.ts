import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { z } from 'zod';
import { listChains, SUPPORTED_CHAIN_IDS } from './config.js';
import { errorMessage } from './errors.js';
import { createLogger, type Logger } from './logger.js';
import { Semaphore } from './utils/index.js';
import { TOOL_VERSION } from './report/builder.js';
import { scanToken } from './scanner.js';
import type { ScanReport } from './types.js';

export interface ApiServerOptions {
  host?: string;
  port?: number;
  apiKey?: string | null;
  maxConcurrent?: number;
  cacheTtlMs?: number;
  logger?: Logger;
}

export interface ApiServer {
  readonly url: string;
  readonly port: number;
  close(): Promise<void>;
}

const ScanRequestSchema = z
  .object({
    address: z.string().regex(/^0x[0-9a-fA-F]{40}$/),
    chainId: z.number().int().refine((value) => SUPPORTED_CHAIN_IDS.includes(value), 'unsupported chainId').optional(),
    blockNumber: z.union([z.number().int().min(0), z.literal('latest')]).optional(),
    simulation: z.enum(['auto', 'fork', 'atomic', 'none']).optional(),
    deepProbes: z.boolean().optional(),
    includeHolders: z.boolean().optional(),
    includeLiquidity: z.boolean().optional(),
    rpcUrls: z.array(z.string().url()).min(1).max(8).optional(),
    etherscanApiKey: z.string().min(1).max(200).optional(),
  })
  .strict();

interface CacheEntry {
  expiresAt: number;
  report: ScanReport;
}

export async function startApiServer(options: ApiServerOptions = {}): Promise<ApiServer> {
  const logger = options.logger ?? createLogger('info');
  const host = options.host ?? process.env.SCANNER_HOST ?? '127.0.0.1';
  const port = options.port ?? Number(process.env.SCANNER_PORT ?? 8787);
  const apiKey = options.apiKey ?? process.env.SCANNER_API_KEY ?? '';
  const semaphore = new Semaphore(Math.max(1, options.maxConcurrent ?? Number(process.env.SCANNER_MAX_CONCURRENT ?? 2)));
  const cacheTtlMs = options.cacheTtlMs ?? 5 * 60_000;
  const cache = new Map<string, CacheEntry>();
  const startedAt = Date.now();

  const server = createServer((request, response) => {
    void handle(request, response).catch((error) => {
      logger.error('Unhandled API error', { error: errorMessage(error) });
      if (!response.headersSent) sendJson(response, 500, { error: { code: 'INTERNAL', message: 'Unhandled error' } });
      else response.end();
    });
  });

  async function handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const method = request.method ?? 'GET';
    const url = new URL(request.url ?? '/', `http://${request.headers.host ?? 'localhost'}`);

    if (method === 'OPTIONS') {
      response.writeHead(204, corsHeaders());
      response.end();
      return;
    }

    if (url.pathname === '/healthz' && method === 'GET') {
      sendJson(response, 200, {
        status: 'ok',
        version: TOOL_VERSION,
        uptimeSeconds: Math.round((Date.now() - startedAt) / 1000),
        queue: semaphore.pending,
        running: semaphore.running,
      });
      return;
    }

    if (url.pathname === '/v1/chains' && method === 'GET') {
      sendJson(response, 200, {
        chains: listChains().map((chain) => ({
          chainId: chain.chainId,
          name: chain.name,
          nativeSymbol: chain.nativeSymbol,
          v2: chain.v2.map((dex) => dex.name),
          v3: chain.v3.map((dex) => dex.name),
        })),
      });
      return;
    }

    if (!requireAuth(request, apiKey)) {
      sendJson(response, 401, { error: { code: 'UNAUTHORIZED', message: 'Missing or invalid API key' } });
      return;
    }

    if (url.pathname === '/v1/scan' && method === 'POST') {
      let body: string;
      try {
        body = await readBody(request, 64 * 1024);
      } catch (error) {
        sendJson(response, 400, {
          error: { code: 'INVALID_REQUEST', message: errorMessage(error) },
        });
        return;
      }
      let parsed: z.infer<typeof ScanRequestSchema>;
      try {
        parsed = ScanRequestSchema.parse(JSON.parse(body));
      } catch (error) {
        sendJson(response, 400, {
          error: { code: 'INVALID_REQUEST', message: describeValidation(error) },
        });
        return;
      }
      if (semaphore.pending > semaphore.running * 8 + 8) {
        sendJson(response, 503, { error: { code: 'BUSY', message: 'Too many queued scans' } });
        return;
      }
      const release = await semaphore.acquire();
      try {
        const report = await runScan(parsed);
        sendJson(response, 200, report);
      } catch (error) {
        sendScanError(response, error);
      } finally {
        release();
      }
      return;
    }

    const match = /^\/v1\/(?:scan|report)\/(0x[0-9a-fA-F]{40})$/.exec(url.pathname);
    if (match && (method === 'GET' || method === 'POST')) {
      if (!match[1]) {
        sendJson(response, 400, { error: { code: 'INVALID_ADDRESS', message: 'Invalid address' } });
        return;
      }
      const chainParam = url.searchParams.get('chainId') ?? url.searchParams.get('chain');
      const chainId = chainParam === null ? undefined : Number(chainParam);
      if (chainId !== undefined && (!Number.isInteger(chainId) || !SUPPORTED_CHAIN_IDS.includes(chainId))) {
        sendJson(response, 400, {
          error: { code: 'INVALID_CHAIN', message: `chainId must be one of ${SUPPORTED_CHAIN_IDS.join(', ')}` },
        });
        return;
      }
      const blockParam = url.searchParams.get('block');
      let blockNumber: number | 'latest' | undefined;
      if (blockParam && blockParam !== 'latest') {
        const numeric = Number(blockParam);
        if (!Number.isInteger(numeric) || numeric < 0) {
          sendJson(response, 400, { error: { code: 'INVALID_BLOCK', message: 'block must be a block number' } });
          return;
        }
        blockNumber = numeric;
      } else if (blockParam === 'latest') {
        blockNumber = 'latest';
      }
      const simulation = url.searchParams.get('simulation');
      if (simulation && !['auto', 'fork', 'atomic', 'none'].includes(simulation)) {
        sendJson(response, 400, { error: { code: 'INVALID_SIMULATION', message: 'simulation must be auto, fork, atomic or none' } });
        return;
      }
      if (semaphore.pending > semaphore.running * 8 + 8) {
        sendJson(response, 503, { error: { code: 'BUSY', message: 'Too many queued scans' } });
        return;
      }
      const release = await semaphore.acquire();
      try {
        const report = await runScan({
          address: match[1],
          chainId,
          blockNumber,
          simulation: simulation as 'auto' | 'fork' | 'atomic' | 'none' | undefined,
          deepProbes: url.searchParams.get('deep') === '1' || url.searchParams.get('deep') === 'true',
          includeHolders: url.searchParams.get('holders') !== '0',
          includeLiquidity: url.searchParams.get('liquidity') !== '0',
        });
        sendJson(response, 200, report);
      } catch (error) {
        sendScanError(response, error);
      } finally {
        release();
      }
      return;
    }

    sendJson(response, 404, { error: { code: 'NOT_FOUND', message: `No route for ${method} ${url.pathname}` } });
  }

  async function runScan(input: z.infer<typeof ScanRequestSchema>): Promise<ScanReport> {
    const key = JSON.stringify({
      address: input.address.toLowerCase(),
      chain: input.chainId ?? 1,
      block: input.blockNumber ?? 'latest',
      simulation: input.simulation ?? 'auto',
      deep: input.deepProbes ?? false,
      holders: input.includeHolders !== false,
      liquidity: input.includeLiquidity !== false,
      rpc: input.rpcUrls ?? null,
    });
    const cached = cache.get(key);
    if (cached && cached.expiresAt > Date.now()) {
      logger.debug('Scan cache hit', { address: input.address });
      return cached.report;
    }
    const report = await scanToken({
      address: input.address as ScanReport['token']['address'],
      chainId: input.chainId,
      blockNumber: input.blockNumber,
      simulation: input.simulation,
      deepProbes: input.deepProbes,
      includeHolders: input.includeHolders,
      includeLiquidity: input.includeLiquidity,
      rpcUrls: input.rpcUrls,
      etherscanApiKey: input.etherscanApiKey,
      logLevel: 'warn',
    });
    cache.set(key, { expiresAt: Date.now() + cacheTtlMs, report });
    if (cache.size > 50) {
      const oldest = [...cache.entries()].sort((a, b) => a[1].expiresAt - b[1].expiresAt)[0];
      if (oldest) cache.delete(oldest[0]);
    }
    return report;
  }

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => resolve());
  });
  const address = server.address();
  const actualPort = typeof address === 'object' && address ? address.port : port;
  logger.info('API server listening', { host, port: actualPort });

  return {
    url: `http://${host === '0.0.0.0' ? '127.0.0.1' : host}:${actualPort}`,
    port: actualPort,
    async close(): Promise<void> {
      await new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      });
    },
  };
}

function requireAuth(request: IncomingMessage, apiKey: string): boolean {
  if (apiKey.trim().length === 0) return true;
  const headerKey = request.headers['x-api-key'];
  if (typeof headerKey === 'string' && safeEqual(headerKey, apiKey)) return true;
  const authorization = request.headers.authorization;
  if (typeof authorization === 'string' && /^Bearer\s+/i.test(authorization)) {
    return safeEqual(authorization.replace(/^Bearer\s+/i, ''), apiKey);
  }
  return false;
}

function safeEqual(left: string, right: string): boolean {
  if (left.length !== right.length) return false;
  let diff = 0;
  for (let index = 0; index < left.length; index += 1) {
    diff |= left.charCodeAt(index) ^ right.charCodeAt(index);
  }
  return diff === 0;
}

async function readBody(request: IncomingMessage, limit: number): Promise<string> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of request) {
    const buffer = typeof chunk === 'string' ? Buffer.from(chunk) : (chunk as Buffer);
    total += buffer.length;
    if (total > limit) throw new Error(`Request body exceeds ${limit} bytes`);
    chunks.push(buffer);
  }
  return Buffer.concat(chunks).toString('utf8');
}

function sendJson(response: ServerResponse, status: number, payload: unknown): void {
  const body = JSON.stringify(payload);
  response.writeHead(status, {
    ...corsHeaders(),
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    'cache-control': 'no-store',
  });
  response.end(body);
}

function corsHeaders(): Record<string, string> {
  return {
    'access-control-allow-origin': '*',
    'access-control-allow-methods': 'GET, POST, OPTIONS',
    'access-control-allow-headers': 'content-type, x-api-key, authorization',
  };
}

function describeValidation(error: unknown): string {
  if (error instanceof z.ZodError) {
    return error.issues.map((issue) => `${issue.path.join('.') || 'body'}: ${issue.message}`).join('; ');
  }
  return errorMessage(error);
}

function sendScanError(response: ServerResponse, error: unknown): void {
  const message = errorMessage(error);
  const status = /no contract code|zero address|ahead of the chain head/i.test(message) ? 422 : 500;
  sendJson(response, status, { error: { code: status === 422 ? 'UNSCANNABLE' : 'SCAN_FAILED', message } });
}

