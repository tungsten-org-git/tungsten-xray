#!/usr/bin/env node
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { Command, Option } from 'commander';
import { errorMessage } from './errors.js';
import type { LogLevel } from './logger.js';
import { renderReport } from './report/text.js';
import { TOOL_VERSION } from './report/builder.js';
import { SUPPORTED_CHAIN_IDS } from './config.js';
import { scanToken } from './scanner.js';
import type { ScanReport } from './types.js';

const LOG_LEVELS: LogLevel[] = ['silent', 'error', 'warn', 'info', 'debug'];
const SIMULATION_MODES = ['auto', 'fork', 'atomic', 'none'] as const;

interface ScanCliOptions {
  json?: string;
  chain: string;
  block?: string;
  rpc?: string;
  simulation: string;
  deep: boolean;
  holders: boolean;
  liquidity: boolean;
  etherscanKey?: string;
  logLevel: string;
  failOn: string;
  color: boolean;
  timeout: string;
}

const program = new Command();

program
  .name('erc20-scanner')
  .description('ERC-20 token security and due-diligence scanner for Ethereum and Base mainnet')
  .version(TOOL_VERSION, '--version', 'print the scanner version')
  .showHelpAfterError();

program
  .command('scan')
  .description('scan one token and print a risk report')
  .argument('<address>', 'ERC-20 contract address')
  .option('--json <file>', 'write the JSON report to a file, or "-" for stdout only')
  .option('--chain <id>', 'chain ID to scan: 1 (Ethereum) or 8453 (Base)', '1')
  .option('--block <number>', 'pin the scan to a historical block number')
  .option('--rpc <urls>', 'comma-separated RPC endpoints (overrides ETH_RPC_URLS or BASE_RPC_URLS)')
  .addOption(
    new Option('--simulation <mode>', 'trade simulation mode')
      .choices([...SIMULATION_MODES])
      .default('auto'),
  )
  .option('--deep', 'run dynamic block and timestamp probes plus the size ladder', false)
  .option('--no-holders', 'skip holder analysis')
  .option('--no-liquidity', 'skip liquidity analysis')
  .option('--etherscan-key <key>', 'Etherscan API key (or set ETHERSCAN_API_KEY)')
  .addOption(
    new Option('--log-level <level>', 'stderr log level')
      .choices(LOG_LEVELS)
      .default('warn'),
  )
  .addOption(
    new Option('--fail-on <level>', 'exit with code 2 when the verdict reaches this level')
      .choices(['none', 'caution', 'high', 'critical'])
      .default('none'),
  )
  .option('--no-color', 'disable ANSI colors')
  .option('--timeout <ms>', 'overall scan timeout in milliseconds', '300000')
  .action(async (address: string, options: ScanCliOptions) => {
    const exitCode = await runScan(address, options);
    if (exitCode !== 0) process.exitCode = exitCode;
  });

program
  .command('serve')
  .description('start the HTTP API server')
  .option('--host <host>', 'listen address', process.env.SCANNER_HOST ?? '127.0.0.1')
  .option('--port <port>', 'listen port', process.env.SCANNER_PORT ?? '8787')
  .option('--api-key <key>', 'require this API key (or set SCANNER_API_KEY)')
  .option('--max-concurrent <n>', 'maximum parallel scans', process.env.SCANNER_MAX_CONCURRENT ?? '2')
  .addOption(
    new Option('--log-level <level>', 'stderr log level')
      .choices(LOG_LEVELS)
      .default('info'),
  )
  .action(async (options: { host: string; port: string; apiKey?: string; maxConcurrent: string; logLevel: string }) => {
    const { startApiServer } = await import('./api.js');
    const { createLogger } = await import('./logger.js');
    const port = Number(options.port);
    if (!Number.isInteger(port) || port <= 0 || port > 65_535) {
      throw new Error(`Invalid port: ${options.port}`);
    }
    const server = await startApiServer({
      host: options.host,
      port,
      apiKey: options.apiKey ?? process.env.SCANNER_API_KEY ?? '',
      maxConcurrent: Number(options.maxConcurrent),
      logger: createLogger(options.logLevel as LogLevel),
    });
    process.stdout.write(`erc20-scanner API listening on ${server.url}\n`);
    const shutdown = async (): Promise<void> => {
      await server.close();
      process.exit(0);
    };
    process.once('SIGINT', () => void shutdown());
    process.once('SIGTERM', () => void shutdown());
  });

program
  .command('chains')
  .description('list configured chains and DEX deployments')
  .action(async () => {
    const { listChains } = await import('./config.js');
    for (const chain of listChains()) {
      process.stdout.write(
        `${chain.chainId}  ${chain.name}  native ${chain.nativeSymbol}  v2 ${chain.v2.map((dex) => dex.name).join(', ')}  v3 ${chain.v3.map((dex) => dex.name).join(', ')}\n`,
      );
    }
  });

async function runScan(address: string, options: ScanCliOptions): Promise<number> {
  const logLevel = parseLogLevel(options.logLevel);
  const timeoutMs = Number(options.timeout);
  if (!Number.isInteger(timeoutMs) || timeoutMs <= 0) throw new Error(`Invalid timeout: ${options.timeout}`);
  const chainId = parseChainId(options.chain);
  const blockNumber = parseBlock(options.block);
  const rpcUrls = options.rpc
    ? options.rpc
        .split(',')
        .map((value) => value.trim())
        .filter(Boolean)
    : undefined;

  const report = await scanToken({
    address: address as ScanReport['token']['address'],
    chainId,
    blockNumber,
    rpcUrls,
    simulation: options.simulation as (typeof SIMULATION_MODES)[number],
    deepProbes: options.deep,
    includeHolders: options.holders,
    includeLiquidity: options.liquidity,
    etherscanApiKey: options.etherscanKey ?? process.env.ETHERSCAN_API_KEY ?? null,
    logLevel,
    timeoutMs,
  });

  const jsonOnly = options.json === '-';
  if (!jsonOnly) {
    process.stdout.write(renderReport(report, { color: options.color }));
  }
  if (options.json) {
    const serialized = `${JSON.stringify(report, null, 2)}\n`;
    if (options.json === '-') {
      process.stdout.write(serialized);
    } else {
      const target = path.resolve(options.json);
      await mkdir(path.dirname(target), { recursive: true });
      await writeFile(target, serialized, 'utf8');
      if (!jsonOnly) process.stdout.write(`JSON report written to ${target}\n`);
    }
  }

  return failOnExitCode(report, options.failOn);
}

function parseChainId(value: string): number {
  const chainId = Number(value);
  if (!Number.isInteger(chainId) || !SUPPORTED_CHAIN_IDS.includes(chainId)) {
    throw new Error(`Unsupported chain ID: ${value}. Use one of ${SUPPORTED_CHAIN_IDS.join(', ')}`);
  }
  return chainId;
}

function parseBlock(value: string | undefined): number | 'latest' | undefined {
  if (value === undefined || value === 'latest') return value;
  if (!/^\d+$/.test(value)) throw new Error(`Invalid block number: ${value}`);
  return Number(value);
}

function parseLogLevel(value: string): LogLevel {
  if (!LOG_LEVELS.includes(value as LogLevel)) {
    throw new Error(`Invalid log level: ${value}. Use one of ${LOG_LEVELS.join(', ')}`);
  }
  return value as LogLevel;
}

function failOnExitCode(report: ScanReport, failOn: string): number {
  if (failOn === 'none') return 0;
  if (failOn === 'critical') return report.verdict === 'DANGEROUS' ? 2 : 0;
  if (failOn === 'high') return report.verdict === 'DANGEROUS' || report.verdict === 'HIGH_RISK' ? 2 : 0;
  return ['DANGEROUS', 'HIGH_RISK', 'CAUTION'].includes(report.verdict) ? 2 : 0;
}

async function main(): Promise<void> {
  // Node 20.12+ can load a .env file without a dependency. A missing file is
  // normal: environment variables set by the shell still work.
  try {
    process.loadEnvFile?.('.env');
  } catch {
    // No .env file, or a Node version without loadEnvFile.
  }
  try {
    await program.parseAsync(process.argv);
  } catch (error) {
    const message = errorMessage(error);
    process.stderr.write(`error: ${message}\n`);
    process.exitCode = 1;
  }
}

void main();
