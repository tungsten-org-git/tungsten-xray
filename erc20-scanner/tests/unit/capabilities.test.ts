import { describe, expect, it } from 'vitest';
import { buildCapabilities } from '../../src/analysis/state.js';
import type { FunctionInfo, ProxyFacts, SourceFacts } from '../../src/types.js';

const NO_PROXY: ProxyFacts = {
  isProxy: false,
  pattern: 'NONE',
  implementation: null,
  implementationChain: [],
  admin: null,
  adminKind: 'UNKNOWN',
  adminOwner: null,
  beacon: null,
  upgradeFunctions: [],
  implementationHasSelfdestruct: false,
  implementationHasDelegatecall: false,
  notes: [],
};

function source(overrides: Partial<SourceFacts> = {}): SourceFacts {
  return {
    parsed: true,
    contractNames: ['Token'],
    inheritedContracts: [],
    fileCount: 1,
    compilerVersion: '0.8.26',
    stateVariables: [],
    sensitiveVariables: [],
    writes: [],
    unguardedPrivilegedFunctions: [],
    ownerWriteFunctions: [],
    ownerRestoreFunctions: [],
    mintFunctions: [],
    dangerousCalls: [],
    transferGuards: [],
    taxMutations: [],
    maxFeeLiteralBps: null,
    hasBlacklistLogic: false,
    hasCooldownLogic: false,
    hasTradingGate: false,
    notes: [],
    ...overrides,
  };
}

function fn(overrides: Partial<FunctionInfo>): FunctionInfo {
  return {
    selector: '0x12345678',
    signature: 'setTaxes(uint256)',
    name: 'setTaxes',
    category: 'TAX',
    source: 'abi',
    stateMutability: 'nonpayable',
    documentedInAbi: true,
    discoveredInBytecode: true,
    ...overrides,
  };
}

describe('capability mapping', () => {
  it('does not turn an unguarded tax setter into a balance rewrite', () => {
    const capabilities = buildCapabilities(
      [],
      source({
        unguardedPrivilegedFunctions: ['setTaxes'],
        taxMutations: ['setTaxes'],
        writes: [{ variable: 'tax', functions: ['setTaxes'] }],
      }),
      NO_PROXY,
    );
    expect(capabilities.CHANGE_TAXES.present).toBe(true);
    expect(capabilities.MUTATE_BALANCES.present).toBe(false);
  });

  it('maps an unguarded balance writer to MUTATE_BALANCES', () => {
    const capabilities = buildCapabilities(
      [],
      source({
        unguardedPrivilegedFunctions: ['forceTransfer'],
        writes: [{ variable: '_balances', functions: ['forceTransfer'] }],
      }),
      NO_PROXY,
    );
    expect(capabilities.MUTATE_BALANCES.present).toBe(true);
    expect(capabilities.MUTATE_BALANCES.functions).toEqual(['forceTransfer']);
  });

  it('merges a bare source name into the matching ABI signature', () => {
    const capabilities = buildCapabilities(
      [
        fn({
          selector: '0x40c10f19',
          signature: 'mint(address,uint256)',
          name: 'mint',
          category: 'MINT',
        }),
      ],
      source({ mintFunctions: ['mint'] }),
      NO_PROXY,
    );
    expect(capabilities.MINT.functions).toEqual(['mint(address,uint256)']);
  });

  it('does not add the transfer guard as a blacklist entry point when the ABI has one', () => {
    const capabilities = buildCapabilities(
      [
        fn({
          selector: '0xf9f92be4',
          signature: 'blacklist(address)',
          name: 'blacklist',
          category: 'BLACKLIST',
        }),
      ],
      source({
        hasBlacklistLogic: true,
        transferGuards: [
          { kind: 'BLACKLIST', function: 'transfer', detail: 'transfer path uses notBlacklisted' },
        ],
      }),
      NO_PROXY,
    );
    expect(capabilities.BLACKLIST.functions).toEqual(['blacklist(address)']);
    expect(capabilities.BLACKLIST.detail).toMatch(/notBlacklisted/);
  });
});
