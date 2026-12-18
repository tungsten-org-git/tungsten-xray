/**
 * Pre-computed sample reports for the "See example verdicts" bar.
 *
 * A demo report is a complete, static ScanReport. The UI renders it directly
 * and never calls the scanner or the free-scan quota. The addresses are
 * obviously synthetic and every card adds a SAMPLE label, so an example can
 * never pass for a live scan of a real token.
 */

const SAMPLE_BLOCK = 21_500_000;
const SAMPLE_SUPPLY = '1000000000000000000000000000';
const EXPLORER_SOURCE = ['Demo sample data. No RPC, DEX or holder request was made.'];

const HIGH_TAX_ADDRESS = '0xDEAD00000000000000000000000000000000BEEF';
const WHALE_ADDRESS = '0xCAFE00000000000000000000000000000000CAFE';
const AERO_ADDRESS = '0x940181a94A35A4569E4529A3CDfB74e38FD98631';

const EMPTY_CAPABILITY = { present: false, functions: [], source: 'bytecode', detail: null };

function capability(present, functions, detail = null) {
  return { present, functions: present ? functions : [], source: present ? 'abi' : 'bytecode', detail };
}

function ownershipCapabilities(extra) {
  return {
    MINT: extra.MINT || EMPTY_CAPABILITY,
    PAUSE_TRADING: extra.PAUSE_TRADING || EMPTY_CAPABILITY,
    BLACKLIST: extra.BLACKLIST || EMPTY_CAPABILITY,
    CHANGE_TAXES: extra.CHANGE_TAXES || EMPTY_CAPABILITY,
    CHANGE_LIMITS: extra.CHANGE_LIMITS || EMPTY_CAPABILITY,
    TOGGLE_TRADING: extra.TOGGLE_TRADING || EMPTY_CAPABILITY,
    MUTATE_BALANCES: extra.MUTATE_BALANCES || EMPTY_CAPABILITY,
    RESTORE_OWNER: extra.RESTORE_OWNER || EMPTY_CAPABILITY,
    UPGRADE: extra.UPGRADE || EMPTY_CAPABILITY,
    EXTERNAL_CALL: extra.EXTERNAL_CALL || EMPTY_CAPABILITY,
    SELFDESTRUCT: extra.SELFDESTRUCT || EMPTY_CAPABILITY
  };
}

/** Raw balance for a percentage of a 1B-token supply with 18 decimals. */
function rawBalance(percent) {
  return (BigInt(Math.round(percent * 1_000_000)) * 10n ** 19n).toString();
}

function holder(rank, address, percent, kind, label) {
  return {
    rank,
    address,
    balance: rawBalance(percent),
    percentOfTotal: percent,
    percentOfCirculating: percent,
    kind,
    label,
    tags: label ? [label] : [],
    isContract: kind !== 'EOA',
    isPool: kind === 'AMM_POOL',
    balanceVerifiedOnChain: true
  };
}

function sampleHolders(wallets, extra = []) {
  return [
    ...wallets.map((entry, index) => holder(index + 1, entry.address, entry.percent, entry.kind || 'EOA', entry.label)),
    ...extra
  ];
}

function samplePool(overrides = {}) {
  return {
    dex: 'Uniswap V2',
    version: 'v2',
    address: '0x5000000000000000000000000000000000000001',
    quoteToken: '0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2',
    quoteSymbol: 'WETH',
    feeTier: null,
    poolKind: 'uniswap-v2',
    stable: null,
    tickSpacing: null,
    reserveToken: '94000000000000000000000000',
    reserveQuote: '11050000000000000000',
    priceQuotePerToken: 0.00000042,
    liquidityUsd: 42_000,
    lpTotalSupply: '1000000000000000000000000',
    lpBurnedPercent: 12,
    lpLockedPercent: 0,
    lpHolders: [],
    tokenPercentOfSupply: 9.4,
    notes: [],
    ...overrides
  };
}

function baseContract(address, overrides = {}) {
  return {
    address,
    isContract: true,
    metadata: {
      name: null,
      symbol: null,
      decimals: 18,
      totalSupply: SAMPLE_SUPPLY
    },
    bytecode: {
      codeSize: 12_412,
      bytecodeHash: `0x${'ab'.repeat(32)}`,
      selectors: [],
      metadataBytes: 53,
      hasSelfdestruct: false,
      hasDelegatecall: false,
      hasCallcode: false,
      hasCreate2: false,
      usesOrigin: false,
      usesBlockNumber: false,
      usesBlockTimestamp: false,
      minimalProxy: false,
      minimalProxyImplementation: null,
      opcodeCounts: {}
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
      notes: []
    },
    verification: {
      status: 'UNVERIFIED',
      provider: 'none',
      contractName: null,
      compilerVersion: null,
      sourceAvailable: false,
      abiAvailable: false,
      match: null,
      sourceFileCount: 0,
      notes: ['Demo sample: no source lookup was made.']
    },
    source: null,
    functions: [],
    hiddenPrivilegedSelectors: [],
    creation: {
      blockNumber: SAMPLE_BLOCK - 172_800,
      blockTimestamp: Math.floor(Date.now() / 1000) - 2_073_600,
      transactionHash: null,
      deployer: `0x${'10'.repeat(20)}`,
      deployerKind: 'EOA',
      deployerNonce: null,
      deployerBalanceWei: null,
      deployerTokenBalance: null,
      deployerTokenPercent: null,
      tokenAgeDays: 24,
      creationViaFactory: false,
      notes: ['Demo sample: token age is illustrative.']
    },
    notes: [],
    ...overrides
  };
}

function ownership(address, percentages, capabilities, overrides = {}) {
  return {
    owner: address,
    ownerKind: 'EOA',
    pendingOwner: null,
    admin: null,
    adminKind: 'EOA',
    ownerIsDeployer: true,
    ownerTokenBalance: rawBalance(percentages.owner),
    ownerTokenPercent: percentages.owner,
    roles: [],
    paused: false,
    capabilities,
    taxReadouts: [],
    limitReadouts: [],
    statusReadouts: [],
    taxWallets: [],
    notes: [],
    ...overrides
  };
}

function baseSimulation(overrides = {}) {
  const leg = (taxBps) => ({
    attempted: true,
    ok: true,
    amountIn: '100000000000000000',
    expectedOut: null,
    actualOut: '98000000000000000',
    taxBps,
    gasUsed: '185000',
    error: null
  });
  return {
    status: 'COMPLETED',
    mode: 'STATE_OVERRIDE',
    simulatedAtBlock: SAMPLE_BLOCK,
    buyer: `0x${'20'.repeat(20)}`,
    poolAddress: '0x5000000000000000000000000000000000000001',
    poolDex: 'Uniswap V2',
    poolVersion: 'v2',
    quoteSymbol: 'WETH',
    buyAmountEth: '0.1',
    buy: leg(0),
    transfer: leg(0),
    sell: leg(0),
    roundTripLossBps: 20,
    canBuy: true,
    canSell: true,
    honeypot: false,
    dynamicTax: {
      probed: false,
      changed: false,
      detonated: false,
      baselineSellTaxBps: null,
      maxBuyTaxBps: null,
      maxSellTaxBps: null,
      probes: []
    },
    limits: {
      probed: true,
      maxTransactionDetected: false,
      maxWalletDetected: false,
      reasons: [],
      probes: []
    },
    cooldown: { probed: true, detected: false, reasons: [] },
    errors: [],
    limitations: ['Demo sample: one atomic eth_call, not a fork simulation.'],
    ...overrides
  };
}

function dangerReport() {
  const wallets = [
    { address: `0x${'11'.repeat(20)}`, percent: 62, label: 'Deployer wallet' },
    { address: `0x${'12'.repeat(20)}`, percent: 8.2, label: 'Team wallet' },
    { address: `0x${'13'.repeat(20)}`, percent: 5.4 },
    { address: `0x${'14'.repeat(20)}`, percent: 4.1 },
    { address: `0x${'15'.repeat(20)}`, percent: 3.2 },
    { address: `0x${'16'.repeat(20)}`, percent: 2.2 },
    { address: `0x${'17'.repeat(20)}`, percent: 1.8 },
    { address: `0x${'18'.repeat(20)}`, percent: 1.4 },
    { address: `0x${'19'.repeat(20)}`, percent: 1.1 },
    { address: `0x${'1a'.repeat(20)}`, percent: 0.9 }
  ];
  const pool = samplePool({ liquidityUsd: 42_000, tokenPercentOfSupply: 9.4, lpBurnedPercent: 12 });
  const caps = ownershipCapabilities({
    MINT: capability(true, ['mint(address,uint256)']),
    BLACKLIST: capability(true, ['setBlacklist(address,bool)']),
    CHANGE_TAXES: capability(true, ['setTaxes(uint256,uint256)', 'setTransferTax(uint256)']),
    CHANGE_LIMITS: capability(true, ['setMaxTxAmount(uint256)']),
    TOGGLE_TRADING: capability(true, ['enableTrading(bool)'])
  });
  return {
    schemaVersion: '1.0',
    tool: { name: 'erc20-token-scanner', version: '1.0.0' },
    chainId: 1,
    chainName: 'Ethereum',
    blockNumber: SAMPLE_BLOCK,
    blockHash: `0x${'cd'.repeat(32)}`,
    generatedAt: new Date().toISOString(),
    durationMs: 0,
    demo: 'high-tax',
    demoLabel: 'Demo: High-Tax Trap',
    token: {
      address: HIGH_TAX_ADDRESS,
      name: 'High-Tax Trap (Demo)',
      symbol: 'TAXTRAP',
      decimals: 18,
      totalSupply: SAMPLE_SUPPLY
    },
    verdict: 'DANGER',
    riskScore: 96,
    grade: 'F',
    confidence: 'HIGH',
    summary: [
      'The sell and transfer tax is 45.00%, so a round trip loses most of the trade.',
      'One wallet controls 62.00% of supply, and the owner can raise taxes or freeze wallets.',
      'Liquidity is only $42.00K with 12.00% of the LP burned, so the pool owner can leave.',
      'Sample report. Every number and address here is illustrative.'
    ],
    tradingSafety: { score: 96, verdict: 'DANGER', grade: 'F', summary: [], anomaly: false },
    centralization: {
      score: 88,
      rawScore: 92,
      level: 'HIGH',
      mitigation: 4,
      capabilities: ['MINT', 'BLACKLIST', 'CHANGE_TAXES', 'CHANGE_LIMITS', 'TOGGLE_TRADING'],
      standardPowers: ['MINT', 'BLACKLIST'],
      ownerKind: 'EOA',
      proxy: false,
      notes: [
        'The owner is a single wallet with no timelock.',
        'Sell and transfer tax can be raised without a cap.'
      ],
      mitigations: []
    },
    maturity: {
      score: 18,
      tier: 'NEW',
      ageDays: 24,
      poolCount: 1,
      liquidityUsd: 42_000,
      holderCount: 2_140,
      notes: ['A 24-day-old pool with a single trading venue.'],
      mitigations: []
    },
    blueChip: null,
    findings: [
      {
        id: 'trading.tax.sell',
        category: 'TRADING_TAX',
        area: 'TRADING',
        severity: 'CRITICAL',
        confidence: 'HIGH',
        title: 'Sell tax takes 45.00%',
        description: 'The simulated sell returned 55.00% of the quoted output. More than half of the position is lost on exit.',
        evidence: ['Sell simulation tax: 4500 bps', 'Transfer simulation tax: 4500 bps'],
        recommendation: 'Treat any position as a near-total loss. Check the tax on a sell before buying.'
      },
      {
        id: 'trading.tax.transfer',
        category: 'TRADING_TAX',
        area: 'TRADING',
        severity: 'HIGH',
        confidence: 'HIGH',
        title: 'Transfers also pay 45.00%',
        description: 'A plain wallet-to-wallet transfer also loses 45.00%, so funds cannot move safely.',
        evidence: ['Transfer simulation tax: 4500 bps'],
        recommendation: 'Do not send this token to another wallet for storage.'
      },
      {
        id: 'trading.limit.maxTransaction',
        category: 'TRADING_LIMIT',
        area: 'TRADING',
        severity: 'HIGH',
        confidence: 'MEDIUM',
        title: 'Owner can lower the maximum trade size',
        description: 'A max-transaction setter is live. The owner can block a holder from selling.',
        evidence: ['setMaxTxAmount(uint256) is present in the ABI'],
        recommendation: 'Assume exits can be limited by the owner.'
      },
      {
        id: 'privilege.tax-owner',
        category: 'PRIVILEGE',
        area: 'CENTRALIZATION',
        severity: 'HIGH',
        confidence: 'HIGH',
        title: 'One wallet can set taxes and limits',
        description: 'The owner is a single EOA. It can change both taxes and the maximum trade size.',
        evidence: ['Owner: 0x1111…1111 (EOA)', 'setTaxes(uint256,uint256)', 'setMaxTxAmount(uint256)'],
        recommendation: 'Check that ownership is renounced or behind a timelock before trading.'
      },
      {
        id: 'quality.unverified',
        category: 'VERIFICATION',
        area: 'QUALITY',
        severity: 'INFO',
        confidence: 'HIGH',
        title: 'Contract source is not verified',
        description: 'Privileged functions are inferred from the ABI and the curated sample behaviour.',
        evidence: ['Verification status: UNVERIFIED'],
        recommendation: 'Ask the deployer for verified source before you rely on this scan.'
      }
    ],
    contract: baseContract(HIGH_TAX_ADDRESS),
    ownership: ownership(`0x${'11'.repeat(20)}`, { owner: 62 }, caps),
    holders: {
      source: 'blockscout',
      coverage: 'full',
      blockNumber: SAMPLE_BLOCK,
      totalHolders: 2_140,
      holders: sampleHolders(wallets),
      concentration: {
        top10PercentOfTotal: 90.3,
        top10PercentOfCirculating: 90.3,
        top10ExcludingPoolsAndBurnsPercent: 90.3,
        unlabeledTop10Percent: 27.2,
        ownerPercentOfCirculating: 62,
        pooledPercentOfCirculating: 9.4,
        burnedPercentOfTotal: 0
      },
      burnedSupply: '0',
      circulatingSupply: SAMPLE_SUPPLY,
      poolSupply: '94000000000000000000000000',
      aggregate: null,
      limitations: ['Demo sample: holder rows are synthetic.']
    },
    liquidity: {
      pools: [pool],
      primary: pool,
      totalLiquidityUsd: 42_000,
      quoteUsd: { WETH: 3_800 },
      limitations: ['Demo sample: one illustrative Uniswap V2 pool.']
    },
    simulation: baseSimulation({
      buy: { attempted: true, ok: true, amountIn: '100000000000000000', expectedOut: null, actualOut: '99000000000000000', taxBps: 0, gasUsed: '185000', error: null },
      transfer: { attempted: true, ok: true, amountIn: '100000000000000000', expectedOut: null, actualOut: '55000000000000000', taxBps: 4_500, gasUsed: '65000', error: null },
      sell: { attempted: true, ok: true, amountIn: '100000000000000000', expectedOut: null, actualOut: '55000000000000000', taxBps: 4_500, gasUsed: '210000', error: null },
      roundTripLossBps: 9_045,
      limits: {
        probed: true,
        maxTransactionDetected: true,
        maxWalletDetected: false,
        reasons: ['A max-transaction setter can block large sells.'],
        probes: []
      }
    }),
    dataSources: { rpc: EXPLORER_SOURCE, blockscout: null, sourcify: null, etherscan: false },
    limitations: [
      'Demo sample: this report is pre-computed and is not a scan of a real contract.',
      'A real scan adds live block data, DEX pools, holder indexing and source verification.'
    ]
  };
}

function whaleReport() {
  const wallets = [
    { address: `0x${'21'.repeat(20)}`, percent: 58, label: 'Deployer wallet' },
    { address: `0x${'22'.repeat(20)}`, percent: 12, label: 'Early buyer' },
    { address: `0x${'23'.repeat(20)}`, percent: 7 },
    { address: `0x${'24'.repeat(20)}`, percent: 4 },
    { address: `0x${'25'.repeat(20)}`, percent: 2 },
    { address: `0x${'26'.repeat(20)}`, percent: 1.5 },
    { address: `0x${'27'.repeat(20)}`, percent: 1.2 },
    { address: `0x${'28'.repeat(20)}`, percent: 0.9 },
    { address: `0x${'29'.repeat(20)}`, percent: 0.7 },
    { address: `0x${'2a'.repeat(20)}`, percent: 0.5 }
  ];
  const pool = samplePool({ tokenPercentOfSupply: 9.4, lpBurnedPercent: 100, liquidityUsd: 42_000 });
  return {
    schemaVersion: '1.0',
    tool: { name: 'erc20-token-scanner', version: '1.0.0' },
    chainId: 1,
    chainName: 'Ethereum',
    blockNumber: SAMPLE_BLOCK,
    blockHash: `0x${'ef'.repeat(32)}`,
    generatedAt: new Date().toISOString(),
    durationMs: 0,
    demo: 'whale',
    demoLabel: 'Demo: Concentrated Whale Supply',
    token: {
      address: WHALE_ADDRESS,
      name: 'Concentrated Whale Supply (Demo)',
      symbol: 'WHALE',
      decimals: 18,
      totalSupply: SAMPLE_SUPPLY
    },
    verdict: 'CAUTION',
    riskScore: 48,
    grade: 'C',
    confidence: 'HIGH',
    summary: [
      'Trading is open with a 0.00% buy and sell tax, but one wallet holds 58.00% of supply.',
      'The top 10 wallets hold 87.80% of supply, so a single exit can move the price.',
      'The only pool has $42.00K of liquidity, and the LP is fully burned.',
      'Sample report. Every number and address here is illustrative.'
    ],
    tradingSafety: { score: 52, verdict: 'CAUTION', grade: 'C', summary: [], anomaly: false },
    centralization: {
      score: 5,
      rawScore: 5,
      level: 'MINIMAL',
      mitigation: 0,
      capabilities: [],
      standardPowers: [],
      ownerKind: 'ZERO',
      proxy: false,
      notes: ['Ownership is renounced and no privileged setter is live.'],
      mitigations: ['Ownership renounced']
    },
    maturity: {
      score: 26,
      tier: 'NEW',
      ageDays: 6,
      poolCount: 1,
      liquidityUsd: 42_000,
      holderCount: 2_140,
      notes: ['A 6-day-old pool with one venue.'],
      mitigations: []
    },
    blueChip: null,
    findings: [
      {
        id: 'holders.concentration',
        category: 'HOLDERS',
        area: 'TRADING',
        severity: 'MEDIUM',
        confidence: 'HIGH',
        title: 'Top 10 holders control 90.30% of supply',
        description: 'One wallet holds 58.00% and can sell into a thin pool. The next holder holds 12.00%.',
        evidence: ['Top 10 excluding pools and burns: 90.30%', 'Top holder: 58.00%'],
        recommendation: 'Watch the top holders and size positions to the available liquidity.'
      },
      {
        id: 'liquidity.thin',
        category: 'LIQUIDITY',
        area: 'TRADING',
        severity: 'MEDIUM',
        confidence: 'HIGH',
        title: 'Only $42.00K of liquidity',
        description: 'At this depth, a 2% sell can move the price by several percent.',
        evidence: ['Primary pool liquidity: $42.00K', 'Token in pool: 9.40% of supply'],
        recommendation: 'Check the price impact for your size before buying.'
      },
      {
        id: 'quality.unverified',
        category: 'VERIFICATION',
        area: 'QUALITY',
        severity: 'INFO',
        confidence: 'HIGH',
        title: 'Contract source is not verified',
        description: 'The example has no verified source, so only the sampled behaviour is known.',
        evidence: ['Verification status: UNVERIFIED'],
        recommendation: 'Look for verified source on a real token.'
      }
    ],
    contract: baseContract(WHALE_ADDRESS, {
      verification: {
        status: 'UNVERIFIED',
        provider: 'none',
        contractName: null,
        compilerVersion: null,
        sourceAvailable: false,
        abiAvailable: false,
        match: null,
        sourceFileCount: 0,
        notes: ['Demo sample: no source lookup was made.']
      },
      creation: {
        ...baseContract(WHALE_ADDRESS).creation,
        tokenAgeDays: 6,
        blockNumber: SAMPLE_BLOCK - 43_200
      }
    }),
    ownership: ownership(`0x${'00'.repeat(20)}`, { owner: 0 }, ownershipCapabilities({}), {
      ownerKind: 'ZERO',
      ownerIsDeployer: false,
      ownerTokenBalance: '0',
      ownerTokenPercent: 0
    }),
    holders: {
      source: 'blockscout',
      coverage: 'full',
      blockNumber: SAMPLE_BLOCK,
      totalHolders: 2_140,
      holders: sampleHolders(wallets),
      concentration: {
        top10PercentOfTotal: 87.8,
        top10PercentOfCirculating: 87.8,
        top10ExcludingPoolsAndBurnsPercent: 87.8,
        unlabeledTop10Percent: 17.8,
        ownerPercentOfCirculating: 58,
        pooledPercentOfCirculating: 9.4,
        burnedPercentOfTotal: 0
      },
      burnedSupply: '0',
      circulatingSupply: SAMPLE_SUPPLY,
      poolSupply: '94000000000000000000000000',
      aggregate: null,
      limitations: ['Demo sample: holder rows are synthetic.']
    },
    liquidity: {
      pools: [pool],
      primary: pool,
      totalLiquidityUsd: 42_000,
      quoteUsd: { WETH: 3_800 },
      limitations: ['Demo sample: one illustrative Uniswap V2 pool.']
    },
    simulation: baseSimulation({
      roundTripLossBps: 120
    }),
    dataSources: { rpc: EXPLORER_SOURCE, blockscout: null, sourcify: null, etherscan: false },
    limitations: [
      'Demo sample: this report is pre-computed and is not a scan of a real contract.',
      'A real scan adds live block data, DEX pools, holder indexing and source verification.'
    ]
  };
}

/** Buttons for the example row. A live preset still runs a real scan. */
export const DEMO_PRESETS = [
  {
    id: 'high-tax',
    kind: 'demo',
    label: 'Demo: High-Tax Trap',
    verdict: 'DANGER',
    chainId: 1
  },
  {
    id: 'whale',
    kind: 'demo',
    label: 'Demo: Concentrated Whale Supply',
    verdict: 'CAUTION',
    chainId: 1
  },
  {
    id: 'aero',
    kind: 'live',
    label: 'Live: AERO Blue-Chip',
    verdict: 'SAFE',
    chainId: 8453,
    address: AERO_ADDRESS
  }
];

/** Build a complete demo report, or null for an unknown or live id. */
export function buildDemoReport(id, options = {}) {
  let report = null;
  if (id === 'high-tax') report = dangerReport();
  else if (id === 'whale') report = whaleReport();
  if (!report) return null;
  if (options.generatedAt) report.generatedAt = options.generatedAt;
  return report;
}

export function isDemoReport(report) {
  return Boolean(report && report.demo);
}

export { HIGH_TAX_ADDRESS, WHALE_ADDRESS, AERO_ADDRESS };
