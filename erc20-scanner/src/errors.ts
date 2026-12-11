import { hexToString } from 'viem';
import type { Hex } from 'viem';

export class ScannerError extends Error {
  readonly code: string;

  constructor(code: string, message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'ScannerError';
    this.code = code;
  }
}

export class RpcError extends ScannerError {
  readonly method: string;
  readonly endpoint: string;
  readonly rpcCode: number | null;
  readonly data: unknown;
  readonly retryable: boolean;
  readonly httpStatus: number | null;

  constructor(args: {
    message: string;
    method: string;
    endpoint: string;
    rpcCode?: number | null;
    data?: unknown;
    retryable?: boolean;
    httpStatus?: number | null;
    cause?: unknown;
  }) {
    super('RPC_ERROR', args.message, { cause: args.cause });
    this.name = 'RpcError';
    this.method = args.method;
    this.endpoint = args.endpoint;
    this.rpcCode = args.rpcCode ?? null;
    this.data = args.data ?? null;
    this.retryable = args.retryable ?? false;
    this.httpStatus = args.httpStatus ?? null;
  }
}

export class ProviderExhaustedError extends ScannerError {
  readonly attempts: number;

  constructor(message: string, attempts: number, cause?: unknown) {
    super('PROVIDER_EXHAUSTED', message, { cause });
    this.name = 'ProviderExhaustedError';
    this.attempts = attempts;
  }
}

export class RevertError extends ScannerError {
  readonly data: Hex | null;
  readonly reason: string;

  constructor(reason: string, data: Hex | null = null) {
    super('EVM_REVERT', reason);
    this.name = 'RevertError';
    this.reason = reason;
    this.data = data;
  }
}

export class HttpError extends ScannerError {
  readonly status: number;
  readonly url: string;
  readonly body: string;
  readonly retryable: boolean;

  constructor(args: {
    message: string;
    status: number;
    url: string;
    body?: string;
    retryable?: boolean;
    cause?: unknown;
  }) {
    super('HTTP_ERROR', args.message, { cause: args.cause });
    this.name = 'HttpError';
    this.status = args.status;
    this.url = args.url;
    this.body = args.body ?? '';
    this.retryable = args.retryable ?? false;
  }
}

const ERROR_STRING_SELECTOR = '0x08c379a0';
const PANIC_SELECTOR = '0x4e487b71';

export function decodeRevertData(data: Hex | string | null | undefined): string {
  if (!data || typeof data !== 'string' || !data.startsWith('0x') || data.length < 10) {
    return 'execution reverted (no revert data)';
  }

  if (data.startsWith(ERROR_STRING_SELECTOR)) {
    try {
      const length = Number.parseInt(data.slice(74, 138), 16);
      if (!Number.isFinite(length) || length < 0) return 'execution reverted';
      const body = data.slice(138, 138 + length * 2);
      const text = stripTrailingNuls(hexToString(`0x${body}` as Hex));
      return text.length > 0 ? text : 'execution reverted';
    } catch {
      return 'execution reverted (undecodable Error(string))';
    }
  }

  if (data.startsWith(PANIC_SELECTOR)) {
    const code = data.slice(10, 74);
    return `panic(0x${code.replace(/^0+/, '') || '0'})`;
  }

  return `custom error ${data.slice(0, 10)}`;
}

function stripTrailingNuls(value: string): string {
  let end = value.length;
  while (end > 0 && value.charCodeAt(end - 1) === 0) end -= 1;
  return value.slice(0, end);
}

export function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === 'string') return error;
  try {
    return JSON.stringify(error);
  } catch {
    return String(error);
  }
}
