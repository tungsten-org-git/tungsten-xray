---
title: Tungsten X-Ray
emoji: 🔍
colorFrom: blue
colorTo: indigo
sdk: static
license: mit
pinned: true
tags:
- cryptography
- blockchain
- developer-tools
- visualization
short_description: Plain-English crypto tx, wallet & token risk breakdown
---

# Tungsten X-Ray

**Stop opening 5 tabs to vet one token.** Paste a transaction hash, wallet address, or token contract and get a plain-English answer in seconds. 100% client-side, no wallet connection, no backend of our own.

**Free limit, stated upfront:** token scans use hosted public RPCs and include **10 free token scans per day** (local time). The count resets each day. After the daily cap, add your own RPC endpoint (BYOK) for unlimited scans, or join the Pro waitlist. Deep probes stay part of Pro.

**What the verdict means:** SAFE / CAUTION / DANGER are heuristic risk verdicts built from public on-chain data and trade simulation. They are not security audits and do not guarantee that a token is safe.

- **Live (Version A, PWA):** https://tungsten-org-tungsten-xray.static.hf.space/
- **Suite site (same app):** https://tungsten-suite.tungsten-org.workers.dev/xray/
- **Single-file offline build (Version B):** [`version-b/index.html`](version-b/index.html) — open from `file://`, no network needed for the app shell.
- **Guide:** [Honeypot checker for tokens](https://tungsten-suite.tungsten-org.workers.dev/guides/honeypot-checker)

## What it does

- **Transactions** — decode raw hex or fetch by hash on Bitcoin, Ethereum, BNB Smart Chain, Base, Tron, Solana and Monero. Interactive byte map, decoded fields and a plain-English summary.
- **Wallets** — look up balances and activity for BTC, EVM, Tron, Solana and Monero addresses.
- **Token Analysis** — scan any ERC-20 contract on Ethereum, Base or BSC. Get a heuristic SAFE / CAUTION / DANGER risk verdict with buy/sell/transfer taxes, honeypot simulation, owner powers, proxy and verification status, top holders and liquidity health. This is a risk signal, not a security audit.
- **Faster repeat visits** — the app remembers your last chain, keeps a list of recent scans you can reopen, and saves each completed token scan for the rest of the local day. A saved result opens with no network call and uses no free scan. Click Scan token again to refresh it live.
- **Export** — every decoded transaction and every scan report exports to JSON or CSV.
- **Bring your own RPC (BYOK)** — add your own Ethereum/Base/BSC RPC endpoints in Settings, or directly in the Pro waitlist dialog. With your own RPC, token scans are unlimited and never use the 10 free daily hosted-RPC scans. Deep probes stay Pro.
- **Pro waitlist** — when free scans run out, the dialog offers two paths: join the Pro waitlist or paste your own RPC and keep scanning. Waitlist sign-ups are submitted through Web3Forms (a third-party form service) to our inbox. No wallet connection is used.
- **Offline** — installable PWA with a service worker, plus a "Download Offline HTML" button that saves the complete single-file app.

## Privacy

Everything runs in your browser. No wallet connection, no backend, no cookies and no tracking. Settings, scan history, scan cache and your custom RPC live in `localStorage` on this device only. Two things leave the page: (1) one anonymous count of a page open, scan start or scan finish to our own suite counter (app name and event type only, no IDs, IP addresses not stored), and (2) the optional Pro waitlist form, which sends your handle or email and some request context to our inbox through Web3Forms. The single-file offline build sends no counts.

## Backup contract

Settings → Backup & reset exports one JSON file shared by every Tungsten app:

```json
{ "app": "tungsten-xray", "version": 1, "state": { "...": "..." } }
```

Import restores the same keys; Reset erases all `xray:*` / `xray.*` local data.

## Run locally

```bash
# Version A (PWA) — any static server
cd version-a && python3 -m http.server 8080

# Version B — no server needed
open version-b/index.html
```

## Build Version B

```bash
node scripts/build-single.mjs
```

The shared build script bundles `version-a/js/app.js` with esbuild, inlines all CSS and the scanner bundle, and writes `version-b/index.html`. Set `ESBUILD_BIN` to use a local esbuild binary; otherwise it runs `npx esbuild@0.25.10`.

## Structure

```
version-a/          PWA source of truth
  index.html
  css/              tokens, base, shell, components, style
  js/               app modules (shell.js and backup.js are shared)
  assets/           scanner bundle + social preview
  icons/            favicon and app icon
  manifest.json
  sw.js
version-b/          generated single-file build
erc20-scanner/      source for the browser token scanner bundle
scripts/            build-single.mjs
build.config.json
```

## Design

Part of the Tungsten suite. Shared design tokens, 48px top bar, offline status pill, theme toggle and backup contract come from [`tungsten-shell`](https://huggingface.co/spaces/tungsten-org/tungsten-shell).

Built by **Tungsten Fern** — X: [@TungstenFern](https://x.com/TungstenFern) — contact: **contact.enforced387@passinbox.com**

MIT License.