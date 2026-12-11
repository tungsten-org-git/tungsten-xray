import { z } from 'zod';

const HEX = z.string().regex(/^0x[0-9a-fA-F]*$/, 'expected a 0x-prefixed hex string');
const SELECTOR = z.string().regex(/^0x[0-9a-fA-F]{8}$/, 'expected a 4-byte selector');
const ADDRESS = z.string().regex(/^0x[0-9a-fA-F]{40}$/, 'expected a 20-byte address');
const NON_NEGATIVE = z.number().min(0);

const Severity = z.enum(['CRITICAL', 'HIGH', 'MEDIUM', 'INFO']);
const Confidence = z.enum(['HIGH', 'MEDIUM', 'LOW']);
const Verdict = z.enum(['SAFE', 'DANGEROUS', 'HIGH_RISK', 'CAUTION', 'LOW_RISK', 'UNKNOWN']);
const Grade = z.enum(['A', 'B', 'C', 'D', 'F', '?']);
const RiskArea = z.enum(['TRADING', 'CENTRALIZATION', 'QUALITY']);
const CentralizationLevel = z.enum(['MINIMAL', 'LOW', 'MODERATE', 'ELEVATED', 'HIGH']);
const MaturityTier = z.enum(['NEW', 'EMERGING', 'ESTABLISHED', 'MATURE']);
const BlueChipCategory = z.enum(['Stablecoin', 'Wrapped asset', 'Governance', 'Meme']);

export const FindingSchema = z.object({
  id: z.string().min(1),
  area: RiskArea,
  category: z.enum([
    'HONEYPOT',
    'TRADING_TAX',
    'TRADING_LIMIT',
    'OWNERSHIP',
    'PRIVILEGE',
    'PROXY',
    'SUPPLY',
    'HOLDERS',
    'LIQUIDITY',
    'VERIFICATION',
    'EXTERNAL_CALL',
    'DATA_QUALITY',
  ]),
  severity: Severity,
  confidence: Confidence,
  title: z.string().min(1),
  description: z.string().min(1),
  evidence: z.array(z.string()),
  recommendation: z.string().min(1),
});

const TokenMetadataSchema = z.object({
  name: z.string().nullable(),
  symbol: z.string().nullable(),
  decimals: z.number().int().min(0).max(255).nullable(),
  totalSupply: z.string().nullable(),
});

const BytecodeFactsSchema = z.object({
  codeSize: NON_NEGATIVE,
  bytecodeHash: HEX,
  selectors: z.array(HEX),
  metadataBytes: NON_NEGATIVE,
  hasSelfdestruct: z.boolean(),
  hasDelegatecall: z.boolean(),
  hasCallcode: z.boolean(),
  hasCreate2: z.boolean(),
  usesOrigin: z.boolean(),
  usesBlockNumber: z.boolean(),
  usesBlockTimestamp: z.boolean(),
  minimalProxy: z.boolean(),
  minimalProxyImplementation: ADDRESS.nullable(),
  opcodeCounts: z.record(z.string(), NON_NEGATIVE),
});

const ProxyFactsSchema = z.object({
  isProxy: z.boolean(),
  pattern: z.enum([
    'NONE',
    'EIP-1967_TRANSPARENT',
    'EIP-1967_UUPS',
    'EIP-1967_BEACON',
    'EIP-1822_UUPS',
    'EIP-1167_MINIMAL',
    'CUSTOM_IMPLEMENTATION_SLOT',
    'IMPLEMENTATION_GETTER',
  ]),
  implementation: ADDRESS.nullable(),
  implementationChain: z.array(ADDRESS),
  admin: ADDRESS.nullable(),
  adminKind: z.enum(['EOA', 'CONTRACT', 'ZERO', 'UNKNOWN']),
  adminOwner: ADDRESS.nullable(),
  beacon: ADDRESS.nullable(),
  upgradeFunctions: z.array(z.string()),
  implementationHasSelfdestruct: z.boolean(),
  implementationHasDelegatecall: z.boolean(),
  notes: z.array(z.string()),
});

const VerificationFactsSchema = z.object({
  status: z.enum(['VERIFIED', 'PARTIAL', 'UNVERIFIED', 'UNKNOWN']),
  provider: z.enum(['sourcify', 'etherscan', 'blockscout', 'none']),
  contractName: z.string().nullable(),
  compilerVersion: z.string().nullable(),
  sourceAvailable: z.boolean(),
  abiAvailable: z.boolean(),
  match: z.string().nullable(),
  sourceFileCount: NON_NEGATIVE,
  notes: z.array(z.string()),
});

const SourceFactsSchema = z.object({
  parsed: z.boolean(),
  contractNames: z.array(z.string()),
  inheritedContracts: z.array(z.string()),
  fileCount: NON_NEGATIVE,
  compilerVersion: z.string().nullable(),
  stateVariables: z.array(z.string()),
  sensitiveVariables: z.array(z.string()),
  writes: z.array(z.object({ variable: z.string(), functions: z.array(z.string()) })),
  unguardedPrivilegedFunctions: z.array(z.string()),
  ownerWriteFunctions: z.array(z.string()),
  ownerRestoreFunctions: z.array(z.string()),
  mintFunctions: z.array(z.string()),
  dangerousCalls: z.array(
    z.object({
      kind: z.enum(['SELFDESTRUCT', 'DELEGATECALL', 'LOW_LEVEL_CALL', 'ASSEMBLY', 'TX_ORIGIN']),
      function: z.string().nullable(),
      detail: z.string(),
    }),
  ),
  transferGuards: z.array(
    z.object({
      kind: z.enum([
        'BLACKLIST',
        'COOLDOWN',
        'MAX_TRANSACTION',
        'MAX_WALLET',
        'BLOCK_NUMBER',
        'TIMESTAMP',
        'TX_ORIGIN',
        'TRADING_DISABLED',
      ]),
      function: z.string().nullable(),
      detail: z.string(),
    }),
  ),
  taxMutations: z.array(z.string()),
  maxFeeLiteralBps: z.number().nullable(),
  hasBlacklistLogic: z.boolean(),
  hasCooldownLogic: z.boolean(),
  hasTradingGate: z.boolean(),
  notes: z.array(z.string()),
});

const FunctionInfoSchema = z.object({
  selector: SELECTOR,
  signature: z.string().nullable(),
  name: z.string().nullable(),
  category: z.enum([
    'MINT',
    'PAUSE',
    'BLACKLIST',
    'TAX',
    'LIMIT',
    'TRADING',
    'OWNER',
    'UPGRADE',
    'BALANCE',
    'EXTERNAL_CALL',
    'TOKEN_CONFIG',
    'OTHER',
  ]),
  source: z.enum(['abi', 'bytecode', 'source', '4byte']),
  stateMutability: z.string().nullable(),
  documentedInAbi: z.boolean(),
  discoveredInBytecode: z.boolean(),
});

const CreationFactsSchema = z.object({
  blockNumber: z.number().int().nullable(),
  blockTimestamp: z.number().int().nullable(),
  transactionHash: HEX.nullable(),
  deployer: ADDRESS.nullable(),
  deployerKind: z.enum(['EOA', 'CONTRACT', 'UNKNOWN']),
  deployerNonce: z.number().int().nullable(),
  deployerBalanceWei: z.string().nullable(),
  deployerTokenBalance: z.string().nullable(),
  deployerTokenPercent: z.number().nullable(),
  tokenAgeDays: z.number().nullable(),
  creationViaFactory: z.boolean(),
  notes: z.array(z.string()),
});

const ContractFactsSchema = z.object({
  address: ADDRESS,
  isContract: z.boolean(),
  metadata: TokenMetadataSchema,
  bytecode: BytecodeFactsSchema,
  proxy: ProxyFactsSchema,
  verification: VerificationFactsSchema,
  source: SourceFactsSchema.nullable(),
  functions: z.array(FunctionInfoSchema),
  hiddenPrivilegedSelectors: z.array(FunctionInfoSchema),
  creation: CreationFactsSchema,
  notes: z.array(z.string()),
});

const NamedValueSchema = z.object({
  name: z.string(),
  value: z.union([z.string(), z.boolean()]),
  rawType: z.enum(['uint256', 'bool', 'address', 'string']),
  source: z.enum(['contract', 'proxy-admin']),
});

const CapabilityFactsSchema = z.object({
  present: z.boolean(),
  functions: z.array(z.string()),
  source: z.enum(['abi', 'bytecode', 'source']),
  detail: z.string().nullable(),
});

const CAPABILITY_KEYS = [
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
] as const;

const capabilitiesShape = Object.fromEntries(
  CAPABILITY_KEYS.map((key) => [key, CapabilityFactsSchema]),
) as Record<(typeof CAPABILITY_KEYS)[number], typeof CapabilityFactsSchema>;

const PrivilegeFactsSchema = z.object({
  owner: ADDRESS.nullable(),
  ownerKind: z.enum(['EOA', 'CONTRACT', 'ZERO', 'DEAD', 'UNKNOWN']),
  pendingOwner: ADDRESS.nullable(),
  admin: ADDRESS.nullable(),
  adminKind: z.enum(['EOA', 'CONTRACT', 'ZERO', 'DEAD', 'UNKNOWN']),
  ownerIsDeployer: z.boolean(),
  ownerTokenBalance: z.string().nullable(),
  ownerTokenPercent: z.number().nullable(),
  roles: z.array(
    z.object({
      role: HEX,
      name: z.string(),
      members: z.array(ADDRESS),
      memberCount: z.number().int().nullable(),
    }),
  ),
  paused: z.boolean().nullable(),
  capabilities: z.object(capabilitiesShape),
  taxReadouts: z.array(NamedValueSchema),
  limitReadouts: z.array(NamedValueSchema),
  statusReadouts: z.array(NamedValueSchema),
  taxWallets: z.array(z.object({ name: z.string(), address: ADDRESS, isContract: z.boolean() })),
  notes: z.array(z.string()),
});

const HolderEntrySchema = z.object({
  rank: z.number().int().min(1),
  address: ADDRESS,
  balance: z.string(),
  percentOfTotal: z.number(),
  percentOfCirculating: z.number(),
  kind: z.enum(['EOA', 'CONTRACT', 'AMM_POOL', 'BURN', 'LOCKER', 'CEX', 'TREASURY', 'UNKNOWN']),
  label: z.string().nullable(),
  tags: z.array(z.string()),
  isContract: z.boolean(),
  isPool: z.boolean(),
  balanceVerifiedOnChain: z.boolean(),
});

const HolderFactsSchema = z.object({
  source: z.enum(['blockscout', 'routescan', 'onchain_logs', 'geckoterminal', 'mixed', 'none']),
  coverage: z.enum(['full', 'partial', 'unavailable']),
  blockNumber: z.number().int(),
  totalHolders: z.number().int().nullable(),
  holders: z.array(HolderEntrySchema),
  concentration: z.object({
    top10PercentOfTotal: z.number(),
    top10PercentOfCirculating: z.number(),
    top10ExcludingPoolsAndBurnsPercent: z.number(),
    unlabeledTop10Percent: z.number(),
    ownerPercentOfCirculating: z.number(),
    pooledPercentOfCirculating: z.number(),
    burnedPercentOfTotal: z.number(),
  }),
  burnedSupply: z.string(),
  circulatingSupply: z.string(),
  poolSupply: z.string(),
  aggregate: z
    .object({
      source: z.literal('geckoterminal'),
      totalHolders: z.number().int().nullable(),
      top10Percent: z.number().nullable(),
    })
    .nullable()
    .optional(),
  limitations: z.array(z.string()),
});

const LpHolderSchema = z.object({
  address: ADDRESS,
  balance: z.string(),
  percent: z.number(),
  label: z.string().nullable(),
  kind: z.enum(['BURN', 'LOCKER', 'EOA', 'CONTRACT', 'UNKNOWN']),
});

const LiquidityPoolSchema = z.object({
  dex: z.string(),
  version: z.enum(['v2', 'v3']),
  address: ADDRESS,
  quoteToken: ADDRESS,
  poolKind: z.enum(['uniswap-v2', 'aerodrome-v2', 'uniswap-v3', 'slipstream-v3']).optional(),
  stable: z.boolean().nullable().optional(),
  tickSpacing: z.number().int().nullable().optional(),
  quoteSymbol: z.string(),
  feeTier: z.number().nullable(),
  reserveToken: z.string(),
  reserveQuote: z.string(),
  priceQuotePerToken: z.number().nullable(),
  liquidityUsd: z.number().nullable(),
  lpTotalSupply: z.string().nullable(),
  lpBurnedPercent: z.number().nullable(),
  lpLockedPercent: z.number().nullable(),
  lpHolders: z.array(LpHolderSchema),
  tokenPercentOfSupply: z.number().nullable(),
  notes: z.array(z.string()),
});

const LiquidityFactsSchema = z.object({
  pools: z.array(LiquidityPoolSchema),
  primary: LiquidityPoolSchema.nullable(),
  totalLiquidityUsd: z.number().nullable(),
  quoteUsd: z.record(z.string(), z.number()),
  limitations: z.array(z.string()),
});

const TradeLegFactsSchema = z.object({
  attempted: z.boolean(),
  ok: z.boolean(),
  amountIn: z.string().nullable(),
  expectedOut: z.string().nullable(),
  actualOut: z.string().nullable(),
  taxBps: z.number().nullable(),
  gasUsed: z.string().nullable(),
  error: z.string().nullable(),
});

const DynamicTaxProbeSchema = z.object({
  offsetBlocks: z.number().int(),
  offsetSeconds: z.number().int(),
  blockNumber: z.number().int(),
  timestamp: z.number().int(),
  buyTaxBps: z.number().nullable(),
  sellTaxBps: z.number().nullable(),
  canSell: z.boolean().nullable(),
  error: z.string().nullable(),
});

const LimitProbeSchema = z.object({
  buyAmountEth: z.string(),
  ok: z.boolean(),
  reason: z.string().nullable(),
});

const SimulationFactsSchema = z.object({
  status: z.enum(['COMPLETED', 'PARTIAL', 'UNAVAILABLE']),
  mode: z.enum(['FORK', 'STATE_OVERRIDE', 'NONE']),
  simulatedAtBlock: z.number().int().nullable(),
  buyer: ADDRESS.nullable(),
  poolAddress: ADDRESS.nullable(),
  poolDex: z.string().nullable(),
  poolVersion: z.enum(['v2', 'v3']).nullable(),
  quoteSymbol: z.string().nullable(),
  buyAmountEth: z.string().nullable(),
  buy: TradeLegFactsSchema,
  transfer: TradeLegFactsSchema,
  sell: TradeLegFactsSchema,
  roundTripLossBps: z.number().nullable(),
  canBuy: z.boolean().nullable(),
  canSell: z.boolean().nullable(),
  honeypot: z.boolean().nullable(),
  dynamicTax: z.object({
    probed: z.boolean(),
    changed: z.boolean(),
    detonated: z.boolean(),
    baselineSellTaxBps: z.number().nullable(),
    maxBuyTaxBps: z.number().nullable(),
    maxSellTaxBps: z.number().nullable(),
    probes: z.array(DynamicTaxProbeSchema),
  }),
  limits: z.object({
    probed: z.boolean(),
    maxTransactionDetected: z.boolean(),
    maxWalletDetected: z.boolean(),
    reasons: z.array(z.string()),
    probes: z.array(LimitProbeSchema),
  }),
  cooldown: z.object({
    probed: z.boolean(),
    detected: z.boolean(),
    reasons: z.array(z.string()),
  }),
  errors: z.array(z.string()),
  limitations: z.array(z.string()),
});

const DataSourcesSchema = z.object({
  rpc: z.array(z.string()),
  blockscout: z.string().nullable(),
  sourcify: z.string().nullable(),
  etherscan: z.boolean(),
});

const BlueChipSchema = z.object({
  verified: z.literal(true),
  address: ADDRESS,
  name: z.string().min(1),
  symbol: z.string().min(1),
  category: BlueChipCategory,
  note: z.string().min(1),
});

const TradingSafetySchema = z.object({
  score: z.number().min(0).max(100),
  verdict: Verdict,
  grade: Grade,
  summary: z.array(z.string()),
  anomaly: z.boolean(),
});

const CentralizationSchema = z.object({
  score: z.number().min(0).max(100),
  rawScore: z.number().min(0).max(100),
  level: CentralizationLevel,
  mitigation: z.number().min(0).max(100),
  capabilities: z.array(z.enum(CAPABILITY_KEYS)),
  standardPowers: z.array(z.enum(CAPABILITY_KEYS)),
  ownerKind: z.enum(['EOA', 'CONTRACT', 'ZERO', 'DEAD', 'UNKNOWN']),
  proxy: z.boolean(),
  notes: z.array(z.string()),
  mitigations: z.array(z.string()),
});

const MaturitySchema = z.object({
  score: z.number().min(0).max(100),
  tier: MaturityTier,
  ageDays: z.number().nullable(),
  poolCount: z.number().int().min(0),
  liquidityUsd: z.number().nullable(),
  holderCount: z.number().int().nullable(),
  notes: z.array(z.string()),
  mitigations: z.array(z.string()),
});

export const ScanReportSchema = z.object({
  schemaVersion: z.literal('1.0'),
  tool: z.object({ name: z.string(), version: z.string() }),
  chainId: z.number().int(),
  chainName: z.string(),
  blockNumber: z.number().int(),
  blockHash: HEX.nullable(),
  generatedAt: z.string(),
  durationMs: z.number().int().min(0),
  token: z.object({
    address: ADDRESS,
    name: z.string().nullable(),
    symbol: z.string().nullable(),
    decimals: z.number().int().nullable(),
    totalSupply: z.string().nullable(),
  }),
  verdict: Verdict,
  riskScore: z.number().min(0).max(100),
  grade: Grade,
  confidence: Confidence,
  summary: z.array(z.string().min(1)),
  tradingSafety: TradingSafetySchema,
  centralization: CentralizationSchema,
  maturity: MaturitySchema,
  blueChip: BlueChipSchema.nullable(),
  findings: z.array(FindingSchema),
  contract: ContractFactsSchema,
  ownership: PrivilegeFactsSchema,
  holders: HolderFactsSchema,
  liquidity: LiquidityFactsSchema,
  simulation: SimulationFactsSchema,
  dataSources: DataSourcesSchema,
  limitations: z.array(z.string()),
});

export type ValidatedScanReport = z.infer<typeof ScanReportSchema>;
