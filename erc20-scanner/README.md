# ERC-20 Token Security & Due Diligence Scanner

A production-grade scanner for Ethereum mainnet, Base (chain ID 8453) and
BNB Smart Chain (chain ID 56) ERC-20 tokens. It combines real trade simulation
with static analysis and produces deterministic findings and a two-axis risk
model in a validated JSON report, plus a readable terminal report, a CLI and an
HTTP API. The primary grade covers trading and rug-pull safety; standard issuer
powers are reported on a separate centralization axis. On Base it routes
through Uniswap V2/V3 and Aerodrome V2 (stable and volatile) and Slipstream; on
BSC it routes through PancakeSwap V2 and V3. A native token therefore does not
appear to have zero liquidity. Run timestamps and durations naturally vary.

The scanner answers five questions:

1. Can the token be bought and sold, or is it a honeypot?
2. Does the tax or transfer rule change later, by block or by time?
3. Which privileged powers still exist, and who holds them? These are reported
   separately from the trading grade.
4. Who holds the supply and the liquidity, and can the LP be removed?
5. Is the deployed code the code that was verified?

## Requirements

- Node.js 20.11 or newer (Node 24 is tested).
- An Ethereum, Base and/or BSC JSON-RPC endpoint. The public endpoints work;
  an archive provider gives better results at historical blocks.
- [Foundry](https://book.getfoundry.sh/) `anvil` for fork simulation. Without
  it the scanner falls back to atomic state override.

## Install

```bash
cd erc20-scanner
npm ci
cp .env.example .env    # optional: ETH_RPC_URLS, BASE_RPC_URLS, ETHERSCAN_API_KEY
npm run build:contracts # only when the Solidity fixtures change
npm run build
npm test
```

The CLI loads `.env` from the current directory when it exists. Shell variables
take precedence over the file. `npm run build:contracts` needs `forge` on
`PATH`. The generated TypeScript artifacts are included, so a normal install
does not need Foundry.

## CLI

```bash
# Latest block, automatic simulation mode, readable report.
npx tsx src/cli.ts scan 0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48

# Base mainnet: Aerodrome's AERO, routed through its volatile pool.
npx tsx src/cli.ts scan 0x940181a94A35A4569E4529A3CDfB74e38FD98631 --chain 8453

# Deep probes: size ladder, block offsets, timestamp offsets, extra pools.
npx tsx src/cli.ts scan 0x6982508145454Ce325dDbE47a25d4ec3d2311933 --deep

# Pin a block and write a validated JSON report.
npx tsx src/cli.ts scan 0x1f9840a85d5aF5bf1D1762F925BDADdC4201F984 \
  --block 20000000 --json reports/uni.json

# Force a simulation mode and fail the command on a risky verdict.
npx tsx src/cli.ts scan 0x… --simulation fork --fail-on high

# Other commands.
npx tsx src/cli.ts serve --port 8787
npx tsx src/cli.ts chains
```

Useful flags:

| Flag | Meaning |
| --- | --- |
| `--json <file>` | Write the full report. `-` prints JSON only to stdout. |
| `--chain <id>` | Chain to scan: `1` Ethereum (default), `56` BSC or `8453` Base. |
| `--block <n>` | Pin every read to one block. |
| `--rpc <urls>` | Comma-separated RPC endpoints; overrides the chain's `*_RPC_URLS`. |
| `--simulation auto\|fork\|atomic\|none` | Select the simulation engine. |
| `--deep` | Run time-bomb, limit and cooldown probes. |
| `--no-holders` / `--no-liquidity` | Disable a stage and record the limitation. |
| `--fail-on none\|caution\|high\|critical` | Exit code 2 at that verdict. |
| `--no-color` | Plain terminal output. |

## Simulation modes

| Mode | What it does | Requirements |
| --- | --- | --- |
| `fork` | Starts an ephemeral Anvil fork at the pinned block, trades with real signed transactions from a private, code-free EOA, then discards the fork. | Foundry |
| `atomic` | Runs the compiled `TokenScannerSimulator` through `eth_call` with a state override. No node process and no signing. | Archive state |
| `none` | Skips trading. Static evidence only. | - |
| `auto` | Tries fork, then atomic, then none. | - |

The fork path checks the buy, an ordinary wallet transfer, a sell to a clean
payout address, a same-block repeat sell, a size ladder and optional block and
timestamp probes. The atomic path runs the same lifecycle atomically so a
failed leg cannot leave partial state. On Base both paths select Uniswap V2/V3
or Aerodrome V2/Slipstream pools and encode the matching router route; stable
Aerodrome pools use the `(from, to, stable, factory)` quote tuple.

Both paths sell through the router's
`swapExactTokensForETHSupportingFeeOnTransferTokens` selector first. This is the
variant that accepts a token which takes a sell tax; the standard swap is only a
fallback for routers that do not expose the supporting-fee entry point. The
selected V2 quote path is passed through unchanged, so WETH, USDC and USDT pairs
are all measured against their real pool, and trade sizes use the token's raw
decimals (6, 8, 9 and 18 are covered by regression fixtures).

Only a Uniswap V2 or Aerodrome V2 sell revert can confirm a honeypot. A
non-zero tax, a small output difference or a concentrated-liquidity sell
failure is not enough. Uniswap V3 and Slipstream have no fee-on-transfer swap
variant, so a failed V3/Slipstream sell is reported as unproven rather than as
a honeypot.
A failed buy, a failed approval, a missing receipt or a send error also leaves
the verdict unproven (null), because the sell never ran on-chain.

## HTTP API

```bash
npx tsx src/cli.ts serve --host 127.0.0.1 --port 8787 --api-key "$SCANNER_API_KEY"
```

```bash
curl http://127.0.0.1:8787/healthz
curl http://127.0.0.1:8787/v1/chains

curl -X POST http://127.0.0.1:8787/v1/scan \
  -H 'content-type: application/json' \
  -H "x-api-key: $SCANNER_API_KEY" \
  -d '{"address":"0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48","deepProbes":true}'

# Base scan: chainId 8453.
curl -X POST http://127.0.0.1:8787/v1/scan \
  -H 'content-type: application/json' \
  -d '{"address":"0x940181a94A35A4569E4529A3CDfB74e38FD98631","chainId":8453}'

curl -H "x-api-key: $SCANNER_API_KEY" \
  'http://127.0.0.1:8787/v1/scan/0x1f9840a85d5aF5bf1D1762F925BDADdC4201F984?simulation=fork&chain=1'
```

`GET /v1/chains` lists all three chains with their native symbol and DEX families.
The scan body and `GET /v1/scan/:address` accept `chainId` (or `chain`).

Routes: `GET /healthz`, `GET /v1/chains`, `POST /v1/scan`,
`GET|POST /v1/scan/:address`, `GET /v1/report/:address`. Reports are cached for
five minutes per chain, address, block and options. The API key is optional;
set `SCANNER_API_KEY` or pass `--api-key`.

## Report

```jsonc
{
  "schemaVersion": "1.0",
  "chainId": 1,
  "blockNumber": 26602573,
  "verdict": "SAFE",             // SAFE | CAUTION | DANGER | UNKNOWN
  "riskScore": 1,                // trading-safety score, 0..100
  "grade": "A",
  "confidence": "HIGH",
  "blueChip": { "verified": true, "name": "USD Coin", "symbol": "USDC", "category": "Stablecoin", "address": "0xA0b8…eB48", "note": "Verified stablecoin issued by Circle." },
  "tradingSafety": { "score": 1, "verdict": "SAFE", "grade": "A", "anomaly": false, "summary": [] },
  "centralization": { "score": 57, "rawScore": 82, "level": "ELEVATED", "mitigation": 25, "standardPowers": ["MINT", "BLACKLIST", "PAUSE_TRADING", "UPGRADE"] },
  "maturity": { "score": 100, "tier": "MATURE", "ageDays": 2998, "poolCount": 20, "holderCount": 1000000 },
  "token": { "address": "0x…", "name": "USD Coin", "symbol": "USDC", "decimals": 6 },
  "findings": [
    {
      "id": "CAPABILITY_MINT",
      "category": "PRIVILEGE",
      "area": "CENTRALIZATION",   // TRADING | CENTRALIZATION | QUALITY
      "severity": "MEDIUM",       // CRITICAL | HIGH | MEDIUM | INFO
      "confidence": "HIGH",
      "title": "Owner can mint new tokens",
      "description": "Plain-English explanation.",
      "evidence": ["Detected from source", "..."],
      "recommendation": "Confirm the mint function is renounced or governed by a timelock."
    }
  ],
  "contract": { "bytecode": {}, "proxy": {}, "verification": {}, "source": {} },
  "ownership": { "owner": "0x…", "capabilities": {}, "taxReadouts": [] },
  "holders": { "concentration": {}, "holders": [] },
  "liquidity": { "pools": [] },
  "simulation": { "mode": "FORK", "buy": {}, "transfer": {}, "sell": {} },
  "dataSources": {},
  "limitations": []
}
```

The primary `riskScore`, `verdict` and `grade` use only `TRADING` findings:
honeypot behaviour, buy/sell/transfer tax, hidden tax changes, transfer locks
and cooldowns, fake renouncements, and thin or unlocked liquidity. Proven
behaviour applies hard caps: confirmed honeypot 98, tax time-bomb 95, public
trading mutator 88, implementation self-destruct 90, missing liquidity 70.
The primary verdict is one of `SAFE`, `CAUTION` or `DANGER` (or `UNKNOWN`),
with the 0-100 score and A-F grade. A measured transfer tax is a primary
hazard: 5% is INFO, 10% is MEDIUM, 20% is HIGH, and 50% or more is CRITICAL.

Standard issuer capabilities (`MINT`, `BLACKLIST`, `PAUSE_TRADING`, `UPGRADE`,
`EXTERNAL_CALL`) are `CENTRALIZATION` findings. They appear in a dedicated
`centralization` section and in the UI card, with the raw score, the maturity
mitigation and the remaining admin exposure. They do not lower the trading
grade. Maturity adds up to 25 mitigation points from token age, liquidity depth,
active pool count and holder breadth. It never cancels a honeypot or an
excessive tax.

A match in the per-chain blue-chip registry is strict: chain ID plus the exact
EIP-55 checksummed contract address. On a completed clean simulation a match
caps the trading score at 8 and forces `SAFE` / grade A. A live anomaly still
wins: honeypot, failed legs, 5% or more buy/sell tax, dynamic detonation, no
primary pool, or less than $100k liquidity. The score is deterministic for the
same block and inputs, except for the documented blue-chip launch-date
fallback.

## Detection coverage

- Honeypot: buy, approve, transfer and sell lifecycle with receipt and balance
  checks.
- Dynamic tax: measured tax at the baseline, at +1, +2 and +5 blocks and at
  +1 hour and +1 day.
- Block and timestamp time-bombs, including a sell that starts to fail later.
- Maximum transaction and maximum wallet limits through a size ladder.
- Same-block cooldown and anti-bot sell guards.
- Trading controls: balance rewrite, tax changes, transfer limits, trading
  toggles and owner restore paths.
- Issuer controls: mint, blacklist/freeze, pause and upgrade capabilities,
  reported on the centralization axis.
- Per-chain blue-chip registry for canonical Ethereum and Base assets, matched
  by exact checksummed address.
- Fake renouncement: an owner restore path while `owner()` is zero or a burn
  address.
- Proxy detection: EIP-1967, EIP-1167, beacon, custom implementation slots.
  The implementation is analysed, not only the proxy shell.
- Hidden privileged selectors in bytecode that the verified ABI does not
  document. Proxy-interface selectors are excluded.
- Source analysis: parser-level writes, guards, modifier checks, assembly call
  names, initializer handling, mint/burn separation, tax bounds.
- Holders: owner and top-10 concentration, pools, lockers (including
  veToken escrows), burns and circulating supply. Balances are re-read at the
  pinned block; Blockscout, Routescan or GeckoTerminal supply the candidate
  addresses and the report labels which index it used.
- Liquidity: Uniswap V2 and V3, SushiSwap, Aerodrome V2 stable and volatile,
  Aerodrome Slipstream, reserve and LP analysis, LP burn and locker tags, and
  the token-contract escrow case.
- Base metadata: Sourcify (8453), Base Blockscout, optional Basescan, and
  GeckoTerminal for total holder counts and creator fallback.
- BSC metadata: Sourcify (56) for source and ABI, BscScan links, and
  GeckoTerminal for holder breadth and the first indexed pool date. BSC has no
  public Blockscout instance and Routescan does not index chain 56, so holder
  addresses are not enumerated; known pool, burn and owner balances are still
  read on-chain and labelled as partial coverage.

## Tests

```bash
npm run typecheck                    # tsc, no emit
npm run lint                         # ESLint, zero warnings
npm test                             # all offline tests (starts a local Anvil)
npm run test:unit                    # parser, two-axis scoring, math, bytecode, web helpers
npm run test:fork                    # simulation integration tests
LIVE_SCAN=1 npm run test:live        # mainnet USDC, UNI and PEPE benchmarks
```

Tests live in `tests/` and the mock contracts in `tests/contracts/`. The
published package contains only `dist/` and `README.md`. Offline tests deploy
the local mocks on an empty Anvil chain, so they need no network. `base-chain`
covers the Base registry, Aerodrome/Slipstream routing and explorer URLs; the
Ethereum suites stay green. Live tests are opt-in and need a mainnet RPC. The
live fork benchmark needs `anvil`; without it that one test is skipped.

The adversarial fixtures include a classic honeypot, a dynamic tax that arms
after a delay, a tax armed at a fixed activation block, a same-block cooldown, a
blacklist, a maximum-transaction limit, a token that silently ignores approve,
a fake renouncement and a clean token for false-positive control. Blue-chip
coverage checks USDC on Ethereum and Base (SAFE / grade A, verified badge,
separate admin powers, MATURE stability) and a fake USDC symbol at a
non-canonical address, which gets no override. The web suite covers the 3-scan
quota, Deep Probes gating, Web3Forms payloads, the 2x PNG card model and the BSC
chain/PancakeSwap/blue-chip registry.

## Browser UI

The static site in the repository root (`index.html`, `src/`, `assets/scanner.js`)
adds three product features on top of the scanner:

- **Free scan quota.** Three completed unique contract scans are allowed in
  `localStorage`. Invalid input and a repeat scan of an already-counted token do
  not use a slot. The fourth new token, and the Deep Probes toggle, open a
  two-step Pro intent modal. Step 1 records `pro_intent_click`; Step 2 collects
  an X handle or email and records `pro_invite_request`.
- **Web3Forms delivery.** The modal POSTs JSON to
  `https://api.web3forms.com/submit`. Set `VITE_WEB3FORMS_ACCESS_KEY` in a Vite
  build, `window.BLOCKCHAIN_XRAY_CONFIG.web3formsAccessKey`, or a
  `<meta name="web3forms-access-key">` tag. The static page ships a public
  Web3Forms routing key in that meta tag. This key is safe to commit: it only
  routes form mail to the owner's inbox and does not grant account access.
  A 2xx response with `success:false`, an HTTP error or a network error is a
  delivery failure. The event is stored in `xray:paywall-events:v1`, Step 2
  stays open with a retry message, and the invite flag is not set. With no key,
  the same retry message shows and the event is stored locally.
- **Share card.** `Download card` renders a 2x, 600x760 PNG receipt with the
  token, chain, verdict, grade, score, buy/sell/transfer tax, honeypot, top-10
  share, contract powers, liquidity and maturity. `Copy image` writes the PNG to
  the clipboard where `ClipboardItem` is available. Only text and vector shapes
  are drawn, so the canvas is never tainted.
- **Auto-scan.** Selecting a search result starts the scan. Pasting or typing a
  complete 42-character EVM address starts a scan after 250 ms; the
  `Scan token` button still forces a manual re-scan.

## Architecture

```text
src/
  config.ts     declarative chain registry: Ethereum, BSC and Base
  rpc.ts        JSON-RPC pool: retries, failover, rate limiting, batching
  evm/          bytecode, selectors, ABI normalisation, proxy detection
  indexers/     Blockscout, Sourcify, Etherscan v2, 4byte
  analysis/     contract, source, state, holders, liquidity, creation
  simulation/   fork (signed txs), atomic (state override), deep probes
  bluechip.ts   strict per-chain canonical asset registry
  scoring/      two-axis findings, maturity and deterministic score
  report/       zod schema, validated builder, text renderer
  utils/        math, address, hex, retry/backoff and collection helpers
  api.ts        HTTP server with auth, queue and cache
  cli.ts        scan, serve and chains commands
tests/          unit, integration and Solidity fixtures (not packaged)
```

All read stages pin one block. The report records that block, its hash, the data
sources and every limitation the scanner hit, so a reader can tell the
difference between "no risk found" and "this stage could not run".

## Supported chains

`src/config.ts` is the single chain registry. It declares wrapped native
tokens, Multicall3, stablecoins, V2, V3 and Aerodrome factories/routers, the
Aerodrome pool-family interface (stable flag or tick spacing), Chainlink feeds,
Blockscout, Sourcify, Routescan, a per-chain holder index (`routescan` or
`blockscout`), GeckoTerminal and explorer helpers.

- **Ethereum mainnet (1):** Uniswap V2/V3, SushiSwap V2, WETH, USDC, USDT, DAI,
  Chainlink ETH/USD and DAI/USD, Etherscan v2, Blockscout and Routescan.
- **Base mainnet (8453):** WETH `0x4200…0006`, Multicall3 `0xcA11…CA11`,
  USDC `0x8335…2913`, USDbC, official Uniswap V2/V3, Aerodrome V2
  (volatile/stable) and Slipstream. USDC is the preferred quote; WETH is the
  native-wrapped fallback.
- **BNB Smart Chain (56):** WBNB `0xbb4C…095c`, Multicall3 `0xcA11…CA11`,
  USDT, USDC and BUSD (all 18 decimals), PancakeSwap V2 factory/router and
  PancakeSwap V3 factory/SmartRouter/QuoterV2 with fee tiers 100, 500, 2500 and
  10000. PancakeSwap V2 sells use the fee-on-transfer router variant. PublicNode
  is primary, Binance's dataseed is the first failover and dRPC is third.

The blue-chip registry in `src/bluechip.ts` covers USDC, USDT, DAI, WETH,
WBTC, UNI, LINK, AAVE and PEPE on Ethereum; USDC, USDbC, WETH, cbETH, AERO and
BRETT on Base; and WBNB, USDT, USDC and CAKE on BSC. A symbol is never enough:
only the exact checksummed contract address on the matching chain matches. A
canonical wrapped native token is exempt from a failed-simulation anomaly
because it is the quote asset on every route; its redemption is `withdraw()`, not
a DEX trade.

Adding Arbitrum or Polygon is a new `ChainConfig` entry plus a DEX family only
when that chain has a custom pool interface. Analysis, scoring, the CLI, API and
browser code read the registry; no chain-specific address is embedded in them.
RPC defaults are chain-aware: `ETH_RPC_URLS` and `BASE_RPC_URLS` override the
built-in pools.

## Limitations

- Holder coverage uses up to 50 indexed addresses: Blockscout on Base and
  Routescan on Ethereum. Every balance is re-read on-chain. Smaller holders are
  not enumerated. BSC has no public holder-address index, so only GeckoTerminal
  aggregate breadth and on-chain pool, burn and owner balances are shown.
- BSC token age falls back to the first indexed GeckoTerminal pool when the
  creation block is unavailable. Canonical BSC blue chips use their known
  launch date. There is no public Blockscout or Routescan deployment for
  chain 56.
- When the holder page is unavailable, the browser and CLI fall back to
  GeckoTerminal aggregate top-10 and holder-count data. The report labels it as
  `geckoterminal`; it cannot tag individual pools, lockers or burns.
- Base Blockscout is keyless but its public endpoint can reject data-center
  IPs. The browser path normally receives real tagged holders; a blocked CLI
  falls back to the aggregate index.
- LP locker detection uses Blockscout tags ("Voting Escrow", "Lock", "Locker",
  "Treasury", "Vesting"). A lock with no tag is reported as untagged, not as
  locked.
- V3 and Slipstream liquidity is estimated from the pool quote balance. It is
  not a locked liquidity measurement.
- Base creator metadata prefers Blockscout, then GeckoTerminal. The creator is
  the deployer, not necessarily the current owner.
- Historical creation timestamps need an archive RPC. When the timestamp is
  missing, the scanner uses block distance as a maturity fallback. For a
  canonical blue-chip asset, it may use the registry's known launch date and
  labels that fact in the report.
- Stablecoin quotes are valued at $1.00 unless a Chainlink DAI/USD feed is
  available.
- Fork simulation uses signed transactions on a throwaway fork; it does not
  send anything to mainnet.
- A rebasing or reflection token can change balances between the buy and sell
  legs. The measured tax then includes that balance change; the scanner does
  not call such a token a honeypot unless the V2 sell itself reverts.
- The report is automated evidence, not financial advice.

## License

MIT
