import { randomBytes } from 'node:crypto';
import { getAddress, isAddress } from 'viem';
import type { Address } from 'viem';
import { ZERO_ADDRESS } from '../config.js';

export function shortAddress(address: string, head = 6, tail = 4): string {
  if (address.length <= head + tail + 2) return address;
  return `${address.slice(0, head)}…${address.slice(-tail)}`;
}

export function normalizeAddress(value: string): Address {
  if (!isAddress(value, { strict: false })) throw new Error(`Invalid EVM address: ${value}`);
  return getAddress(value);
}

export function sameAddress(a: string | null | undefined, b: string | null | undefined): boolean {
  return Boolean(a && b && a.toLowerCase() === b.toLowerCase());
}

export function isZeroAddress(address: string | null | undefined): boolean {
  return sameAddress(address, ZERO_ADDRESS);
}

export function randomAddress(): Address {
  return getAddress(`0x${randomBytes(20).toString('hex')}`);
}
