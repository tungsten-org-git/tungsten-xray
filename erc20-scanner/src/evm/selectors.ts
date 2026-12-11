import { toFunctionSelector } from 'viem';
import type { Hex } from 'viem';
import type { MutatorCategory } from '../types.js';

export interface SelectorMetadata {
  selector: Hex;
  signature: string;
  name: string;
  category: MutatorCategory;
}

const CANONICAL_SIGNATURES: readonly string[] = [
  // Supply.
  'mint(address,uint256)',
  'mint(uint256)',
  'mint(address)',
  'mint()',
  'mintTo(address,uint256)',
  'issue(address,uint256)',
  'generateTokens(address,uint256)',
  'setMaxSupply(uint256)',
  'setSupply(uint256)',
  'setCap(uint256)',
  'burn(uint256)',
  'burn(address,uint256)',
  'burnFrom(address,uint256)',
  // Pause and trading gates.
  'pause()',
  'unpause()',
  'setPaused(bool)',
  'pauseTrading()',
  'unpauseTrading()',
  'enableTrading()',
  'disableTrading()',
  'openTrading()',
  'setTradingEnabled(bool)',
  'setTrading(bool)',
  'setTradingActive(bool)',
  'startTrading()',
  'tradingEnabled()',
  'tradingActive()',
  'setSwapEnabled(bool)',
  'setSwapAndLiquifyEnabled(bool)',
  'setLaunchBlock(uint256)',
  'setLaunchTime(uint256)',
  'setTradingStart(uint256)',
  'setTradingStartTime(uint256)',
  'setLaunchTimestamp(uint256)',
  // Blacklists and anti-bot controls.
  'blacklist(address)',
  'blacklistAddress(address)',
  'setBlacklist(address,bool)',
  'addBlacklist(address)',
  'removeBlacklist(address)',
  'addToBlacklist(address)',
  'removeFromBlacklist(address)',
  'setBlacklisted(address,bool)',
  'isBlacklisted(address)',
  'isBot(address)',
  'setBot(address,bool)',
  'addBotToBlacklist(address)',
  'setBots(address[],bool)',
  'setBotBlacklist(address[],bool)',
  'setIsBot(address,bool)',
  'setBlacklistEnabled(bool)',
  'setBotProtection(bool)',
  'setAntibot(bool)',
  'setSniperProtection(bool)',
  // Taxes and fees.
  'setTax(uint256)',
  'setTaxes(uint256,uint256)',
  'setBuyTax(uint256)',
  'setSellTax(uint256)',
  'setTaxRate(uint256)',
  'setFee(uint256)',
  'setFees(uint256,uint256)',
  'setFeePercent(uint256)',
  'setMarketingFee(uint256)',
  'setLiquidityFee(uint256)',
  'setBuyFee(uint256)',
  'setSellFee(uint256)',
  'updateFees(uint256,uint256)',
  'setTransferFee(uint256)',
  'setTransferTax(uint256)',
  'setTaxWallet(address)',
  'setMarketingWallet(address)',
  'setFeeReceiver(address)',
  'setTreasury(address)',
  'setDevWallet(address)',
  'setTeamWallet(address)',
  // Limits and cooldowns.
  'setMaxTxAmount(uint256)',
  'setMaxTransactionAmount(uint256)',
  'setMaxWallet(uint256)',
  'setMaxWalletSize(uint256)',
  'setMaxWalletToken(uint256)',
  'setMaxBuy(uint256)',
  'setMaxSell(uint256)',
  'setLimits(uint256,uint256)',
  'setMaxTxPercent(uint256)',
  'setMaxWalletPercent(uint256)',
  'setCooldown(uint256)',
  'setCooldownBlocks(uint256)',
  'setTradingCooldown(uint256)',
  'setCooldownTimer(uint256)',
  'setBuyCooldown(uint256)',
  'setSellCooldown(uint256)',
  'setWalletLimit(uint256)',
  'setMaxTxEnabled(bool)',
  'setWalletLimitEnabled(bool)',
  'removeLimits()',
  // Ownership and privileged operators.
  'transferOwnership(address)',
  'renounceOwnership()',
  'acceptOwnership()',
  'setOwner(address)',
  'changeOwner(address)',
  'restoreOwner(address)',
  'recoverOwnership()',
  'claimOwnership()',
  'setAdmin(address)',
  'setOperator(address)',
  'setManager(address)',
  'setSuperAdmin(address)',
  'setOwnerAddress(address)',
  // Upgradeability.
  'upgradeTo(address)',
  'upgradeToAndCall(address,bytes)',
  'upgrade(address)',
  'changeAdmin(address)',
  'setImplementation(address)',
  'setBeacon(address)',
  'proxiableUUID()',
  'implementation()',
  'admin()',
  // Arbitrary balances and rescue paths.
  'setBalance(address,uint256)',
  'setBalanceOf(address,uint256)',
  'setBalances(address[],uint256[])',
  'forceTransfer(address,address,uint256)',
  'sweep(address)',
  'sweepTokens(address,uint256)',
  'rescueTokens(address,uint256)',
  'emergencyWithdraw()',
  'withdrawStuckTokens(address)',
  'withdrawAll()',
  // Market wiring and fee exclusions.
  'setPair(address)',
  'setRouter(address)',
  'setFactory(address)',
  'setAutomatedMarketMakerPair(address,bool)',
  'setMarketPair(address,bool)',
  'setAMMPair(address,bool)',
  'excludeFromFee(address)',
  'includeInFee(address)',
  'setExcludedFromFees(address,bool)',
  'setExcludedFromFee(address,bool)',
  'setFeeExempt(address,bool)',
  'setSwapTokensAtAmount(uint256)',
  'setSwapThreshold(uint256)',
  'setMinimumTokensBeforeSwap(uint256)',
  // Metadata and bulk transfers.
  'setName(string)',
  'setSymbol(string)',
  'setNameAndSymbol(string,string)',
  'airdrop(address[],uint256[])',
  'multiTransfer(address[],uint256[])',
  'batchTransfer(address[],uint256[])',
  'dispense(address[],uint256[])',
  'setMigrator(address)',
  'migrate(address)',
];

const CATEGORY_BY_NAME: ReadonlyArray<[RegExp, MutatorCategory]> = [
  [/(restore|recover|claim).*owner|setowner|changeowner|transferownership|acceptownership|setadmin|setoperator|setsuperadmin|setmanager/, 'OWNER'],
  [/(upgradeto|upgradeandcall|upgrade\(|changeadmin|setimplementation|setbeacon|proxiableuuid)/, 'UPGRADE'],
  [/(mint|generate.*token|issue|increas.*supply|setmaxsupply|setsupply|setcap)/, 'MINT'],
  [/(blacklist|blocklist|denylist|isbot|setbot|botblacklist|antibot|sniper)/, 'BLACKLIST'],
  [/(pause|unpause)/, 'PAUSE'],
  [/(trading|open.*trade|start.*trade|swap.*enabled|launchblock|launchtime|launchtimestamp)/, 'TRADING'],
  [/(tax|fee|treasury|marketingwallet|feereceiver|devwallet|teamwallet)/, 'TAX'],
  [/(max(tx|transaction|wallet|buy|sell|amount)|walletlimit|cooldown|limits?|maxtx|maxwallet)/, 'LIMIT'],
  [/(setbalance|force.*transfer|sweep|rescue|withdraw|burn|airdrop|multitransfer|batchtransfer|dispense)/, 'BALANCE'],
  [/(setpair|setrouter|setfactory|marketpair|ammpair|exclude.*fee|include.*fee|fees?exempt|swapthreshold|swap.*amount|setsymbol|setname|migrat)/, 'TOKEN_CONFIG'],
  [/(execute|multicall|delegatecall|call$)/, 'EXTERNAL_CALL'],
];

export function classifyFunction(name: string): MutatorCategory {
  const normalized = name.toLowerCase().replace(/[^a-z0-9]/g, '');
  for (const [pattern, category] of CATEGORY_BY_NAME) {
    if (pattern.test(normalized)) return category;
  }
  return 'OTHER';
}

export function selectorDatabase(): Map<Hex, SelectorMetadata> {
  const map = new Map<Hex, SelectorMetadata>();
  for (const signature of CANONICAL_SIGNATURES) {
    try {
      const selector = toFunctionSelector(signature);
      const name = signature.slice(0, signature.indexOf('('));
      map.set(selector, { selector, signature, name, category: classifyFunction(name) });
    } catch {
      // A malformed optional signature must not break the analyzer.
    }
  }
  return map;
}

export const KNOWN_SELECTORS: ReadonlyMap<Hex, SelectorMetadata> = selectorDatabase();

/** Signatures that are useful as state probes but are not mutators. */
export const STATE_VIEW_SIGNATURES: readonly string[] = [
  'owner()',
  'getOwner()',
  'admin()',
  'pendingOwner()',
  'paused()',
  'tradingEnabled()',
  'tradingOpen()',
  'buyTax()',
  'sellTax()',
  'buyFee()',
  'sellFee()',
  'taxFee()',
  'totalFee()',
  'transferTax()',
  'maxTxAmount()',
  'maxTransactionAmount()',
  'maxWallet()',
  'maxWalletSize()',
  'maxWalletToken()',
  'cooldown()',
  'taxWallet()',
  'marketingWallet()',
  'feeReceiver()',
  'treasury()',
  'totalSupply()',
  'decimals()',
  'name()',
  'symbol()',
];

export function isSensitiveCategory(category: MutatorCategory): boolean {
  return (
    category === 'MINT' ||
    category === 'PAUSE' ||
    category === 'BLACKLIST' ||
    category === 'TAX' ||
    category === 'LIMIT' ||
    category === 'TRADING' ||
    category === 'OWNER' ||
    category === 'UPGRADE' ||
    category === 'BALANCE' ||
    category === 'EXTERNAL_CALL'
  );
}
