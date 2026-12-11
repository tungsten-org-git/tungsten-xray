import type {
  DataSources,
  Finding,
  ScanReport,
  ScannerFacts,
} from '../types.js';
import type { ScoreResult } from '../scoring/score.js';
import { ScanReportSchema } from './schema.js';

const TOOL_NAME = 'erc20-token-scanner';

/** Kept as a constant so the browser bundle has no filesystem dependency. */
export const TOOL_VERSION = '1.0.0';

export interface ReportContext {
  chainId: number;
  chainName: string;
  blockNumber: number;
  blockHash: string | null;
  durationMs: number;
  dataSources: DataSources;
  limitations: string[];
}

export interface BuildReportInput {
  facts: ScannerFacts;
  findings: Finding[];
  score: ScoreResult;
  context: ReportContext;
}

export function buildReport(input: BuildReportInput): ScanReport {
  const { facts, findings, score, context } = input;
  const limitations = uniqueStrings([
    ...facts.contract.notes,
    ...facts.holders.limitations,
    ...facts.liquidity.limitations,
    ...facts.simulation.limitations,
    ...context.limitations,
  ]);

  const report: ScanReport = {
    schemaVersion: '1.0',
    tool: { name: TOOL_NAME, version: TOOL_VERSION },
    chainId: context.chainId,
    chainName: context.chainName,
    blockNumber: context.blockNumber,
    blockHash: (context.blockHash as ScanReport['blockHash']) ?? null,
    generatedAt: new Date().toISOString(),
    durationMs: Math.max(0, Math.round(context.durationMs)),
    token: {
      address: facts.contract.address,
      name: facts.metadata.name,
      symbol: facts.metadata.symbol,
      decimals: facts.metadata.decimals,
      totalSupply: facts.metadata.totalSupply,
    },
    verdict: score.verdict,
    riskScore: score.riskScore,
    grade: score.grade,
    confidence: score.confidence,
    summary: score.summary,
    tradingSafety: score.tradingSafety,
    centralization: score.centralization,
    maturity: score.maturity,
    blueChip: score.blueChip,
    findings,
    contract: facts.contract,
    ownership: facts.privileges,
    holders: facts.holders,
    liquidity: facts.liquidity,
    simulation: facts.simulation,
    dataSources: context.dataSources,
    limitations,
  };

  validateReport(report);
  return report;
}

/** Throws a readable error when a report does not match the public schema. */
export function validateReport(report: unknown): ScanReport {
  const result = ScanReportSchema.safeParse(report);
  if (!result.success) {
    const issues = result.error.issues
      .slice(0, 12)
      .map((issue) => `${issue.path.join('.') || '(root)'}: ${issue.message}`)
      .join('; ');
    throw new Error(`Report failed schema validation: ${issues}`);
  }
  return result.data as unknown as ScanReport;
}

function uniqueStrings(values: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const value of values) {
    const trimmed = value.trim();
    if (trimmed.length === 0 || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}
