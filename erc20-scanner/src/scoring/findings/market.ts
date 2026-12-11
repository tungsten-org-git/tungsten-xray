import { formatPercent, formatUsd } from '../../utils/index.js';
import type { AddFinding, FindingInputs } from './types.js';

export function addMarketFindings(inputs: FindingInputs, add: AddFinding): void {
  const { contract, holders, liquidity } = inputs;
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
          `Top 10 of circulating supply (including pools and burns): ${formatPercent(holders.concentration.top10PercentOfCirculating)}`,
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

}
function movesTokens(name: string, signature: string): boolean {
  if (/(rescue|sweep|recover|migrate|emergency|skim)/i.test(name)) return true;
  if (/save/i.test(name) && /token/i.test(name)) return true;
  if (/withdraw/i.test(name)) return /token/i.test(name) || /address/i.test(signature);
  return false;
}
