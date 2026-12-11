import type { Confidence, Finding, RiskArea } from '../types.js';
import { addContractFindings } from './findings/contract.js';
import { sortFindings } from './findings/helpers.js';
import { addMarketFindings } from './findings/market.js';
import { addPrivilegeFindings } from './findings/privileges.js';
import { addQualityFindings } from './findings/quality.js';
import { addTradingFindings } from './findings/trading.js';
import type { FindingInputs } from './findings/types.js';

export type { FindingInputs };

const TRADING_IDS = new Set([
  'HONEYPOT_CONFIRMED',
  'BUY_BLOCKED',
  'TRANSFER_BLOCKED',
  'TRANSFER_TAX',
  'APPROVE_BLOCKED',
  'TAX_TIME_BOMB',
  'TAX_CHANGES_OVER_TIME',
  'SELL_TAX',
  'BUY_TAX',
  'MAX_TRANSACTION_LIMIT',
  'MAX_WALLET_LIMIT',
  'SELL_COOLDOWN',
  'ROUND_TRIP_LOSS',
  'NO_LIQUIDITY',
  'THIN_LIQUIDITY',
  'LP_NOT_LOCKED',
  'LP_HELD_BY_TOKEN_CONTRACT',
  'HOLDER_CONCENTRATION',
  'UNLABELED_TOP_HOLDERS',
  'OWNER_HOLDS_SUPPLY',
  'TOKEN_PAUSED',
  'TAX_READOUT_HIGH',
  'BLOCK_DEPENDENT_LOGIC',
  'CAPABILITY_CHANGE_TAXES',
  'CAPABILITY_CHANGE_LIMITS',
  'CAPABILITY_TOGGLE_TRADING',
  'CAPABILITY_RESTORE_OWNER',
  'CAPABILITY_MUTATE_BALANCES',
  'CAPABILITY_SELFDESTRUCT',
  'UNGUARDED_PRIVILEGED_FUNCTION',
  'HIDDEN_PRIVILEGED_SELECTORS',
  'PROXY_IMPL_SELFDESTRUCT',
  'BYTECODE_SELFDESTRUCT',
]);

const CENTRALIZATION_IDS = new Set([
  'CAPABILITY_MINT',
  'CAPABILITY_BLACKLIST',
  'CAPABILITY_PAUSE_TRADING',
  'CAPABILITY_UPGRADE',
  'CAPABILITY_EXTERNAL_CALL',
  'PROXY_UPGRADEABLE',
  'PROXY_ADMIN_EOA',
  'OWNER_SINGLE_EOA',
  'OWNER_BURN_ADDRESS',
  'OWNER_RENOUNCED',
  'OWNER_CONTRACT',
  'DEPLOYER_STILL_OWNER',
  'PENDING_OWNER',
  'BYTECODE_DELEGATECALL',
  'USES_TX_ORIGIN',
]);

const QUALITY_IDS = new Set([
  'CONTRACT_UNVERIFIED',
  'CONTRACT_PARTIALLY_VERIFIED',
  'PROXY_UNVERIFIED',
  'SIMULATION_UNAVAILABLE',
  'HOLDER_DATA_PARTIAL',
]);

/**
 * The primary grade uses trading and rug-pull hazards only. Standard issuer
 * powers such as mint, freeze, pause and upgrade stay visible on the separate
 * centralization axis. A few powers are also trading hazards: an owner who can
 * raise tax, tighten limits, restore ownership or rewrite balances can rug the
 * market, so those findings stay on the primary axis too.
 */
function areaFor(finding: Omit<Finding, 'area'>): RiskArea {
  if (TRADING_IDS.has(finding.id)) return 'TRADING';
  if (CENTRALIZATION_IDS.has(finding.id)) return 'CENTRALIZATION';
  if (QUALITY_IDS.has(finding.id)) return 'QUALITY';
  if (finding.category === 'VERIFICATION' || finding.category === 'DATA_QUALITY') return 'QUALITY';
  if (finding.category === 'OWNERSHIP' || finding.category === 'PRIVILEGE' || finding.category === 'PROXY') {
    return 'CENTRALIZATION';
  }
  return 'TRADING';
}

/** Build the ordered finding set from one category module per policy area. */
export function buildFindings(inputs: FindingInputs): Finding[] {
  const findings: Finding[] = [];
  const add = (finding: Omit<Finding, 'area'>): void => {
    findings.push({ ...finding, area: areaFor(finding) });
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
