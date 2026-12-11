import { encodeFunctionData, parseAbi } from 'viem';
import type { Abi, Account, Address, Chain, Hex, Transport, WalletClient } from 'viem';
import { RevertError, errorMessage } from '../errors.js';
import type { TradeLegFacts } from '../types.js';
import { buildLeg } from './common.js';
import type { ForkSession } from './fork.js';
import {
  encodeAerodromeCall,
  encodeSlipstreamSwap,
  encodeV2Call,
  getAerodromeAmountsOut,
  getV2AmountsOut,
  quoteSlipstream,
  quoteV3,
  readTokenBalance,
  type SimulationRoute,
} from './route.js';

export type ForkWallet = WalletClient<Transport, Chain, Account>;

export interface ReceiptSummary {
  status: string;
  gasUsed: bigint;
}

export interface TradeOutcome {
  leg: TradeLegFacts;
  receipt: ReceiptSummary | null;
  /** True only when the transaction was included and reverted on-chain. A
   * send failure, timeout or failed approval is not proof of a honeypot. */
  reverted: boolean;
}

export const ROUTER_ABI = parseAbi([
  'function swapExactETHForTokens(uint256 amountOutMin, address[] path, address to, uint256 deadline) payable returns (uint256[] amounts)',
  'function swapExactTokensForETH(uint256 amountIn, uint256 amountOutMin, address[] path, address to, uint256 deadline) returns (uint256[] amounts)',
  'function swapExactTokensForETHSupportingFeeOnTransferTokens(uint256 amountIn, uint256 amountOutMin, address[] path, address to, uint256 deadline)',
  'function exactInputSingle((address tokenIn, address tokenOut, uint24 fee, address recipient, uint256 amountIn, uint256 amountOutMinimum, uint160 sqrtPriceLimitX96) params) payable returns (uint256 amountOut)',
]);

const ERC20_ABI = parseAbi([
  'function approve(address spender, uint256 amount) returns (bool)',
  'function transfer(address to, uint256 amount) returns (bool)',
  'function allowance(address owner, address spender) view returns (uint256)',
  'function isBlacklisted(address account) view returns (bool)',
  'function blacklisted(address account) view returns (bool)',
]);

export async function executeBuy(
  session: ForkSession,
  route: SimulationRoute,
  wallet: ForkWallet,
  buyer: Address,
  deadline: bigint,
  expected: bigint | null,
): Promise<TradeOutcome> {
  const before = await readTokenBalance(session.rpc, route.token, buyer, 'latest');
  try {
    const hash = await wallet.sendTransaction({
      to: route.router,
      data: encodeBuy(route, buyer, deadline),
      value: route.amountInWei,
      gas: 1_500_000n,
    });
    const receipt = await session.publicClient.waitForTransactionReceipt({ hash, timeout: 90_000 });
    const after = await readTokenBalance(session.rpc, route.token, buyer, 'latest');
    const received = after > before ? after - before : 0n;
    const ok = receipt.status === 'success' && received > 0n;
    return {
      leg: buildLeg({
        attempted: true,
        ok,
        amountIn: route.amountInWei,
        expectedOut: expected,
        actualOut: received,
        gasUsed: receipt.gasUsed,
        error: ok ? null : receipt.status === 'success' ? 'buy produced zero tokens' : 'transaction reverted',
      }),
      receipt,
      reverted: receipt.status !== 'success',
    };
  } catch (error) {
    return {
      leg: buildLeg({
        attempted: true,
        ok: false,
        amountIn: route.amountInWei,
        expectedOut: expected,
        actualOut: null,
        error: describeRevert(error),
      }),
      receipt: null,
      reverted: false,
    };
  }
}

export async function executeApprove(
  session: ForkSession,
  route: SimulationRoute,
  wallet: ForkWallet,
  owner: Address,
  amount: bigint,
): Promise<TradeOutcome> {
  if (amount <= 0n) {
    return {
      leg: buildLeg({
        attempted: false,
        ok: false,
        amountIn: null,
        expectedOut: null,
        actualOut: null,
        error: 'Nothing to approve',
      }),
      receipt: null,
      reverted: false,
    };
  }
  try {
    const hash = await wallet.sendTransaction({
      to: route.token,
      data: encodeFunctionData({ abi: ERC20_ABI, functionName: 'approve', args: [route.router, amount] }),
      gas: 200_000n,
    });
    const receipt = await session.publicClient.waitForTransactionReceipt({ hash, timeout: 90_000 });
    const allowance = await readAllowance(session, route.token, owner, route.router);
    const ok = receipt.status === 'success' && allowance >= amount;
    return {
      leg: buildLeg({
        attempted: true,
        ok,
        amountIn: amount,
        expectedOut: amount,
        actualOut: ok ? allowance : null,
        gasUsed: receipt.gasUsed,
        error: ok
          ? null
          : receipt.status !== 'success'
            ? 'approve transaction reverted'
            : 'allowance lower than requested',
      }),
      receipt,
      reverted: receipt.status !== 'success',
    };
  } catch (error) {
    return {
      leg: buildLeg({
        attempted: true,
        ok: false,
        amountIn: amount,
        expectedOut: amount,
        actualOut: null,
        error: describeRevert(error),
      }),
      receipt: null,
      reverted: false,
    };
  }
}

export async function executeTransfer(
  session: ForkSession,
  route: SimulationRoute,
  wallet: ForkWallet,
  recipient: Address,
  amount: bigint,
): Promise<TradeOutcome> {
  const before = await readTokenBalance(session.rpc, route.token, recipient, 'latest');
  try {
    const hash = await wallet.sendTransaction({
      to: route.token,
      data: encodeFunctionData({ abi: ERC20_ABI, functionName: 'transfer', args: [recipient, amount] }),
      gas: 300_000n,
    });
    const receipt = await session.publicClient.waitForTransactionReceipt({ hash, timeout: 90_000 });
    const after = await readTokenBalance(session.rpc, route.token, recipient, 'latest');
    const received = after > before ? after - before : 0n;
    const ok = receipt.status === 'success' && received > 0n;
    return {
      leg: buildLeg({
        attempted: true,
        ok,
        amountIn: amount,
        expectedOut: amount,
        actualOut: received,
        gasUsed: receipt.gasUsed,
        error: ok ? null : receipt.status === 'success' ? 'transfer delivered nothing' : 'transfer reverted',
      }),
      receipt,
      reverted: receipt.status !== 'success',
    };
  } catch (error) {
    return {
      leg: buildLeg({
        attempted: true,
        ok: false,
        amountIn: amount,
        expectedOut: amount,
        actualOut: null,
        error: describeRevert(error),
      }),
      receipt: null,
      reverted: false,
    };
  }
}

export async function executeSell(
  session: ForkSession,
  route: SimulationRoute,
  wallet: ForkWallet,
  seller: Address,
  payout: Address,
  amount: bigint,
  deadline: bigint,
  expected: bigint | null,
): Promise<TradeOutcome> {
  // Keep enough allowance without a second approval transaction when the first
  // one already covers the sell. Some tokens reject a max approval and would
  // otherwise look like a blocked sell.
  const allowance = await readAllowance(session, route.token, seller, route.router);
  if (allowance < amount) {
    const approve = await executeApprove(session, route, wallet, seller, (1n << 256n) - 1n);
    if (!approve.leg.ok) {
      return {
        leg: buildLeg({
          attempted: true,
          ok: false,
          amountIn: amount,
          expectedOut: expected,
          actualOut: null,
          error: `router approval failed: ${approve.leg.error ?? 'unknown'}`,
        }),
        receipt: null,
        reverted: false,
      };
    }
  }
  const outToken = route.version === 'v2' ? null : route.weth;
  const balanceBefore = outToken
    ? await readTokenBalance(session.rpc, outToken, payout, 'latest')
    : await session.rpc.getBalance(payout, 'latest');
  try {
    const sent = await sendSellTransaction(session, route, wallet, payout, amount, deadline);
    const receipt = await session.publicClient.waitForTransactionReceipt({ hash: sent.hash, timeout: 90_000 });
    const balanceAfter = outToken
      ? await readTokenBalance(session.rpc, outToken, payout, 'latest')
      : await session.rpc.getBalance(payout, 'latest');
    const received = balanceAfter > balanceBefore ? balanceAfter - balanceBefore : 0n;
    const ok = receipt.status === 'success' && received > 0n;
    const failure = sent.feeOnTransferFailed
      ? 'fee-on-transfer sell reverted; standard sell reverted'
      : 'sell reverted';
    return {
      leg: buildLeg({
        attempted: true,
        ok,
        amountIn: amount,
        expectedOut: expected,
        actualOut: received,
        gasUsed: receipt.gasUsed,
        error: ok ? null : receipt.status === 'success' ? 'sell returned nothing' : failure,
      }),
      receipt,
      reverted: receipt.status !== 'success',
    };
  } catch (error) {
    return {
      leg: buildLeg({
        attempted: true,
        ok: false,
        amountIn: amount,
        expectedOut: expected,
        actualOut: null,
        error: describeRevert(error),
      }),
      receipt: null,
      reverted: false,
    };
  }
}

interface SellTransaction {
  hash: Hex;
  /** True when the fee-on-transfer call was included and reverted before the
   * standard swap fallback ran. */
  feeOnTransferFailed: boolean;
}

async function sendSellTransaction(
  session: ForkSession,
  route: SimulationRoute,
  wallet: ForkWallet,
  payout: Address,
  amount: bigint,
  deadline: bigint,
): Promise<SellTransaction> {
  if (route.kind === 'slipstream-v3') {
    const hash = await wallet.sendTransaction({
      to: route.router,
      data: encodeSlipstreamSwap(route.token, route.weth, route.tickSpacing ?? 0, payout, amount),
      gas: 1_500_000n,
    });
    return { hash, feeOnTransferFailed: false };
  }
  if (route.kind === 'uniswap-v3') {
    const hash = await wallet.sendTransaction({
      to: route.router,
      data: encodeFunctionData({
        abi: ROUTER_ABI,
        functionName: 'exactInputSingle',
        args: [
          {
            tokenIn: route.token,
            tokenOut: route.weth,
            fee: route.feeTier ?? 0,
            recipient: payout,
            amountIn: amount,
            amountOutMinimum: 0n,
            sqrtPriceLimitX96: 0n,
          },
        ],
      }),
      gas: 1_500_000n,
    });
    return { hash, feeOnTransferFailed: false };
  }

  let hash: Hex;
  const supportingData =
    route.kind === 'aerodrome-v2'
      ? encodeAerodromeCall('swapExactTokensForETHSupportingFeeOnTransferTokens', [
          amount,
          0n,
          route.sellRoutes,
          payout,
          deadline,
        ])
      : encodeV2Call('swapExactTokensForETHSupportingFeeOnTransferTokens', [
          amount,
          0n,
          route.sellPath,
          payout,
          deadline,
        ]);
  try {
    hash = await wallet.sendTransaction({
      to: route.router,
      data: supportingData,
      gas: 1_500_000n,
    });
  } catch (error) {
    // The supporting-fee sell was never included. A fallback revert after this
    // point would not prove that the token blocks a sell.
    throw new Error(`fee-on-transfer sell was not included: ${describeRevert(error)}`);
  }
  const receipt = await session.publicClient.waitForTransactionReceipt({ hash, timeout: 90_000 });
  if (receipt.status === 'success') return { hash, feeOnTransferFailed: false };

  try {
    hash = await wallet.sendTransaction({
      to: route.router,
      data:
        route.kind === 'aerodrome-v2'
          ? encodeAerodromeCall('swapExactTokensForETH', [amount, 0n, route.sellRoutes, payout, deadline])
          : encodeV2Call('swapExactTokensForETH', [amount, 0n, route.sellPath, payout, deadline]),
      gas: 1_500_000n,
    });
    return { hash, feeOnTransferFailed: true };
  } catch (error) {
    throw new Error(
      `fee-on-transfer sell reverted; standard sell: ${describeRevert(error)}`,
    );
  }
}

function encodeBuy(route: SimulationRoute, recipient: Address, deadline: bigint): Hex {
  if (route.kind === 'aerodrome-v2') {
    return encodeAerodromeCall('swapExactETHForTokens', [0n, route.buyRoutes, recipient, deadline]);
  }
  if (route.kind === 'slipstream-v3') {
    return encodeSlipstreamSwap(route.weth, route.token, route.tickSpacing ?? 0, recipient, route.amountInWei);
  }
  if (route.kind === 'uniswap-v3') {
    return encodeFunctionData({
      abi: ROUTER_ABI,
      functionName: 'exactInputSingle',
      args: [
        {
          tokenIn: route.weth,
          tokenOut: route.token,
          fee: route.feeTier ?? 0,
          recipient,
          amountIn: route.amountInWei,
          amountOutMinimum: 0n,
          sqrtPriceLimitX96: 0n,
        },
      ],
    });
  }
  return encodeV2Call('swapExactETHForTokens', [0n, route.buyPath, recipient, deadline]);
}

async function readAllowance(
  session: ForkSession,
  token: Address,
  owner: Address,
  spender: Address,
): Promise<bigint> {
  try {
    const data = await session.rpc.call(
      {
        to: token,
        data: encodeFunctionData({ abi: ERC20_ABI, functionName: 'allowance', args: [owner, spender] }),
      },
      'latest',
    );
    if (data.length < 66) return 0n;
    return BigInt(`0x${data.slice(2, 66)}`);
  } catch {
    return 0n;
  }
}

export async function readBlacklistStatus(
  session: ForkSession,
  abi: Abi,
  token: Address,
  account: Address,
): Promise<boolean | null> {
  for (const name of ['isBlacklisted', 'blacklisted'] as const) {
    const fn = abi.find(
      (entry) =>
        entry.type === 'function' &&
        entry.name === name &&
        entry.inputs.length === 1 &&
        entry.inputs[0]?.type === 'address',
    );
    if (!fn) continue;
    try {
      const data = await session.rpc.call(
        { to: token, data: encodeFunctionData({ abi: [fn], functionName: name, args: [account] }) },
        'latest',
      );
      if (data.length >= 66) return BigInt(`0x${data.slice(2, 66)}`) !== 0n;
    } catch {
      // A readback that reverts tells us nothing; try the next name.
    }
  }
  return null;
}

export async function expectedBuy(
  session: ForkSession,
  route: SimulationRoute,
  amount: bigint,
): Promise<bigint | null> {
  try {
    if (route.kind === 'aerodrome-v2') {
      const amounts = await getAerodromeAmountsOut(session.rpc, route.router, amount, route.buyRoutes, 'latest');
      return amounts[amounts.length - 1] ?? null;
    }
    if (route.version === 'v2') {
      const amounts = await getV2AmountsOut(session.rpc, route.router, amount, route.buyPath, 'latest');
      return amounts[amounts.length - 1] ?? null;
    }
    if (route.kind === 'slipstream-v3' && route.quoter) {
      return quoteSlipstream(
        session.rpc,
        route.quoter,
        route.weth,
        route.token,
        amount,
        route.tickSpacing ?? 0,
        'latest',
      );
    }
    return route.quoter
      ? await quoteV3(session.rpc, route.quoter, route.weth, route.token, amount, route.feeTier ?? 0, 'latest')
      : null;
  } catch {
    return null;
  }
}

export async function expectedSell(
  session: ForkSession,
  route: SimulationRoute,
  amount: bigint,
): Promise<bigint | null> {
  try {
    if (route.kind === 'aerodrome-v2') {
      const amounts = await getAerodromeAmountsOut(session.rpc, route.router, amount, route.sellRoutes, 'latest');
      return amounts[amounts.length - 1] ?? null;
    }
    if (route.version === 'v2') {
      const amounts = await getV2AmountsOut(session.rpc, route.router, amount, route.sellPath, 'latest');
      return amounts[amounts.length - 1] ?? null;
    }
    if (route.kind === 'slipstream-v3' && route.quoter) {
      return quoteSlipstream(
        session.rpc,
        route.quoter,
        route.token,
        route.weth,
        amount,
        route.tickSpacing ?? 0,
        'latest',
      );
    }
    return route.quoter
      ? await quoteV3(session.rpc, route.quoter, route.token, route.weth, amount, route.feeTier ?? 0, 'latest')
      : null;
  } catch {
    return null;
  }
}

export function payoutReceived(leg: TradeLegFacts): bigint | null {
  return leg.actualOut !== null ? BigInt(leg.actualOut) : null;
}

function describeRevert(error: unknown): string {
  if (error instanceof RevertError) return error.reason.slice(0, 240);
  const message = errorMessage(error);
  const shortMessage = /shortMessage\s*:\s*"([^"]+)"/.exec(message)?.[1];
  return (shortMessage ?? message).slice(0, 240);
}
