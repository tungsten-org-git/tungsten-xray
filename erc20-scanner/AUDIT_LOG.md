# Audit Log

Verified checkpoints for the ERC-20 Token Security Scanner. Each entry was
confirmed by a command, not by reading code alone.

## 2026-12-11

### Two-axis risk model and canonical blue-chip registry

- Split every finding into `TRADING`, `CENTRALIZATION` or `QUALITY`. The primary
  verdict, grade and 0-100 score now use only trading and rug-pull hazards.
  Standard mint, blacklist/freeze, pause and upgrade powers are disclosed in a
  separate `centralization` section with raw, mitigated and remaining scores.
- Added maturity scoring from token age, active pool count, total liquidity and
  holder count. Maturity mitigates centralization by up to 25 points. It cannot
  cancel a honeypot or an excessive tax.
- Added `src/bluechip.ts` with exact checksummed-address registries for Ethereum
  and Base. A clean completed simulation caps a verified asset at SAFE / grade A
  and 8/100. A live anomaly still wins.
- Added browser URL sync (`?tab=scanner&chain=base&token=0x...`), a report
  `Copy share link` button, a verified badge and asset note, two-axis cards, and
  immediate report clearing on a chain switch.
- Tests: USDC on Ethereum and Base is SAFE / grade A with the badge, note,
  standard powers and MATURE stability; a fake `USDC` symbol at a non-canonical
  address gets no override; exact-address lookup is covered.
- Checks: `npm run typecheck`, `npm run lint`, `npm test` (124 passed, 5
  skipped), `npm run build:web`.
- Local browser check: Base USDC finished in 3.5 s with SAFE / A, 1/100,
  verified badge and Circle note, centralization HIGH 65/100 (raw 90, maturity
  -25), maturity MATURE 100/100 with 3.3 years of history, 21 pools, $125.94M
  liquidity and 13,350,498 holders. The share link matched the current URL, and
  switching to Ethereum cleared the report immediately.
- Live Space after `56f1604`: USDC Ethereum SAFE / A 0/100, USDC Base SAFE / A
  1/100, UNI SAFE / A 1/100, AERO SAFE / A 1/100. Every report carried the
  verified badge and the separate admin axis; centralization was 66 HIGH for
  USDC Ethereum, 65 HIGH for USDC Base, and 0 MINIMAL for UNI and AERO. Maturity
  was MATURE 96, 100, 85 and 85.
- The first AERO live pass skipped the transfer leg because the atomic quote
  helper always used the Uniswap V2 quote, even for an Aerodrome route. Fixed
  `src/simulation/atomic-probes.ts` to quote `route.buyRoutes` for Aerodrome.
  Local AERO now measures a 0.00% buy tax, 0.00% sell tax and 0.00% transfer
  tax, with all three legs successful.
- Independent audit found that the transfer tax was measured but never turned
  into a finding or a hard cap, so a 10% transfer tax still showed SAFE / A.
  Added `TRANSFER_TAX` to the `TRADING` axis with thresholds (5% INFO, 10%
  MEDIUM, 20% HIGH, 50% CRITICAL), hard floors (10/45/70/90), and a blue-chip
  anomaly at 5% or more.
- The primary verdict is now the requested three-state `SAFE`, `CAUTION` or
  `DANGER` (plus `UNKNOWN`), with the 0-100 score and A-F grade retained. Added
  regressions for a clean fake USDC clone, a 10% transfer tax on a clean token,
  and a 10% transfer tax on canonical USDC. Checks: `npm run typecheck`,
  `npm run lint`, `npm test` (126 passed, 5 skipped), `npm run build:web`.

## 2026-12-10

### 1. USDC false positives (static analysis)

- Confirmed `reports/usdc.json` showed three false positives: an initializer
  treated as an unguarded mutator, proxy-only selectors treated as hidden, and
  rescue/blacklist-pointer functions treated as balance mutation.
- Fixed in `src/analysis/source.ts`, `src/analysis/contract.ts` and
  `src/analysis/state.ts`.
- Check: `npx tsx src/cli.ts scan 0xA0b8…eB48` returned CAUTION, no critical
  or high findings, and no honeypot.

### 2. Source analyzer correctness

- Found that `@solidity-parser/parser` emits every assignment as
  `BinaryOperation`, so most state writes were missed. Fixed assignment
  detection for `=`, `+=`, `-=` and related operators.
- Found that the assembly scan matched the word "call" inside AST node names,
  so USDC's `chainid()` assembly was reported as an external call. Replaced it
  with a Yul call-name scan.
- Added modifier-based transfer guard detection (`notBlacklisted`,
  `maxTxAmount`, `tradingOpen`) and access control from modifier bodies.
- Excluded self-service transfer/burn functions from unguarded-privilege
  findings.
- Added `test/unit/source.test.ts` (10 assertions).
- Check: `npx vitest run test/unit/source.test.ts` passed 10/10.

### 3. Fork simulation false honeypot

- USDC fork scan reported 100/100 DANGEROUS because the sell payout address was
  a well-known Anvil account with EIP-7702 delegation code on mainnet. The
  delegated code forwarded the ETH, so the payout delta was zero.
- Replaced the public Anvil keys with private test-only keys, reset every fork
  actor to a code-free account, and recomputed dynamic-probe deadlines after
  time jumps.
- Verified with `debug_traceTransaction`: the payout now receives the full
  `24601839403314309` wei.
- Check: USDC fork scan returned CAUTION 27/100 with buy ok, sell ok, 0.00%
  tax, and no honeypot finding.

### 4. LP escrow false positive

- PEPE reported `LP_NOT_LOCKED` HIGH even though the token contract holds
  99.41% of the pair's LP. The LP holder list also showed the same address
  twice.
- Merged the duplicate holder rows. Added `LP_HELD_BY_TOKEN_CONTRACT`: INFO
  when the ABI has no sweep path, HIGH when a rescue/sweep/withdraw/migrate
  function exists.
- Added two unit tests in `test/unit/scoring.test.ts`.
- Check: PEPE fork scan returned LOW_RISK 3/100 grade A, with the escrow
  finding at INFO and no LP_NOT_LOCKED finding.

### 5. Live benchmarks

- `LIVE_SCAN=1 npx vitest run test/integration/live.test.ts`: 4/4 passed.
  - USDC fork payout regression: pass, 42.0 s
  - USDC: pass, 35.4 s
  - UNI: pass, 28.8 s
  - PEPE: pass, 11.1 s
- Full fork runs:
  - USDC: CAUTION 27/100, FORK, buy ok, sell ok, tax 0.00%
  - UNI: LOW_RISK 8/100, FORK, buy ok, sell ok, tax 0.00%
  - PEPE: LOW_RISK 3/100, FORK, buy ok, sell ok, tax 0.00%

### 6. Fork actor hygiene

- The private fork keys are not prefunded by Anvil, so `resetAccounts` now
  funds them with 10,000 ETH. It also clears forked code and never resets a
  nonce, because that broke later deployments on a shared test chain.
- A time-bomb fixture with `arm(2)` was taxed before the baseline sell, because
  the fork lifecycle spans several blocks. The test now arms after that window.
- Check: `npx vitest run test/integration/simulation.test.ts` passed 11/11.

### 7. Independent audit fixes

- `README.md` documented `cp .env.example .env`, but no code loaded the file.
  The CLI now calls `process.loadEnvFile('.env')` with a guarded fallback.
- A guarded `onlyOwner restoreOwner` and one-time initializers no longer count
  as live owner-restore paths. A launch flag without a transfer check is no
  longer a trading gate.
- `MUTATE_BALANCES` is now built only from functions that write a balance
  variable, not from every unguarded mutator.
- A failed router approval, a send error or an unmeasurable payout no longer
  produces a false `HONEYPOT_CONFIRMED`. Only an included, reverted sell does.
  When the approval fails the sell is never reached, so the honeypot verdict
  stays `null` (unknown) and the status is `PARTIAL`.
- Added an `ApproveBlockToken` fixture that reports success from `approve()`
  without setting an allowance. Both simulators now prove they report
  `APPROVE_BLOCKED` and do not claim a honeypot.
- The fork round-trip loss now uses the cost basis of the sold half, not the
  full buy notional.
- Tax findings cite the probe that produced the highest number, not the
  baseline outputs when the probe is higher.
- `maxFeeLiteralBps` is used to grade `CHANGE_TAXES`. It is read only from a
  require comparison, so a 10,000 basis-point denominator is not a bound.
- The LP escrow finding no longer escalates for an unrelated `withdraw()`.
- Removed dead scaffolding: `measuredSellTax`, `apiChainName`, the unused
  `FunctionCallExpression` case, `_deep`, `quiet` and `setAutomine`.
- Added 13 tests: source precision (3), capability mapping (4), tax evidence,
  tax bounds, LP withdraw, approval attribution (3), plus a fork round-trip
  assertion.

### 8. Repository checks

- `npx tsc -p tsconfig.test.json --noEmit`: pass
- `npx eslint . --max-warnings 0`: pass
- `npx vitest run`: 96 passed, 4 skipped (live tests are opt-in)
- `npm run build`: pass; `npm pack --dry-run`: 155 files, 178.9 kB
- API smoke test: health 200, chains 200, unauthenticated scan 401, invalid
  body 400.
- `LIVE_SCAN=1 npx vitest run test/integration/live.test.ts`: 4/4 passed on the
  final code (USDC 23.5 s, UNI 27.2 s, PEPE 14.9 s, plus the USDC fork payout;
  the file took 101 s in total).
- No Anvil or API processes left after the test runs.
- Removed the USDC scratch report and both temporary fork debug scripts.

### 9. Repository hygiene cleanup

- Created checkpoint commit `9cbee5d` before any deletion.
- Added a root `.gitignore` for `sensitive/`, `.env*` (with `.env.example`
  kept), `node_modules/`, `dist/`, `coverage/`, logs and `.DS_Store`.
- Removed the empty `agents.md` duplicate and the `screenshots/` scratch
  folder (11 generated PNGs).
- No real `.env` file existed; `sensitive/` stays empty and ignored.
- Single source for `ZERO_ADDRESS`/`DEAD_ADDRESS` in `config/constants.ts`;
  `core/util.ts` re-exports them.
- One error formatter (`errorMessage`); removed the duplicate
  `errorToString`.
- Shared `maxOf`, `truncate`, `emptyLeg`, `emptyHolders` and `hasCode`
  helpers replace local copies in five modules.
- Removed dead exports: `MAX_UINT256`, `MULTICALL3_ADDRESS`, `formatEth`,
  `hexQuantity`, `fromHexQuantity`, `fromHexNumber`, `toBool`,
  `isDeadAddress`, `randomHex`, `nowIso`, `parseInteger`, `decodeAddressAt`,
  `decodeCustomString`, `selectorInCode`, `UnsupportedFeatureError`,
  `isRevertError`, `ATOMIC_HELPER_ABI` and `ATOMIC_HELPER_BYTECODE`.
- Check: typecheck, lint, 96 tests and build all pass on the cleaned tree.

### 10. Architectural reorganization (pre-Hugging Face)

- Created checkpoint commit `1b4840f` ("wip: pre-reorg checkpoint"). No
  `.env`, `sensitive/` file or credential is tracked or staged.
- Utilities are centralized in `src/utils/`: `math.ts`, `address.ts`,
  `async.ts`, `collections.ts`, `hex.ts`, `http.ts`, `text.ts` and a barrel
  `index.ts`. The generic ABI/hex decoders moved from `src/evm/abi.ts` to
  `src/utils/hex.ts`.
- Flattened small sibling folders: `src/config/{chains,constants}.ts` became
  `src/config.ts`; `core/` became top-level `errors.ts` and `logger.ts` plus
  `utils/http.ts`; the single-file `src/rpc/rpc-client.ts` and
  `src/api/server.ts` became `src/rpc.ts` and `src/api.ts`.
- `src/` is now at most two levels deep: `analysis/`, `evm/`, `indexers/`,
  `report/`, `scoring/`, `simulation/`, `utils/` plus top-level modules.
- Tests moved from `test/` to `tests/`; mock contracts moved from
  `contracts/mocks/` to `tests/contracts/mocks/`. `foundry.toml` compiles them
  through `test = "tests/contracts"`. `tsconfig.test.json`, `vitest.config.ts`
  and the npm test scripts point at `tests/`.
- `/tests/` is ignored by git: all 23 test files and fixtures stay on disk and
  pass locally, but none are staged or committed. The package `files` whitelist
  stays `dist` and `README.md`, so tests and fixtures are not published.
- `scripts/build-contracts.mjs` now writes `tests/contracts.generated.ts`; the
  mock artifacts were regenerated with forge from the new path.
- Check: `npm run build:contracts`, `npm run typecheck`, `npm run lint`,
  `npm test` (96 passed, 4 skipped) and `npm run build` all pass.

### 11. Hugging Face Space push

- Target: `tungsten-fern/blockchain-xray` (public, static Space). The account
  had no other Space, Model or Dataset repository.
- Added the scanner under `erc20-scanner/` in commit `58aa9a3` (57 files). The
  existing decoder files were not modified; the commit contains only additions
  under `erc20-scanner/`.
- No `.env` file (only `.env.example`), no `tests/`, no `sensitive/` path and no
  credential is present in the committed tree.
- The token came from the `HF_TOKEN` project secret. It was passed only through
  an ephemeral Git credential helper and is not stored in the repository or the
  log.
- Verified: remote `main` is `58aa9a3`; the static site still serves the decoder
  at `https://tungsten-fern-blockchain-xray.static.hf.space/` (HTTP 200, title
  "Transaction Decoder & Byte Visualizer"); `erc20-scanner/README.md` and
  `erc20-scanner/src/cli.ts` are served there with HTTP 200.
- The Space is static, so the scanner is hosted as source, not as a running API.

## 2026-12-11

### 12. Browser Token Analysis tab

- Added `erc20-scanner/src/browser.ts` as a browser-only entry. It uses the
  atomic `eth_call` state-override simulator, bytecode/proxy analysis, holder
  concentration and liquidity health, and skips creation/deployer analysis.
- Removed Node-only dependencies from the browser path: `node:crypto`,
  `Buffer`, `node:fs`, `process.env` and the forbidden `User-Agent`.
- Built `assets/scanner.js` with esbuild (`npm run build:web`), 1005.2 kB
  minified. It has no `node:` or `child_process` imports.
- Added the Token Analysis tab in `index.html`, `src/app.js`, `src/dom.js`,
  `src/scanner-view.js` and `style.css`. The decoder is hidden while the
  scanner is active, and its input is restored on return.
- Browser reliability: Blockscout holder requests retry twice; LP holder-tag
  lookups and the multi-million-block transfer-log fallback are skipped in
  browser mode. USDC returned 50 indexed holders with full coverage instead
  of falling back to a pool-only list.
- Live browser checks (USDC preset, PublicNode/dRPC defaults):
  - 16.6 s mobile scan; grade D / 54, buy/sell/transfer 0.00%, honeypot No,
    STATE_OVERRIDE, 10 holder rows, Uniswap V3 primary pool.
  - No CORS failures, no page errors and no Node-polyfill crashes. The only
    console error was a non-fatal dRPC HTTP 400; PublicNode served the call.
  - Desktop 1280 px and mobile 390 px: tabs fit, no page overflow, the mobile
    holder table hides rank/type/balance and stays inside the card.
  - Decoder regression: the BTC SegWit sample decoded to 21 field rows and
    the summary stayed visible after scanner tab switches.
- Checks: `npm run typecheck`, `npm test` (96 passed, 4 skipped) and
  `npm run build:web` all pass. The Hugging Face push uses the requested
  commit message.

### 13. Token search and browser scan latency

- Added `src/token-search.js`: a 250 ms-debounced search over DexScreener and
  the cached Uniswap default token list (jsDelivr). Ethereum-only results show
  name, symbol, truncated address, listed/unlisted state, liquidity and DEX.
  Curated-list matches rank above unlisted ticker clones.
- Added a combobox/listbox dropdown with arrow-key, Enter, Escape and mouse
  selection. Selecting a result fills the contract address and starts the
  scan. The token list and scanner bundle preload when the tab opens.
- Parallelized the browser pipeline in `src/browser.ts`: block, code and
  metadata; then contract/source and liquidity; then simulation and holders.
  Partial metadata, simulation and holder results stream to a live panel.
- Parallelized every discovered liquidity pool and combined burn/escrow LP
  reads into one batch. Holder addresses come from Routescan's public index
  (50 rows, CORS); every balance is re-read on-chain and contract flags are
  checked in one batch. Blockscout is kept for source/ABI metadata because its
  holder page intermittently took 7–10 s or returned 500.
- RPC defaults are now PublicNode first and Tenderly second, with a 3.5 s
  request timeout, no retries on the primary, fast failover, 25 requests/s and
  a 100-call batch limit. dRPC was removed; LlamaRPC and Cloudflare were not
  used because they failed in this environment.
- Live browser checks (signed preview, PublicNode, cold HTTP cache):
  - PEPE: 1.8 s total (12.8 s before), grade A, 10 holder rows, buy/sell/
    transfer 0.00%, honeypot No.
  - UNI: 2.2 s total, grade B, 10 holder rows.
  - USDC: 2.9 s total, grade D, 10 holder rows. The Blockscout holder page was
    replaced after it took 10 s in testing; Routescan answered in 0.3 s.
  - The live panel streams token metadata and taxes/honeypot before the final
    report; the earlier PEPE run showed it at 0.45 s.
  - Search: PEPE 0.52 s, Chainlink 0.31 s, Aave 0.52 s, USDC 0.52 s,
    Uniswap 0.72 s. Each returned the listed official contract first; the
    Chainlink clone was shown as unlisted below it.
  - Small mobile view (≤560 px): the dropdown stays inside the viewport and
    starts below the scan button. No page errors or console errors in the
    final three-token benchmark.
- Checks: `npm run typecheck`, `npm test` (96 passed, 4 skipped) and
  `npm run build:web` pass.

### 14. FLOKI false honeypot, copy UX and module split

- Root cause: the atomic and fork sell steps used the standard
  `swapExactTokensForETH` selector. A fee-on-transfer token takes its sell tax
  inside the transfer, so the router's K check failed with `UniswapV2: K` even
  though the token was sellable. FLOKI was the reproducing case, not a
  hardcoded exception.
- Fix: the Solidity simulator and both TypeScript sell paths now use
  `swapExactTokensForETHSupportingFeeOnTransferTokens` with a standard-swap
  fallback only when the supporting-fee selector is unavailable. V2 quote paths
  are passed into the atomic helper so stablecoin and WETH routes stay separate.
  A honeypot is confirmed only on a V2 sell revert; V3 sell failures are
  unproven because V3 has no fee-on-transfer variant.
- Regression coverage: 6-, 8- and 9-decimal taxed fixtures on both the atomic
  and fork paths, a router that performs the K check, a three-hop USDC route,
  stablecoin path encoding, tax-is-not-a-honeypot scoring, and FLOKI in the
  opt-in live benchmarks.
- FLOKI before: atomic buy succeeded, sell reverted with `UniswapV2: K`,
  honeypot true, score 98/F. FLOKI after: 0.30% buy tax, 0.30% sell tax, sell
  succeeded, honeypot false.
- Copy UX: every token, creator/owner, implementation, pool and top-10 holder
  address has a copy button; the report has Copy summary and Copy JSON buttons.
  Feedback changes the button label to `Copied!` and announces the result in a
  live region. Copy labels include a shortened address so repeated holder
  buttons are distinguishable to screen readers.
- Refactor: split `src/scanner-view.js` into formatting, clipboard, report
  rendering and scan orchestration modules; split `src/simulation/deep.ts` into
  lifecycle, trade and probe modules; split the 972-line
  `src/scoring/rules.ts` into one policy module per category under
  `src/scoring/findings/` with a 28-line orchestrator. Removed duplicate
  approvals and the same-block cooldown probe that duplicated the atomic
  lifecycle.
- Independent audit follow-up:
  - One shared `classifyHoneypot` now serves both simulations. A failed fork
    buy no longer sets `honeypot:false`; the sell was never attempted, so the
    verdict stays `null`. A V3 sell failure is also `null`.
  - The fork sell falls back to the standard swap only after the supporting-fee
    transaction was included and reverted. A send or receipt error stays
    unproven instead of becoming a false honeypot.
  - Atomic dynamic probes set `canSell:null` when the buy failed, so a later
    failed buy cannot raise a `TAX_TIME_BOMB` finding.
  - The report and plain-English summary use
    `top10ExcludingPoolsAndBurnsPercent`. The earlier live FLOKI report showed
    an impossible 124.78% because burn addresses were in the numerator. The
    owner row now says “of total supply”, which matches `ownerTokenPercent`.
  - Split the atomic quote and limit probes into `src/simulation/atomic-probes.ts`
    (`atomic.ts` is now 361 lines), removed the duplicate `FindingInputs` type,
    and simplified `roundTripLossBps`.
  - Added tests for a failed-buy `null` verdict, an unproven dynamic probe, the
    fork 6/8/9-decimal matrix, and the concentration summary.
- Checks: `npm run typecheck`, `npm run lint`, `npm test` (110 passed, 5
  live-only skipped) and `npm run build:web` pass. The tests are tracked again
  (24 files, 436 kB) so the regressions ship with the source.
- Live browser scans after the final rebuild (signed preview, PublicNode):
  FLOKI 5.8 s, 0.30% buy, 0.30% sell, honeypot No, top-10 concentration 41.53%;
  PEPE 5.4 s, 0.00% tax, honeypot No, 37.04%; USDC 0.00% tax, honeypot No.
  Copy buttons showed `Copied!`, set the live region to
  `Copied to clipboard.`, and the report offered 17–19 copy controls depending
  on the token data.

### 15. Base Mainnet (8453) end-to-end

- Added `BASE` to the declarative registry in `src/config.ts`: WETH
  `0x4200…0006`, Multicall3 `0xcA11…CA11`, USDC `0x8335…2913`, USDbC
  `0xd9aA…b6CA`, official Uniswap V2/V3, Aerodrome V2 volatile/stable and
  Aerodrome Slipstream. Each deployment names its DEX family; the analysis and
  simulation layers read the registry instead of assuming Ethereum addresses.
- RPC defaults are chain-aware. `BASE_RPC_URLS` and `BASE_RPC_URL` override
  `base-rpc.publicnode.com`, `base.drpc.org` and `mainnet.base.org`, which were
  checked live for CORS, `eth_call` state overrides and latency. PublicNode is
  primary; dRPC is the first failover. `base.nodely.dev` and
  `rpc.baseazul.dev` also answered but are not in the default pool.
- Aerodrome V2 uses `getPool(address,address,bool stable)` and the stable flag
  in the Route tuple. Slipstream uses `getPool(address,address,int24)` and each
  live tick spacing (`1, 10, 50, 100, 200, 2000`). The atomic helper was
  rebuilt with `aerodromeLifecycle` and `slipstreamLifecycle`; fork and deep
  paths use the same route selection.
- Indexers: Sourcify v2 with `chainId 8453`, Base Blockscout, optional Basescan
  v2 and GeckoTerminal. Routescan's Base holder endpoint returns HTTP 400, so
  the browser now reads the Base Blockscout holder page directly through the
  registry's `holderIndex`. It returned real tagged rows (for AERO the first is
  `Aerodrome: Voting Escrow`) and every balance is re-read on-chain. If the
  holder page is unavailable, GeckoTerminal supplies the labeled aggregate
  holder count and top-10 share; accounts can never be tagged from that
  aggregate.
- Holder concentration now excludes locked supply as well as pools and burns.
  AERO's former 91.33% top-10 was mostly the VotingEscrow contract; after the
  correction it is 1.32% and the token is LOW RISK rather than CAUTION.
- UI: responsive Ethereum/Base pills, Base presets USDC/AERO/BRETT, chain-aware
  placeholder and RPC defaults, Basescan and Base Blockscout links. The 250 ms
  search filters DexScreener by `chainId === "base"`, adds the Uniswap token
  list and a curated Base list; typing `Brett` returned only the BRETT contract
  `0x532f…42E4` as listed.
- Live CLI Base scans: AERO, USDC and BRETT found pools on Aerodrome and
  Uniswap; the atomic simulation completed with buy and sell both successful,
  0.00% tax and `honeypot: false` for all three.
- Live browser checks after the final rebuild (signed preview, PublicNode):
  AERO 3.4 s, LOW 19/100, 24 pools, top-10 1.32%, 730,532 indexed holders;
  USDC 3.5 s, HIGH 55/100 (mint and blacklist), top-10 28.39%, 13,351,099
  holders; BRETT 2.0 s, LOW 6/100, top-10 30.61%, 911,175 holders. All three
  showed 0.00% buy/sell tax and no honeypot. Base scans made zero Routescan
  holder requests. At 390 px the page had no horizontal overflow, the chain
  pills, presets and report stayed inside the viewport.
- Ethereum regression in the same browser session: switching back to Ethereum
  and scanning USDC produced Etherscan links, completed buy/sell simulation at
  0.00% tax, and kept the expected HIGH RISK mint/blacklist findings.
- API: `GET /v1/chains` listed Ethereum and Base; `POST /v1/scan` with
  `chainId: 8453`, simulation `none` and holders off returned HTTP 200 with
  `chainId: 8453`, `chainName: Base` and token AERO in 10.2 s.
- Checks: `npm run typecheck`, `npm run lint` and `npm run build:web` pass;
  `npm test` is 119 passed and 5 live-only skipped; the focused Base plus
  routing suite is 26/26.

### 16. Tier 1 monetization, share card and auto-scan

- Added the browser-only Pro gate in `src/pro-gate.js` and the two-step dialog
  in `src/pro-modal.js`. Three completed unique scans are allowed per browser;
  the scan key is `chain:address` in `xray:free-scans:v1`. A scan is recorded
  only after a report renders. Invalid input and a repeat of an already-counted
  token never consume a slot. The fourth new token and the Deep Probes toggle
  open Step 1; `Get Pro Access ($15)` records `pro_intent_click` and switches to
  Step 2 without waiting for the network.
- Step 2 shows the requested early-access copy, accepts an X handle or email,
  records `pro_invite_request`, stores `xray:pro-invite:v1` and a handle, and
  shows a confirmation. A later click opens the confirmation instead of nagging.
  `submitWeb3Forms` posts to `https://api.web3forms.com/submit` with the access
  key when one is configured, and otherwise logs the event locally. It never
  throws and never shows a delivery error.
- Added `src/share-card.js`: a pure model plus a canvas painter for a 2x
  600x760 PNG receipt. It draws the token, symbol, short address, chain pill,
  blue-chip badge, verdict, grade, 0-100 score, buy/sell/transfer tax, honeypot,
  top-10 share, contract powers, liquidity health, maturity and the exact footer
  watermark. No images or external fonts are used, so the canvas is not tainted.
  `Download card` and `Copy image` sit beside the existing copy controls.
  Copy uses `ClipboardItem` when supported.
- Auto-scan: a search result scans on selection; a complete 42-character EVM
  address scans after 250 ms. The manual button remains. Programmatic preset and
  search selections reset the auto-scan marker so a later paste of a previous
  address still works.
- The chain-switch handler now also cancels the auto-scan timer and clears the
  marker. A gated scan no longer changes `?token=` before a scan is allowed.
- Tests: `tests/unit/web.test.js` covers the 3-scan limit, free repeats, invalid
  input, chain isolation, Deep Probes gating, invite state, both Web3Forms
  payloads, the local fallback, the canvas model/painter, filename safety and
  the BSC search list.

### 17. BNB Smart Chain (56), PancakeSwap and the wrapped-native fix

- Added `BSC` to `src/config.ts`: WBNB, USDT/USDC/BUSD (18 decimals),
  PancakeSwap V2 factory/router, PancakeSwap V3 factory/SmartRouter/QuoterV2
  with fee tiers 100/500/2500/10000, Chainlink BNB/USD and BscScan.
  `SUPPORTED_CHAIN_IDS` is now `[1, 56, 8453]`.
- PublicNode BSC and Binance's dataseed both allowed CORS and state overrides in
  live probes; dRPC is the third endpoint. `BSC_RPC_URLS` and `BSC_RPC_URL`
  override them. The V3 Quoter is `0xB048…5997` (the older `0x78D7…B204` has no
  code on BSC); SmartRouter bytecode contains the 7-field
  `exactInputSingle` selector used by the swap encoder.
- BSC has no public Blockscout instance (`bsc.blockscout.com` and
  `bnb.blockscout.com` return 404) and Routescan rejects chain 56. The registry
  therefore uses `holderIndex: 'geckoterminal'`. Sourcify supplies source/ABI,
  GeckoTerminal supplies holder count and the first indexed pool date, and every
  pool, burn and owner balance is still read from the chain. The report labels
  holder coverage as partial.
- Added canonical BSC blue chips WBNB, USDT, USDC and CAKE, BSC presets and
  curated search rows, `chain=bsc` URL sync, BscScan links and the BSC report
  pill. The token search filters DexScreener on `bsc` and only returns BSC rows.
- Fixed two false positives exposed by WBNB: a public wrapper `deposit()` is now
  treated as self-service, not an unguarded balance rewrite; and the wrapped
  native token skips the DEX lifecycle because it is the quote asset on every
  route. Its `withdraw()` redemption is not a DEX trade. The blue-chip anomaly
  test exempts only the chain's wrapped native, so a non-wrapper blue chip with
  no completed simulation still refuses the SAFE / A override.
- Live CLI: BSC USDT SAFE / A, 1/100, 0.00% buy/sell/transfer, Honeypot No,
  15 pools, $82.07M, 86.6M indexed holders, MATURE 91. BSC CAKE SAFE / A, 8/100,
  completed lifecycle, 20 pools, $18.31M, MATURE 95. Both finished in under 10 s.
- Live browser, signed preview, 1280 and 390 widths: BSC USDT SAFE / A 1/100 in
  3.5 s with the verified badge and `?tab=scanner&chain=bsc&token=…`; CAKE
  SAFE / A 1/100 in 2.2-2.5 s; WBNB SAFE / A 0/100 after the wrapped-native fix
  (no critical findings). Ethereum USDC SAFE / A 0/100 and Base USDC SAFE / A
  1/100 still completed with 0.00% tax.
- Share cards downloaded at 1200x1520 for BSC USDT and CAKE. The CAKE card was
  inspected: token, BSC pill, blue-chip badge, SAFE, A, score, all taxes,
  honeypot, top-10 0.04%, powers, `$18.34M · 20 pools · LP open`, MATURE and the
  watermark are legible. No tainted-canvas error. `Copy image` wrote an
  `image/png` `ClipboardItem` and the button showed `Image copied!`.
- Quota in the live page: after three real scans, a fourth BSC token left the
  old report in place, changed no scan count and opened Step 1; Step 1 switched
  to Step 2 with the exact early-access copy. A repeat CAKE scan still worked
  for free. At 390 px the dialog was 366 px wide, the form stacked, there was no
  horizontal overflow, and Step 1/Step 2 both fit.
- Checks: `npm run typecheck`, `npm run lint`, `npm test` and
  `npm run build:web` pass. The full suite is 153 passed and 5 live-only skipped.
- Hugging Face release `7c7740c` was built from a clean worktree of `hf/main`,
  preserving the Space `README.md` (`sdk: static`) and `.gitattributes`. It
  excludes `AGENTS.md`, `.gitignore`, `tests/`, `.env.local`, build caches and
  screenshots. Author and committer are
  `Tungsten Fern <tungsten-fern@users.noreply.huggingface.co>` with no AI
  trailers. The Space URL is
  `https://tungsten-fern-blockchain-xray.static.hf.space`.
- Production verification on that Space: the exact hero subheadline and trust
  badge render, BSC USDT scans in 2.2 s as SAFE / A 1/100 with the BSC pill and
  blue-chip badge, and Download Card produced a 1200x1520 PNG. The fresh
  origin counted exactly one free scan.
- The production click exposed a label regression: the download button stored
  `Rendering…` as its restore label. The restore now receives the exact fixed
  label. `Download Card` and `Copy Image` are title-cased as requested; after a
  download the button shows `Card saved!`, after a copy `Image copied!`, and both
  return to their original labels. Verified in the preview before the follow-up
  push.
