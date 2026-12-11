import { decodeAbiParameters, getAddress } from 'viem';
import type { Hex } from 'viem';

export function decodeSingleAddress(data: Hex): `0x${string}` | null {
  if (data === '0x' || data.length < 66) return null;
  const word = data.slice(2, 66);
  if (/^0+$/.test(word)) return null;
  try {
    return getAddress(`0x${word.slice(24)}`);
  } catch {
    return null;
  }
}

export function decodeSingleUint(data: Hex): bigint | null {
  if (data === '0x' || data.length < 66) return null;
  try {
    return BigInt(`0x${data.slice(2, 66)}`);
  } catch {
    return null;
  }
}

export function decodeSingleBool(data: Hex): boolean | null {
  const value = decodeSingleUint(data);
  if (value === null) return null;
  return value !== 0n;
}

export function decodeStringFlexible(data: Hex): string | null {
  if (data === '0x') return null;
  const body = data.slice(2);
  if (body.length === 64) {
    // bytes32 metadata is ASCII in practice. Decode byte by byte so this
    // module does not need Node's Buffer in a browser bundle.
    let text = '';
    for (let index = 0; index < body.length; index += 2) {
      const code = Number.parseInt(body.slice(index, index + 2), 16);
      if (!Number.isFinite(code) || code === 0) break;
      text += String.fromCharCode(code);
    }
    const printable = stripNonPrintable(text).trim();
    return printable.length > 0 ? printable : null;
  }
  if (body.length >= 128) {
    try {
      const [value] = decodeAbiParameters([{ type: 'string' }], data);
      return typeof value === 'string' ? value : null;
    } catch {
      return null;
    }
  }
  return null;
}

export function decodeUintAt(data: Hex, wordIndex: number): bigint | null {
  const start = 2 + wordIndex * 64;
  if (data.length < start + 64) return null;
  try {
    return BigInt(`0x${data.slice(start, start + 64)}`);
  } catch {
    return null;
  }
}

function stripNonPrintable(value: string): string {
  let out = '';
  for (const character of value) {
    const code = character.codePointAt(0) ?? 0;
    if (code >= 32 && code !== 127 && code < 0xfffd) out += character;
  }
  return out;
}
