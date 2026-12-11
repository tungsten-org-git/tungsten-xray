import { describe, expect, it } from 'vitest';
import { analyzeSource } from '../../src/analysis/source.js';

function analyze(source: string, contractName: string | null = null) {
  return analyzeSource({
    sources: { 'Token.sol': source },
    contractName,
    compilerVersion: '0.8.26',
  });
}

const CHAIN_ID = `
pragma solidity ^0.8.26;
contract ChainIdToken {
    function _chainId() internal pure returns (uint256 chainId) {
        assembly { chainId := chainid() }
    }
}
`;

describe('source analysis: assembly calls', () => {
  it('does not treat chainid() assembly as an external call', () => {
    const facts = analyze(CHAIN_ID);
    const kinds = facts.dangerousCalls.map((danger) => danger.kind);

    expect(facts.parsed).toBe(true);
    expect(kinds).toContain('ASSEMBLY');
    expect(kinds).not.toContain('LOW_LEVEL_CALL');
    expect(kinds).not.toContain('DELEGATECALL');
  });

  it('flags a real low-level call in assembly', () => {
    const facts = analyze(`
pragma solidity ^0.8.26;
contract Sweeper {
    function sweep(address target) external {
        assembly {
            let ok := call(gas(), target, 0, 0, 0, 0, 0)
        }
    }
}
`);
    const call = facts.dangerousCalls.find((danger) => danger.kind === 'LOW_LEVEL_CALL');
    expect(call?.function).toBe('sweep');
    expect(facts.dangerousCalls.some((danger) => danger.kind === 'DELEGATECALL')).toBe(false);
  });

  it('flags delegatecall and selfdestruct in assembly', () => {
    const facts = analyze(`
pragma solidity ^0.8.26;
contract Dangerous {
    function run(address target) external {
        assembly {
            let ok := delegatecall(gas(), target, 0, 0, 0, 0)
            selfdestruct(target)
        }
    }
}
`);
    const kinds = facts.dangerousCalls.map((danger) => danger.kind);
    expect(kinds).toContain('DELEGATECALL');
    expect(kinds).toContain('SELFDESTRUCT');
  });
});

describe('source analysis: transfer guards', () => {
  it('reads blacklist checks from a transfer modifier', () => {
    const facts = analyze(`
pragma solidity ^0.8.26;
contract GuardedToken {
    mapping(address => bool) public blacklist;

    modifier notBlacklisted(address account) {
        require(!blacklist[account], "blacklisted");
        _;
    }

    function transfer(address to, uint256 amount) external notBlacklisted(msg.sender) returns (bool) {
        return true;
    }
}
`);
    const guard = facts.transferGuards.find((entry) => entry.kind === 'BLACKLIST');
    expect(facts.hasBlacklistLogic).toBe(true);
    expect(guard?.function).toBe('transfer');
    expect(guard?.detail).toMatch(/notBlacklisted/);
  });

  it('does not treat a launch flag without a transfer check as a trading gate', () => {
    const facts = analyze(`
pragma solidity ^0.8.26;
contract LaunchedToken {
    bool public launchOpen = true;

    function transfer(address to, uint256 amount) external returns (bool) {
        return true;
    }
}
`);
    expect(facts.hasTradingGate).toBe(false);
    expect(facts.transferGuards.some((guard) => guard.kind === 'TRADING_DISABLED')).toBe(false);
  });

  it('reads maximum transaction limits from a modifier name', () => {
    const facts = analyze(`
pragma solidity ^0.8.26;
contract LimitedToken {
    uint256 public maxTxAmount = 10 ether;

    modifier limitTx(uint256 amount) {
        require(amount <= maxTxAmount, "MAX_TX_EXCEEDED");
        _;
    }

    function transfer(address to, uint256 amount) external limitTx(amount) returns (bool) {
        return true;
    }
}
`);
    const guard = facts.transferGuards.find((entry) => entry.kind === 'MAX_TRANSACTION');
    expect(guard?.detail).toMatch(/limitTx|maxTxAmount/);
  });
});

describe('source analysis: privilege detection', () => {
  const PRIVILEGED = `
pragma solidity ^0.8.26;
contract Privileged {
    uint256 public tax;
    address public owner;
    uint256 public totalSupply;

    function initialize(uint256 initialTax) external {
        tax = initialTax;
    }

    function setTaxes(uint256 newTax) external {
        require(newTax <= 2500, "tax too high");
        tax = newTax;
    }

    function mint(address to, uint256 amount) external {
        totalSupply += amount;
    }

    function burn(uint256 amount) external {
        totalSupply -= amount;
    }

    function _mint(address to, uint256 amount) internal {
        totalSupply += amount;
    }

    function restoreOwner(address newOwner) external {
        owner = newOwner;
    }
}
`;

  it('does not flag a one-time initializer as an unguarded mutator', () => {
    const facts = analyze(PRIVILEGED);
    expect(facts.unguardedPrivilegedFunctions).toContain('setTaxes');
    expect(facts.unguardedPrivilegedFunctions).not.toContain('initialize');
  });

  it('finds a fake-renouncement restore function', () => {
    const facts = analyze(PRIVILEGED);
    expect(facts.ownerRestoreFunctions).toContain('restoreOwner');
  });

  it('ignores a restore path that only the owner can call after renouncement', () => {
    const facts = analyze(`
pragma solidity ^0.8.26;
contract GuardedRestore {
    address public owner;
    modifier onlyOwner() { require(msg.sender == owner, "not owner"); _; }
    function restoreOwner(address next) external onlyOwner { owner = next; }
}
`);
    expect(facts.ownerRestoreFunctions).toEqual([]);
  });

  it('does not count burn or internal mint helpers as public mint functions', () => {
    const facts = analyze(PRIVILEGED);
    expect(facts.mintFunctions).toEqual(['mint']);
  });

  it('records the hard tax bound from a require statement', () => {
    const facts = analyze(PRIVILEGED);
    expect(facts.maxFeeLiteralBps).toBe(2500);
  });

  it('does not treat a basis-point denominator as a tax bound', () => {
    const facts = analyze(`
pragma solidity ^0.8.26;
contract BoundedTax {
    uint256 public tax;
    function setTaxes(uint256 nextTax) external {
        require(nextTax <= 2500, "cap");
        tax = (nextTax * 10_000) / 10_000;
    }
}
`);
    expect(facts.maxFeeLiteralBps).toBe(2500);
  });

  it('returns an empty, honest result for unparsable source', () => {
    const facts = analyze('contract broken {');
    expect(facts.parsed).toBe(false);
    expect(facts.notes.length).toBeGreaterThan(0);
    expect(facts.unguardedPrivilegedFunctions).toEqual([]);
  });
});
