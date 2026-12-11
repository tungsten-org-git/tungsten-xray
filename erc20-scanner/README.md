# ERC-20 Token Security & Due Diligence Scanner

A production-grade scanner for Ethereum mainnet ERC-20 tokens. It combines real
trade simulation with static analysis and produces deterministic findings and a
deterministic risk score in a validated JSON report, plus a readable terminal
report, a CLI and an HTTP API. Run timestamps and durations naturally vary.

The scanner answers five questions:

1. Can the token be bought and sold, or is it a honeypot?
2. Does the tax or transfer rule change later, by block or by time?
3. Which privileged powers still exist, and who holds them?
4. Who holds the supply and the liquidity, and can the LP be removed?
5. Is the deployed code the code that was verified?

## Requirements

- Node.js 20.11 or newer (Node 24 is tested).
- An Ethereum mainnet JSON-RPC endpoint. The public endpoints work; an archive
  provider gives better results at historical blocks.
- [Foundry](https://book.getfoundry.sh/) `anvil` for fork simulation. Without
  it the scanner falls back to atomic state override.

## Install

```bash
cd erc20-scanner
npm ci
cp .env.example .env    # optional: set ETH_RPC_URLS and ETHERSCAN_API_KEY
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
| `--block <n>` | Pin every read to one block. |
| `--rpc <urls>` | Comma-separated RPC endpoints; overrides `ETH_RPC_URLS`. |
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
failed leg cannot leave partial state.

Both paths sell through the router's
`swapExactTokensForETHSupportingFeeOnTransferTokens` selector first. This is the
variant that accepts a token which takes a sell tax; the standard swap is only a
fallback for routers that do not expose the supporting-fee entry point. The
selected V2 quote path is passed through unchanged, so WETH, USDC and USDT pairs
are all measured against their real pool, and trade sizes use the token's raw
decimals (6, 8, 9 and 18 are covered by regression fixtures).

Only a V2 sell revert can confirm a honeypot. A non-zero tax, a small output
difference or a V3 sell failure is not enough. V3 has no fee-on-transfer swap
variant, so a failed V3 sell is reported as unproven rather than as a honeypot.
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

curl -H "x-api-key: $SCANNER_API_KEY" \
  'http://127.0.0.1:8787/v1/scan/0x1f9840a85d5aF5bf1D1762F925BDADdC4201F984?simulation=fork'
```

Routes: `GET /healthz`, `GET /v1/chains`, `POST /v1/scan`,
`GET|POST /v1/scan/:address`, `GET /v1/report/:address`. Reports are cached for
five minutes per address, block and options. The API key is optional; set
`SCANNER_API_KEY` or pass `--api-key`.

## Report

```jsonc
{
  "schemaVersion": "1.0",
  "chainId": 1,
  "blockNumber": 26602573,
  "verdict": "CAUTION",          // LOW_RISK | CAUTION | HIGH_RISK | DANGEROUS
  "riskScore": 27,               // 0..100
  "grade": "C",
  "confidence": "HIGH",
  "token": { "address": "0x…", "name": "USD Coin", "symbol": "USDC", "decimals": 6 },
  "findings": [
    {
      "id": "CAPABILITY_MINT",
      "category": "PRIVILEGE",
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

Scores add weighted findings: CRITICAL 45, HIGH 18, MEDIUM 7, INFO 1, scaled by
finding confidence. Proven behaviour then applies hard caps: confirmed honeypot
98, tax time-bomb 95, public privileged mutator 88, implementation
self-destruct 90, missing liquidity 70. The score is deterministic for the same
block and inputs.

## Detection coverage

- Honeypot: buy, approve, transfer and sell lifecycle with receipt and balance
  checks.
- Dynamic tax: measured tax at the baseline, at +1, +2 and +5 blocks and at
  +1 hour and +1 day.
- Block and timestamp time-bombs, including a sell that starts to fail later.
- Maximum transaction and maximum wallet limits through a size ladder.
- Same-block cooldown and anti-bot sell guards.
- Blacklist, pause, mint, balance rewrite, tax, limit, trading toggle, upgrade
  and owner-restore capabilities.
- Fake renouncement: an owner restore path while `owner()` is zero or a burn
  address.
- Proxy detection: EIP-1967, EIP-1167, beacon, custom implementation slots.
  The implementation is analysed, not only the proxy shell.
- Hidden privileged selectors in bytecode that the verified ABI does not
  document. Proxy-interface selectors are excluded.
- Source analysis: parser-level writes, guards, modifier checks, assembly call
  names, initializer handling, mint/burn separation, tax bounds.
- Holders: owner and top-10 concentration, pools, burns and circulating supply.
  Balances are re-read at the pinned block.
- Liquidity: Uniswap V2 and V3, SushiSwap, reserve and LP analysis, LP burn and
  locker tags, and the token-contract escrow case.

## Tests

```bash
npm run typecheck                    # tsc, no emit
npm run lint                         # ESLint, zero warnings
npm test                             # all offline tests (starts a local Anvil)
npm run test:unit                    # parser, scoring, math, bytecode
npm run test:fork                    # simulation integration tests
LIVE_SCAN=1 npm run test:live        # mainnet USDC, UNI and PEPE benchmarks
```

Tests live in `tests/` and the mock contracts in `tests/contracts/`. The test
tree is local-only: it is excluded from git and from the published package. The
package contains only `dist/` and `README.md`. Offline tests deploy the local
mocks on an empty Anvil chain, so they need no network. Live tests are opt-in and need a mainnet RPC. The live fork benchmark
needs `anvil`; without it that one test is skipped.

The adversarial fixtures include a classic honeypot, a dynamic tax that arms
after a delay, a tax armed at a fixed activation block, a same-block cooldown, a
blacklist, a maximum-transaction limit, a token that silently ignores approve,
a fake renouncement and a clean token for false-positive control.

## Architecture

```text
src/
  config.ts     chain registry and protocol constants
  rpc.ts        JSON-RPC pool: retries, failover, rate limiting, batching
  evm/          bytecode, selectors, ABI normalisation, proxy detection
  indexers/     Blockscout, Sourcify, Etherscan v2, 4byte
  analysis/     contract, source, state, holders, liquidity, creation
  simulation/   fork (signed txs), atomic (state override), deep probes
  scoring/      findings and deterministic score with hard caps
  report/       zod schema, validated builder, text renderer
  utils/        math, address, hex, retry/backoff and collection helpers
  api.ts        HTTP server with auth, queue and cache
  cli.ts        scan, serve and chains commands
tests/          unit, integration and Solidity fixtures (not packaged)
```

All read stages pin one block. The report records that block, its hash, the data
sources and every limitation the scanner hit, so a reader can tell the
difference between "no risk found" and "this stage could not run".

## Mainnet today, one config away from more chains

Ethereum mainnet is the only configured chain. `src/config.ts` describes
wrapped native tokens, stablecoins, V2 and V3 factories and routers, Chainlink
ETH/USD and DAI/USD feeds, Blockscout, Sourcify and Etherscan. Adding Base, BSC
or Arbitrum is a new `ChainConfig` entry; the analysis and simulation layers do
not contain mainnet addresses.

## Limitations

- Holder coverage uses the Blockscout holder page (up to 50 addresses). Smaller
  holders are not enumerated.
- LP locker detection uses Blockscout tags. A lock that has no tag is reported
  as untagged, not as locked.
- V3 liquidity is estimated from the pool quote balance. It is not a locked
  liquidity measurement.
- Historical creation timestamps need an archive RPC. When the timestamp is
  missing, the scanner uses block distance as a maturity fallback.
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
