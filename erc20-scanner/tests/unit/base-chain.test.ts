import { describe, expect, it } from 'vitest';
import {
  BASE,
  ETHEREUM,
  SUPPORTED_CHAIN_IDS,
  explorerAddressUrl,
  explorerTokenUrl,
  getChainConfig,
  listChains,
} from '../../src/config.js';

describe('Base chain registry', () => {
  it('registers Base 8453 with canonical infrastructure', () => {
    expect(SUPPORTED_CHAIN_IDS).toEqual([1, 8453]);
    const chain = getChainConfig(8453);
    expect(chain.name).toBe('Base');
    expect(chain.nativeSymbol).toBe('ETH');
    expect(chain.wrappedNative).toBe('0x4200000000000000000000000000000000000006');
    expect(chain.multicall3).toBe('0xcA11bde05977b3631167028862bE2a173976CA11');
    expect(chain.stablecoins.map((coin) => coin.symbol)).toContain('USDC');
    expect(chain.stablecoins.find((coin) => coin.symbol === 'USDC')?.address).toBe(
      '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913',
    );
    expect(chain.holderIndex).toBe('blockscout');
    expect(ETHEREUM.holderIndex).toBe('routescan');
  });

  it('has official Uniswap and Aerodrome deployments', () => {
    const uniswapV2 = BASE.v2.find((dex) => dex.name === 'Uniswap V2');
    const aerodrome = BASE.v2.find((dex) => dex.kind === 'aerodrome-v2');
    const uniswapV3 = BASE.v3.find((dex) => dex.kind === 'uniswap-v3');
    const slipstream = BASE.v3.find((dex) => dex.kind === 'slipstream-v3');

    expect(uniswapV2?.factory).toBe('0x8909Dc15e40173Ff4699343b6eB8132c65e18eC6');
    expect(uniswapV2?.router).toBe('0x4752ba5DBc23f44D87826276BF6Fd6b1C372aD24');
    expect(aerodrome?.factory).toBe('0x420DD381b31aEf6683db6B902084cB0FFECe40Da');
    expect(aerodrome?.router).toBe('0xcF77a3Ba9A5CA399B7c97c74d54e5b1Beb874E43');
    expect(aerodrome?.stableVariants).toEqual([false, true]);
    expect(uniswapV3?.factory).toBe('0x33128a8fC17869897dcE68Ed026d694621f6FDfD');
    expect(uniswapV3?.router02).toBe('0x2626664c2603336E57B271c5C0b26F421741e481');
    expect(uniswapV3?.quoterV2).toBe('0x3d4e44Eb1374240CE5F1B871ab261CD16335B76a');
    expect(slipstream?.factory).toBe('0x5e7BB104d84c7CB9B682AaC2F3d509f5F406809A');
    expect(slipstream?.router02).toBe('0xBE6D8f0d05cC4be24d5167a3eF062215bE6D18a5');
    expect(slipstream?.quoterV2).toBe('0x254cF9E1E6e233aa1AC962CB9B05b2cfeAaE15b0');
    expect(slipstream?.tickSpacings).toContain(200);
  });

  it('keeps every configured DEX family declarative and complete', () => {
    for (const chain of listChains()) {
      for (const dex of chain.v2) {
        expect(['uniswap-v2', 'aerodrome-v2']).toContain(dex.kind ?? 'uniswap-v2');
        expect(dex.factory).toMatch(/^0x[0-9a-fA-F]{40}$/);
        expect(dex.router).toMatch(/^0x[0-9a-fA-F]{40}$/);
      }
      for (const dex of chain.v3) {
        const kind = dex.kind ?? 'uniswap-v3';
        expect(['uniswap-v3', 'slipstream-v3']).toContain(kind);
        expect(dex.factory).toMatch(/^0x[0-9a-fA-F]{40}$/);
        if (kind === 'slipstream-v3') {
          expect((dex.tickSpacings ?? []).length).toBeGreaterThan(0);
        } else {
          expect((dex.feeTiers ?? []).length).toBeGreaterThan(0);
        }
      }
    }
  });

  it('ships browser-safe RPC endpoints for both chains', () => {
    expect(BASE.rpcUrls).toContain('https://base-rpc.publicnode.com');
    expect(BASE.rpcUrls).toContain('https://base.drpc.org');
    expect(BASE.rpcUrls.every((url) => url.startsWith('https://'))).toBe(true);
    expect(ETHEREUM.rpcUrls.every((url) => url.startsWith('https://'))).toBe(true);
  });

  it('formats explorer links for the active chain', () => {
    const address = '0x940181a94A35A4569E4529A3CDfB74e38FD98631';
    expect(explorerAddressUrl(BASE, address)).toBe(`https://basescan.org/address/${address}`);
    expect(explorerTokenUrl(BASE, address)).toBe(`https://basescan.org/token/${address}`);
    expect(explorerAddressUrl(ETHEREUM, address)).toBe(`https://etherscan.io/address/${address}`);
  });
});
