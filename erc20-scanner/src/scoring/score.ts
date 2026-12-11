import { findBlueChip, type BlueChipAsset } from '../bluechip.js';
import { getChainConfig } from '../config.js';
import type {
  BlueChipFacts,
  Capability,
  CentralizationFacts,
  CentralizationLevel,
  Confidence,
  Finding,
  MaturityFacts,
  MaturityTier,
  ReportGrade,
  ScannerFacts,
  TradingSafetyFacts,
  Verdict,
} from '../types.js';
import { formatPercent, formatUsd } from '../utils/index.js';

export interface ScoreResult {
  /** Primary trading and rug-pull score. Admin powers are scored separately. */
  riskScore: number;
  verdict: Verdict;
  grade: ReportGrade;
  confidence: Confidence;
  summary: string[];
  tradingSafety: TradingSafetyFacts;
  centralization: CentralizationFacts;
  maturity: MaturityFacts;
  blueChip: BlueChipFacts | null;
}

const WEIGHTS: Record<Finding['severity'], number> = {
  CRITICAL: 45,
  HIGH: 18,
  MEDIUM: 7,
  INFO: 1,
};

const CONFIDENCE_FACTOR: Record<Confidence, number> = {
  HIGH: 1,
  MEDIUM: 0.8,
  LOW: 0.5,
};

const CENTRALIZATION_WEIGHTS: Partial<Record<Capability, number>> = {
  MINT: 20,
  BLACKLIST: 20,
  PAUSE_TRADING: 12,
  UPGRADE: 20,
  MUTATE_BALANCES: 20,
  RESTORE_OWNER: 15,
  EXTERNAL_CALL: 8,
  SELFDESTRUCT: 25,
};

const STANDARD_POWERS: Capability[] = ['MINT', 'BLACKLIST', 'PAUSE_TRADING', 'UPGRADE'];

const CAPABILITY_LABELS: Record<Capability, string> = {
  MINT: 'mint supply',
  PAUSE_TRADING: 'pause transfers',
  BLACKLIST: 'freeze or blacklist wallets',
  CHANGE_TAXES: 'change taxes',
  CHANGE_LIMITS: 'change transfer limits',
  TOGGLE_TRADING: 'switch trading off',
  MUTATE_BALANCES: 'rewrite balances',
  RESTORE_OWNER: 'restore ownership',
  UPGRADE: 'upgrade logic',
  EXTERNAL_CALL: 'make external calls',
  SELFDESTRUCT: 'self-destruct',
};

/**
 * Primary score: trading and rug-pull hazards only. Every finding in this set
 * can block a sale, take value on entry or exit, drain liquidity or change the
 * trading rules after launch. Standard issuer controls are excluded.
 */
export function scoreFindings(findings: Finding[], facts: ScannerFacts, chainId = 1): ScoreResult {
  const blueChipAsset = findBlueChip(chainId, facts.contract.address);
  const blueChip = blueChipAsset ? toBlueChipFacts(blueChipAsset) : null;
  const maturity = buildMaturity(facts, blueChipAsset);
  const tradingFindings = findings.filter((finding) => finding.area === 'TRADING');
  const rawTrading = weightedScore(tradingFindings);
  let tradingScore = applyTradingCaps(rawTrading, tradingFindings);

  const blueChipAnomaly = blueChip ? hasBlueChipAnomaly(facts, blueChipAsset) : false;
  // A canonical blue-chip asset is held at SAFE / A unless its own live
  // simulation shows a trading anomaly. The badge is still shown either way.
  if (blueChip && !blueChipAnomaly) tradingScore = Math.min(tradingScore, 8);

  const confidence = reportConfidence(facts);
  const verdict = verdictFor(tradingScore, facts, blueChip !== null && !blueChipAnomaly);
  const grade = gradeFor(tradingScore, verdict);
  const centralization = buildCentralization(facts, maturity, blueChip, blueChipAnomaly);
  const tradingSafety: TradingSafetyFacts = {
    score: tradingScore,
    verdict,
    grade,
    summary: [],
    anomaly: blueChipAnomaly,
  };
  const summary = buildSummary({
    score: tradingScore,
    verdict,
    grade,
    confidence,
    facts,
    tradingFindings,
    centralization,
    maturity,
    blueChip,
    blueChipAnomaly,
    chainId,
  });
  tradingSafety.summary = summary;

  return {
    riskScore: tradingScore,
    verdict,
    grade,
    confidence,
    summary,
    tradingSafety,
    centralization,
    maturity,
    blueChip,
  };
}

function weightedScore(findings: Finding[]): number {
  let raw = 0;
  for (const finding of findings) {
    raw += WEIGHTS[finding.severity] * CONFIDENCE_FACTOR[finding.confidence];
  }
  return Math.min(100, Math.round(raw));
}

/**
 * Hard floors make the primary grade match the hazard. Without them, a 99%
 * sell tax or a public setTaxes() would average out to a mild score.
 */
function applyTradingCaps(score: number, findings: Finding[]): number {
  const byId = new Map(findings.map((finding) => [finding.id, finding]));
  const has = (id: string): boolean => byId.has(id);
  const severity = (id: string): Finding['severity'] | null => byId.get(id)?.severity ?? null;
  let out = score;

  if (has('HONEYPOT_CONFIRMED')) out = Math.max(out, 98);
  if (has('TAX_TIME_BOMB')) out = Math.max(out, 95);
  if (has('UNGUARDED_PRIVILEGED_FUNCTION')) out = Math.max(out, 88);
  if (has('PROXY_IMPL_SELFDESTRUCT') || has('BYTECODE_SELFDESTRUCT') || has('CAPABILITY_SELFDESTRUCT')) {
    out = Math.max(out, 85);
  }
  if (has('BUY_BLOCKED') || has('TRANSFER_BLOCKED') || has('TOKEN_PAUSED')) out = Math.max(out, 80);
  if (has('CAPABILITY_MUTATE_BALANCES')) out = Math.max(out, severity('CAPABILITY_MUTATE_BALANCES') === 'HIGH' ? 75 : 45);
  if (has('TAX_CHANGES_OVER_TIME')) out = Math.max(out, 70);
  if (has('NO_LIQUIDITY')) out = Math.max(out, 70);
  if (has('CAPABILITY_RESTORE_OWNER')) out = Math.max(out, 65);
  if (has('SELL_COOLDOWN')) out = Math.max(out, 65);
  if (has('CAPABILITY_TOGGLE_TRADING')) out = Math.max(out, severity('CAPABILITY_TOGGLE_TRADING') === 'HIGH' ? 60 : 35);
  if (has('CAPABILITY_CHANGE_TAXES')) out = Math.max(out, severity('CAPABILITY_CHANGE_TAXES') === 'HIGH' ? 60 : severity('CAPABILITY_CHANGE_TAXES') === 'MEDIUM' ? 35 : 0);
  if (has('CAPABILITY_CHANGE_LIMITS')) out = Math.max(out, severity('CAPABILITY_CHANGE_LIMITS') === 'HIGH' ? 50 : 30);
  if (has('LP_HELD_BY_TOKEN_CONTRACT') && severity('LP_HELD_BY_TOKEN_CONTRACT') === 'HIGH') out = Math.max(out, 60);
  if (has('HIDDEN_PRIVILEGED_SELECTORS')) out = Math.max(out, 55);
  if (has('APPROVE_BLOCKED')) out = Math.max(out, 50);
  if (has('SELL_TAX')) {
    out = Math.max(out, severity('SELL_TAX') === 'CRITICAL' ? 90 : severity('SELL_TAX') === 'HIGH' ? 70 : 45);
  }
  if (has('BUY_TAX') && (severity('BUY_TAX') === 'CRITICAL' || severity('BUY_TAX') === 'HIGH')) {
    out = Math.max(out, 70);
  }
  if (has('TRANSFER_TAX')) {
    out = Math.max(
      out,
      severity('TRANSFER_TAX') === 'CRITICAL'
        ? 90
        : severity('TRANSFER_TAX') === 'HIGH'
          ? 70
          : severity('TRANSFER_TAX') === 'MEDIUM'
            ? 45
            : 10,
    );
  }
  if (has('LP_NOT_LOCKED')) out = Math.max(out, severity('LP_NOT_LOCKED') === 'HIGH' ? 45 : 30);
  if (has('HOLDER_CONCENTRATION') || has('OWNER_HOLDS_SUPPLY')) {
    out = Math.max(out, severity('HOLDER_CONCENTRATION') === 'HIGH' || severity('OWNER_HOLDS_SUPPLY') === 'HIGH' ? 45 : 30);
  }
  if (has('THIN_LIQUIDITY')) out = Math.max(out, severity('THIN_LIQUIDITY') === 'HIGH' ? 65 : 40);
  if (has('MAX_TRANSACTION_LIMIT') || has('MAX_WALLET_LIMIT') || has('ROUND_TRIP_LOSS')) out = Math.max(out, 35);

  return Math.min(100, out);
}

function verdictFor(score: number, facts: ScannerFacts, blueChipSafe: boolean): Verdict {
  if (score >= 50) return 'DANGER';
  if (score >= 10) return 'CAUTION';
  if (blueChipSafe) return 'SAFE';
  // A clean score without a completed simulation is not proof of safety.
  return facts.simulation.status === 'COMPLETED' ? 'SAFE' : 'CAUTION';
}

function gradeFor(score: number, verdict: Verdict): ReportGrade {
  if (score >= 75) return 'F';
  if (score >= 50) return 'D';
  if (score >= 25) return 'C';
  if (score >= 10) return 'B';
  return verdict === 'SAFE' ? 'A' : 'B';
}

function reportConfidence(facts: ScannerFacts): Confidence {
  const simulated = facts.simulation.status === 'COMPLETED' && facts.simulation.mode === 'FORK';
  const atomic = facts.simulation.status === 'COMPLETED' && facts.simulation.mode === 'STATE_OVERRIDE';
  const verified = facts.contract.verification.status === 'VERIFIED';
  const holderCoverage = facts.holders.coverage === 'full';
  if (simulated && verified && holderCoverage) return 'HIGH';
  if (simulated || (atomic && verified)) return 'MEDIUM';
  if (verified || atomic) return 'MEDIUM';
  return 'LOW';
}

function toBlueChipFacts(asset: BlueChipAsset): BlueChipFacts {
  return {
    verified: true,
    address: asset.address,
    name: asset.name,
    symbol: asset.symbol,
    category: asset.category,
    note: asset.note,
  };
}

/**
 * The override is refused when the canonical asset's own live trade test shows
 * a real problem. Unavailable or partial simulations also refuse the override,
 * except for the wrapped native token: every route quotes it, so there is no
 * independent pool to test. Its wrapper redemption is not a DEX trade.
 */
function hasBlueChipAnomaly(facts: ScannerFacts, asset: BlueChipAsset | null): boolean {
  const simulation = facts.simulation;
  let wrappedNative = false;
  if (asset) {
    try {
      wrappedNative = facts.contract.address.toLowerCase() === getChainConfig(asset.chainId).wrappedNative.toLowerCase();
    } catch {
      wrappedNative = false;
    }
  }
  if (!wrappedNative && simulation.status !== 'COMPLETED') return true;
  if (simulation.honeypot === true) return true;
  if (!wrappedNative) {
    if (simulation.canBuy === false) return true;
    if (simulation.buy.attempted && !simulation.buy.ok) return true;
    if (simulation.sell.attempted && !simulation.sell.ok) return true;
    if (simulation.transfer.attempted && !simulation.transfer.ok) return true;
  }
  if (simulation.dynamicTax.detonated) return true;
  const buyTax = maxNullable([simulation.buy.taxBps, simulation.dynamicTax.maxBuyTaxBps]);
  const sellTax = maxNullable([simulation.sell.taxBps, simulation.dynamicTax.maxSellTaxBps]);
  if ((buyTax ?? 0) >= 500 || (sellTax ?? 0) >= 500) return true;
  if ((simulation.transfer.taxBps ?? 0) >= 500) return true;
  if (!facts.liquidity.primary) return true;
  if ((facts.liquidity.totalLiquidityUsd ?? 0) < 100_000) return true;
  return false;
}

function buildMaturity(facts: ScannerFacts, blueChipAsset: BlueChipAsset | null): MaturityFacts {
  const ageDays = facts.contract.creation.tokenAgeDays
    ?? (blueChipAsset?.launchedAt
      ? Math.max(0, Math.floor((Date.now() - Date.parse(blueChipAsset.launchedAt)) / 86_400_000))
      : null);
  const poolCount = facts.liquidity.pools.length;
  const liquidityUsd = facts.liquidity.totalLiquidityUsd;
  const holderCount = facts.holders.totalHolders ?? facts.holders.aggregate?.totalHolders ?? null;

  const agePoints = ageDays === null ? 0 : ageDays >= 1095 ? 25 : ageDays >= 365 ? 20 : ageDays >= 180 ? 12 : ageDays >= 30 ? 5 : 0;
  const liquidityPoints = liquidityUsd === null
    ? 0
    : liquidityUsd >= 100_000_000 ? 30
      : liquidityUsd >= 10_000_000 ? 25
        : liquidityUsd >= 1_000_000 ? 20
          : liquidityUsd >= 250_000 ? 12
            : liquidityUsd >= 50_000 ? 5
              : 0;
  const poolPoints = poolCount >= 20 ? 20 : poolCount >= 10 ? 16 : poolCount >= 5 ? 12 : poolCount >= 2 ? 6 : poolCount === 1 ? 3 : 0;
  const holderPoints = holderCount === null
    ? 0
    : holderCount >= 1_000_000 ? 25
      : holderCount >= 100_000 ? 20
        : holderCount >= 10_000 ? 12
          : holderCount >= 1_000 ? 6
            : holderCount >= 100 ? 2
              : 0;
  const score = Math.min(100, agePoints + liquidityPoints + poolPoints + holderPoints);
  const tier: MaturityTier = score >= 80 ? 'MATURE' : score >= 55 ? 'ESTABLISHED' : score >= 30 ? 'EMERGING' : 'NEW';

  const mitigations: string[] = [];
  if (ageDays !== null && ageDays >= 365) mitigations.push(`live for ${(ageDays / 365).toFixed(1)} years`);
  if (poolCount >= 10) mitigations.push(`${poolCount} active pools`);
  if (liquidityUsd !== null && liquidityUsd >= 10_000_000) mitigations.push(`${formatUsd(liquidityUsd)} total liquidity`);
  if (holderCount !== null && holderCount >= 100_000) mitigations.push(`${formatCount(holderCount)} holders`);

  const notes: string[] = [];
  if (ageDays === null) notes.push('Token age was not available in this scan mode.');
  else if (facts.contract.creation.tokenAgeDays === null && blueChipAsset?.launchedAt) {
    notes.push('Age uses the known launch date for this canonical blue-chip asset.');
  }
  if (holderCount === null) notes.push('Holder count was not available.');
  if (liquidityUsd === null) notes.push('USD liquidity was not available.');

  return {
    score,
    tier,
    ageDays,
    poolCount,
    liquidityUsd,
    holderCount,
    notes,
    mitigations,
  };
}

function buildCentralization(
  facts: ScannerFacts,
  maturity: MaturityFacts,
  blueChip: BlueChipFacts | null,
  blueChipAnomaly: boolean,
): CentralizationFacts {
  const capabilities = (Object.keys(facts.privileges.capabilities) as Capability[])
    .filter((key) => facts.privileges.capabilities[key].present);
  let raw = capabilities.reduce((sum, key) => sum + (CENTRALIZATION_WEIGHTS[key] ?? 0), 0);
  if (facts.privileges.ownerKind === 'EOA') raw += 8;
  if (facts.privileges.ownerKind === 'DEAD') raw += 6;
  if (facts.contract.proxy.isProxy) raw += 10;
  if (facts.contract.proxy.adminKind === 'EOA') raw += 8;
  if (facts.contract.hiddenPrivilegedSelectors.length > 0) raw += 6;
  raw = Math.min(100, raw);

  // Maturity lowers the practical admin-exposure score, but never removes a
  // capability from the report and never touches the primary trading grade.
  const mitigation = Math.min(25, Math.round(maturity.score * 0.25));
  const score = Math.max(0, raw - mitigation);
  const level = levelFor(score);
  const standardPowers = STANDARD_POWERS.filter((key) => capabilities.includes(key));

  const notes: string[] = [];
  if (capabilities.includes('MINT')) notes.push('Mintable: the issuer can increase the total supply.');
  if (capabilities.includes('BLACKLIST')) notes.push('Freeze or blacklist: the issuer can block specific wallets.');
  if (capabilities.includes('PAUSE_TRADING')) notes.push('Pausable: the issuer can stop transfers.');
  if (capabilities.includes('UPGRADE')) notes.push('Upgradeable: the token logic can change after launch.');
  if (facts.privileges.ownerKind === 'EOA') notes.push('A single wallet owns the contract.');
  if (facts.privileges.ownerKind === 'CONTRACT') notes.push('The owner is a contract; check its signers or timelock.');
  if (facts.contract.proxy.isProxy) notes.push(`Proxy pattern: ${facts.contract.proxy.pattern}.`);
  if (mitigation > 0) notes.push(`Maturity lowers the admin-exposure score by ${mitigation} points; the powers remain.`);
  if (blueChip) {
    notes.push(blueChipAnomaly
      ? 'Canonical blue-chip asset, but the live simulation found an anomaly; the trading override was not applied.'
      : 'Canonical blue-chip asset: these controls are standard for this issuer and do not lower the trading-safety grade.');
  }
  if (capabilities.length === 0) notes.push('No mint, freeze, pause, upgrade or balance-rewrite capability was detected.');

  return {
    score,
    rawScore: raw,
    level,
    mitigation,
    capabilities,
    standardPowers,
    ownerKind: facts.privileges.ownerKind,
    proxy: facts.contract.proxy.isProxy,
    notes,
    mitigations: maturity.mitigations,
  };
}

function levelFor(score: number): CentralizationLevel {
  if (score >= 65) return 'HIGH';
  if (score >= 45) return 'ELEVATED';
  if (score >= 25) return 'MODERATE';
  if (score >= 10) return 'LOW';
  return 'MINIMAL';
}

function buildSummary(input: {
  score: number;
  verdict: Verdict;
  grade: ReportGrade;
  confidence: Confidence;
  facts: ScannerFacts;
  tradingFindings: Finding[];
  centralization: CentralizationFacts;
  maturity: MaturityFacts;
  blueChip: BlueChipFacts | null;
  blueChipAnomaly: boolean;
  chainId: number;
}): string[] {
  const {
    score,
    verdict,
    grade,
    confidence,
    facts,
    tradingFindings,
    centralization,
    maturity,
    blueChip,
    blueChipAnomaly,
    chainId,
  } = input;
  const tokenName = [facts.metadata.name, facts.metadata.symbol ? `(${facts.metadata.symbol})` : null]
    .filter(Boolean)
    .join(' ');
  const lines: string[] = [];
  lines.push(
    `${tokenName || 'This token'} trading safety is ${verdict} (${score}/100, grade ${grade}). Report confidence: ${confidence}.`,
  );

  let wrappedNative = false;
  if (blueChip) {
    try {
      wrappedNative = facts.contract.address.toLowerCase() === getChainConfig(chainId).wrappedNative.toLowerCase();
    } catch {
      wrappedNative = false;
    }
    lines.push(
      `${blueChip.name} (${blueChip.symbol}) matches the verified blue-chip registry at ${blueChip.address}. ${blueChip.note}`,
    );
    if (!blueChipAnomaly) {
      lines.push(wrappedNative
        ? 'The canonical wrapped native asset is held at SAFE / A; its withdraw() redemption is not a DEX trade, so no DEX honeypot test applies.'
        : 'The primary grade is held at SAFE / A because the live simulation found no trading anomaly.');
    }
  }

  const top = tradingFindings
    .filter((finding) => finding.severity === 'CRITICAL' || finding.severity === 'HIGH')
    .slice(0, 3);
  if (top.length > 0) {
    lines.push(`Trading and rug-pull risks: ${top.map((finding) => finding.title).join('; ')}.`);
  } else if (tradingFindings.length > 0) {
    lines.push(`No critical or high trading hazards. Lower-level notes: ${tradingFindings.slice(0, 3).map((finding) => finding.title).join('; ')}.`);
  } else {
    lines.push('No honeypot, tax, transfer-limit or liquidity hazard was found.');
  }

  const simulation = facts.simulation;
  if (simulation.status === 'UNAVAILABLE') {
    lines.push(wrappedNative
      ? 'A DEX buy and sell cycle is not applicable to the wrapped native token; redemption happens through withdraw().'
      : 'A buy and sell cycle could not be simulated, so honeypot behavior is not proven either way.');
  } else if (simulation.honeypot) {
    lines.push('The simulated sell failed after a successful buy. Treat the token as a honeypot.');
  } else {
    const parts = [
      `buy ${simulation.buy.ok ? 'ok' : 'failed'}`,
      `sell ${simulation.sell.ok ? 'ok' : 'failed'}`,
    ];
    if (simulation.sell.taxBps !== null) parts.push(`sell tax ${(simulation.sell.taxBps / 100).toFixed(2)}%`);
    if (simulation.buy.taxBps !== null) parts.push(`buy tax ${(simulation.buy.taxBps / 100).toFixed(2)}%`);
    lines.push(
      `Simulated at block ${simulation.simulatedAtBlock ?? 'unknown'} in ${simulation.mode} mode: ${parts.join(', ')}.`,
    );
  }

  const powers = centralization.standardPowers.length > 0
    ? centralization.standardPowers.map((key) => CAPABILITY_LABELS[key]).join(', ')
    : 'none of the standard four';
  lines.push(
    `Contract powers: ${centralization.level} admin exposure (${centralization.score}/100 after ${centralization.mitigation} points of maturity mitigation; raw ${centralization.rawScore}/100). Standard powers: ${powers}. These are separate from the trading grade.`,
  );
  if (maturity.mitigations.length > 0) {
    lines.push(`Maturity: ${maturity.tier} (${maturity.score}/100). ${maturity.mitigations.join(', ')}.`);
  }

  if (facts.holders.coverage !== 'unavailable') {
    lines.push(
      `Top 10 holders, excluding pools, lockers and burn addresses, hold ${formatPercent(facts.holders.concentration.top10ExcludingPoolsAndBurnsPercent)} of circulating supply; the owner holds ${formatPercent(facts.holders.concentration.ownerPercentOfCirculating)}.`,
    );
  }

  if (facts.liquidity.pools.length > 0) {
    lines.push(
      `Main pool: ${facts.liquidity.primary?.dex ?? 'unknown'} with ${facts.liquidity.pools.length} pool(s) found.`,
    );
  } else {
    lines.push('No configured DEX pool was found.');
  }

  return lines;
}

function maxNullable(values: Array<number | null>): number | null {
  let max: number | null = null;
  for (const value of values) {
    if (value === null) continue;
    if (max === null || value > max) max = value;
  }
  return max;
}

function formatCount(value: number): string {
  return Math.round(value).toLocaleString('en-US');
}
