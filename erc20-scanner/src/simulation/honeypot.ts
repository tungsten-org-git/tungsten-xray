/**
 * A honeypot is proven only when a V2 buy succeeded and the V2 sell was
 * included and reverted on-chain. A failed buy, a failed approval, a send
 * error or an unmeasurable payout leaves the sell unproven (null). V3 has no
 * fee-on-transfer swap variant, so a V3 sell failure is also unproven.
 */
export function classifyHoneypot(
  version: 'v2' | 'v3',
  canBuy: boolean,
  canSell: boolean,
  sellReverted: boolean,
): boolean | null {
  if (version !== 'v2' || !canBuy) return null;
  if (canSell) return false;
  return sellReverted ? true : null;
}
