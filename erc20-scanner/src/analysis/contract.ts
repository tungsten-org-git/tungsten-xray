import type { Abi, Address, Hex } from 'viem';
import type { ChainConfig } from '../config.js';
import type { Logger } from '../logger.js';
import { errorMessage } from '../errors.js';
import { sameAddress } from '../utils/index.js';
import { KNOWN_SELECTORS, classifyFunction, isSensitiveCategory } from '../evm/selectors.js';
import { normalizeAbi, functionInventory } from '../evm/abi.js';
import { analyzeBytecode } from '../evm/bytecode.js';
import { detectProxy } from '../evm/proxy.js';
import type { BlockscoutClient } from '../indexers/blockscout.js';
import type { EtherscanClient } from '../indexers/etherscan.js';
import type { FourByteClient } from '../indexers/fourbyte.js';
import { sourcifySources, type SourcifyClient } from '../indexers/sourcify.js';
import type { JsonRpcClient } from '../rpc.js';
import type {
  BytecodeFacts,
  ContractFacts,
  CreationFacts,
  FunctionInfo,
  ProxyFacts,
  TokenMetadata,
  VerificationFacts,
} from '../types.js';
import { analyzeSource } from './source.js';
import { analyzeCreation, emptyCreationFacts } from './creation.js';
import { readTokenState } from './state.js';

export interface ContractAnalysisInputs {
  rpc: JsonRpcClient;
  chain: ChainConfig;
  address: Address;
  blockNumber: number;
  blockscout: BlockscoutClient | null;
  sourcify: SourcifyClient | null;
  etherscan: EtherscanClient | null;
  fourbyte: FourByteClient | null;
  logger: Logger;
  includeSource: boolean;
  /** Browser scans can skip the deployer search to save RPC calls. */
  includeCreation?: boolean;
  /** Code and metadata already read by a fast browser pipeline. */
  code?: Hex;
  metadata?: TokenMetadata;
}

export interface ContractAnalysisResult {
  facts: ContractFacts;
  abi: Abi;
  proxy: ProxyFacts;
  bytecode: BytecodeFacts;
  state: Awaited<ReturnType<typeof readTokenState>>;
  creation: CreationFacts;
  analysisAddress: Address;
  analysisCode: Hex;
}

export async function analyzeContract(inputs: ContractAnalysisInputs): Promise<ContractAnalysisResult> {
  const { rpc, address, blockNumber, logger } = inputs;
  const code = inputs.code ?? await rpc.getCode(address, blockNumber);
  if (code === '0x') {
    throw new Error(`Address ${address} has no contract code at block ${blockNumber}`);
  }

  const bytecode = analyzeBytecode(code);
  // A prefetched metadata object already contains the Blockscout hints.
  const blockscoutToken = !inputs.metadata && inputs.blockscout ? await inputs.blockscout.getToken(address) : null;

  const proxyResult = await detectProxy(rpc, address, code, blockNumber, { logger });
  const proxy = proxyResult.facts;
  const analysisAddress = proxy.implementation ?? address;
  const analysisCode = await rpc.getCode(analysisAddress, blockNumber);
  const analysisBytecode = analyzeBytecode(analysisCode === '0x' ? code : analysisCode);

  const verificationBundle = await collectVerification(inputs, analysisAddress, proxy.isProxy ? address : null);
  const abi = verificationBundle.abi;

  const source = inputs.includeSource && Object.keys(verificationBundle.sources).length > 0
    ? analyzeSource({
        sources: verificationBundle.sources,
        contractName: verificationBundle.contractName,
        compilerVersion: verificationBundle.compilerVersion,
      })
    : null;

  const functions = await buildFunctionInventory(
    abi,
    analysisBytecode,
    proxy.isProxy ? code : null,
    inputs.fourbyte,
  );
  // Proxy admin entry points are legitimately absent from the implementation
  // ABI. Only selectors that the proxy cannot dispatch count as hidden.
  const proxySelectors = proxy.isProxy
    ? new Set(analyzeBytecode(code).selectors.map((selector) => selector.toLowerCase()))
    : new Set<string>();
  const hiddenPrivilegedSelectors = functions.filter(
    (fn) =>
      !fn.documentedInAbi &&
      isSensitiveCategory(fn.category) &&
      !proxySelectors.has(fn.selector.toLowerCase()),
  );
  const proxyOnlySelectors = functions.filter(
    (fn) =>
      !fn.documentedInAbi &&
      isSensitiveCategory(fn.category) &&
      proxySelectors.has(fn.selector.toLowerCase()),
  );

  const hints: TokenMetadata = {
    name: blockscoutToken?.name ?? null,
    symbol: blockscoutToken?.symbol ?? null,
    decimals:
      blockscoutToken?.decimals !== undefined && blockscoutToken?.decimals !== null
        ? Number(blockscoutToken.decimals)
        : null,
    totalSupply: blockscoutToken?.total_supply ?? null,
  };

  const state = await readTokenState({
    rpc,
    address,
    block: blockNumber,
    abi,
    functions,
    source,
    proxy,
    deployer: null,
    metadata: inputs.metadata,
    tokenNameHint: hints.name,
    tokenSymbolHint: hints.symbol,
    totalSupplyHint: hints.totalSupply,
    decimalsHint: hints.decimals,
  });

  const creation = inputs.includeCreation === false
    ? emptyCreationFacts(['Creation and deployer analysis was skipped in browser mode.'])
    : await analyzeCreation({
        rpc,
        address,
        latestBlock: blockNumber,
        blockscout: inputs.blockscout,
        etherscan: inputs.etherscan,
        totalSupply: state.metadata.totalSupply ? BigInt(state.metadata.totalSupply) : null,
        logger,
      });
  state.privileges.ownerIsDeployer = Boolean(
    state.privileges.owner && creation.deployer && sameAddress(state.privileges.owner, creation.deployer),
  );

  const notes: string[] = [];
  if (inputs.includeCreation === false) notes.push(...creation.notes);
  if (proxy.isProxy) {
    notes.push(`Analyzed implementation ${analysisAddress} behind a ${proxy.pattern} proxy.`);
    if (!verificationBundle.proxyVerified) {
      notes.push('Proxy source is not verified by Sourcify; proxy logic is assessed from bytecode and storage slots only.');
    }
  }
  if (verificationBundle.notes.length > 0) notes.push(...verificationBundle.notes);
  if (hiddenPrivilegedSelectors.length > 0) {
    notes.push(`${hiddenPrivilegedSelectors.length} privileged selector(s) appear in bytecode but not in the verified ABI.`);
  }
  if (proxyOnlySelectors.length > 0) {
    notes.push(
      `${proxyOnlySelectors.length} privileged selector(s) belong to the proxy interface and are not part of the implementation ABI.`,
    );
  }
  if (analysisCode === '0x') notes.push('Implementation code is empty at the pinned block.');

  const facts: ContractFacts = {
    address,
    isContract: true,
    metadata: state.metadata,
    bytecode,
    proxy,
    verification: verificationBundle.facts,
    source,
    functions,
    hiddenPrivilegedSelectors,
    creation,
    notes,
  };

  return {
    facts,
    abi,
    proxy,
    bytecode,
    state,
    creation,
    analysisAddress,
    analysisCode,
  };
}

interface VerificationBundle {
  facts: VerificationFacts;
  abi: Abi;
  sources: Record<string, string>;
  contractName: string | null;
  compilerVersion: string | null;
  metadataHint: Partial<TokenMetadata>;
  proxyVerified: boolean;
  notes: string[];
}

async function collectVerification(
  inputs: ContractAnalysisInputs,
  implementation: Address,
  proxyAddress: Address | null,
): Promise<VerificationBundle> {
  const notes: string[] = [];
  const [sourcifyContract, etherscanBundle, blockscoutContract, sourcifyProxy] = await Promise.all([
    inputs.sourcify
      ? inputs.sourcify.getContract(inputs.chain.chainId, implementation)
      : Promise.resolve(null),
    inputs.etherscan ? inputs.etherscan.getSource(implementation) : Promise.resolve(null),
    inputs.blockscout ? inputs.blockscout.getSmartContract(implementation) : Promise.resolve(null),
    proxyAddress && inputs.sourcify
      ? inputs.sourcify.getContract(inputs.chain.chainId, proxyAddress)
      : Promise.resolve(null),
  ]);

  const sources: Record<string, string> = {};
  let abi: Abi = [];
  let contractName: string | null = null;
  let compilerVersion: string | null = null;
  let provider: VerificationFacts['provider'] = 'none';
  let status: VerificationFacts['status'] = 'UNVERIFIED';
  let match: string | null = null;
  let sourceFileCount = 0;

  if (sourcifyContract) {
    const sourcifyAbi = normalizeAbi(sourcifyContract.abi);
    if (sourcifyAbi.length > 0) {
      abi = sourcifyAbi;
      provider = 'sourcify';
      const sourcifyMatch = sourcifyContract.match ?? sourcifyContract.runtimeMatch ?? sourcifyContract.creationMatch;
      match = sourcifyMatch ?? null;
      status = /partial/i.test(sourcifyMatch ?? '') ? 'PARTIAL' : 'VERIFIED';
      compilerVersion = sourcifyContract.compilation?.compilerVersion ?? null;
      contractName = cleanContractName(
        sourcifyContract.compilation?.name ?? sourcifyContract.compilation?.fullyQualifiedName ?? null,
      );
      const sourceMap = sourcifySources(sourcifyContract);
      Object.assign(sources, sourceMap);
      sourceFileCount = Object.keys(sourceMap).length;
    }
  }

  if (abi.length === 0 && etherscanBundle) {
    abi = normalizeAbi(etherscanBundle.abi);
    provider = 'etherscan';
    status = 'VERIFIED';
    contractName = etherscanBundle.contractName || null;
    compilerVersion = etherscanBundle.compilerVersion;
    if (etherscanBundle.primarySource) {
      sources[`${etherscanBundle.contractName || 'Contract'}.sol`] = etherscanBundle.primarySource;
    }
    for (const [path, content] of Object.entries(etherscanBundle.additionalSources)) sources[path] = content;
    sourceFileCount = Object.keys(sources).length;
  }

  if (abi.length === 0 && blockscoutContract) {
    const blockscoutAbi = normalizeAbi(blockscoutContract.abi);
    if (blockscoutAbi.length > 0) {
      abi = blockscoutAbi;
      provider = 'blockscout';
      status = blockscoutContract.is_verified ? 'VERIFIED' : 'UNVERIFIED';
      contractName = blockscoutContract.name ?? null;
      compilerVersion = blockscoutContract.compiler_version ?? null;
      if (blockscoutContract.source_code) {
        sources[`${contractName || 'Contract'}.sol`] = blockscoutContract.source_code;
      }
      for (const additional of blockscoutContract.additional_sources ?? []) {
        if (additional.file_path && additional.source_code) sources[additional.file_path] = additional.source_code;
      }
      sourceFileCount = Object.keys(sources).length;
    }
  }

  if (abi.length === 0 && sourcifyProxy) {
    const proxyAbi = normalizeAbi(sourcifyProxy.abi);
    if (proxyAbi.length > 0) {
      abi = proxyAbi;
      provider = 'sourcify';
      status = /partial/i.test(sourcifyProxy.match ?? '') ? 'PARTIAL' : 'VERIFIED';
      contractName = cleanContractName(sourcifyProxy.compilation?.name ?? null);
      compilerVersion = sourcifyProxy.compilation?.compilerVersion ?? null;
      notes.push('Only the proxy interface is verified; token implementation source was not resolved.');
    }
  }

  if (abi.length === 0) {
    status = 'UNVERIFIED';
    notes.push('No verified ABI was available from Sourcify, Etherscan or Blockscout.');
  } else if (Object.keys(sources).length === 0) {
    status = status === 'VERIFIED' ? 'PARTIAL' : status;
    notes.push('An ABI was available but no Solidity source could be parsed.');
  }

  const selectedName = contractName ?? null;
  const facts: VerificationFacts = {
    status,
    provider,
    contractName: selectedName,
    compilerVersion,
    sourceAvailable: Object.keys(sources).length > 0,
    abiAvailable: abi.length > 0,
    match,
    sourceFileCount,
    notes,
  };

  return {
    facts,
    abi,
    sources,
    contractName: selectedName,
    compilerVersion,
    metadataHint: {},
    proxyVerified: Boolean(sourcifyProxy?.match),
    notes,
  };
}

async function buildFunctionInventory(
  abi: Abi,
  implementationBytecode: BytecodeFacts,
  proxyCode: Hex | null,
  fourbyte: FourByteClient | null,
): Promise<FunctionInfo[]> {
  const functions = functionInventory(abi);
  const bySelector = new Map(functions.map((fn) => [fn.selector.toLowerCase(), fn]));
  const proxySelectors = proxyCode ? analyzeBytecode(proxyCode).selectors : [];
  const selectors = [...new Set([...implementationBytecode.selectors, ...proxySelectors].map((s) => s.toLowerCase()))];

  const unknown = selectors.filter((selector) => !bySelector.has(selector)).slice(0, 40);
  const metadata = new Map<string, { signature: string | null; name: string | null; category: ReturnType<typeof classifyFunction> }>();
  for (const selector of unknown) {
    const known = KNOWN_SELECTORS.get(selector as Hex);
    if (known) {
      metadata.set(selector.toLowerCase(), {
        signature: known.signature,
        name: known.name,
        category: known.category,
      });
    }
  }

  if (fourbyte) {
    const lookups = unknown
      .filter((selector) => !metadata.has(selector))
      .filter((selector) => isLikelyCustomSelector(selector))
      .slice(0, 16);
    const signatures = await Promise.all(
      lookups.map(async (selector) => [selector, await fourbyte.lookup(selector as Hex)] as const),
    );
    for (const [selector, signature] of signatures) {
      if (!signature) continue;
      const name = signature.slice(0, signature.indexOf('('));
      metadata.set(selector.toLowerCase(), {
        signature,
        name,
        category: classifyFunction(name),
      });
    }
  }

  for (const selector of selectors) {
    const existing = bySelector.get(selector);
    if (existing) {
      existing.discoveredInBytecode = true;
      continue;
    }
    const extra = metadata.get(selector);
    functions.push({
      selector: selector as Hex,
      signature: extra?.signature ?? null,
      name: extra?.name ?? null,
      category: extra?.category ?? 'OTHER',
      source: extra ? (extra.signature ? '4byte' : 'bytecode') : 'bytecode',
      stateMutability: null,
      documentedInAbi: false,
      discoveredInBytecode: true,
    });
  }

  return functions.sort((a, b) => {
    if (a.documentedInAbi !== b.documentedInAbi) return a.documentedInAbi ? -1 : 1;
    return (a.signature ?? a.selector).localeCompare(b.signature ?? b.selector);
  });
}

function isLikelyCustomSelector(selector: string): boolean {
  return /^0x[0-9a-f]{8}$/i.test(selector) && selector !== '0x00000000';
}

function cleanContractName(value: string | null): string | null {
  if (!value) return null;
  const colon = value.includes(':') ? value.slice(value.lastIndexOf(':') + 1) : value;
  return colon.split('/').pop() ?? colon;
}

// Exported for focused unit tests.
export async function analyzeContractBytecodeOnly(
  rpc: JsonRpcClient,
  address: Address,
  implementation: Address,
  block: number,
  logger: Logger,
): Promise<{ bytecode: BytecodeFacts; proxy: ProxyFacts; implementationCode: Hex }> {
  const code = await rpc.getCode(address, block);
  if (code === '0x') throw new Error(errorMessage(`No code at ${address}`));
  const proxy = await detectProxy(rpc, address, code, block, { logger });
  const implementationCode = await rpc.getCode(implementation, block);
  return {
    bytecode: analyzeBytecode(code),
    proxy: proxy.facts,
    implementationCode,
  };
}
