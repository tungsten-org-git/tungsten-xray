import type { Address } from 'viem';
import { analyzeContract } from './analysis/contract.js';
import { scanTokenFlow as runFlowAnalysis } from './analysis/flow.js';
import { analyzeHolders } from './analysis/holders.js';
import { analyzeLiquidity } from './analysis/liquidity.js';
import { readMetadata } from './analysis/state.js';
import { getChainConfig } from './config.js';
import { errorMessage } from './errors.js';
import { BlockscoutClient } from './indexers/blockscout.js';
import { FourByteClient } from './indexers/fourbyte.js';
import { GeckoTerminalClient } from './indexers/geckoterminal.js';
import { RoutescanClient } from './indexers/routescan.js';
import { SourcifyClient } from './indexers/sourcify.js';
import type { Logger } from './logger.js';
import { buildReport } from './report/builder.js';
import { JsonRpcClient, defaultRpcUrls } from './rpc.js';
import { buildFindings } from './scoring/rules.js';
import { scoreFindings } from './scoring/score.js';
import { runAtomicSimulation } from './simulation/atomic.js';
import { emptySimulationFacts } from './simulation/common.js';
import type { FlowHolder, FlowPool, TokenFlowFacts } from './analysis/flow.js';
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
  /** Chain ID to scan. Defaults to Ethereum mainnet. */
  chainId?: number;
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
  /** Head block timestamp in seconds, used for relative transfer ages. */
  blockTimestamp: number;
}

export interface BrowserFlowOptions {
  address: string;
  chainId?: number;
  rpcUrls?: string[];
  headBlock: number;
  headTimestamp?: number | null;
  /** DEX pools discovered by the completed scan. */
  pools?: FlowPool[];
  /** Top-10 holders, when the chain has a holder index. */
  holders?: FlowHolder[];
  totalSupply?: string | null;
}

export type { FlowBadge, FlowHolder, FlowLargestTransfer, FlowPool, TokenFlowFacts } from './analysis/flow.js';

/**
 * Non-blocking recent-flow lookup. The caller starts this after the report is
 * on screen; it never delays the verdict or the share card.
 */
export async function scanTokenFlow(options: BrowserFlowOptions): Promise<TokenFlowFacts> {
  const chain = getChainConfig(options.chainId ?? 1);
  const suppliedUrls = (options.rpcUrls ?? []).map((url) => url.trim()).filter(Boolean);
  const rpc = new JsonRpcClient(
    suppliedUrls.length > 0 ? suppliedUrls : defaultRpcUrls(chain.chainId),
    {
      logger: new SilentLogger(),
      timeoutMs: 1_500,
      retries: 0,
      requestsPerSecond: 25,
      preferPrimary: true,
    },
  );
  let totalSupply: bigint | null = null;
  if (options.totalSupply) {
    try {
      totalSupply = BigInt(options.totalSupply);
    } catch {
      totalSupply = null;
    }
  }
  try {
    return await runFlowAnalysis({
      rpc,
      token: normalizeAddress(options.address),
      chainId: chain.chainId,
      headBlock: options.headBlock,
      headTimestamp: options.headTimestamp ?? null,
      pools: options.pools ?? [],
      holders: options.holders ?? [],
      totalSupply,
      timeoutMs: 2_000,
    });
  } finally {
    rpc.close();
  }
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

  const chain = getChainConfig(options.chainId ?? 1);
  const suppliedUrls = (options.rpcUrls ?? []).map((url) => url.trim()).filter(Boolean);
  const rpcUrls = suppliedUrls.length > 0 ? suppliedUrls : defaultRpcUrls(chain.chainId);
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
    progress(`Reading the latest ${chain.name} block, bytecode and token metadata…`);
    const blockNumber = await rpc.getBlockNumber();
    const [block, code, initialMetadata] = await Promise.all([
      rpc.getBlock(blockNumber),
      rpc.getCode(address, blockNumber),
      readMetadata(rpc, address, blockNumber),
    ]);
    timings.blockMs = Date.now() - started;

    if (!block) throw new Error('The RPC endpoints did not return the latest block.');
    if (code === '0x') {
      throw new Error(`This address has no contract code on ${chain.name} mainnet. Paste the token contract, not a wallet.`);
    }
    const blockTimestamp = Number(BigInt(block.timestamp));
    emitPartial({ stage: 'metadata', blockNumber, metadata: initialMetadata });

    // BSC has no public Blockscout instance. Source then comes from Sourcify
    // and holder breadth from GeckoTerminal aggregate data.
    const blockscout = chain.blockscoutBaseUrl
      ? new BlockscoutClient(chain.blockscoutBaseUrl, {
          logger,
          timeoutMs: 8_000,
          retries: 0,
          userAgent: USER_AGENT,
        })
      : null;
    // Routescan's public index is fast on Ethereum. It does not return holder
    // rows on Base, where Blockscout normally does and supplies real tags. Pick
    // the chain's working index and start it before source analysis; every
    // balance is still re-read from the contract below.
    const useBlockscoutHolders = chain.holderIndex === 'blockscout';
    const useRoutescanHolders = chain.holderIndex === 'routescan';
    const routescan = useRoutescanHolders
      ? new RoutescanClient({
          chainId: chain.chainId,
          baseUrl: chain.routescanBaseUrl ?? undefined,
          timeoutMs: 3_000,
          logger,
          userAgent: USER_AGENT,
        })
      : null;
    const indexedHoldersPromise = useBlockscoutHolders && blockscout
      ? blockscout.getTokenHolders(address, 1).catch(() => [])
      : routescan
        ? routescan.getTokenHolders(address, 50).catch(() => [])
        : Promise.resolve([]);
    const gecko = chain.geckoterminalNetwork
      ? new GeckoTerminalClient({ timeoutMs: 3_000, logger, userAgent: USER_AGENT })
      : null;
    const geckoInfoPromise = gecko && chain.geckoterminalNetwork
      ? gecko.getTokenInfo(chain.geckoterminalNetwork, address).catch(() => null)
      : Promise.resolve(null);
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
    // One extra Blockscout request gives the token age without the expensive
    // log scan that the CLI uses. It runs in parallel with contract analysis.
    const creatorPromise = blockscout
      ? withTimeout(
          blockscout.getAddress(address).then(async (info) => {
            if (!info?.creation_transaction_hash) return { info, tx: null };
            const tx = await withTimeout(blockscout.getTransaction(info.creation_transaction_hash), 1_500).catch(() => null);
            return { info, tx };
          }),
          2_500,
        ).catch(() => null)
      : Promise.resolve(null);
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
    const [creatorResult, geckoInfo] = await Promise.all([creatorPromise, geckoInfoPromise]);
    const creatorInfo = creatorResult?.info ?? null;
    if (contract.creation.blockNumber === null && creatorResult?.tx) {
      const creationBlock = Number(creatorResult.tx.block_number);
      const creationTimestamp = creatorResult.tx.timestamp ? Math.floor(Date.parse(creatorResult.tx.timestamp) / 1000) : NaN;
      if (Number.isFinite(creationBlock)) contract.creation.blockNumber = creationBlock;
      if (Number.isFinite(creationTimestamp)) {
        contract.creation.blockTimestamp = creationTimestamp;
        contract.creation.tokenAgeDays = Math.max(0, Math.floor((blockTimestamp - creationTimestamp) / 86_400));
        contract.creation.notes.push('Creation block and token age came from Blockscout transaction metadata.');
      }
    }
    if (!contract.creation.deployer && creatorInfo?.creator_address_hash) {
      contract.creation.deployer = creatorInfo.creator_address_hash;
      contract.creation.notes.push(
        'Creator came from Blockscout address metadata; deployer history and token age were skipped in browser mode.',
      );
    } else if (!contract.creation.deployer && geckoInfo?.developerAddress) {
      contract.creation.deployer = geckoInfo.developerAddress;
      contract.creation.notes.push(
        'Creator came from GeckoTerminal developer metadata; deployer history and token age were skipped in browser mode.',
      );
    }
    if (contract.creation.blockNumber === null && contract.creation.tokenAgeDays === null && geckoInfo?.firstPoolCreatedAt) {
      const firstPoolTime = Date.parse(geckoInfo.firstPoolCreatedAt);
      if (Number.isFinite(firstPoolTime)) {
        contract.creation.tokenAgeDays = Math.max(0, Math.floor((blockTimestamp - firstPoolTime / 1000) / 86_400));
        contract.creation.notes.push(
          'Token age came from the first indexed GeckoTerminal pool, not from the contract creation block.',
        );
      }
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
      holderSource: useBlockscoutHolders ? 'blockscout' : useRoutescanHolders ? 'routescan' : 'geckoterminal',
      skipTokenSummary: true,
      knownPools: liquidity.pools.map((pool) => ({
        address: pool.address,
        label: `${pool.dex} ${pool.quoteSymbol} pool`,
      })),
      owner: state.privileges.owner,
      ownerBalance: state.privileges.ownerTokenBalance ? BigInt(state.privileges.ownerTokenBalance) : null,
      includeHolders: true,
      useLogFallback: false,
      aggregateHolders: geckoInfo
        ? {
            source: 'geckoterminal',
            totalHolders: geckoInfo.totalHolders,
            top10Percent: geckoInfo.top10Percent,
          }
        : undefined,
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
    const score = scoreFindings(findings, facts, chain.chainId);
    const limitations = [
      'Browser scan: trades use a single eth_call with state overrides, not an Anvil fork with signed transactions.',
      'Deployer history and token-age analysis were skipped in this browser scan; the creator address, when available, comes from Blockscout metadata.',
      blockscout
        ? 'Top holder addresses come from Routescan or Blockscout; every balance is re-read from the token contract at the pinned block.'
        : 'No public holder-address index is available on BNB Smart Chain; holder count and top-10 distribution come from GeckoTerminal, and known pool, burn and owner balances are read on-chain.',
      'When a holder API is unavailable, holder count and top-10 distribution come from GeckoTerminal and are labelled as indexed aggregate data.',
    ];
    if (!blockscout) {
      limitations.push(
        'Token age falls back to the first indexed DEX pool when the creation block is unavailable; the report labels that fallback.',
      );
    }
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
          blockscout: blockscout?.endpoint ?? null,
          sourcify: sourcify.endpoint,
          etherscan: false,
        },
        limitations,
      },
    });

    progress(`Report ready in ${(durationMs / 1000).toFixed(1)} s`);
    return { report, durationMs, timings, blockTimestamp };
  }
}

/** Preset token addresses shown as quick-test buttons in the interface. */
export const TOKEN_PRESETS = {
  USDC: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48',
  UNI: '0x1f9840a85d5aF5bf1D1762F925BDADdC4201F984',
  PEPE: '0x6982508145454Ce325dDbE47a25d4ec3d2311933',
} as const;
