import type {
  Confidence,
  ContractFacts,
  Finding,
  PrivilegeFacts,
  ScannerFacts,
  SimulationFacts,
} from '../types.js';
import { formatPercent, formatUsd, maxOf } from '../utils/index.js';

export type FindingInputs = ScannerFacts;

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

export function buildFindings(inputs: FindingInputs): Finding[] {
  const findings: Finding[] = [];
  const add = (finding: Finding): void => {
    findings.push(finding);
  };

  const { simulation, privileges, contract, holders, liquidity } = inputs;
  const simulationConfidence: Confidence = simulation.mode === 'FORK' ? 'HIGH' : 'MEDIUM';

  // ---------------------------------------------------------------- honeypot
  if (simulation.honeypot === true) {
    add({
      id: 'HONEYPOT_CONFIRMED',
      category: 'HONEYPOT',
      severity: 'CRITICAL',
      confidence: simulationConfidence,
      title: 'Honeypot: the token can be bought but not sold',
      description:
        'A complete buy, approve, transfer and sell cycle was executed. The buy succeeded and the sell failed. Tokens bought through this pool cannot be converted back to ETH.',
      evidence: [
        `Buy: ${simulation.buy.ok ? 'succeeded' : 'failed'}`,
        `Sell: ${simulation.sell.ok ? 'succeeded' : 'failed'}${simulation.sell.error ? ` (${simulation.sell.error})` : ''}`,
        `Simulation mode: ${simulation.mode} at block ${simulation.simulatedAtBlock ?? 'unknown'}`,
      ],
      recommendation: 'Do not buy this token. A sell block is the defining feature of a honeypot.',
    });
  } else if (simulation.canBuy === false && simulation.status !== 'UNAVAILABLE') {
    add({
      id: 'BUY_BLOCKED',
      category: 'HONEYPOT',
      severity: 'HIGH',
      confidence: simulationConfidence,
      title: 'Buying through the main pool fails',
      description:
        'The simulation could not buy the token from the deepest pool. Trading may be disabled, the pool may be drained, or the router path may be blocked for new wallets.',
      evidence: [simulation.buy.error ?? 'The buy transaction reverted without a decoded reason.'],
      recommendation: 'Do not buy until you can reproduce a successful buy from a fresh wallet.',
    });
  }

  if (simulation.transfer.attempted && simulation.transfer.ok === false) {
    add({
      id: 'TRANSFER_BLOCKED',
      category: 'HONEYPOT',
      severity: 'HIGH',
      confidence: simulationConfidence,
      title: 'Plain wallet-to-wallet transfers fail',
      description:
        'The token was bought, but a transfer to another wallet failed. A token that blocks ordinary transfers cannot be used or sold normally.',
      evidence: [simulation.transfer.error ?? 'The transfer reverted without a decoded reason.'],
      recommendation: 'Do not buy a token that cannot be transferred between wallets.',
    });
  }

  if (simulation.errors.some((error) => /approv/i.test(error))) {
    add({
      id: 'APPROVE_BLOCKED',
      category: 'HONEYPOT',
      severity: 'MEDIUM',
      confidence: simulationConfidence,
      title: 'Router approval fails',
      description:
        'The token did not accept an allowance for the router. Without an allowance the token cannot be sold through a DEX.',
      evidence: simulation.errors.filter((error) => /approve/i.test(error)).slice(0, 3),
      recommendation: 'Check the approve function and any owner-only trading gate.',
    });
  }

  // --------------------------------------------------------------- taxes
  if (simulation.dynamicTax.detonated) {
    add({
      id: 'TAX_TIME_BOMB',
      category: 'TRADING_TAX',
      severity: 'CRITICAL',
      confidence: simulation.dynamicTax.probes.some((probe) => probe.canSell === false) ? 'HIGH' : 'MEDIUM',
      title: 'Tax time-bomb: selling stops after a block or time trigger',
      description:
        'The baseline sell worked. A later block or timestamp made the sell fail. This is a delayed trap, not a stable trading rule.',
      evidence: probeEvidence(simulation),
      recommendation: 'Do not buy a token whose sell path changes at a later block or time.',
    });
  } else if (simulation.dynamicTax.changed) {
    add({
      id: 'TAX_CHANGES_OVER_TIME',
      category: 'TRADING_TAX',
      severity: 'HIGH',
      confidence: simulation.dynamicTax.probes.length > 0 ? 'MEDIUM' : 'LOW',
      title: 'Trading tax changes with block or time',
      description:
        'The measured sell or buy tax was different in a later block or timestamp. Variable taxes make the quoted price unreliable and are a common exit-scam pattern.',
      evidence: probeEvidence(simulation),
      recommendation: 'Treat the current tax as temporary. Check the code for a block-number or timestamp trigger.',
    });
  }

  const sellTax = maxOf([simulation.sell.taxBps, simulation.dynamicTax.maxSellTaxBps]);
  if (sellTax !== null) {
    const severity = taxSeverity(sellTax, 'sell');
    if (severity) {
      add({
        id: 'SELL_TAX',
        category: 'TRADING_TAX',
        severity,
        confidence: simulationConfidence,
        title: `Sell tax measured at ${(sellTax / 100).toFixed(2)}%`,
        description:
          'The sell returned less than the pool quote. The difference is taken on every exit and can make a profitable position impossible.',
        evidence: taxEvidence(simulation, 'sell', sellTax),
        recommendation: 'Compare the tax with the advertised fee and check whether the owner can raise it.',
      });
    }
  }

  const buyTax = maxOf([simulation.buy.taxBps, simulation.dynamicTax.maxBuyTaxBps]);
  if (buyTax !== null) {
    const severity = taxSeverity(buyTax, 'buy');
    if (severity) {
      add({
        id: 'BUY_TAX',
        category: 'TRADING_TAX',
        severity,
        confidence: simulationConfidence,
        title: `Buy tax measured at ${(buyTax / 100).toFixed(2)}%`,
        description: 'The buy delivered fewer tokens than the pool quote. The difference is taken on entry.',
        evidence: taxEvidence(simulation, 'buy', buyTax),
        recommendation: 'Check whether the buy tax is bounded in the code.',
      });
    }
  }

  if (simulation.limits.maxTransactionDetected) {
    add({
      id: 'MAX_TRANSACTION_LIMIT',
      category: 'TRADING_LIMIT',
      severity: 'MEDIUM',
      confidence: 'HIGH',
      title: 'Maximum transaction size is enforced',
      description:
        'A larger test trade reverted with a limit message. A low cap can stop large wallets from exiting in one transaction.',
      evidence: simulation.limits.reasons.slice(0, 4),
      recommendation: 'Check the cap against the pool size before you size a position.',
    });
  }

  if (simulation.limits.maxWalletDetected) {
    add({
      id: 'MAX_WALLET_LIMIT',
      category: 'TRADING_LIMIT',
      severity: 'MEDIUM',
      confidence: 'HIGH',
      title: 'Maximum wallet size is enforced',
      description:
        'A test trade reverted with a wallet-size limit message. A holder above the cap can be forced to sell in small pieces or not at all.',
      evidence: simulation.limits.reasons.slice(0, 4),
      recommendation: 'Check the cap and whether the owner can lower it later.',
    });
  }

  if (simulation.cooldown.detected) {
    add({
      id: 'SELL_COOLDOWN',
      category: 'TRADING_LIMIT',
      severity: 'HIGH',
      confidence: 'HIGH',
      title: 'A second sell is blocked',
      description:
        'A repeat sell from the same wallet reverted. Cooldown guards trap wallets that try to exit quickly and are used to slow down detected bots and real holders alike.',
      evidence: simulation.cooldown.reasons.slice(0, 3),
      recommendation: 'Test your own exit path. Treat fast exits as unreliable.',
    });
  }

  if (simulation.roundTripLossBps !== null && simulation.roundTripLossBps >= 3000 && sellTax === null) {
    add({
      id: 'ROUND_TRIP_LOSS',
      category: 'TRADING_TAX',
      severity: 'MEDIUM',
      confidence: simulationConfidence,
      title: `A round trip loses ${(simulation.roundTripLossBps / 100).toFixed(2)}%`,
      description: 'Buying and immediately selling returned much less ETH than it cost.',
      evidence: [`Round-trip loss: ${(simulation.roundTripLossBps / 100).toFixed(2)}%`],
      recommendation: 'Check fees, price impact and the pool depth.',
    });
  }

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

  // --------------------------------------------------------------- holders
  const top10 = holders.concentration.top10ExcludingPoolsAndBurnsPercent;
  if (holders.coverage !== 'unavailable' && top10 > 0) {
    const severity = top10 >= 90 ? 'HIGH' : top10 >= 70 ? 'MEDIUM' : top10 >= 50 ? 'INFO' : null;
    if (severity) {
      add({
        id: 'HOLDER_CONCENTRATION',
        category: 'HOLDERS',
        severity,
        confidence: holders.coverage === 'full' ? 'HIGH' : 'MEDIUM',
        title: `Top 10 wallets hold ${formatPercent(top10)} of circulating supply`,
        description:
          'Concentrated supply lets a small group sell into the pool at once. Pools and burn addresses are excluded from this figure.',
        evidence: [
          `Top 10 of total supply: ${formatPercent(holders.concentration.top10PercentOfTotal)}`,
          `Top 10 of circulating supply: ${formatPercent(holders.concentration.top10PercentOfCirculating)}`,
          `Unlabelled top 10 share: ${formatPercent(holders.concentration.unlabeledTop10Percent)}`,
        ],
        recommendation: 'Check whether the largest wallets are locked, vested or team-controlled.',
      });
    }
  }

  if (holders.concentration.unlabeledTop10Percent >= 50) {
    add({
      id: 'UNLABELED_TOP_HOLDERS',
      category: 'HOLDERS',
      severity: 'INFO',
      confidence: 'MEDIUM',
      title: 'Most top holders are unlabelled',
      description:
        'The indexer could not label the largest wallets. They may be insiders, but the data does not prove it.',
      evidence: [`Unlabelled share: ${formatPercent(holders.concentration.unlabeledTop10Percent)}`],
      recommendation: 'Trace the largest wallets before you buy.',
    });
  }

  // --------------------------------------------------------------- liquidity
  const liquidityDisabled = liquidity.limitations.some((value) => /disabled by the caller/i.test(value));
  if (liquidity.pools.length === 0 && !liquidityDisabled) {
    add({
      id: 'NO_LIQUIDITY',
      category: 'LIQUIDITY',
      severity: 'CRITICAL',
      confidence: 'HIGH',
      title: 'No DEX liquidity was found',
      description:
        'No pool was found on the configured factories for WETH, USDC, USDT or DAI. A token with no pool cannot be bought or sold through a DEX.',
      evidence: liquidity.limitations.slice(0, 3),
      recommendation: 'Do not buy. There is no market to exit into.',
    });
  } else {
    const usd = liquidity.totalLiquidityUsd;
    if (usd !== null && usd < 50_000) {
      const severity = usd < 1_000 ? 'HIGH' : usd < 10_000 ? 'MEDIUM' : 'INFO';
      add({
        id: 'THIN_LIQUIDITY',
        category: 'LIQUIDITY',
        severity,
        confidence: 'MEDIUM',
        title: `Total DEX liquidity is about ${formatUsd(usd)}`,
        description:
          'Thin liquidity means a small sell moves the price a lot. The quoted value of a position can drop sharply on exit.',
        evidence: [`Pools found: ${liquidity.pools.length}`, `Total liquidity: ${formatUsd(usd)}`],
        recommendation: 'Size the position against the pool, not the market cap.',
      });
    }

    const primary = liquidity.primary;
    if (primary?.version === 'v2' && primary.lpBurnedPercent !== null && primary.lpLockedPercent !== null) {
      const secured = primary.lpBurnedPercent + primary.lpLockedPercent;
      const escrow = primary.lpHolders.find(
        (holder) => holder.address.toLowerCase() === contract.address.toLowerCase(),
      );
      if (secured < 50) {
        if (escrow && escrow.percent >= 50) {
          // LP inside the token contract is not a single wallet and cannot be
          // pulled from outside unless that contract exposes a sweep path.
          const sweepFunctions = contract.functions
            .filter((fn) => fn.stateMutability !== 'view' && fn.stateMutability !== 'pure')
            .filter((fn) => movesTokens(fn.name ?? '', fn.signature ?? ''))
            .map((fn) => fn.signature ?? fn.name ?? fn.selector);
          add({
            id: 'LP_HELD_BY_TOKEN_CONTRACT',
            category: 'LIQUIDITY',
            severity: sweepFunctions.length > 0 ? 'HIGH' : 'INFO',
            confidence: 'MEDIUM',
            title: `The token contract holds ${formatPercent(escrow.percent)} of the main LP`,
            description:
              'The LP tokens sit in the token contract itself. They cannot be withdrawn by an ordinary wallet, but a sweep, rescue or migration function could move them.',
            evidence: [
              `Pool: ${primary.dex} ${primary.address}`,
              `Token contract LP balance: ${escrow.balance}`,
              `Burned: ${formatPercent(primary.lpBurnedPercent)}`,
              `Tagged locked: ${formatPercent(primary.lpLockedPercent)}`,
              ...(sweepFunctions.length > 0
                ? [`Possible sweep entry points: ${sweepFunctions.slice(0, 6).join(', ')}`]
                : ['No sweep-like function was found in the ABI.']),
            ],
            recommendation:
              'Read the verified source for a sweep, rescue or migration path before you treat this LP as locked.',
          });
        } else {
          add({
            id: 'LP_NOT_LOCKED',
            category: 'LIQUIDITY',
            severity: secured < 10 ? 'HIGH' : 'MEDIUM',
            confidence: 'MEDIUM',
            title: `Only ${formatPercent(secured)} of the main LP is burned or locked`,
            description:
              'Unlocked LP tokens can be removed by their holder, which drains the pool and leaves buyers unable to sell.',
            evidence: [
              `Pool: ${primary.dex} ${primary.address}`,
              `Burned: ${formatPercent(primary.lpBurnedPercent)}`,
              `Locked: ${formatPercent(primary.lpLockedPercent)}`,
            ],
            recommendation: 'Check who holds the remaining LP and whether it is locked by a contract you trust.',
          });
        }
      }
    }
  }

  // --------------------------------------------------------------- data quality
  if (simulation.status !== 'COMPLETED') {
    add({
      id: 'SIMULATION_UNAVAILABLE',
      category: 'DATA_QUALITY',
      severity: 'INFO',
      confidence: 'HIGH',
      title: 'Trade simulation is incomplete',
      description:
        'The engine could not run a full buy and sell cycle. Honeypot and tax findings are therefore based on static evidence only.',
      evidence: simulation.errors.slice(0, 3),
      recommendation: 'Run the scan with an archive RPC or with an Anvil fork for a live trade test.',
    });
  }

  if (holders.coverage === 'partial') {
    add({
      id: 'HOLDER_DATA_PARTIAL',
      category: 'DATA_QUALITY',
      severity: 'INFO',
      confidence: 'HIGH',
      title: 'Holder data is partial',
      description: 'The holder list or the transfer-log scan did not cover the full history.',
      evidence: holders.limitations.slice(0, 3),
      recommendation: 'Use an indexer with full history before you trust the concentration numbers.',
    });
  }

  return sortFindings(findings);
}

function taxSeverity(bps: number, side: 'buy' | 'sell'): Finding['severity'] | null {
  if (side === 'sell') {
    if (bps >= 5000) return 'CRITICAL';
    if (bps >= 2000) return 'HIGH';
    if (bps >= 1000) return 'MEDIUM';
    if (bps >= 500) return 'INFO';
    return null;
  }
  if (bps >= 5000) return 'HIGH';
  if (bps >= 2000) return 'MEDIUM';
  if (bps >= 1000) return 'INFO';
  return null;
}

/** Evidence must match the number in the title. If the highest tax came from a
 * deep probe, cite that probe; the baseline leg has different outputs. */
function taxEvidence(
  simulation: SimulationFacts,
  side: 'buy' | 'sell',
  measuredBps: number,
): string[] {
  const leg = side === 'sell' ? simulation.sell : simulation.buy;
  if (leg.taxBps === measuredBps) {
    return [
      `Expected ${side} output: ${leg.expectedOut ?? 'unknown'}`,
      `Actual ${side} output: ${leg.actualOut ?? 'unknown'}`,
      `Measured tax: ${(measuredBps / 100).toFixed(2)}% at the baseline block`,
    ];
  }
  const probes = simulation.dynamicTax.probes.filter((probe) =>
    side === 'sell' ? probe.sellTaxBps === measuredBps : probe.buyTaxBps === measuredBps,
  );
  const probe = probes[probes.length - 1];
  const when = probe
    ? [
        probe.offsetBlocks > 0 ? `+${probe.offsetBlocks} blocks` : null,
        probe.offsetSeconds > 0 ? `+${probe.offsetSeconds}s` : null,
      ]
        .filter(Boolean)
        .join(' / ') || 'baseline block'
    : 'a deep probe';
  const baseline = side === 'sell' ? simulation.sell.taxBps : simulation.buy.taxBps;
  return [
    `Highest measured ${side} tax: ${(measuredBps / 100).toFixed(2)}% at ${when}`,
    `Baseline ${side} tax: ${baseline === null ? 'unknown' : `${(baseline / 100).toFixed(2)}%`}`,
    `At ${when}: buy ${formatBps(probe?.buyTaxBps ?? null)}, sell ${formatBps(probe?.sellTaxBps ?? null)}`,
  ];
}

function probeEvidence(simulation: SimulationFacts): string[] {
  const evidence = simulation.dynamicTax.probes
    .slice(0, 6)
    .map((probe) => {
      const when = [
        probe.offsetBlocks > 0 ? `+${probe.offsetBlocks} blocks` : null,
        probe.offsetSeconds > 0 ? `+${probe.offsetSeconds}s` : null,
      ]
        .filter(Boolean)
        .join(' / ');
      return `${when || 'baseline'}: buy ${formatBps(probe.buyTaxBps)}, sell ${formatBps(probe.sellTaxBps)}, can sell ${probe.canSell === null ? 'unknown' : probe.canSell ? 'yes' : 'no'}`;
    });
  if (simulation.dynamicTax.baselineSellTaxBps !== null) {
    evidence.unshift(`Baseline sell tax: ${(simulation.dynamicTax.baselineSellTaxBps / 100).toFixed(2)}%`);
  }
  return evidence;
}

function formatBps(value: number | null): string {
  return value === null ? 'unknown' : `${(value / 100).toFixed(2)}%`;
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

/** A generic user withdraw() is not a token sweep. Require a token-related
 * name or an address parameter before treating a function as a sweep path. */
function movesTokens(name: string, signature: string): boolean {
  if (/(rescue|sweep|recover|migrate|emergency|skim)/i.test(name)) return true;
  if (/save/i.test(name) && /token/i.test(name)) return true;
  if (/withdraw/i.test(name)) return /token/i.test(name) || /address/i.test(signature);
  return false;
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

const SEVERITY_RANK: Record<Finding['severity'], number> = {
  CRITICAL: 0,
  HIGH: 1,
  MEDIUM: 2,
  INFO: 3,
};

export function sortFindings(findings: Finding[]): Finding[] {
  return [...findings].sort((a, b) => {
    const severity = SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity];
    if (severity !== 0) return severity;
    return a.id.localeCompare(b.id);
  });
}
