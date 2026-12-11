import type { Abi, Address } from 'viem';
import { getChainConfig } from './config.js';
import { errorMessage } from './errors.js';
import { createLogger, type Logger } from './logger.js';
import { normalizeAddress, withTimeout } from './utils/index.js';
import { analyzeContract } from './analysis/contract.js';
import { analyzeHolders, emptyHolders } from './analysis/holders.js';
import { analyzeLiquidity } from './analysis/liquidity.js';
import { BlockscoutClient } from './indexers/blockscout.js';
import { EtherscanClient } from './indexers/etherscan.js';
import { FourByteClient } from './indexers/fourbyte.js';
import { GeckoTerminalClient } from './indexers/geckoterminal.js';
import { SourcifyClient } from './indexers/sourcify.js';
import { buildReport, validateReport } from './report/builder.js';
import { JsonRpcClient, defaultRpcUrls } from './rpc.js';
import { buildFindings } from './scoring/rules.js';
import { scoreFindings } from './scoring/score.js';
import { emptyLeg } from './simulation/common.js';
import { simulateToken, type SimulationMode } from './simulation/simulate.js';
import type {
  DataSources,
  HolderFacts,
  LiquidityFacts,
  ScanOptions,
  ScanReport,
  ScannerFacts,
  SimulationFacts,
} from './types.js';

const DEFAULT_TIMEOUT_MS = 300_000;

export interface ScanResult {
  report: ScanReport;
  logger: Logger;
}

/** Runs every analysis stage against a pinned block and returns a validated report. */
export async function scanToken(options: ScanOptions): Promise<ScanReport> {
  const timeoutMs = options.timeoutMs ?? Number(process.env.SCANNER_TIMEOUT_MS ?? DEFAULT_TIMEOUT_MS);
  return withTimeout(scanTokenInternal(options), timeoutMs, `Scan exceeded its ${timeoutMs} ms budget`);
}

export async function scanTokenDetailed(options: ScanOptions): Promise<ScanResult> {
  const timeoutMs = options.timeoutMs ?? Number(process.env.SCANNER_TIMEOUT_MS ?? DEFAULT_TIMEOUT_MS);
  const logger = createLogger(options.logLevel ?? 'warn');
  const report = await withTimeout(
    scanTokenInternal(options, logger),
    timeoutMs,
    `Scan exceeded its ${timeoutMs} ms budget`,
  );
  return { report, logger };
}

async function scanTokenInternal(options: ScanOptions, injectedLogger?: Logger): Promise<ScanReport> {
  const started = Date.now();
  const chain = getChainConfig(options.chainId ?? 1);
  const address = normalizeAddress(options.address);
  const logger = injectedLogger ?? createLogger(options.logLevel ?? 'warn');

  if (address === '0x0000000000000000000000000000000000000000') {
    throw new Error('The zero address is not a token');
  }

  const rpc = new JsonRpcClient(options.rpcUrls ?? defaultRpcUrls(chain.chainId), {
    logger,
    userAgent: options.userAgent ?? 'erc20-token-scanner/1.0',
    timeoutMs: Math.min(30_000, Math.max(5_000, Math.floor((options.timeoutMs ?? DEFAULT_TIMEOUT_MS) / 6))),
  });

  const limitations: string[] = [];
  try {
    const blockNumber = await resolveBlockNumber(rpc, options.blockNumber);
    const latestBlockNumber = await rpc.getBlockNumber();
    if (blockNumber > latestBlockNumber) {
      throw new Error(`Requested block ${blockNumber} is ahead of the chain head ${latestBlockNumber}`);
    }
    if (blockNumber < latestBlockNumber) {
      limitations.push(
        `Results are pinned to block ${blockNumber}, which is ${latestBlockNumber - blockNumber} block(s) behind the head.`,
      );
    }

    const block = await rpc.getBlock(blockNumber);
    if (!block) throw new Error(`Block ${blockNumber} is not available from the RPC providers`);
    const blockTimestamp = Number(BigInt(block.timestamp));

    const code = await rpc.getCode(address, blockNumber);
    if (code === '0x') {
      throw new Error(`Address ${address} has no contract code at block ${blockNumber}`);
    }

    // A chain can legitimately have no Blockscout instance (BSC). An empty
    // base URL must not create a client that fails every request.
    const blockscoutBase = options.blockscoutUrl ?? chain.blockscoutBaseUrl;
    const blockscout = options.blockscoutUrl === '' || !blockscoutBase
      ? null
      : new BlockscoutClient(blockscoutBase, {
          logger,
          userAgent: options.userAgent ?? 'erc20-token-scanner/1.0',
        });
    const sourcify = new SourcifyClient({
      baseUrl: options.sourcifyUrl ?? chain.sourcifyBaseUrl,
      logger,
      userAgent: options.userAgent ?? 'erc20-token-scanner/1.0',
    });
    const etherscanKey = options.etherscanApiKey ?? process.env.ETHERSCAN_API_KEY ?? '';
    const etherscan =
      etherscanKey.trim().length > 0
        ? new EtherscanClient({
            apiKey: etherscanKey,
            baseUrl: chain.etherscanApiBaseUrl,
            chainId: chain.chainId,
            logger,
          })
        : null;
    const fourbyte = new FourByteClient(options.fourbyteUrl ?? chain.fourbyteBaseUrl);
    const gecko = chain.geckoterminalNetwork
      ? new GeckoTerminalClient({ timeoutMs: 4_000, logger, userAgent: options.userAgent ?? 'erc20-token-scanner/1.0' })
      : null;
    const geckoInfoPromise = gecko && chain.geckoterminalNetwork
      ? gecko.getTokenInfo(chain.geckoterminalNetwork, address).catch(() => null)
      : Promise.resolve(null);

    logger.info('Analyzing contract', { address, blockNumber });
    const contractResult = await analyzeContract({
      rpc,
      chain,
      address,
      blockNumber,
      blockscout,
      sourcify,
      etherscan,
      fourbyte,
      logger,
      includeSource: true,
    });
    const contract = contractResult.facts;
    const metadata = contractResult.state.metadata;
    const privileges = contractResult.state.privileges;
    const abi: Abi = contractResult.abi;

    let liquidity: LiquidityFacts = emptyLiquidity();
    if (options.includeLiquidity !== false) {
      logger.info('Analyzing liquidity');
      liquidity = await analyzeLiquidity({
        rpc,
        chain,
        address,
        blockNumber,
        totalSupply: metadata.totalSupply ? BigInt(metadata.totalSupply) : null,
        metadata,
        blockscout,
      });
    } else {
      liquidity = emptyLiquidity(['Liquidity analysis was disabled by the caller.']);
    }

    let holders: HolderFacts;
    if (options.includeHolders !== false) {
      logger.info('Analyzing holders');
      const geckoInfo = await geckoInfoPromise;
      holders = await analyzeHolders({
        rpc,
        address,
        blockNumber,
        totalSupply: metadata.totalSupply ? BigInt(metadata.totalSupply) : null,
        metadata,
        creation: contract.creation,
        blockscout,
        holderSource: chain.holderIndex === 'geckoterminal' ? 'geckoterminal' : undefined,
        knownPools: liquidity.pools.map((pool) => ({
          address: pool.address,
          label: `${pool.dex} ${pool.quoteSymbol} pool`,
        })),
        owner: privileges.owner,
        ownerBalance: privileges.ownerTokenBalance ? BigInt(privileges.ownerTokenBalance) : null,
        includeHolders: true,
        // A Base holder page needs an indexer key; the keyless aggregate is a
        // better default than scanning millions of Transfer logs on every run.
        useLogFallback: chain.chainId === 1 || geckoInfo === null,
        aggregateHolders: geckoInfo
          ? {
              source: 'geckoterminal',
              totalHolders: geckoInfo.totalHolders,
              top10Percent: geckoInfo.top10Percent,
            }
          : undefined,
      });
    } else {
      holders = emptyHolders(metadata.totalSupply ? BigInt(metadata.totalSupply) : 0n, [
        'Holder analysis was disabled by the caller.',
      ]);
    }

    logger.info('Simulating trades');
    const simulation = await simulateWithGuard({
      rpc,
      chain,
      token: address,
      blockNumber,
      blockTimestamp,
      liquidity,
      abi,
      logger,
      mode: options.simulation,
      deepProbes: options.deepProbes,
      anvilPath: options.anvilPath,
      existingForkUrl: options.existingForkUrl,
    });

    const facts: ScannerFacts = {
      metadata,
      contract,
      privileges,
      holders,
      liquidity,
      simulation,
    };
    const findings = buildFindings(facts);
    const score = scoreFindings(findings, facts, chain.chainId);

    const dataSources: DataSources = {
      rpc: rpc.endpointLabels,
      blockscout: blockscout?.endpoint ?? null,
      sourcify: sourcify.endpoint,
      etherscan: etherscan !== null,
    };

    return buildReport({
      facts,
      findings,
      score,
      context: {
        chainId: chain.chainId,
        chainName: chain.name,
        blockNumber,
        blockHash: block.hash ?? null,
        durationMs: Date.now() - started,
        dataSources,
        limitations,
      },
    });
  } finally {
    rpc.close();
  }
}

async function simulateWithGuard(inputs: {
  rpc: JsonRpcClient;
  chain: ReturnType<typeof getChainConfig>;
  token: Address;
  blockNumber: number;
  blockTimestamp: number;
  liquidity: LiquidityFacts;
  abi: Abi;
  logger: Logger;
  mode?: SimulationMode;
  deepProbes?: boolean;
  anvilPath?: string;
  existingForkUrl?: string;
}): Promise<SimulationFacts> {
  try {
    return await simulateToken(inputs);
  } catch (error) {
    const message = errorMessage(error);
    inputs.logger.warn('Simulation failed; continuing with static evidence', { error: message });
    return {
      status: 'UNAVAILABLE',
      mode: 'NONE',
      simulatedAtBlock: inputs.blockNumber,
      buyer: null,
      poolAddress: null,
      poolDex: null,
      poolVersion: null,
      quoteSymbol: null,
      buyAmountEth: null,
      buy: emptyLeg(),
      transfer: emptyLeg(),
      sell: emptyLeg(),
      roundTripLossBps: null,
      canBuy: null,
      canSell: null,
      honeypot: null,
      dynamicTax: {
        probed: false,
        changed: false,
        detonated: false,
        baselineSellTaxBps: null,
        maxBuyTaxBps: null,
        maxSellTaxBps: null,
        probes: [],
      },
      limits: { probed: false, maxTransactionDetected: false, maxWalletDetected: false, reasons: [], probes: [] },
      cooldown: { probed: false, detected: false, reasons: [] },
      errors: [`Simulation could not run: ${message}`],
      limitations: ['Honeypot and tax findings are based on static evidence only.'],
    };
  }
}

async function resolveBlockNumber(
  rpc: JsonRpcClient,
  requested: number | 'latest' | undefined,
): Promise<number> {
  if (requested === undefined || requested === 'latest') return rpc.getBlockNumber();
  if (!Number.isInteger(requested) || requested < 0) {
    throw new Error(`blockNumber must be a non-negative integer, received ${String(requested)}`);
  }
  return requested;
}

/** Re-exports used by tests and by the API layer. */
export { validateReport };

function emptyLiquidity(limitations: string[] = []): LiquidityFacts {
  return { pools: [], primary: null, totalLiquidityUsd: null, quoteUsd: {}, limitations };
}


