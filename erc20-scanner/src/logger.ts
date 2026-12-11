export type LogLevel = 'silent' | 'error' | 'warn' | 'info' | 'debug';

const LEVEL_WEIGHT: Record<LogLevel, number> = {
  silent: 0,
  error: 1,
  warn: 2,
  info: 3,
  debug: 4,
};

export interface Logger {
  readonly level: LogLevel;
  child(scope: string): Logger;
  error(message: string, meta?: Record<string, unknown>): void;
  warn(message: string, meta?: Record<string, unknown>): void;
  info(message: string, meta?: Record<string, unknown>): void;
  debug(message: string, meta?: Record<string, unknown>): void;
}

export class ConsoleLogger implements Logger {
  readonly level: LogLevel;
  private readonly scope: string | null;

  constructor(level: LogLevel = 'warn', scope: string | null = null) {
    this.level = level;
    this.scope = scope;
  }

  child(scope: string): Logger {
    return new ConsoleLogger(this.level, this.scope ? `${this.scope}:${scope}` : scope);
  }

  error(message: string, meta?: Record<string, unknown>): void {
    this.write('error', message, meta);
  }

  warn(message: string, meta?: Record<string, unknown>): void {
    this.write('warn', message, meta);
  }

  info(message: string, meta?: Record<string, unknown>): void {
    this.write('info', message, meta);
  }

  debug(message: string, meta?: Record<string, unknown>): void {
    this.write('debug', message, meta);
  }

  private write(level: Exclude<LogLevel, 'silent'>, message: string, meta?: Record<string, unknown>): void {
    if (LEVEL_WEIGHT[level] > LEVEL_WEIGHT[this.level]) return;
    const prefix = `[${level.toUpperCase()}]${this.scope ? ` [${this.scope}]` : ''}`;
    if (meta && Object.keys(meta).length > 0) {
      process.stderr.write(`${prefix} ${message} ${safeMeta(meta)}\n`);
    } else {
      process.stderr.write(`${prefix} ${message}\n`);
    }
  }
}

export class SilentLogger implements Logger {
  readonly level: LogLevel = 'silent';
  child(): Logger {
    return this;
  }
  error(): void {}
  warn(): void {}
  info(): void {}
  debug(): void {}
}

export function createLogger(level: LogLevel = 'warn'): Logger {
  return level === 'silent' ? new SilentLogger() : new ConsoleLogger(level);
}

function safeMeta(meta: Record<string, unknown>): string {
  try {
    return JSON.stringify(meta, (_key, value: unknown) => {
      if (typeof value === 'bigint') return value.toString();
      if (typeof value === 'string' && /(api[-_]?key|authorization|secret|token=)/i.test(value)) {
        return '[redacted]';
      }
      return value;
    });
  } catch {
    return '[unserializable metadata]';
  }
}
