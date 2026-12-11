import type { Address } from 'viem';
import { analyzeContract } from './analysis/contract.js';
import { analyzeHolders } from './analysis/holders.js';
import { analyzeLiquidity } from './analysis/liquidity.js';
import { readMetadata } from './analysis/state.js';
import { getChainConfig } from './config.js';
import { errorMessage } from './errors.js';
import { BlockscoutClient } from './indexers/blockscout.js';
import { FourByteClient } from './indexers/fourbyte.js';
import { RoutescanClient } from './indexers/routescan.js';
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
  TokenMetadata,
} from './types.js';
import { normalizeAddress, withTimeout } from './utils/index.js';

export interface BrowserScanPartial {
  stage: 'metadata' | 'liquidity' | 'simulation' | 'holders';
  blockNumber: number;
  metadata?: TokenMetadata;
  liquidity?: LiquidityFacts;
  simulation?: SimulationFacts;
  holders?: HolderFacts;
}

export interface BrowserScanOptions {
  address: string;
  /** Comma-separated URLs are split by the UI before they reach this function. */
  rpcUrls?: string[];
  deepProbes?: boolean;
  timeoutMs?: number;
  onProgress?: (message: string) => void;
  /** Called as soon as each independent stage is ready. */
  onPartial?: (partial: BrowserScanPartial) => void;
}

export interface BrowserScanTimings {
  blockMs: number;
  contractMs: number;
  liquidityMs: number;
  simulationMs: number;
  holdersMs: number;
  totalMs: number;
}

export interface BrowserScanResult {
  report: ScanReport;
  durationMs: number;
  timings: BrowserScanTimings;
}

const USER_AGENT = 'blockchain-xray-browser/1.0';
const DEFAULT_TIMEOUT_MS = 45_000;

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
 *
 * Latency design:
 * - block, code and metadata are read together;
 * - contract/source analysis and liquidity discovery run together;
 * - the tax simulation starts as soon as liquidity is known;
 * - holders run while the simulation finishes;
 * - each finished stage is pushed to the UI immediately.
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
  const emitPartial = (partial: BrowserScanPartial): void => {
    try {
      options.onPartial?.(partial);
    } catch {
      // A UI callback must never break the scan.
    }
  };
  const started = Date.now();
  const timings: BrowserScanTimings = {
    blockMs: 0,
    contractMs: 0,
    liquidityMs: 0,
    simulationMs: 0,
    holdersMs: 0,
    totalMs: 0,
  };
  const logger = new SilentLogger();

  const rpc = new JsonRpcClient(rpcUrls, {
    logger,
    userAgent: USER_AGENT,
    timeoutMs: 3_500,
    retries: 0,
    requestsPerSecond: 25,
    maxBatchSize: 100,
    preferPrimary: true,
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
    progress('Reading the latest Ethereum block, bytecode and token metadata…');
    const blockNumber = await rpc.getBlockNumber();
    const [block, code, initialMetadata] = await Promise.all([
      rpc.getBlock(blockNumber),
      rpc.getCode(address, blockNumber),
      readMetadata(rpc, address, blockNumber),
    ]);
    timings.blockMs = Date.now() - started;

    if (!block) throw new Error('The RPC endpoints did not return the latest block.');
    if (code === '0x') {
      throw new Error('This address has no contract code on Ethereum mainnet. Paste the token contract, not a wallet.');
    }
    const blockTimestamp = Number(BigInt(block.timestamp));
    emitPartial({ stage: 'metadata', blockNumber, metadata: initialMetadata });

    const blockscout = new BlockscoutClient(chain.blockscoutBaseUrl, {
      logger,
      timeoutMs: 8_000,
      retries: 0,
      userAgent: USER_AGENT,
    });
    // Routescan's public holder index is much faster than Blockscout's holder
    // page and avoids its intermittent 500s. Start it before source analysis;
    // every balance is still re-read from the contract below.
    const routescan = new RoutescanClient({ timeoutMs: 3_000, logger, userAgent: USER_AGENT });
    const indexedHoldersPromise = routescan.getTokenHolders(address, 50).catch(() => []);
    const sourcify = new SourcifyClient({
      baseUrl: chain.sourcifyBaseUrl,
      logger,
      timeoutMs: 4_000,
      userAgent: USER_AGENT,
    });
    const fourbyte = new FourByteClient(chain.fourbyteBaseUrl, 2_500);
    const totalSupply = initialMetadata.totalSupply ? BigInt(initialMetadata.totalSupply) : null;

    progress('Reading source, privileges, liquidity and holders in parallel…');

    const contractStarted = Date.now();
    const creatorPromise = withTimeout(blockscout.getAddress(address), 1_500).catch(() => null);
    const contractPromise = analyzeContract({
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
      code,
      metadata: initialMetadata,
    }).then((result) => {
      timings.contractMs = Date.now() - contractStarted;
      return result;
    });
    // Avoid an unhandled rejection while liquidity is being awaited.
    contractPromise.catch(() => {});

    const liquidityStarted = Date.now();
    const liquidity = await analyzeLiquidity({
      rpc,
      chain,
      address,
      blockNumber,
      totalSupply,
      metadata: initialMetadata,
      blockscout,
      includeLpHolders: false,
    });
    timings.liquidityMs = Date.now() - liquidityStarted;
    emitPartial({ stage: 'liquidity', blockNumber, liquidity });

    const simulationStarted = Date.now();
    const simulationPromise = runAtomicSimulation({
      rpc,
      chain,
      token: address,
      blockNumber,
      blockTimestamp,
      liquidity,
      deepProbes,
      logger,
    })
      .catch((error): SimulationFacts => {
        const simulation = emptySimulationFacts();
        simulation.simulatedAtBlock = blockNumber;
        simulation.errors.push(`Atomic simulation failed: ${errorMessage(error)}`);
        simulation.limitations.push('Honeypot and tax findings are based on static evidence only.');
        return simulation;
      })
      .then((simulation) => {
        timings.simulationMs = Date.now() - simulationStarted;
        emitPartial({ stage: 'simulation', blockNumber, simulation });
        return simulation;
      });

    const contractResult = await contractPromise;
    const contract = contractResult.facts;
    const creatorInfo = await creatorPromise;
    if (!contract.creation.deployer && creatorInfo?.creator_address_hash) {
      contract.creation.deployer = creatorInfo.creator_address_hash;
      contract.creation.notes.push(
        'Creator came from Blockscout address metadata; deployer history and token age were skipped in browser mode.',
      );
    }
    const state = contractResult.state;

    progress('Reading the top holders…');
    const holdersStarted = Date.now();
    const indexedHolders = await indexedHoldersPromise;
    const holders = await analyzeHolders({
      rpc,
      address,
      blockNumber,
      totalSupply,
      metadata: state.metadata,
      creation: contract.creation,
      blockscout,
      prefetchedHolders: indexedHolders,
      holderSource: 'routescan',
      skipTokenSummary: true,
      knownPools: liquidity.pools.map((pool) => ({
        address: pool.address,
        label: `${pool.dex} ${pool.quoteSymbol} pool`,
      })),
      owner: state.privileges.owner,
      ownerBalance: state.privileges.ownerTokenBalance ? BigInt(state.privileges.ownerTokenBalance) : null,
      includeHolders: true,
      useLogFallback: false,
    });
    timings.holdersMs = Date.now() - holdersStarted;
    emitPartial({ stage: 'holders', blockNumber, holders });

    progress('Building findings and the risk score…');
    const simulation = await simulationPromise;
    const facts: ScannerFacts = {
      metadata: state.metadata,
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
      'Deployer history and token-age analysis were skipped in this browser scan; the creator address, when available, comes from Blockscout metadata.',
      'Top holder addresses come from Routescan; every balance is re-read from the token contract at the pinned block.',
    ];
    if (!deepProbes) limitations.push('Deep block- and time-based tax probes were not run in this scan.');

    const durationMs = Date.now() - started;
    timings.totalMs = durationMs;
    const report = buildReport({
      facts,
      findings,
      score,
      context: {
        chainId: chain.chainId,
        chainName: chain.name,
        blockNumber,
        blockHash: block.hash ?? null,
        durationMs,
        dataSources: {
          rpc: rpc.endpointLabels,
          blockscout: blockscout.endpoint,
          sourcify: sourcify.endpoint,
          etherscan: false,
        },
        limitations,
      },
    });

    progress(`Report ready in ${(durationMs / 1000).toFixed(1)} s`);
    return { report, durationMs, timings };
  }
}

/** Preset token addresses shown as quick-test buttons in the interface. */
export const TOKEN_PRESETS = {
  USDC: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48',
  UNI: '0x1f9840a85d5aF5bf1D1762F925BDADdC4201F984',
  PEPE: '0x6982508145454Ce325dDbE47a25d4ec3d2311933',
} as const;
