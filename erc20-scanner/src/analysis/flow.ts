import { TRANSFER_TOPIC } from '../config.js';
import { errorMessage } from '../errors.js';
import type { JsonRpcClient, RpcLog } from '../rpc.js';
import type { Address, Hex } from '../types.js';
import { withTimeout } from '../utils/index.js';

/**
 * Recent Transfer-log activity for a token.
 *
 * The scan itself never waits for this module. The browser asks for it after
 * the report and PNG data are ready, over a capped block window and a short
 * timeout, so a rate-limited public RPC can only hide this one card.
 */

export type FlowBadge = 'BUY' | 'SELL' | 'WHALE' | 'TRANSFER';

/** Minimal shape of one eth_getLogs row. Tests can build these directly. */
export interface TransferLogLike {
  topics: string[];
  data: string;
  blockNumber: string | null;
  transactionHash: string | null;
}

export interface FlowPool {
  address: string;
  label?: string | null;
}

export interface FlowHolder {
  address: string;
  rank: number;
}

export interface FlowTransfer {
  transactionHash: string;
  blockNumber: number;
  from: Address;
  to: Address;
  /** Raw token units as a decimal string. */
  amount: string;
  badge: FlowBadge;
  isWhale: boolean;
  holderRank: number | null;
  /** The sending side is a top-10 holder that is not a pool. */
  holderOut: boolean;
  poolLabel: string | null;
}

export interface ClassifiedTransfers {
  transfers: FlowTransfer[];
  /** The newest transfers used for the summary and the top-5 list. */
  analyzed: FlowTransfer[];
  buyCount: number;
  sellCount: number;
  buyAmount: bigint;
  sellAmount: bigint;
  whaleOutAmount: bigint;
  largestWhaleOut: { holderRank: number; amount: bigint } | null;
}

export interface FlowLargestTransfer {
  transactionHash: string;
  blockNumber: number;
  ageSeconds: number | null;
  from: Address;
  to: Address;
  amount: string;
  percentOfSupply: number | null;
  badge: FlowBadge;
  holderRank: number | null;
  poolLabel: string | null;
}

export interface TokenFlowFacts {
  status: 'READY' | 'UNAVAILABLE';
  windowBlocks: number;
  fromBlock: number;
  toBlock: number;
  secondsPerBlock: number;
  /** Head block time in seconds, or null when the query failed. */
  headTimestamp: number | null;
  totalTransfers: number;
  analyzedTransfers: number;
  buyCount: number;
  sellCount: number;
  buyPercent: number | null;
  sellPercent: number | null;
  whaleMovedPercent: number | null;
  whaleAlert: { holderRank: number; percentOfSupply: number } | null;
  poolLabels: string[];
  largest: FlowLargestTransfer[];
  /** One or two plain-English sentences for the card. */
  summary: string[];
  reason: string | null;
}

/** Capped windows: enough to see real flow without a heavy public-RPC query. */
export const FLOW_WINDOW_BLOCKS: Readonly<Record<number, number>> = {
  1: 2_000,
  56: 4_000,
  8453: 4_000,
};

/** Average block time, used only to show an approximate age. */
export const FLOW_SECONDS_PER_BLOCK: Readonly<Record<number, number>> = {
  1: 12,
  56: 0.75,
  8453: 2,
};

/** Only the newest transfers feed the summary, so the maths stays fast. */
export const MAX_ANALYZED_TRANSFERS = 150;

/** A single outgoing move at or above this share of supply raises the alert. */
export const WHALE_ALERT_PERCENT = 0.5;

function topicToAddress(topic: string | undefined): Address | null {
  if (!topic || !/^0x[0-9a-fA-F]{64}$/.test(topic)) return null;
  return `0x${topic.slice(26)}` as Address;
}

function dataToAmount(data: string): bigint | null {
  if (!/^0x[0-9a-fA-F]*$/.test(data) || data.length < 66) return null;
  try {
    return BigInt(`0x${data.slice(2, 66)}`);
  } catch {
    return null;
  }
}

/** Parse one ERC-20 Transfer log. Returns null for malformed rows. */
export function parseTransferLog(
  log: TransferLogLike,
): { from: Address; to: Address; amount: bigint; blockNumber: number } | null {
  if (!Array.isArray(log.topics) || log.topics.length < 3) return null;
  if (String(log.topics[0]).toLowerCase() !== TRANSFER_TOPIC) return null;
  const from = topicToAddress(log.topics[1]);
  const to = topicToAddress(log.topics[2]);
  const amount = dataToAmount(log.data);
  if (!from || !to || amount === null || amount <= 0n) return null;
  let blockNumber = 0;
  try {
    blockNumber = log.blockNumber ? Number(BigInt(log.blockNumber)) : 0;
  } catch {
    blockNumber = 0;
  }
  return { from, to, amount, blockNumber };
}

/**
 * Classify transfers against the discovered DEX pools and the top-10 holder
 * set. A pool side makes a Buy or a Sell; a top-10 wallet makes a Whale move.
 * Buy and sell volume still count a holder swap, so the split stays honest.
 */
export function classifyTransfers(
  logs: TransferLogLike[],
  options: {
    poolAddresses?: FlowPool[];
    holders?: FlowHolder[];
    maxAnalyzed?: number;
  } = {},
): ClassifiedTransfers {
  const pools = new Map<string, string>();
  for (const pool of options.poolAddresses ?? []) {
    if (!pool || !pool.address) continue;
    pools.set(pool.address.toLowerCase(), pool.label || 'DEX pool');
  }
  const holders = new Map<string, number>();
  for (const holder of options.holders ?? []) {
    if (!holder || !holder.address) continue;
    const rank = Number(holder.rank);
    if (Number.isFinite(rank) && rank > 0) holders.set(holder.address.toLowerCase(), rank);
  }

  const transfers: FlowTransfer[] = [];
  for (const log of logs) {
    const parsed = parseTransferLog(log);
    if (!parsed) continue;
    const fromKey = parsed.from.toLowerCase();
    const toKey = parsed.to.toLowerCase();
    const fromPool = pools.get(fromKey) ?? null;
    const toPool = pools.get(toKey) ?? null;
    const holderFrom = pools.has(fromKey) ? null : holders.get(fromKey) ?? null;
    const holderTo = pools.has(toKey) ? null : holders.get(toKey) ?? null;

    let badge: FlowBadge = 'TRANSFER';
    if (fromPool && !toPool) badge = 'BUY';
    else if (toPool && !fromPool) badge = 'SELL';
    else if (holderFrom !== null || holderTo !== null) badge = 'WHALE';

    transfers.push({
      transactionHash: String(log.transactionHash ?? ''),
      blockNumber: parsed.blockNumber,
      from: parsed.from,
      to: parsed.to,
      amount: parsed.amount.toString(),
      badge,
      isWhale: holderFrom !== null || holderTo !== null,
      holderRank: holderFrom ?? holderTo ?? null,
      holderOut: holderFrom !== null,
      poolLabel: fromPool || toPool,
    });
  }

  const limit = Math.max(1, options.maxAnalyzed ?? MAX_ANALYZED_TRANSFERS);
  const analyzed = transfers.slice(-limit);
  let buyCount = 0;
  let sellCount = 0;
  let buyAmount = 0n;
  let sellAmount = 0n;
  let whaleOutAmount = 0n;
  let largestWhaleOut: { holderRank: number; amount: bigint } | null = null;

  for (const transfer of analyzed) {
    const amount = BigInt(transfer.amount);
    if (transfer.badge === 'BUY') {
      buyCount += 1;
      buyAmount += amount;
    } else if (transfer.badge === 'SELL') {
      sellCount += 1;
      sellAmount += amount;
    }
    if (transfer.holderOut && transfer.holderRank !== null) {
      whaleOutAmount += amount;
      if (!largestWhaleOut || amount > largestWhaleOut.amount) {
        largestWhaleOut = { holderRank: transfer.holderRank, amount };
      }
    }
  }

  return {
    transfers,
    analyzed,
    buyCount,
    sellCount,
    buyAmount,
    sellAmount,
    whaleOutAmount,
    largestWhaleOut,
  };
}

/** Share of a total, derived from BigInt so large supplies stay exact. */
export function percentOfTotal(amount: bigint, total: bigint | null): number | null {
  if (total === null || total <= 0n) return null;
  if (amount <= 0n) return 0;
  // Four decimal places are enough for a share of supply.
  return Number((amount * 1_000_000n) / total) / 10_000;
}

function percentText(value: number, digits?: number): string {
  if (!Number.isFinite(value)) return '0';
  const places = typeof digits === 'number' ? digits : (value >= 10 ? 1 : 2);
  return value.toFixed(places).replace(/\.0+$/, '');
}

function pressureSentence(buyPercent: number, sellPercent: number): string {
  if (buyPercent - sellPercent >= 1) return 'Buy pressure dominates.';
  if (sellPercent - buyPercent >= 1) return 'Sell pressure dominates.';
  return 'Buy and sell pressure are balanced.';
}

/** One or two plain-English sentences for the flow card. */
export function buildFlowSummary(
  analysis: ClassifiedTransfers,
  context: {
    windowBlocks: number;
    totalSupply: bigint | null;
    poolLabels: string[];
    holderCount: number;
    buyPercent?: number | null;
    sellPercent?: number | null;
  },
): string[] {
  if (analysis.transfers.length === 0) {
    return [`No Transfer events in the last ${context.windowBlocks.toLocaleString('en-US')} blocks. This token is inactive right now.`];
  }

  const count = analysis.analyzed.length;
  const noun = count === 1 ? 'transfer' : 'transfers';
  const labels = context.poolLabels.slice(0, 3);
  const poolText = labels.length === 0
    ? ''
    : labels.length === 1
      ? labels[0] as string
      : `${labels.slice(0, -1).join(', ')} and ${labels[labels.length - 1]}`;

  const lines: string[] = [];
  const volume = analysis.buyAmount + analysis.sellAmount;
  if (labels.length > 0 && volume > 0n) {
    const buyPercent = context.buyPercent
      ?? Number((analysis.buyAmount * 10_000n) / volume) / 100;
    const sellPercent = context.sellPercent ?? 100 - buyPercent;
    lines.push(
      `In the last ${count} ${noun}: ${percentText(buyPercent)}% buy volume vs. `
      + `${percentText(sellPercent)}% sell volume across ${poolText}. `
      + pressureSentence(buyPercent, sellPercent),
    );
  } else if (labels.length > 0) {
    lines.push(`In the last ${count} ${noun}: no swaps hit the ${poolText}.`);
  } else {
    lines.push(`In the last ${count} ${noun}: no DEX pool was found, so buy and sell volume cannot be split.`);
  }

  const movedPercent = percentOfTotal(analysis.whaleOutAmount, context.totalSupply);
  const alertPercent = analysis.largestWhaleOut
    ? percentOfTotal(analysis.largestWhaleOut.amount, context.totalSupply)
    : null;
  if (analysis.largestWhaleOut && alertPercent !== null && alertPercent >= WHALE_ALERT_PERCENT) {
    lines.push(
      `⚠️ Whale Alert: Top holder #${analysis.largestWhaleOut.holderRank} moved `
      + `${percentText(alertPercent, 2)}% of supply recently.`,
    );
  } else if (context.holderCount > 0 && movedPercent !== null) {
    lines.push(`Top 10 holders moved ${percentText(movedPercent, 2)}% of supply.`);
  } else if (context.holderCount === 0) {
    lines.push('Top-10 holder addresses are not indexed on this chain, so whale moves are not counted.');
  }

  return lines;
}

function largestTransfers(analysis: ClassifiedTransfers): FlowTransfer[] {
  return [...analysis.analyzed]
    .sort((a, b) => {
      const left = BigInt(a.amount);
      const right = BigInt(b.amount);
      if (left === right) return b.blockNumber - a.blockNumber;
      return left > right ? -1 : 1;
    })
    .slice(0, 5);
}

function unavailable(
  reason: string,
  windowBlocks: number,
  fromBlock: number,
  toBlock: number,
  secondsPerBlock: number,
): TokenFlowFacts {
  return {
    status: 'UNAVAILABLE',
    windowBlocks,
    fromBlock,
    toBlock,
    secondsPerBlock,
    headTimestamp: null,
    totalTransfers: 0,
    analyzedTransfers: 0,
    buyCount: 0,
    sellCount: 0,
    buyPercent: null,
    sellPercent: null,
    whaleMovedPercent: null,
    whaleAlert: null,
    poolLabels: [],
    largest: [],
    summary: [],
    reason,
  };
}

export interface FlowScanInput {
  rpc: JsonRpcClient;
  token: Address;
  chainId: number;
  headBlock: number;
  /** Head block timestamp in seconds. Defaults to now. */
  headTimestamp?: number | null;
  pools?: FlowPool[];
  holders?: FlowHolder[];
  totalSupply?: bigint | null;
  timeoutMs?: number;
}

/**
 * Read recent Transfer logs and turn them into plain-English flow.
 *
 * The whole query is capped at 2 seconds. A timeout, an RPC range limit or a
 * malformed response returns `UNAVAILABLE`; the caller keeps the main report.
 */
export async function scanTokenFlow(input: FlowScanInput): Promise<TokenFlowFacts> {
  const chainId = Number(input.chainId) || 1;
  const windowBlocks = FLOW_WINDOW_BLOCKS[chainId] ?? 2_000;
  const secondsPerBlock = FLOW_SECONDS_PER_BLOCK[chainId] ?? 12;
  const headBlock = Math.max(0, Math.trunc(input.headBlock));
  const fromBlock = Math.max(0, headBlock - windowBlocks + 1);
  const timeoutMs = Math.max(500, Math.min(input.timeoutMs ?? 2_000, 2_000));

  let logs: RpcLog[];
  try {
    logs = await withTimeout(
      input.rpc.getLogs({
        address: input.token,
        fromBlock,
        toBlock: headBlock,
        topics: [TRANSFER_TOPIC],
      }),
      timeoutMs,
      `Recent transfer logs did not return within ${timeoutMs} ms.`,
    );
  } catch (error) {
    return unavailable(
      errorMessage(error).slice(0, 200),
      windowBlocks,
      fromBlock,
      headBlock,
      secondsPerBlock,
    );
  }

  const poolLabels = [...new Set((input.pools ?? [])
    .map((pool) => pool.label?.trim())
    .filter((label): label is string => Boolean(label)))];
  const analysis = classifyTransfers(logs, {
    poolAddresses: input.pools,
    holders: input.holders,
  });
  const totalSupply = input.totalSupply && input.totalSupply > 0n ? input.totalSupply : null;
  const headTimestamp = Number.isFinite(Number(input.headTimestamp)) && Number(input.headTimestamp) > 0
    ? Number(input.headTimestamp)
    : Math.floor(Date.now() / 1000);
  const volume = analysis.buyAmount + analysis.sellAmount;
  const buyPercent = volume > 0n
    ? Math.round(Number((analysis.buyAmount * 1_000_000n) / volume) / 100) / 100
    : null;
  const sellPercent = buyPercent === null ? null : Math.round((100 - buyPercent) * 100) / 100;
  const whaleMovedPercent = percentOfTotal(analysis.whaleOutAmount, totalSupply);
  const alertPercent = analysis.largestWhaleOut
    ? percentOfTotal(analysis.largestWhaleOut.amount, totalSupply)
    : null;

  const largest = largestTransfers(analysis).map((transfer): FlowLargestTransfer => {
    const ageSeconds = transfer.blockNumber > 0
      ? Math.max(0, Math.round((headBlock - transfer.blockNumber) * secondsPerBlock))
      : null;
    return {
      transactionHash: transfer.transactionHash,
      blockNumber: transfer.blockNumber,
      ageSeconds,
      from: transfer.from,
      to: transfer.to,
      amount: transfer.amount,
      percentOfSupply: percentOfTotal(BigInt(transfer.amount), totalSupply),
      badge: transfer.badge,
      holderRank: transfer.holderRank,
      poolLabel: transfer.poolLabel,
    };
  });

  return {
    status: 'READY',
    windowBlocks,
    fromBlock,
    toBlock: headBlock,
    secondsPerBlock,
    headTimestamp,
    totalTransfers: analysis.transfers.length,
    analyzedTransfers: analysis.analyzed.length,
    buyCount: analysis.buyCount,
    sellCount: analysis.sellCount,
    buyPercent,
    sellPercent,
    whaleMovedPercent,
    whaleAlert: analysis.largestWhaleOut && alertPercent !== null && alertPercent >= WHALE_ALERT_PERCENT
      ? { holderRank: analysis.largestWhaleOut.holderRank, percentOfSupply: alertPercent }
      : null,
    poolLabels,
    largest,
    summary: buildFlowSummary(analysis, {
      windowBlocks,
      totalSupply,
      poolLabels,
      holderCount: (input.holders ?? []).length,
      buyPercent,
      sellPercent,
    }),
    reason: null,
  };
}

/** Base URL for a transaction link on the supported chains. */
export function flowExplorerBase(chainId: number): string {
  if (Number(chainId) === 8453) return 'https://basescan.org';
  if (Number(chainId) === 56) return 'https://bscscan.com';
  return 'https://etherscan.io';
}

/** Test helper: a log row for `Transfer(from, to, amount)`. */
export function transferLog(
  from: string,
  to: string,
  amount: bigint,
  blockNumber: number,
  transactionHash: Hex,
): TransferLogLike {
  const topic = (address: string): string => `0x${address.toLowerCase().replace(/^0x/, '').padStart(64, '0')}`;
  return {
    topics: [TRANSFER_TOPIC, topic(from), topic(to)],
    data: `0x${amount.toString(16).padStart(64, '0')}`,
    blockNumber: `0x${blockNumber.toString(16)}`,
    transactionHash,
  };
}
