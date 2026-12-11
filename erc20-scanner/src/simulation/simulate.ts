import type { Abi, Address } from 'viem';
import type { ChainConfig } from '../config.js';
import type { Logger } from '../logger.js';
import type { JsonRpcClient } from '../rpc.js';
import type { LiquidityFacts, SimulationFacts } from '../types.js';
import { runAtomicSimulation } from './atomic.js';
import { emptySimulationFacts } from './common.js';
import { runForkSimulation } from './deep.js';

export type SimulationMode = 'auto' | 'fork' | 'atomic' | 'none';

export interface SimulateInputs {
  rpc: JsonRpcClient;
  chain: ChainConfig;
  token: Address;
  blockNumber: number;
  blockTimestamp: number;
  liquidity: LiquidityFacts;
  abi: Abi;
  logger: Logger;
  mode?: SimulationMode;
  deepProbes?: boolean;
  amountEth?: number;
  anvilPath?: string;
  existingForkUrl?: string;
}

/**
 * Selects the strongest simulation that can run. Fork mode proves behavior
 * with real signed transactions from an EOA. Atomic mode is the fallback when
 * Anvil is missing or the fork cannot start.
 */
export async function simulateToken(inputs: SimulateInputs): Promise<SimulationFacts> {
  const mode = resolveMode(inputs.mode);
  if (mode === 'none') {
    const facts = emptySimulationFacts();
    facts.mode = 'NONE';
    facts.status = 'UNAVAILABLE';
    facts.simulatedAtBlock = inputs.blockNumber;
    facts.limitations.push('Simulation was disabled by the caller.');
    return facts;
  }

  if (mode === 'atomic') {
    return runAtomicSimulation({
      rpc: inputs.rpc,
      chain: inputs.chain,
      token: inputs.token,
      blockNumber: inputs.blockNumber,
      blockTimestamp: inputs.blockTimestamp,
      liquidity: inputs.liquidity,
      deepProbes: inputs.deepProbes ?? false,
      logger: inputs.logger,
    });
  }

  const forkFacts = await runForkSimulation({
    rpc: { primaryEndpoint: inputs.rpc.primaryEndpoint },
    chain: inputs.chain,
    token: inputs.token,
    blockNumber: inputs.blockNumber,
    blockTimestamp: inputs.blockTimestamp,
    liquidity: inputs.liquidity,
    abi: inputs.abi,
    logger: inputs.logger,
    deepProbes: inputs.deepProbes ?? false,
    amountEth: inputs.amountEth,
    anvilPath: inputs.anvilPath,
    existingForkUrl: inputs.existingForkUrl,
  });

  const forkUsable = forkFacts !== null && forkFacts.status !== 'UNAVAILABLE';
  if (forkUsable && forkFacts) return forkFacts;

  if (mode === 'fork') {
    if (forkFacts) return forkFacts;
    const facts = emptySimulationFacts();
    facts.mode = 'NONE';
    facts.status = 'UNAVAILABLE';
    facts.simulatedAtBlock = inputs.blockNumber;
    facts.errors.push('Fork mode was requested but no fork could be started.');
    facts.limitations.push('Install Foundry (anvil) or set ANVIL_PATH, or use --simulation atomic.');
    return facts;
  }

  const atomicFacts = await runAtomicSimulation({
    rpc: inputs.rpc,
    chain: inputs.chain,
    token: inputs.token,
    blockNumber: inputs.blockNumber,
    blockTimestamp: inputs.blockTimestamp,
    liquidity: inputs.liquidity,
    deepProbes: inputs.deepProbes ?? false,
    logger: inputs.logger,
  });
  const reason = forkFacts?.errors[0] ?? 'Anvil fork was not available.';
  atomicFacts.limitations.push(`Fell back to atomic mode: ${reason}`);
  if (atomicFacts.status === 'COMPLETED') {
    atomicFacts.limitations.push('Fork mode gives stronger evidence because it uses a real EOA and persistent state.');
  }
  return atomicFacts;
}

export function resolveMode(value: SimulationMode | undefined): SimulationMode {
  const candidate =
    value ??
    (process.env.SCANNER_SIMULATION as SimulationMode | undefined) ??
    'auto';
  return candidate === 'fork' || candidate === 'atomic' || candidate === 'none' || candidate === 'auto'
    ? candidate
    : 'auto';
}
