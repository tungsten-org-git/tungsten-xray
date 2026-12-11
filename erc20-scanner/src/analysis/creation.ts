import { encodeAbiParameters, getContractAddress, toFunctionSelector } from 'viem';
import type { Address, Hex } from 'viem';
import type { BlockscoutClient } from '../indexers/blockscout.js';
import type { EtherscanClient } from '../indexers/etherscan.js';
import type { JsonRpcClient } from '../rpc.js';
import type { CreationFacts } from '../types.js';
import { decodeSingleUint, percent, sameAddress } from '../utils/index.js';

const BALANCE_OF_SELECTOR = toFunctionSelector('balanceOf(address)');

export function emptyCreationFacts(notes: string[] = []): CreationFacts {
  return {
    blockNumber: null,
    blockTimestamp: null,
    transactionHash: null,
    deployer: null,
    deployerKind: 'UNKNOWN',
    deployerNonce: null,
    deployerBalanceWei: null,
    deployerTokenBalance: null,
    deployerTokenPercent: null,
    tokenAgeDays: null,
    creationViaFactory: false,
    notes,
  };
}

export interface CreationInputs {
  rpc: JsonRpcClient;
  address: Address;
  latestBlock: number;
  blockscout: BlockscoutClient | null;
  etherscan: EtherscanClient | null;
  totalSupply: bigint | null;
  logger?: { debug(message: string, meta?: Record<string, unknown>): void };
}

export async function analyzeCreation(inputs: CreationInputs): Promise<CreationFacts> {
  const notes: string[] = [];
  const { rpc, address, latestBlock, blockscout, etherscan } = inputs;

  const [addressInfo, etherscanCreation] = await Promise.all([
    blockscout ? blockscout.getAddress(address) : Promise.resolve(null),
    etherscan ? etherscan.getCreation(address) : Promise.resolve(null),
  ]);

  let creator = addressInfo?.creator_address_hash ?? etherscanCreation?.contractCreator ?? null;
  let creationTxHash = addressInfo?.creation_transaction_hash ?? etherscanCreation?.txHash ?? null;

  let blockNumber: number | null = null;
  let deployer: Address | null = creator;
  let creationViaFactory = false;

  if (creationTxHash) {
    try {
      const tx = await rpc.getTransaction(creationTxHash as `0x${string}`);
      if (tx) {
        blockNumber = tx.blockNumber ? Number(BigInt(tx.blockNumber)) : null;
        if (tx.to !== null) {
          creationViaFactory = true;
          deployer = creator ?? tx.from;
        } else {
          deployer = tx.from;
          creator = tx.from;
        }
      }
    } catch {
      notes.push('Creation transaction could not be fetched from the RPC endpoint.');
    }
  }

  if (blockNumber === null) {
    blockNumber = await findDeploymentBlock(rpc, address, latestBlock);
    if (blockNumber !== null) {
      notes.push('Creation block found by binary-searching eth_getCode.');
    }
  }

  // Without an explorer, recover the deployer from the deployment transaction.
  // A CREATE transaction has `to === null`, and its contract address is a pure
  // function of the sender and the nonce, so the match is exact.
  if (blockNumber !== null && !creationTxHash) {
    const recovered = await findDeployerInBlock(rpc, address, blockNumber);
    if (recovered) {
      creationTxHash = recovered.hash;
      deployer = recovered.deployer;
      creator = recovered.deployer;
      creationViaFactory = false;
      notes.push('Deployer recovered from the deployment transaction without an explorer API.');
    }
  }

  let creationTimestamp: number | null = null;
  if (blockNumber !== null) {
    try {
      const block = await rpc.getBlock(blockNumber);
      creationTimestamp = block?.timestamp ? Number(BigInt(block.timestamp)) : null;
    } catch {
      notes.push('Creation block timestamp is unavailable.');
    }
  }
  let latestTimestamp: number | null = null;
  try {
    const latest = await rpc.getBlock(latestBlock);
    latestTimestamp = latest?.timestamp ? Number(BigInt(latest.timestamp)) : null;
  } catch {
    latestTimestamp = null;
  }

  const tokenAgeDays =
    creationTimestamp !== null && latestTimestamp !== null
      ? Math.max(0, Math.round((latestTimestamp - creationTimestamp) / 864) / 100)
      : null;

  let deployerKind: CreationFacts['deployerKind'] = 'UNKNOWN';
  let deployerNonce: number | null = null;
  let deployerBalanceWei: string | null = null;
  let deployerTokenBalance: string | null = null;
  let deployerTokenPercent: number | null = null;

  if (deployer) {
    try {
      const code = await rpc.getCode(deployer, latestBlock);
      deployerKind = code === '0x' ? 'EOA' : 'CONTRACT';
    } catch {
      deployerKind = 'UNKNOWN';
    }
    try {
      deployerNonce = await rpc.getTransactionCount(deployer, latestBlock);
    } catch {
      deployerNonce = null;
    }
    try {
      deployerBalanceWei = (await rpc.getBalance(deployer, latestBlock)).toString();
    } catch {
      deployerBalanceWei = null;
    }
    try {
      const data = await rpc.call(
        {
          to: address,
          data: `${BALANCE_OF_SELECTOR}${encodeAbiParameters([{ type: 'address' }], [deployer]).slice(2)}` as `0x${string}`,
        },
        latestBlock,
      );
      const balance = decodeSingleUint(data);
      deployerTokenBalance = balance !== null ? balance.toString() : null;
      if (balance !== null && inputs.totalSupply && inputs.totalSupply > 0n) {
        deployerTokenPercent = percent(balance, inputs.totalSupply);
      }
    } catch {
      deployerTokenBalance = null;
    }
  }

  if (creationViaFactory && deployer) {
    notes.push('The token was created by a contract or factory, not directly by an EOA.');
  }
  if (creator && deployer && sameAddress(creator, deployer)) {
    notes.push('Explorer creator matches the initialized deployer address.');
  }
  if (!creationTxHash) notes.push('The creation transaction is unknown; holder history may start later than deployment.');
  if (creationViaFactory) notes.push('Deployer analysis identifies the factory/creator, not necessarily the human operator.');
  if (addressInfo?.is_scam) notes.push('Blockscout flags this address as a scam.');

  return {
    blockNumber,
    blockTimestamp: creationTimestamp,
    transactionHash: creationTxHash as `0x${string}` | null,
    deployer,
    deployerKind,
    deployerNonce,
    deployerBalanceWei,
    deployerTokenBalance,
    deployerTokenPercent,
    tokenAgeDays,
    creationViaFactory,
    notes,
  };
}

async function findDeployerInBlock(
  rpc: JsonRpcClient,
  address: Address,
  blockNumber: number,
): Promise<{ deployer: Address; hash: Hex } | null> {
  try {
    const block = await rpc.request<{
      transactions?: Array<{ hash?: Hex; from?: Address; to?: Address | null; nonce?: Hex } | Hex>;
    }>('eth_getBlockByNumber', [`0x${blockNumber.toString(16)}`, true]);
    for (const entry of block.transactions ?? []) {
      if (typeof entry === 'string' || !entry.from || entry.to !== null || !entry.nonce || !entry.hash) {
        continue;
      }
      const predicted = getContractAddress({ from: entry.from, nonce: BigInt(entry.nonce) });
      if (sameAddress(predicted, address)) {
        return { deployer: entry.from, hash: entry.hash };
      }
    }
  } catch {
    return null;
  }
  return null;
}

export async function findDeploymentBlock(
  rpc: JsonRpcClient,
  address: Address,
  latestBlock: number,
): Promise<number | null> {
  try {
    if ((await rpc.getCode(address, latestBlock)) === '0x') return null;
    let low = 0;
    let high = latestBlock;
    while (low < high) {
      const mid = Math.floor((low + high) / 2);
      const code = await rpc.getCode(address, mid);
      if (code === '0x') low = mid + 1;
      else high = mid;
    }
    return low;
  } catch {
    return null;
  }
}
