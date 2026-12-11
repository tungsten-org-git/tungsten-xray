import type { ContractFacts, Finding, PrivilegeFacts } from '../../types.js';
import { formatPercent, maxOf } from '../../utils/index.js';
import type { AddFinding, FindingInputs } from './types.js';

const CAPABILITY_RULES: ReadonlyArray<{
  key: keyof PrivilegeFacts['capabilities'];
  severity: Finding['severity'];
  title: string;
  description: string;
  recommendation: string;
}> = [
  {
    key: 'MINT',
    severity: 'HIGH',
    title: 'Owner can mint new tokens',
    description:
      'A privileged function can increase the total supply. The owner can dilute every holder and sell the new tokens into the pool.',
    recommendation: 'Confirm the mint function is renounced or governed by a timelock before you buy.',
  },
  {
    key: 'BLACKLIST',
    severity: 'HIGH',
    title: 'Owner can blacklist wallets',
    description:
      'A privileged function can block specific addresses from transferring or selling. This is the usual way a soft honeypot is enforced.',
    recommendation: 'Check whether the blacklist is active and who controls it.',
  },
  {
    key: 'MUTATE_BALANCES',
    severity: 'HIGH',
    title: 'Owner can rewrite wallet balances',
    description:
      'A privileged function can change balances directly, force transfers or sweep tokens. Holder balances are not guaranteed by the ERC-20 rules alone.',
    recommendation: 'Treat balances as custodial while this capability exists.',
  },
  {
    key: 'SELFDESTRUCT',
    severity: 'CRITICAL',
    title: 'Contract can self-destruct',
    description:
      'The contract contains a path that can remove its own code. After that, calls to the token address stop behaving like an ERC-20.',
    recommendation: 'Do not hold this token unless the self-destruct path is unreachable.',
  },
  {
    key: 'UPGRADE',
    severity: 'HIGH',
    title: 'Token logic can be upgraded',
    description:
      'The implementation behind the token can be replaced. Every rule you checked today, including taxes and transfer limits, can change later.',
    recommendation: 'Find the upgrade authority. A timelock or multisig is safer than a single wallet.',
  },
  {
    key: 'CHANGE_TAXES',
    severity: 'MEDIUM',
    title: 'Trading taxes can change',
    description:
      'The owner can change buy or sell taxes after launch. A low tax today does not limit the tax tomorrow.',
    recommendation: 'Look for a hard upper bound in the code, not only an owner promise.',
  },
  {
    key: 'CHANGE_LIMITS',
    severity: 'MEDIUM',
    title: 'Transfer limits can change',
    description:
      'The owner can change the maximum transaction or wallet size. Limits can be tightened until selling is impractical.',
    recommendation: 'Check the current limits and whether they can be removed or raised.',
  },
  {
    key: 'PAUSE_TRADING',
    severity: 'MEDIUM',
    title: 'Transfers can be paused',
    description:
      'A privileged function can pause transfers. A paused token cannot be sold until the owner unpauses it.',
    recommendation: 'Check whether the token is paused now and who can unpause it.',
  },
  {
    key: 'TOGGLE_TRADING',
    severity: 'MEDIUM',
    title: 'Trading can be switched off',
    description:
      'A privileged function can disable trading. Buys may work while sells are closed.',
    recommendation: 'Verify that trading is open and that the switch is not controlled by one wallet.',
  },
  {
    key: 'EXTERNAL_CALL',
    severity: 'MEDIUM',
    title: 'Token makes external calls',
    description:
      'The contract can call other contracts during transfers. The called code can change behavior or block a sale.',
    recommendation: 'Review the target of the external call and whether it can be replaced.',
  },
  {
    key: 'RESTORE_OWNER',
    severity: 'HIGH',
    title: 'Ownership can be restored',
    description:
      'A function can give ownership back after a renouncement. A zero owner() value is then only cosmetic.',
    recommendation: 'Treat the renouncement as fake until the restore path is removed.',
  },
];

export function addPrivilegeFindings(inputs: FindingInputs, add: AddFinding): void {
  const { contract, holders, privileges } = inputs;
  // --------------------------------------------------------------- privileges
  if (contract.source && contract.source.unguardedPrivilegedFunctions.length > 0) {
    add({
      id: 'UNGUARDED_PRIVILEGED_FUNCTION',
      category: 'PRIVILEGE',
      severity: 'CRITICAL',
      confidence: 'HIGH',
      title: 'A privileged function has no access check',
      description:
        'Verified source shows a function that writes sensitive state, such as supply, taxes or balances, without an owner or role check. Anyone can call it.',
      evidence: contract.source.unguardedPrivilegedFunctions.slice(0, 6),
      recommendation: 'Do not buy. A public mutator can change the token without warning.',
    });
  }

  const governedOwner = privileges.ownerKind === 'CONTRACT';
  for (const rule of CAPABILITY_RULES) {
    const capability = privileges.capabilities[rule.key];
    if (!capability?.present) continue;
    if (rule.key === 'RESTORE_OWNER' && privileges.ownerKind !== 'ZERO' && privileges.ownerKind !== 'DEAD') {
      continue;
    }
    const graded = capabilitySeverity(rule, privileges, contract, inputs.simulation.simulatedAtBlock);
    add({
      id: `CAPABILITY_${rule.key}`,
      category: 'PRIVILEGE',
      severity: graded.severity,
      confidence: capability.source === 'source' ? 'HIGH' : 'MEDIUM',
      title: rule.title,
      description: `${rule.description}${capability.functions.length > 0 ? ` Functions: ${capability.functions.slice(0, 4).join(', ')}.` : ''}${
        governedOwner && graded.adjusted
          ? ' The owner is a contract, so these powers may sit behind a multisig or timelock; the risk depends on who controls that contract.'
          : ''
      }`,
      evidence: [
        `Detected from ${capability.source}`,
        capability.detail ?? `Entry points: ${capability.functions.slice(0, 5).join(', ') || 'unknown'}`,
        ...(graded.adjusted ? [graded.reason] : []),
        ...(rule.key === 'CHANGE_TAXES' && contract.source?.maxFeeLiteralBps !== null &&
        contract.source?.maxFeeLiteralBps !== undefined
          ? [`Maximum tax literal in source: ${contract.source.maxFeeLiteralBps} bps`]
          : []),
      ],
      recommendation: rule.recommendation,
    });
  }

  if (privileges.ownerKind === 'EOA') {
    add({
      id: 'OWNER_SINGLE_EOA',
      category: 'OWNERSHIP',
      severity: 'MEDIUM',
      confidence: 'HIGH',
      title: 'A single wallet owns the contract',
      description:
        'owner() is an externally owned account. One private key can use every owner function, including tax, limit and blacklist changes.',
      evidence: [`Owner: ${privileges.owner ?? 'unknown'}`],
      recommendation: 'Check who holds that wallet and whether they are accountable.',
    });
  }

  if (privileges.ownerKind === 'DEAD') {
    add({
      id: 'OWNER_BURN_ADDRESS',
      category: 'OWNERSHIP',
      severity: 'HIGH',
      confidence: 'HIGH',
      title: 'Owner is a burn address, not zero',
      description:
        'owner() returns a dead address instead of the zero address. Some contracts use this as a cosmetic renouncement while a separate admin path keeps control.',
      evidence: [`Owner: ${privileges.owner ?? 'unknown'}`],
      recommendation: 'Check for a restore or admin function before trusting the renouncement.',
    });
  }

  if (privileges.ownerKind === 'ZERO' && !privileges.capabilities.RESTORE_OWNER.present) {
    add({
      id: 'OWNER_RENOUNCED',
      category: 'OWNERSHIP',
      severity: 'INFO',
      confidence: 'HIGH',
      title: 'Ownership is renounced',
      description: 'owner() returns the zero address and no restore path was found.',
      evidence: ['owner() = 0x0000000000000000000000000000000000000000'],
      recommendation: 'No action needed for ownership. Check proxy admin rights separately.',
    });
  }

  if (privileges.ownerKind === 'CONTRACT') {
    add({
      id: 'OWNER_CONTRACT',
      category: 'OWNERSHIP',
      severity: 'INFO',
      confidence: 'MEDIUM',
      title: 'A contract owns the token',
      description:
        'The owner is a contract, which may be a multisig, a timelock or another deployer. The trust level depends on that contract.',
      evidence: [`Owner: ${privileges.owner ?? 'unknown'}`],
      recommendation: 'Identify the owner contract and its signers.',
    });
  }

  if (privileges.ownerIsDeployer && hasSensitiveCapability(privileges)) {
    add({
      id: 'DEPLOYER_STILL_OWNER',
      category: 'OWNERSHIP',
      severity: 'MEDIUM',
      confidence: 'HIGH',
      title: 'The deployer still owns the token',
      description:
        'The wallet that deployed the contract is also the current owner. The original deployer keeps every privileged power.',
      evidence: [`Deployer and owner: ${privileges.owner ?? 'unknown'}`],
      recommendation: 'Weigh the deployer history and whether ownership was meant to move to a timelock.',
    });
  }

  if (privileges.pendingOwner) {
    add({
      id: 'PENDING_OWNER',
      category: 'OWNERSHIP',
      severity: 'INFO',
      confidence: 'HIGH',
      title: 'An ownership transfer is pending',
      description: 'pendingOwner() is set. Ownership can move as soon as that wallet accepts.',
      evidence: [`Pending owner: ${privileges.pendingOwner}`],
      recommendation: 'Check whether the pending owner is a trusted multisig.',
    });
  }

  if (privileges.paused === true) {
    add({
      id: 'TOKEN_PAUSED',
      category: 'TRADING_LIMIT',
      severity: 'HIGH',
      confidence: 'HIGH',
      title: 'Transfers are paused',
      description: 'paused() returns true. Holders cannot transfer or sell while the pause lasts.',
      evidence: ['paused() = true'],
      recommendation: 'Do not buy while transfers are paused.',
    });
  }

  const ownerPercent = maxOf([privileges.ownerTokenPercent, holders.concentration.ownerPercentOfCirculating]);
  if (ownerPercent !== null && ownerPercent >= 10) {
    add({
      id: 'OWNER_HOLDS_SUPPLY',
      category: 'HOLDERS',
      severity: ownerPercent >= 25 ? 'HIGH' : 'MEDIUM',
      confidence: 'HIGH',
      title: `Owner holds ${formatPercent(ownerPercent)} of circulating supply`,
      description: 'A large owner balance can be sold into the pool and is also a governance lever.',
      evidence: [
        `Owner balance: ${privileges.ownerTokenBalance ?? 'unknown'} raw units`,
        `Percent of circulating supply: ${formatPercent(ownerPercent)}`,
      ],
      recommendation: 'Check lockups and vesting before you size a position.',
    });
  }

  const elevatedTax = privileges.taxReadouts.find((entry) => {
    if (entry.rawType !== 'uint256' || typeof entry.value !== 'string') return false;
    if (!/(tax|fee)/i.test(entry.name)) return false;
    const numeric = Number(entry.value);
    return Number.isFinite(numeric) && numeric > 1000 && numeric <= 10_000;
  });
  if (elevatedTax) {
    const numeric = Number(elevatedTax.value);
    add({
      id: 'TAX_READOUT_HIGH',
      category: 'TRADING_TAX',
      severity: numeric > 2500 ? 'MEDIUM' : 'INFO',
      confidence: 'MEDIUM',
      title: `${elevatedTax.name} reads ${numeric} basis points`,
      description:
        'A tax or fee getter returns a high value. The value is in basis points if the contract follows the common convention, which is an assumption.',
      evidence: [`${elevatedTax.name}() = ${String(elevatedTax.value)}`],
      recommendation: 'Compare the readout with the measured trade tax.',
    });
  }

}
function capabilitySeverity(
  rule: (typeof CAPABILITY_RULES)[number],
  privileges: PrivilegeFacts,
  contract: ContractFacts,
  historicalHead: number | null,
): { severity: Finding['severity']; adjusted: boolean; reason: string } {
  if (rule.key === 'RESTORE_OWNER') {
    return { severity: rule.severity, adjusted: false, reason: '' };
  }
  if (rule.key === 'UPGRADE') {
    if (contract.proxy.adminKind === 'EOA') {
      return { severity: 'HIGH', adjusted: false, reason: '' };
    }
    return {
      severity: rule.severity === 'HIGH' ? 'MEDIUM' : rule.severity,
      adjusted: rule.severity === 'HIGH',
      reason: 'The upgrade authority is a contract or an unknown slot, not a single wallet.',
    };
  }
  if (privileges.ownerKind === 'ZERO' || privileges.ownerKind === 'DEAD') {
    return {
      severity: 'INFO',
      adjusted: rule.severity !== 'INFO',
      reason: 'Ownership is renounced, so an owner-only path should not be usable.',
    };
  }
  if (rule.key === 'CHANGE_TAXES') {
    const bound = contract.source?.maxFeeLiteralBps ?? null;
    if (bound !== null && bound >= 5000) {
      return {
        severity: 'HIGH',
        adjusted: true,
        reason: `The source allows a tax up to ${(bound / 100).toFixed(2)}%, which can make an exit unprofitable.`,
      };
    }
    if (bound !== null && bound <= 1000) {
      return {
        severity: 'INFO',
        adjusted: true,
        reason: `The source caps the tax at ${(bound / 100).toFixed(2)}%.`,
      };
    }
    if (bound !== null) {
      return {
        severity: 'MEDIUM',
        adjusted: true,
        reason: `The source caps the tax at ${(bound / 100).toFixed(2)}%, but the cap is still high.`,
      };
    }
    return { severity: rule.severity, adjusted: false, reason: '' };
  }
  if (privileges.ownerKind === 'CONTRACT' && (rule.severity === 'HIGH' || rule.severity === 'MEDIUM')) {
    return {
      severity: rule.severity === 'HIGH' ? 'MEDIUM' : 'INFO',
      adjusted: true,
      reason: 'Severity lowered because the owner is a contract, which is often a multisig or timelock.',
    };
  }
  const ageDays = contract.creation.tokenAgeDays;
  const scanBlock = contract.creation.blockNumber !== null ? contract.creation.blockNumber : null;
  // A public RPC often cannot return the timestamp of an old block. Block
  // distance is a reliable fallback: 2,000,000 blocks is about nine months.
  const ageBlocks = scanBlock !== null && historicalHead !== null ? historicalHead - scanBlock : null;
  const mature =
    (ageDays !== null && ageDays > 365) || (ageBlocks !== null && ageBlocks > 2_000_000);
  if (
    contract.verification.status === 'VERIFIED' &&
    mature &&
    (rule.severity === 'HIGH' || rule.severity === 'MEDIUM')
  ) {
    return {
      severity: rule.severity === 'HIGH' ? 'MEDIUM' : 'INFO',
      adjusted: true,
      reason: 'Severity lowered because the verified contract has been live for more than a year.',
    };
  }
  return { severity: rule.severity, adjusted: false, reason: '' };
}

function hasSensitiveCapability(privileges: PrivilegeFacts): boolean {
  const keys: Array<keyof PrivilegeFacts['capabilities']> = [
    'MINT',
    'BLACKLIST',
    'MUTATE_BALANCES',
    'CHANGE_TAXES',
    'UPGRADE',
    'RESTORE_OWNER',
  ];
  return keys.some((key) => privileges.capabilities[key].present);
}
