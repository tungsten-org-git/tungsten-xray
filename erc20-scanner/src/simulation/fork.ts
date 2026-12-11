import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createServer } from 'node:net';
import { homedir } from 'node:os';
import path from 'node:path';
import { createPublicClient, createWalletClient, defineChain, http } from 'viem';
import type { Account, Address, Chain, Hex, PublicClient, WalletClient } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import type { Logger } from '../logger.js';
import { sleep } from '../utils/index.js';
import { JsonRpcClient, waitForRpc } from '../rpc.js';

/** Test-only keys for the ephemeral fork. They never hold real funds.
 *
 * Do not use the well-known Anvil/Hardhat accounts here. On mainnet those
 * addresses can carry EIP-7702 delegation code, token balances or blacklist
 * entries. A delegated payout address can forward the ETH it receives, which
 * makes a successful sell look like a 100% honeypot. These keys are private to
 * this tool and every actor is also reset to a plain, code-free account.
 */
const SIMULATION_KEYS: readonly Hex[] = [
  '0xf1b8017bb41e96dc168a5681d2e29fd6c83099fd1a8476ac33ab30905d324213',
  '0x21b082a511550376063ac29ae0767b46d15d78bcf4a021ca840f04d3facb3b91',
  '0xc3563351b4056631c0dfe68d63759f567f907165985930e6a2282df22aedaf7f',
  '0x6c5e316b82363ba4dc2259e3208ec53df09552ffce8df757852b999df70c829a',
  '0x599e4f027d57dfec7020e48a99188196f21d5157fea6520387f6b0b78dd1030d',
  '0xe774822f40319c1e618c46b00db736260281a7a5070cb353dcd7a98756249503',
];

export interface ForkSessionOptions {
  /** Upstream RPC used for forking. Pass null to start an empty local chain. */
  sourceRpcUrl: string | null;
  /** Block to fork from. Ignored when sourceRpcUrl is null. */
  forkBlockNumber: number | null;
  anvilPath?: string;
  existingForkUrl?: string;
  chainId?: number;
  logger: Logger;
}

export interface ForkSession {
  readonly url: string;
  readonly mode: 'managed' | 'external';
  readonly rpc: JsonRpcClient;
  readonly publicClient: PublicClient;
  readonly chain: Chain;
  wallet(index: number): WalletClient;
  account(index: number): Account;
  snapshot(): Promise<Hex>;
  revert(snapshot: Hex): Promise<void>;
  setBalance(address: Address, wei: bigint): Promise<void>;
  mine(blocks?: number): Promise<void>;
  setNextTimestamp(timestamp: number): Promise<void>;
  currentTimestamp(): Promise<number>;
  close(): Promise<void>;
}

export async function startFork(options: ForkSessionOptions): Promise<ForkSession | null> {
  if (options.existingForkUrl) {
    return createSession(options.existingForkUrl, 'external', options);
  }
  const anvil = findAnvil(options.anvilPath);
  if (!anvil) return null;

  const port = await freePort();
  const url = `http://127.0.0.1:${port}`;
  const args = [
    '--port',
    String(port),
    '--chain-id',
    String(options.chainId ?? 1),
    '--gas-limit',
    '60000000',
    '--code-size-limit',
    '100000',
    '--silent',
  ];
  if (options.sourceRpcUrl) {
    args.push('--fork-url', options.sourceRpcUrl);
    if (options.forkBlockNumber !== null) {
      args.push('--fork-block-number', String(options.forkBlockNumber));
    }
  }

  const child = spawn(anvil, args, { stdio: ['ignore', 'pipe', 'pipe'] });
  let stderr = '';
  child.stderr?.on('data', (data: Buffer) => {
    stderr = `${stderr}${data.toString()}`.slice(-4000);
  });
  let exited = false;
  child.once('exit', () => {
    exited = true;
  });

  const probe = new JsonRpcClient([url], { retries: 0, requestsPerSecond: 50, timeoutMs: 2000 });
  try {
    await waitForRpc(probe, { attempts: 120, intervalMs: 250 });
  } catch (error) {
    child.kill('SIGKILL');
    options.logger.debug('Anvil did not start', { error: stderr.slice(-800) });
    throw new Error(`Anvil failed to start: ${stderr.slice(-400) || String(error)}`);
  }
  probe.close();

  const session = await createSession(url, 'managed', options);
  const originalClose = session.close.bind(session);
  return {
    ...session,
    close: async () => {
      await originalClose();
      if (!exited) {
        child.kill('SIGTERM');
        await sleep(300);
        if (!exited) child.kill('SIGKILL');
      }
    },
  };
}

async function createSession(
  url: string,
  mode: 'managed' | 'external',
  options: ForkSessionOptions,
): Promise<ForkSession> {
  const rpc = new JsonRpcClient([url], {
    timeoutMs: 30_000,
    retries: 1,
    requestsPerSecond: 100,
    logger: options.logger,
  });
  const chainId = options.chainId ?? (await readChainId(rpc));
  const chain = defineChain({
    id: chainId,
    name: 'anvil-fork',
    nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
    rpcUrls: { default: { http: [url] } },
  });
  const publicClient = createPublicClient({ chain, transport: http(url, { timeout: 30_000 }) });
  const accounts = SIMULATION_KEYS.map((key) => privateKeyToAccount(key));
  const wallets = accounts.map((account) =>
    createWalletClient({ account, chain, transport: http(url, { timeout: 30_000 }) }),
  );
  await resetAccounts(rpc, accounts);

  return {
    url,
    mode,
    rpc,
    publicClient,
    chain,
    account(index: number): Account {
      const account = accounts[index % accounts.length];
      if (!account) throw new Error(`No fork account at index ${index}`);
      return account;
    },
    wallet(index: number): WalletClient {
      const wallet = wallets[index % wallets.length];
      if (!wallet) throw new Error(`No fork wallet at index ${index}`);
      return wallet;
    },
    async snapshot(): Promise<Hex> {
      return rpc.request<Hex>('evm_snapshot', []);
    },
    async revert(snapshot: Hex): Promise<void> {
      await rpc.request<boolean>('evm_revert', [snapshot]);
    },
    async setBalance(address: Address, wei: bigint): Promise<void> {
      await rpc.request<boolean>('anvil_setBalance', [address, `0x${wei.toString(16)}`]);
    },
    async mine(blocks = 1): Promise<void> {
      for (let index = 0; index < blocks; index += 1) {
        await rpc.request<Hex>('evm_mine', []);
      }
    },
    async setNextTimestamp(timestamp: number): Promise<void> {
      await rpc.request<boolean>('anvil_setNextBlockTimestamp', [`0x${Math.max(0, Math.floor(timestamp)).toString(16)}`]);
    },
    async currentTimestamp(): Promise<number> {
      const block = await rpc.getBlock('latest');
      return block?.timestamp ? Number(BigInt(block.timestamp)) : Math.floor(Date.now() / 1000);
    },
    async close(): Promise<void> {
      rpc.close();
    },
  };
}

/** Clears forked code and funds the simulation actors. On a mainnet fork an
 * address can have EIP-7702 delegation code; inbound ETH is then executed by
 * that code, so a balance delta no longer measures the trade. These calls are
 * Anvil-only; a custom fork node may reject them, which is fine. */
async function resetAccounts(
  rpc: JsonRpcClient,
  accounts: ReadonlyArray<{ address: Address }>,
): Promise<void> {
  const funding = `0x${(10_000n * 10n ** 18n).toString(16)}`;
  for (const account of accounts) {
    try {
      await rpc.request('anvil_setCode', [account.address, '0x']);
    } catch {
      // Not an Anvil node, or the method is disabled. Continue.
    }
    try {
      // Anvil prefunds its own well-known accounts. These private keys are not
      // prefunded, and the local integration chain deploys from account 0.
      await rpc.request('anvil_setBalance', [account.address, funding]);
    } catch {
      // The caller can fund the actors itself on a non-Anvil fork.
    }
  }
}

async function readChainId(rpc: JsonRpcClient): Promise<number> {
  const value = await rpc.request<Hex>('eth_chainId', []);
  return Number(BigInt(value));
}

function findAnvil(explicitPath?: string): string | null {
  const candidates = [
    explicitPath,
    process.env.ANVIL_PATH,
    path.join(homedir(), '.foundry', 'bin', 'anvil'),
    '/usr/local/bin/anvil',
    '/usr/bin/anvil',
  ].filter((candidate): candidate is string => Boolean(candidate));
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      server.close(() => resolve(port));
    });
  });
}
