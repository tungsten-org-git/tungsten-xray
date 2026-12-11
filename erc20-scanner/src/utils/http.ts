import { HttpError } from '../errors.js';
import { sleepWithSignal } from './async.js';
import { maskUrl } from './text.js';

export interface HttpOptions {
  timeoutMs?: number;
  retries?: number;
  headers?: Record<string, string>;
  userAgent?: string;
  signal?: AbortSignal;
}

const DEFAULT_HEADERS: Record<string, string> = {
  accept: 'application/json',
};

export async function fetchJson<T>(url: string, options: HttpOptions = {}): Promise<T> {
  const response = await fetchText(url, options);
  try {
    return JSON.parse(response) as T;
  } catch (error) {
    throw new HttpError({
      message: `Invalid JSON from ${maskUrl(url)}`,
      status: 200,
      url,
      body: response.slice(0, 300),
      retryable: false,
      cause: error,
    });
  }
}

export async function fetchText(url: string, options: HttpOptions = {}): Promise<string> {
  const timeoutMs = options.timeoutMs ?? 20_000;
  const retries = options.retries ?? 2;
  let lastError: unknown;

  for (let attempt = 0; attempt <= retries; attempt += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new Error(`HTTP timeout after ${timeoutMs} ms`)), timeoutMs);
    const abortForward = (): void => controller.abort(options.signal?.reason);
    options.signal?.addEventListener('abort', abortForward, { once: true });

    try {
      const response = await fetch(url, {
        method: 'GET',
        headers: requestHeaders(options),
        signal: controller.signal,
      });

      if (response.ok) {
        return await response.text();
      }

      const body = await response.text();
      const retryable = response.status === 429 || response.status === 408 || response.status >= 500;
      if (attempt < retries && retryable) {
        const retryAfter = parseRetryAfter(response.headers.get('retry-after'));
        await sleepWithSignal(retryAfter ?? backoffMs(attempt), options.signal);
        continue;
      }
      throw new HttpError({
        message: `HTTP ${response.status} from ${maskUrl(url)}`,
        status: response.status,
        url,
        body: body.slice(0, 500),
        retryable,
      });
    } catch (error) {
      lastError = error;
      if (error instanceof HttpError && !error.retryable) throw error;
      if (options.signal?.aborted) throw options.signal.reason ?? error;
      if (attempt < retries) {
        await sleepWithSignal(backoffMs(attempt), options.signal);
        continue;
      }
    } finally {
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', abortForward);
    }
  }

  if (lastError instanceof HttpError) throw lastError;
  throw new HttpError({
    message: `Network error for ${maskUrl(url)}: ${lastError instanceof Error ? lastError.message : String(lastError)}`,
    status: 0,
    url,
    retryable: true,
    cause: lastError,
  });
}

function requestHeaders(options: HttpOptions): Record<string, string> {
  const headers: Record<string, string> = { ...DEFAULT_HEADERS, ...options.headers };
  // Browsers forbid User-Agent. Node gets it so indexers can identify the tool.
  if (typeof (globalThis as unknown as { window?: unknown }).window === 'undefined') {
    headers['user-agent'] = options.userAgent ?? 'erc20-token-scanner/1.0';
  }
  return headers;
}

function parseRetryAfter(value: string | null): number | null {
  if (!value) return null;
  const seconds = Number(value);
  if (Number.isFinite(seconds) && seconds >= 0) return Math.min(seconds * 1000, 30_000);
  const date = Date.parse(value);
  if (Number.isFinite(date)) return Math.max(0, Math.min(date - Date.now(), 30_000));
  return null;
}

function backoffMs(attempt: number): number {
  return Math.min(4000, 300 * 2 ** attempt) + Math.floor(Math.random() * 150);
}
