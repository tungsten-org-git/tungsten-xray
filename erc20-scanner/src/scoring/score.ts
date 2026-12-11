import type {
  Confidence,
  Finding,
  ReportGrade,
  ScannerFacts,
  Verdict,
} from '../types.js';
import { formatPercent } from '../utils/index.js';

export interface ScoreResult {
  riskScore: number;
  verdict: Verdict;
  grade: ReportGrade;
  confidence: Confidence;
  summary: string[];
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

/**
 * Sums weighted findings, then applies hard caps for behavior that is proven
 * on-chain. A deterministic score is important: the same block must always
 * produce the same report.
 */
export function scoreFindings(findings: Finding[], facts: ScannerFacts): ScoreResult {
  let raw = 0;
  let criticalCount = 0;
  for (const finding of findings) {
    if (finding.severity === 'CRITICAL') criticalCount += 1;
    raw += WEIGHTS[finding.severity] * CONFIDENCE_FACTOR[finding.confidence];
  }
  raw += criticalCount > 1 ? (criticalCount - 1) * 10 : 0;

  let score = Math.min(100, Math.round(raw));
  const ids = new Set(findings.map((finding) => finding.id));

  if (ids.has('HONEYPOT_CONFIRMED')) score = Math.max(score, 98);
  if (ids.has('TAX_TIME_BOMB')) score = Math.max(score, 95);
  if (ids.has('UNGUARDED_PRIVILEGED_FUNCTION')) score = Math.max(score, 88);
  if (ids.has('PROXY_IMPL_SELFDESTRUCT')) score = Math.max(score, 90);
  if (ids.has('NO_LIQUIDITY')) score = Math.max(score, 70);

  const verdict = verdictFor(score, findings);
  const grade = gradeFor(score, verdict);
  const confidence = reportConfidence(facts);
  const summary = buildSummary(score, verdict, grade, confidence, findings, facts);

  return { riskScore: score, verdict, grade, confidence, summary };
}

function verdictFor(score: number, findings: Finding[]): Verdict {
  if (findings.some((finding) => finding.severity === 'CRITICAL' && finding.confidence !== 'LOW')) {
    return score >= 75 ? 'DANGEROUS' : 'HIGH_RISK';
  }
  if (score >= 75) return 'DANGEROUS';
  if (score >= 50) return 'HIGH_RISK';
  if (score >= 25) return 'CAUTION';
  return 'LOW_RISK';
}

function gradeFor(score: number, verdict: Verdict): ReportGrade {
  if (verdict === 'DANGEROUS') return 'F';
  if (score >= 75) return 'F';
  if (score >= 50) return 'D';
  if (score >= 25) return 'C';
  if (score >= 10) return 'B';
  return 'A';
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

function buildSummary(
  score: number,
  verdict: Verdict,
  grade: ReportGrade,
  confidence: Confidence,
  findings: Finding[],
  facts: ScannerFacts,
): string[] {
  const tokenName = [facts.metadata.name, facts.metadata.symbol ? `(${facts.metadata.symbol})` : null]
    .filter(Boolean)
    .join(' ');
  const lines: string[] = [];
  lines.push(
    `${tokenName || 'This token'} scores ${score}/100 with grade ${grade}. Verdict: ${verdict.replace('_', ' ')}. Report confidence: ${confidence}.`,
  );

  const top = findings
    .filter((finding) => finding.severity === 'CRITICAL' || finding.severity === 'HIGH')
    .slice(0, 3);
  if (top.length > 0) {
    lines.push(`Main reasons: ${top.map((finding) => finding.title).join('; ')}.`);
  } else if (findings.length > 0) {
    lines.push(`No critical or high findings. Main concerns: ${findings.slice(0, 3).map((finding) => finding.title).join('; ')}.`);
  } else {
    lines.push('No findings were raised from the available data.');
  }

  const simulation = facts.simulation;
  if (simulation.status === 'UNAVAILABLE') {
    lines.push('A buy and sell cycle could not be simulated, so honeypot behavior is not proven either way.');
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
