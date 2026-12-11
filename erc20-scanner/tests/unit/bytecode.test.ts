import { describe, expect, it } from 'vitest';
import { analyzeBytecode, scanOpcodes, stripSolidityMetadata } from '../../src/evm/bytecode.js';
import { decodeRevertData } from '../../src/errors.js';
import type { Hex } from '../../src/types.js';

describe('bytecode analysis', () => {
  it('handles empty code', () => {
    const facts = analyzeBytecode('0x');
    expect(facts.codeSize).toBe(0);
    expect(facts.selectors).toEqual([]);
    expect(facts.hasSelfdestruct).toBe(false);
  });

  it('detects dangerous opcodes', () => {
    // PUSH1 0, SELFDESTRUCT, ORIGIN, TIMESTAMP, NUMBER, DELEGATECALL
    const code: Hex = '0x6000ff324243f4';
    const scan = scanOpcodes(code);
    expect(scan.hasSelfdestruct).toBe(true);
    expect(scan.usesOrigin).toBe(true);
    expect(scan.usesBlockTimestamp).toBe(true);
    expect(scan.usesBlockNumber).toBe(true);
    expect(scan.hasDelegatecall).toBe(true);
  });

  it('extracts selectors that are compared with EQ', () => {
    // PUSH4 a9059cbb (transfer), EQ, PUSH4 095ea7b3 (approve), MSTORE (no EQ)
    const code: Hex = '0x63a9059cbb1463095ea7b352';
    const scan = scanOpcodes(code);
    expect(scan.selectors).toContain('0xa9059cbb');
    expect(scan.selectors).not.toContain('0x095ea7b3');
  });

  it('does not treat PUSH data as an opcode', () => {
    // PUSH1 0xff must not set SELFDESTRUCT.
    const scan = scanOpcodes('0x60ff00');
    expect(scan.hasSelfdestruct).toBe(false);
  });

  it('detects an EIP-1167 minimal proxy and its implementation', () => {
    const implementation = '1111111111111111111111111111111111111111';
    const code = `0x363d3d373d3d3d363d73${implementation}5af43d82803e903d91602b57fd5bf3` as Hex;
    const facts = analyzeBytecode(code);
    expect(facts.minimalProxy).toBe(true);
    expect(facts.minimalProxyImplementation?.toLowerCase()).toBe(`0x${implementation}`);
  });

  it('strips Solidity CBOR metadata only when it is valid', () => {
    // CBOR map header 0xa1 followed by an ipfs marker, then the 2-byte length.
    const metadata = `a1${Buffer.from('ipfs-qm-hash-placeholder').toString('hex')}`;
    const length = metadata.length / 2;
    const runtime = '60006000';
    const code = `0x${runtime}${metadata}${length.toString(16).padStart(4, '0')}` as Hex;
    const stripped = stripSolidityMetadata(code);
    expect(stripped.metadataBytes).toBe(length + 2);
    expect(stripped.runtime).toBe(`0x${runtime}`);

    const plain = stripSolidityMetadata('0x60006000');
    expect(plain.metadataBytes).toBe(0);
    expect(plain.runtime).toBe('0x60006000');
  });
});

describe('revert decoding', () => {
  it('decodes Error(string)', () => {
    const reason = 'HONEYPOT_SELL_BLOCKED';
    const encoded = Buffer.from(reason, 'utf8').toString('hex');
    const data =
      `0x08c379a0${'0'.repeat(62)}20${reason.length.toString(16).padStart(64, '0')}${encoded}` as Hex;
    expect(decodeRevertData(data)).toBe(reason);
  });

  it('decodes a panic code', () => {
    const data = `0x4e487b71${'0'.repeat(62)}11` as Hex;
    expect(decodeRevertData(data)).toBe('panic(0x11)');
  });

  it('handles empty revert data', () => {
    expect(decodeRevertData(null)).toContain('no revert data');
    expect(decodeRevertData('0x')).toContain('no revert data');
  });
});
