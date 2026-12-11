import type { Address } from 'viem';
import { analyzeContract } from './analysis/contract.js';
import { analyzeHolders } from './analysis/holders.js';
import { analyzeLiquidity } from './analysis/liquidity.js';
import { getChainConfig } from './config.js';
import { errorMessage } from './errors.js';
import { BlockscoutClient } from './indexers/blockscout.js';
import { FourByteClient } from './indexers/fourbyte.js';
import { SourcifyClient } from './indexers/sourcify.js';
import type { Logger } from './logger.js';
import { buildReport } from './report/builder.js';
import { JsonRpcClient, defaultRpcUrls } from './rpc.js';
import { buildFindings } from './scoring/rules.js';
import { scoreFindings } from './scoring/score.js';
import { runAtomicSimulation } from './simulation/atomic.js';
import { emptySimulationFacts } from './simulation/common.js';
import type {
  HolderFacts,
  LiquidityFacts,
  ScanReport,
  ScannerFacts,
  SimulationFacts,
} from './types.js';
import { normalizeAddress, withTimeout } from './utils/index.js';

export interface BrowserScanOptions {
  address: string;
  /** Comma-separated URLs are split by the UI before they reach this function. */
  rpcUrls?: string[];
  deepProbes?: boolean;
  timeoutMs?: number;
  onProgress?: (message: string) => void;
}

export interface BrowserScanResult {
  report: ScanReport;
  durationMs: number;
}

const USER_AGENT = 'blockchain-xray-browser/1.0';
const DEFAULT_TIMEOUT_MS = 150_000;

/** The scan only needs the log interface; no terminal output belongs in a browser. */
class SilentLogger implements Logger {
  readonly level = 'silent' as const;

  child(): Logger {
    return this;
  }

  error(): void {}
  warn(): void {}
  info(): void {}
  debug(): void {}
}

/**
 * Runs the scanner in a browser. It deliberately does not import the Node
 * scanner: that path pulls in `child_process`, Anvil and signed fork
 * transactions. This entry uses the compiled helper through `eth_call` with a
 * state override, so it needs no server and no wallet.
 */
export async function scanTokenBrowser(options: BrowserScanOptions): Promise<BrowserScanResult> {
  const address: Address = normalizeAddress(options.address);
  if (address === '0x0000000000000000000000000000000000000000') {
    throw new Error('The zero address is not a token.');
  }

  const chain = getChainConfig(1);
  const suppliedUrls = (options.rpcUrls ?? []).map((url) => url.trim()).filter(Boolean);
  const rpcUrls = suppliedUrls.length > 0 ? suppliedUrls : defaultRpcUrls();
  const deepProbes = options.deepProbes === true;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const progress = options.onProgress ?? (() => {});
  const started = Date.now();
  const logger = new SilentLogger();

  const rpc = new JsonRpcClient(rpcUrls, {
    logger,
    userAgent: USER_AGENT,
    timeoutMs: 20_000,
    retries: 1,
    requestsPerSecond: 8,
    maxBatchSize: 20,
  });

  try {
    return await withTimeout(
      run(),
      timeoutMs,
      `The browser scan exceeded ${Math.round(timeoutMs / 1000)} seconds. Try a faster RPC endpoint or disable deep probes.`,
    );
  } finally {
    rpc.close();
  }

  async function run(): Promise<BrowserScanResult> {
    progress('Reading the latest Ethereum block…');
    const blockNumber = await rpc.getBlockNumber();
    const block = await rpc.getBlock(blockNumber);
    if (!block) throw new Error('The RPC endpoints did not return the latest block.');
    const blockTimestamp = Number(BigInt(block.timestamp));

    progress('Checking the contract code…');
    const code = await rpc.getCode(address, blockNumber);
    if (code === '0x') {
      throw new Error('This address has no contract code on Ethereum mainnet. Paste the token contract, not a wallet.');
    }

    const blockscout = new BlockscoutClient(chain.blockscoutBaseUrl, {
      logger,
      timeoutMs: 15_000,
      userAgent: USER_AGENT,
    });
    const sourcify = new SourcifyClient({
      baseUrl: chain.sourcifyBaseUrl,
      logger,
      timeoutMs: 15_000,
      userAgent: USER_AGENT,
    });
    const fourbyte = new FourByteClient(chain.fourbyteBaseUrl, 10_000);

    progress('Reading bytecode, proxy slots and verified source…');
    const contractResult = await analyzeContract({
      rpc,
      chain,
      address,
      blockNumber,
      blockscout,
      sourcify,
      etherscan: null,
      fourbyte,
      logger,
      includeSource: true,
      includeCreation: false,
    });
    const contract = contractResult.facts;
    const state = contractResult.state;
    const metadata = state.metadata;

    progress('Finding Uniswap V2 and V3 liquidity…');
    const liquidity: LiquidityFacts = await analyzeLiquidity({
      rpc,
      chain,
      address,
      blockNumber,
      totalSupply: metadata.totalSupply ? BigInt(metadata.totalSupply) : null,
      metadata,
      blockscout,
      includeLpHolders: false,
    });

    progress('Reading the top holders…');
    const holders: HolderFacts = await analyzeHolders({
      rpc,
      address,
      blockNumber,
      totalSupply: metadata.totalSupply ? BigInt(metadata.totalSupply) : null,
      metadata,
      creation: contract.creation,
      blockscout,
      knownPools: liquidity.pools.map((pool) => ({
        address: pool.address,
        label: `${pool.dex} ${pool.quoteSymbol} pool`,
      })),
      owner: state.privileges.owner,
      ownerBalance: state.privileges.ownerTokenBalance ? BigInt(state.privileges.ownerTokenBalance) : null,
      includeHolders: true,
      useLogFallback: false,
    });

    progress(deepProbes ? 'Simulating a buy, transfer, sell and deep probes…' : 'Simulating a buy, transfer and sell…');
    let simulation: SimulationFacts;
    try {
      simulation = await runAtomicSimulation({
        rpc,
        chain,
        token: address,
        blockNumber,
        blockTimestamp,
        liquidity,
        deepProbes,
        logger,
      });
    } catch (error) {
      simulation = emptySimulationFacts();
      simulation.simulatedAtBlock = blockNumber;
      simulation.errors.push(`Atomic simulation failed: ${errorMessage(error)}`);
      simulation.limitations.push('Honeypot and tax findings are based on static evidence only.');
    }

    progress('Building findings and the risk score…');
    const facts: ScannerFacts = {
      metadata,
      contract,
      privileges: state.privileges,
      holders,
      liquidity,
      simulation,
    };
    const findings = buildFindings(facts);
    const score = scoreFindings(findings, facts);
    const limitations = [
      'Browser scan: trades use a single eth_call with state overrides, not an Anvil fork with signed transactions.',
      'Creation, deployer and token-age analysis were skipped in this browser scan.',
    ];
    if (!deepProbes) limitations.push('Deep block- and time-based tax probes were not run in this scan.');

    const report = buildReport({
      facts,
      findings,
      score,
      context: {
        chainId: chain.chainId,
        chainName: chain.name,
        blockNumber,
        blockHash: block.hash ?? null,
        durationMs: Date.now() - started,
        dataSources: {
          rpc: rpc.endpointLabels,
          blockscout: blockscout.endpoint,
          sourcify: sourcify.endpoint,
          etherscan: false,
        },
        limitations,
      },
    });

    progress('Report ready');
    return { report, durationMs: Date.now() - started };
  }
}

/** Preset token addresses shown as quick-test buttons in the interface. */
export const TOKEN_PRESETS = {
  USDC: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48',
  UNI: '0x1f9840a85d5aF5bf1D1762F925BDADdC4201F984',
  PEPE: '0x6982508145454Ce325dDbE47a25d4ec3d2311933',
} as const;
