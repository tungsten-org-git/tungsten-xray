import type { AddFinding, FindingInputs } from './types.js';

export function addContractFindings(inputs: FindingInputs, add: AddFinding): void {
  const { contract } = inputs;
  // --------------------------------------------------------------- proxy
  if (contract.proxy.isProxy && contract.proxy.upgradeFunctions.length > 0) {
    add({
      id: 'PROXY_UPGRADEABLE',
      category: 'PROXY',
      severity: contract.proxy.adminKind === 'EOA' ? 'HIGH' : 'MEDIUM',
      confidence: 'HIGH',
      title: 'The token is an upgradeable proxy',
      description:
        'The token delegates to an implementation that can be replaced. All rules, including taxes and transfer checks, can change after an upgrade.',
      evidence: [
        `Pattern: ${contract.proxy.pattern}`,
        `Implementation: ${contract.proxy.implementation ?? 'unknown'}`,
        `Upgrade entry points: ${contract.proxy.upgradeFunctions.join(', ')}`,
      ],
      recommendation: 'Identify the upgrade admin. A timelock or multisig is safer than a single key.',
    });
  }

  if (contract.proxy.isProxy && contract.proxy.adminKind === 'EOA') {
    add({
      id: 'PROXY_ADMIN_EOA',
      category: 'PROXY',
      severity: 'HIGH',
      confidence: 'HIGH',
      title: 'A single wallet can upgrade the proxy',
      description: 'The EIP-1967 admin slot points to an externally owned account. One key can replace the token logic.',
      evidence: [`Admin: ${contract.proxy.admin ?? 'unknown'}`],
      recommendation: 'Do not trust upgrade protection that depends on one private key.',
    });
  }

  if (contract.proxy.implementationHasSelfdestruct) {
    add({
      id: 'PROXY_IMPL_SELFDESTRUCT',
      category: 'PROXY',
      severity: 'CRITICAL',
      confidence: 'HIGH',
      title: 'The proxy implementation can self-destruct',
      description:
        'Implementation bytecode contains SELFDESTRUCT. If it becomes reachable, the token address stops working as a contract.',
      evidence: [`Implementation: ${contract.proxy.implementation ?? 'unknown'}`],
      recommendation: 'Do not hold the token while this path exists.',
    });
  }

  if (contract.proxy.isProxy && contract.verification.status !== 'VERIFIED') {
    add({
      id: 'PROXY_UNVERIFIED',
      category: 'PROXY',
      severity: 'MEDIUM',
      confidence: 'HIGH',
      title: 'The proxy implementation is not fully verified',
      description:
        'Source for the implementation behind the proxy was not verified. Static checks rely on bytecode and selectors only.',
      evidence: [`Verification status: ${contract.verification.status}`],
      recommendation: 'Treat unverified proxy logic as unknown.',
    });
  }

  // --------------------------------------------------------------- bytecode and verification
  if (contract.verification.status === 'UNVERIFIED') {
    add({
      id: 'CONTRACT_UNVERIFIED',
      category: 'VERIFICATION',
      severity: 'MEDIUM',
      confidence: 'HIGH',
      title: 'Contract source is not verified',
      description:
        'No provider returned verified Solidity source or a verified ABI. Hidden owner functions are easier to ship in unverified code.',
      evidence: contract.verification.notes.slice(0, 3),
      recommendation: 'Treat the code as unknown and rely on simulation results.',
    });
  } else if (contract.verification.status === 'PARTIAL') {
    add({
      id: 'CONTRACT_PARTIALLY_VERIFIED',
      category: 'VERIFICATION',
      severity: 'INFO',
      confidence: 'HIGH',
      title: 'Contract verification is partial',
      description: 'An ABI or a source file was available, but not a full verified match.',
      evidence: contract.verification.notes.slice(0, 3),
      recommendation: 'Confirm the deployed bytecode against the published source.',
    });
  }

  if (contract.hiddenPrivilegedSelectors.length > 0) {
    add({
      id: 'HIDDEN_PRIVILEGED_SELECTORS',
      category: 'VERIFICATION',
      severity: 'HIGH',
      confidence: 'MEDIUM',
      title: 'Privileged selectors are missing from the verified ABI',
      description:
        'Bytecode dispatch contains sensitive selectors that the published ABI does not document. Undocumented owner functions are a common rug pattern.',
      evidence: contract.hiddenPrivilegedSelectors
        .slice(0, 6)
        .map((fn) => `${fn.selector} ${fn.signature ?? '(unknown signature)'}`),
      recommendation: 'Do not trust the published ABI. Assume the hidden functions are callable.',
    });
  }

  if (contract.bytecode.hasSelfdestruct && !contract.proxy.isProxy) {
    add({
      id: 'BYTECODE_SELFDESTRUCT',
      category: 'EXTERNAL_CALL',
      severity: 'HIGH',
      confidence: 'MEDIUM',
      title: 'Bytecode contains SELFDESTRUCT',
      description: 'The contract can remove its own code if the path is reachable.',
      evidence: [`Code size: ${contract.bytecode.codeSize} bytes`],
      recommendation: 'Check the verified source for a guarded self-destruct path.',
    });
  }

  if (contract.bytecode.usesOrigin) {
    add({
      id: 'USES_TX_ORIGIN',
      category: 'EXTERNAL_CALL',
      severity: 'MEDIUM',
      confidence: 'HIGH',
      title: 'Contract reads tx.origin',
      description:
        'tx.origin checks are fragile and can be abused by phishing contracts. They are also used by anti-bot traps.',
      evidence: ['ORIGIN opcode found in runtime bytecode'],
      recommendation: 'Review the tx.origin branch in source.',
    });
  }

  if (contract.bytecode.hasDelegatecall && !contract.proxy.isProxy) {
    add({
      id: 'BYTECODE_DELEGATECALL',
      category: 'EXTERNAL_CALL',
      severity: 'MEDIUM',
      confidence: 'MEDIUM',
      title: 'Non-proxy contract uses DELEGATECALL',
      description: 'DELEGATECALL lets external code write this contract storage.',
      evidence: ['DELEGATECALL opcode found in runtime bytecode'],
      recommendation: 'Check what the delegate target is and who can change it.',
    });
  }

  if (contract.bytecode.usesBlockNumber || contract.bytecode.usesBlockTimestamp) {
    add({
      id: 'BLOCK_DEPENDENT_LOGIC',
      category: 'TRADING_LIMIT',
      severity: 'INFO',
      confidence: 'HIGH',
      title: 'Logic depends on block number or timestamp',
      description:
        'The contract reads block.number or block.timestamp. Time-based rules can start a tax, a limit or a sell block later.',
      evidence: [
        contract.bytecode.usesBlockNumber ? 'NUMBER opcode found' : '',
        contract.bytecode.usesBlockTimestamp ? 'TIMESTAMP opcode found' : '',
      ].filter(Boolean),
      recommendation: 'Compare the current block with any launch or activation constant in source.',
    });
  }

}
