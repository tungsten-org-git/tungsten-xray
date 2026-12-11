import type { Address, Hex } from 'viem';

export type { Address, Hex };

export type Severity = 'CRITICAL' | 'HIGH' | 'MEDIUM' | 'INFO';
export type Confidence = 'HIGH' | 'MEDIUM' | 'LOW';
export type Verdict = 'SAFE' | 'DANGEROUS' | 'HIGH_RISK' | 'CAUTION' | 'LOW_RISK' | 'UNKNOWN';
export type ReportGrade = 'A' | 'B' | 'C' | 'D' | 'F' | '?';
export type RiskArea = 'TRADING' | 'CENTRALIZATION' | 'QUALITY';
export type CentralizationLevel = 'MINIMAL' | 'LOW' | 'MODERATE' | 'ELEVATED' | 'HIGH';
export type MaturityTier = 'NEW' | 'EMERGING' | 'ESTABLISHED' | 'MATURE';
export type BlueChipCategory = 'Stablecoin' | 'Wrapped asset' | 'Governance' | 'Meme';

export type FindingCategory =
  | 'HONEYPOT'
  | 'TRADING_TAX'
  | 'TRADING_LIMIT'
  | 'OWNERSHIP'
  | 'PRIVILEGE'
  | 'PROXY'
  | 'SUPPLY'
  | 'HOLDERS'
  | 'LIQUIDITY'
  | 'VERIFICATION'
  | 'EXTERNAL_CALL'
  | 'DATA_QUALITY';

export interface Finding {
  id: string;
  category: FindingCategory;
  /** Which risk axis uses this finding. The primary grade uses TRADING only. */
  area: RiskArea;
  severity: Severity;
  confidence: Confidence;
  title: string;
  description: string;
  evidence: string[];
  recommendation: string;
}

export type MutatorCategory =
  | 'MINT'
  | 'PAUSE'
  | 'BLACKLIST'
  | 'TAX'
  | 'LIMIT'
  | 'TRADING'
  | 'OWNER'
  | 'UPGRADE'
  | 'BALANCE'
  | 'EXTERNAL_CALL'
  | 'TOKEN_CONFIG'
  | 'OTHER';

export type Capability =
  | 'MINT'
  | 'PAUSE_TRADING'
  | 'BLACKLIST'
  | 'CHANGE_TAXES'
  | 'CHANGE_LIMITS'
  | 'TOGGLE_TRADING'
  | 'MUTATE_BALANCES'
  | 'RESTORE_OWNER'
  | 'UPGRADE'
  | 'EXTERNAL_CALL'
  | 'SELFDESTRUCT';

export interface FunctionInfo {
  selector: Hex;
  signature: string | null;
  name: string | null;
  category: MutatorCategory;
  source: 'abi' | 'bytecode' | 'source' | '4byte';
  stateMutability: string | null;
  documentedInAbi: boolean;
  discoveredInBytecode: boolean;
}

export interface TokenMetadata {
  name: string | null;
  symbol: string | null;
  decimals: number | null;
  totalSupply: string | null;
}

export interface BytecodeFacts {
  codeSize: number;
  bytecodeHash: Hex;
  selectors: Hex[];
  metadataBytes: number;
  hasSelfdestruct: boolean;
  hasDelegatecall: boolean;
  hasCallcode: boolean;
  hasCreate2: boolean;
  usesOrigin: boolean;
  usesBlockNumber: boolean;
  usesBlockTimestamp: boolean;
  minimalProxy: boolean;
  minimalProxyImplementation: Address | null;
  opcodeCounts: Record<string, number>;
}

export type ProxyPattern =
  | 'NONE'
  | 'EIP-1967_TRANSPARENT'
  | 'EIP-1967_UUPS'
  | 'EIP-1967_BEACON'
  | 'EIP-1822_UUPS'
  | 'EIP-1167_MINIMAL'
  | 'CUSTOM_IMPLEMENTATION_SLOT'
  | 'IMPLEMENTATION_GETTER';

export interface ProxyFacts {
  isProxy: boolean;
  pattern: ProxyPattern;
  implementation: Address | null;
  implementationChain: Address[];
  admin: Address | null;
  adminKind: 'EOA' | 'CONTRACT' | 'ZERO' | 'UNKNOWN';
  adminOwner: Address | null;
  beacon: Address | null;
  upgradeFunctions: string[];
  implementationHasSelfdestruct: boolean;
  implementationHasDelegatecall: boolean;
  notes: string[];
}

export type VerificationStatus = 'VERIFIED' | 'PARTIAL' | 'UNVERIFIED' | 'UNKNOWN';

export interface VerificationFacts {
  status: VerificationStatus;
  provider: 'sourcify' | 'etherscan' | 'blockscout' | 'none';
  contractName: string | null;
  compilerVersion: string | null;
  sourceAvailable: boolean;
  abiAvailable: boolean;
  match: string | null;
  sourceFileCount: number;
  notes: string[];
}

export interface SourceWrite {
  variable: string;
  functions: string[];
}

export interface SourceDanger {
  kind: 'SELFDESTRUCT' | 'DELEGATECALL' | 'LOW_LEVEL_CALL' | 'ASSEMBLY' | 'TX_ORIGIN';
  function: string | null;
  detail: string;
}

export interface SourceGuard {
  kind:
    | 'BLACKLIST'
    | 'COOLDOWN'
    | 'MAX_TRANSACTION'
    | 'MAX_WALLET'
    | 'BLOCK_NUMBER'
    | 'TIMESTAMP'
    | 'TX_ORIGIN'
    | 'TRADING_DISABLED';
  function: string | null;
  detail: string;
}

export interface SourceFacts {
  parsed: boolean;
  contractNames: string[];
  inheritedContracts: string[];
  fileCount: number;
  compilerVersion: string | null;
  stateVariables: string[];
  sensitiveVariables: string[];
  writes: SourceWrite[];
  unguardedPrivilegedFunctions: string[];
  ownerWriteFunctions: string[];
  ownerRestoreFunctions: string[];
  mintFunctions: string[];
  dangerousCalls: SourceDanger[];
  transferGuards: SourceGuard[];
  taxMutations: string[];
  maxFeeLiteralBps: number | null;
  hasBlacklistLogic: boolean;
  hasCooldownLogic: boolean;
  hasTradingGate: boolean;
  notes: string[];
}

export interface CreationFacts {
  blockNumber: number | null;
  blockTimestamp: number | null;
  transactionHash: Hex | null;
  deployer: Address | null;
  deployerKind: 'EOA' | 'CONTRACT' | 'UNKNOWN';
  deployerNonce: number | null;
  deployerBalanceWei: string | null;
  deployerTokenBalance: string | null;
  deployerTokenPercent: number | null;
  tokenAgeDays: number | null;
  creationViaFactory: boolean;
  notes: string[];
}

export interface ContractFacts {
  address: Address;
  isContract: boolean;
  metadata: TokenMetadata;
  bytecode: BytecodeFacts;
  proxy: ProxyFacts;
  verification: VerificationFacts;
  source: SourceFacts | null;
  functions: FunctionInfo[];
  hiddenPrivilegedSelectors: FunctionInfo[];
  creation: CreationFacts;
  notes: string[];
}

export type OwnerKind = 'EOA' | 'CONTRACT' | 'ZERO' | 'DEAD' | 'UNKNOWN';

export interface RoleFacts {
  role: Hex;
  name: string;
  members: Address[];
  memberCount: number | null;
}

export interface NamedValue {
  name: string;
  value: string | boolean;
  rawType: 'uint256' | 'bool' | 'address' | 'string';
  source: 'contract' | 'proxy-admin';
}

export interface TaxWalletFacts {
  name: string;
  address: Address;
  isContract: boolean;
}

export interface CapabilityFacts {
  present: boolean;
  functions: string[];
  source: 'abi' | 'bytecode' | 'source';
  detail: string | null;
}

export interface PrivilegeFacts {
  owner: Address | null;
  ownerKind: OwnerKind;
  pendingOwner: Address | null;
  admin: Address | null;
  adminKind: OwnerKind;
  ownerIsDeployer: boolean;
  ownerTokenBalance: string | null;
  ownerTokenPercent: number | null;
  roles: RoleFacts[];
  paused: boolean | null;
  capabilities: Record<Capability, CapabilityFacts>;
  taxReadouts: NamedValue[];
  limitReadouts: NamedValue[];
  statusReadouts: NamedValue[];
  taxWallets: TaxWalletFacts[];
  notes: string[];
}

export type HolderKind = 'EOA' | 'CONTRACT' | 'AMM_POOL' | 'BURN' | 'LOCKER' | 'CEX' | 'TREASURY' | 'UNKNOWN';

export interface HolderEntry {
  rank: number;
  address: Address;
  balance: string;
  percentOfTotal: number;
  percentOfCirculating: number;
  kind: HolderKind;
  label: string | null;
  tags: string[];
  isContract: boolean;
  isPool: boolean;
  balanceVerifiedOnChain: boolean;
}

export interface HolderConcentration {
  top10PercentOfTotal: number;
  top10PercentOfCirculating: number;
  top10ExcludingPoolsAndBurnsPercent: number;
  unlabeledTop10Percent: number;
  ownerPercentOfCirculating: number;
  pooledPercentOfCirculating: number;
  burnedPercentOfTotal: number;
}

export interface HolderFacts {
  source: 'blockscout' | 'routescan' | 'onchain_logs' | 'geckoterminal' | 'mixed' | 'none';
  coverage: 'full' | 'partial' | 'unavailable';
  blockNumber: number;
  totalHolders: number | null;
  holders: HolderEntry[];
  concentration: HolderConcentration;
  burnedSupply: string;
  circulatingSupply: string;
  poolSupply: string;
  /** Keyless aggregate distribution, used when a full holder page is unavailable. */
  aggregate?: {
    source: 'geckoterminal';
    totalHolders: number | null;
    top10Percent: number | null;
  } | null;
  limitations: string[];
}

export interface LpHolder {
  address: Address;
  balance: string;
  percent: number;
  label: string | null;
  kind: 'BURN' | 'LOCKER' | 'EOA' | 'CONTRACT' | 'UNKNOWN';
}

export interface LiquidityPool {
  dex: string;
  version: 'v2' | 'v3';
  address: Address;
  quoteToken: Address;
  quoteSymbol: string;
  feeTier: number | null;
  /** DEX family, used to encode the correct router call. */
  poolKind?: 'uniswap-v2' | 'aerodrome-v2' | 'uniswap-v3' | 'slipstream-v3';
  stable?: boolean | null;
  tickSpacing?: number | null;
  reserveToken: string;
  reserveQuote: string;
  priceQuotePerToken: number | null;
  liquidityUsd: number | null;
  lpTotalSupply: string | null;
  lpBurnedPercent: number | null;
  lpLockedPercent: number | null;
  lpHolders: LpHolder[];
  tokenPercentOfSupply: number | null;
  notes: string[];
}

export interface LiquidityFacts {
  pools: LiquidityPool[];
  primary: LiquidityPool | null;
  totalLiquidityUsd: number | null;
  quoteUsd: Record<string, number>;
  limitations: string[];
}

export interface TradeLegFacts {
  attempted: boolean;
  ok: boolean;
  amountIn: string | null;
  expectedOut: string | null;
  actualOut: string | null;
  taxBps: number | null;
  gasUsed: string | null;
  error: string | null;
}

export interface DynamicTaxProbe {
  offsetBlocks: number;
  offsetSeconds: number;
  blockNumber: number;
  timestamp: number;
  buyTaxBps: number | null;
  sellTaxBps: number | null;
  canSell: boolean | null;
  error: string | null;
}

export interface LimitProbe {
  buyAmountEth: string;
  ok: boolean;
  reason: string | null;
}

export interface SimulationFacts {
  status: 'COMPLETED' | 'PARTIAL' | 'UNAVAILABLE';
  mode: 'FORK' | 'STATE_OVERRIDE' | 'NONE';
  simulatedAtBlock: number | null;
  buyer: Address | null;
  poolAddress: Address | null;
  poolDex: string | null;
  poolVersion: 'v2' | 'v3' | null;
  quoteSymbol: string | null;
  buyAmountEth: string | null;
  buy: TradeLegFacts;
  transfer: TradeLegFacts;
  sell: TradeLegFacts;
  roundTripLossBps: number | null;
  canBuy: boolean | null;
  canSell: boolean | null;
  honeypot: boolean | null;
  dynamicTax: {
    probed: boolean;
    changed: boolean;
    detonated: boolean;
    baselineSellTaxBps: number | null;
    maxBuyTaxBps: number | null;
    maxSellTaxBps: number | null;
    probes: DynamicTaxProbe[];
  };
  limits: {
    probed: boolean;
    maxTransactionDetected: boolean;
    maxWalletDetected: boolean;
    reasons: string[];
    probes: LimitProbe[];
  };
  cooldown: {
    probed: boolean;
    detected: boolean;
    reasons: string[];
  };
  errors: string[];
  limitations: string[];
}

export interface ScannerFacts {
  metadata: TokenMetadata;
  contract: ContractFacts;
  privileges: PrivilegeFacts;
  holders: HolderFacts;
  liquidity: LiquidityFacts;
  simulation: SimulationFacts;
}

export interface DataSources {
  rpc: string[];
  blockscout: string | null;
  sourcify: string | null;
  etherscan: boolean;
}

export interface BlueChipFacts {
  verified: true;
  address: Address;
  name: string;
  symbol: string;
  category: BlueChipCategory;
  note: string;
}

export interface TradingSafetyFacts {
  score: number;
  verdict: Verdict;
  grade: ReportGrade;
  summary: string[];
  anomaly: boolean;
}

export interface CentralizationFacts {
  /** Admin exposure after maturity mitigation. This is not the trading grade. */
  score: number;
  rawScore: number;
  level: CentralizationLevel;
  mitigation: number;
  capabilities: Capability[];
  standardPowers: Capability[];
  ownerKind: OwnerKind;
  proxy: boolean;
  notes: string[];
  mitigations: string[];
}

export interface MaturityFacts {
  score: number;
  tier: MaturityTier;
  ageDays: number | null;
  poolCount: number;
  liquidityUsd: number | null;
  holderCount: number | null;
  notes: string[];
  mitigations: string[];
}

export interface ScanReport {
  schemaVersion: '1.0';
  tool: {
    name: string;
    version: string;
  };
  chainId: number;
  chainName: string;
  blockNumber: number;
  blockHash: Hex | null;
  generatedAt: string;
  durationMs: number;
  token: {
    address: Address;
    name: string | null;
    symbol: string | null;
    decimals: number | null;
    totalSupply: string | null;
  };
  verdict: Verdict;
  riskScore: number;
  grade: ReportGrade;
  confidence: Confidence;
  summary: string[];
  tradingSafety: TradingSafetyFacts;
  centralization: CentralizationFacts;
  maturity: MaturityFacts;
  blueChip: BlueChipFacts | null;
  findings: Finding[];
  contract: ContractFacts;
  ownership: PrivilegeFacts;
  holders: HolderFacts;
  liquidity: LiquidityFacts;
  simulation: SimulationFacts;
  dataSources: DataSources;
  limitations: string[];
}

export interface ScanOptions {
  address: Address;
  chainId?: number;
  blockNumber?: number | 'latest';
  rpcUrls?: string[];
  etherscanApiKey?: string | null;
  blockscoutUrl?: string;
  sourcifyUrl?: string;
  fourbyteUrl?: string;
  simulation?: 'auto' | 'fork' | 'atomic' | 'none';
  anvilPath?: string;
  forkRpcUrl?: string;
  existingForkUrl?: string;
  deepProbes?: boolean;
  includeHolders?: boolean;
  includeLiquidity?: boolean;
  timeoutMs?: number;
  logLevel?: 'silent' | 'error' | 'warn' | 'info' | 'debug';
  userAgent?: string;
}
