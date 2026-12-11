import type {
  Capability,
  CapabilityFacts,
  ContractFacts,
  HolderFacts,
  LiquidityFacts,
  PrivilegeFacts,
  ScannerFacts,
  SimulationFacts,
  TokenMetadata,
} from '../../src/types.js';

const EMPTY_LEG = {
  attempted: false,
  ok: false,
  amountIn: null,
  expectedOut: null,
  actualOut: null,
  taxBps: null,
  gasUsed: null,
  error: null,
};

export function capabilities(present: Capability[] = []): Record<Capability, CapabilityFacts> {
  const keys: Capability[] = [
    'MINT',
    'PAUSE_TRADING',
    'BLACKLIST',
    'CHANGE_TAXES',
    'CHANGE_LIMITS',
    'TOGGLE_TRADING',
    'MUTATE_BALANCES',
    'RESTORE_OWNER',
    'UPGRADE',
    'EXTERNAL_CALL',
    'SELFDESTRUCT',
  ];
  const out = {} as Record<Capability, CapabilityFacts>;
  for (const key of keys) {
    out[key] = present.includes(key)
      ? { present: true, functions: [`${key.toLowerCase()}()`], source: 'abi', detail: null }
      : { present: false, functions: [], source: 'abi', detail: null };
  }
  return out;
}

export function cleanSimulation(overrides: Partial<SimulationFacts> = {}): SimulationFacts {
  return {
    status: 'COMPLETED',
    mode: 'FORK',
    simulatedAtBlock: 19_000_000,
    buyer: '0x00000000000000000000000000000000000000b1',
    poolAddress: '0x00000000000000000000000000000000000000p0'.replace('p', 'a') as `0x${string}`,
    poolDex: 'Uniswap V2',
    poolVersion: 'v2',
    quoteSymbol: 'WETH',
    buyAmountEth: '0.05',
    buy: { ...EMPTY_LEG, attempted: true, ok: true, amountIn: '50000000000000000', expectedOut: '1000000000000000000000', actualOut: '1000000000000000000000', taxBps: 0 },
    transfer: { ...EMPTY_LEG, attempted: true, ok: true, amountIn: '10000000000000000000', expectedOut: '10000000000000000000', actualOut: '10000000000000000000', taxBps: 0 },
    sell: { ...EMPTY_LEG, attempted: true, ok: true, amountIn: '990000000000000000000', expectedOut: '49000000000000000', actualOut: '49000000000000000', taxBps: 0 },
    roundTripLossBps: 120,
    canBuy: true,
    canSell: true,
    honeypot: false,
    dynamicTax: {
      probed: true,
      changed: false,
      detonated: false,
      baselineSellTaxBps: 0,
      maxBuyTaxBps: 0,
      maxSellTaxBps: 0,
      probes: [],
    },
    limits: { probed: true, maxTransactionDetected: false, maxWalletDetected: false, reasons: [], probes: [] },
    cooldown: { probed: true, detected: false, reasons: [] },
    errors: [],
    limitations: [],
    ...overrides,
  };
}

export function cleanContract(overrides: Partial<ContractFacts> = {}): ContractFacts {
  return {
    address: '0x00000000000000000000000000000000000000a1',
    isContract: true,
    metadata: {
      name: 'Mock Token',
      symbol: 'MOCK',
      decimals: 18,
      totalSupply: '1000000000000000000000000',
    },
    bytecode: {
      codeSize: 4200,
      bytecodeHash: '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      selectors: [],
      metadataBytes: 0,
      hasSelfdestruct: false,
      hasDelegatecall: false,
      hasCallcode: false,
      hasCreate2: false,
      usesOrigin: false,
      usesBlockNumber: false,
      usesBlockTimestamp: false,
      minimalProxy: false,
      minimalProxyImplementation: null,
      opcodeCounts: {},
    },
    proxy: {
      isProxy: false,
      pattern: 'NONE',
      implementation: null,
      implementationChain: [],
      admin: null,
      adminKind: 'UNKNOWN',
      adminOwner: null,
      beacon: null,
      upgradeFunctions: [],
      implementationHasSelfdestruct: false,
      implementationHasDelegatecall: false,
      notes: [],
    },
    verification: {
      status: 'VERIFIED',
      provider: 'sourcify',
      contractName: 'MockToken',
      compilerVersion: '0.8.26',
      sourceAvailable: true,
      abiAvailable: true,
      match: 'exact_match',
      sourceFileCount: 1,
      notes: [],
    },
    source: null,
    functions: [],
    hiddenPrivilegedSelectors: [],
    creation: {
      blockNumber: 18_000_000,
      blockTimestamp: 1_700_000_000,
      transactionHash: '0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
      deployer: '0x00000000000000000000000000000000000000d1',
      deployerKind: 'EOA',
      deployerNonce: 1,
      deployerBalanceWei: '1000000000000000000',
      deployerTokenBalance: '0',
      deployerTokenPercent: 0,
      tokenAgeDays: 40,
      creationViaFactory: false,
      notes: [],
    },
    notes: [],
    ...overrides,
  };
}

export function cleanPrivileges(overrides: Partial<PrivilegeFacts> = {}): PrivilegeFacts {
  return {
    owner: '0x00000000000000000000000000000000000000d1',
    ownerKind: 'EOA',
    pendingOwner: null,
    admin: null,
    adminKind: 'UNKNOWN',
    ownerIsDeployer: true,
    ownerTokenBalance: '0',
    ownerTokenPercent: 0,
    roles: [],
    paused: false,
    capabilities: capabilities(),
    taxReadouts: [],
    limitReadouts: [],
    statusReadouts: [],
    taxWallets: [],
    notes: [],
    ...overrides,
  };
}

export function cleanHolders(overrides: Partial<HolderFacts> = {}): HolderFacts {
  return {
    source: 'blockscout',
    coverage: 'full',
    blockNumber: 19_000_000,
    totalHolders: 500,
    holders: [],
    concentration: {
      top10PercentOfTotal: 20,
      top10PercentOfCirculating: 20,
      top10ExcludingPoolsAndBurnsPercent: 20,
      unlabeledTop10Percent: 10,
      ownerPercentOfCirculating: 0,
      pooledPercentOfCirculating: 60,
      burnedPercentOfTotal: 0,
    },
    burnedSupply: '0',
    circulatingSupply: '1000000000000000000000000',
    poolSupply: '600000000000000000000000',
    limitations: [],
    ...overrides,
  };
}

export function cleanLiquidity(overrides: Partial<LiquidityFacts> = {}): LiquidityFacts {
  const pool = {
    dex: 'Uniswap V2',
    version: 'v2' as const,
    address: '0x00000000000000000000000000000000000000c1' as const,
    quoteToken: '0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2' as const,
    quoteSymbol: 'WETH',
    feeTier: null,
    reserveToken: '600000000000000000000000',
    reserveQuote: '200000000000000000000',
    priceQuotePerToken: 0.000333,
    liquidityUsd: 1_200_000,
    lpTotalSupply: '1000000000000000000000',
    lpBurnedPercent: 100,
    lpLockedPercent: 0,
    lpHolders: [],
    tokenPercentOfSupply: 60,
    notes: [],
  };
  return {
    pools: [pool],
    primary: pool,
    totalLiquidityUsd: 1_200_000,
    quoteUsd: { ETH: 3_000, USDC: 1 },
    limitations: [],
    ...overrides,
  };
}

export function makeFacts(patch: {
  metadata?: Partial<TokenMetadata>;
  contract?: Partial<ContractFacts>;
  privileges?: Partial<PrivilegeFacts>;
  holders?: Partial<HolderFacts>;
  liquidity?: Partial<LiquidityFacts>;
  simulation?: Partial<SimulationFacts>;
} = {}): ScannerFacts {
  const contract = cleanContract(patch.contract);
  return {
    metadata: { ...contract.metadata, ...patch.metadata },
    contract,
    privileges: cleanPrivileges(patch.privileges),
    holders: cleanHolders(patch.holders),
    liquidity: cleanLiquidity(patch.liquidity),
    simulation: cleanSimulation(patch.simulation),
  };
}
