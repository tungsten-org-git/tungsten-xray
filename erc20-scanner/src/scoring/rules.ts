import type { Confidence, Finding } from '../types.js';
import { addContractFindings } from './findings/contract.js';
import { sortFindings } from './findings/helpers.js';
import { addMarketFindings } from './findings/market.js';
import { addPrivilegeFindings } from './findings/privileges.js';
import { addQualityFindings } from './findings/quality.js';
import { addTradingFindings } from './findings/trading.js';
import type { FindingInputs } from './findings/types.js';

export type { FindingInputs };

/** Build the ordered finding set from one category module per policy area. */
export function buildFindings(inputs: FindingInputs): Finding[] {
  const findings: Finding[] = [];
  const add = (finding: Finding): void => {
    findings.push(finding);
  };
  const simulationConfidence: Confidence = inputs.simulation.mode === 'FORK' ? 'HIGH' : 'MEDIUM';

  addTradingFindings(inputs, add, simulationConfidence);
  addPrivilegeFindings(inputs, add);
  addContractFindings(inputs, add);
  addMarketFindings(inputs, add);
  addQualityFindings(inputs, add);

  return sortFindings(findings);
}

export { sortFindings };
