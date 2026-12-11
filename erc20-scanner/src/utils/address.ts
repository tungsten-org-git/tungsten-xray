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
  // Web Crypto is available in modern browsers and in Node 20+. Avoid
  // `node:crypto` so the same module can run in a static browser bundle.
  const cryptoApi = (globalThis as unknown as {
    crypto?: { getRandomValues?: (values: Uint8Array) => Uint8Array };
  }).crypto;
  if (!cryptoApi?.getRandomValues) {
    throw new Error('A secure random generator is not available in this environment');
  }
  const bytes = new Uint8Array(20);
  cryptoApi.getRandomValues(bytes);
  const hex = [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('');
  return getAddress(`0x${hex}`);
}
