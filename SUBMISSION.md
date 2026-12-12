# Superteam Earn submission — copy/paste sheet

Track: **AI Agents** (Long Tail: AI Agents with Coingecko Data)
Hackathon page: https://superteam.fun/earn/hackathon/long-tail
Track listing: https://superteam.fun/earn/listing/long-tail-ai-agents-with-coingecko-data/
Deadline: **15 Dec 2026, 23:59 UTC** · Results: 22 Dec 2026

## Project name
Longtail Scout — Solana long-tail opportunity agent

## One-liner
Longtail Scout publishes reproducible walk-forward evidence that its signal beats a plain price list (median forward 7d −0.5%, 65% hit rate vs naive momentum −5.0%/49% on identical days and costs), scores every Solana long-tail token with a transparent five-component model, safety-checks mint/freeze authority AND dangerous Token-2022 extensions (permanent delegate, transfer hook, transfer fee) directly on Solana RPC, streams live CoinGecko WebSocket prices, keeps a 24/7 auditable decision log, exposes an MCP server so other agents can call it, and ships a one-click zero-key demo.

## Description (paste into the submission form)
Most long-tail tools are a sorted price list with a safety checklist stapled on. Longtail Scout leads with the question those tools never answer: does the signal actually beat the price list? Its walk-forward backtest rebuilds the score from data available at each past day only (no look-ahead) and races it against the honest competitor — a naive 7-day-momentum baseline, exactly what a plain sorted price list surfaces — on identical days, forward returns and basket costs. In the current 90-day window the Scout bucket's median forward 7d is −0.5% with a 65% hit rate against the same-day universe median, versus −5.0% and 49% for momentum; the weekly top-10 Scout basket drew down −40.8% against −44.7% for momentum and −48.6% for SOL buy-and-hold. The verdict text on the dashboard is generated from the numbers, not hardcoded — if momentum had won, it would say so — and the caveats (survivorship bias, price/volume sub-model scope) are printed next to the results. That reproducible predictive evidence, not the safety checklist every serious entry has, is the differentiator.

Long-tail Solana tokens hide both the upside and the traps: thin pools, active mint authorities, wash-traded volume, dead markets dressed as momentum. Longtail Scout is an autonomous agent that watches the whole long tail so a human doesn't have to.

Each scan, the agent builds the universe from CoinGecko's Solana-ecosystem market data (hundreds of tokens), enriches the most liquid candidates with onchain pool liquidity, turnover, buy pressure, GT Score and holder data, and verifies mint/freeze authority directly on Solana mainnet via RPC — including the dangerous Token-2022 extensions (permanentDelegate, transferHook, transferFeeConfig) that survive revoked authorities. A transparent scoring model (liquidity 25%, momentum 25%, turnover 15%, safety 25%, size 10%) produces a 0–100 Scout Score and a Scout / Watch / Avoid decision with human-readable reasons. Hard gates — liquidity under $10k, both authorities active, honeypot flag, dead volume, Token-2022 permanent delegate / transfer hook / transfer fee ≥10% — force Avoid regardless of momentum, and no token can be Scout without on-chain verification.

The agent then acts on what changed: scheduled scans (watch mode or in-server autoscan) diff every board against the previous state, log alerts (new Scouts, safety downgrades, 30%+ liquidity drops, confirmed breakouts) to an auditable decision log, publish a dated brief, and surface a "changes since last scan" summary of tokens entering and leaving Scout. The dashboard streams live prices for the top Scout/Watch tokens from CoinGecko's WebSocket CGSimplePrice channel (server-side relay, key never reaches the browser; REST polling fallback without a key, with the active transport labelled in the header). Paste any Solana wallet and the agent reads its real balances on-chain, prices them with CoinGecko data, and flags holdings it rates Avoid.

Because this is the AI Agents track, the product is callable by agents, not just viewable by humans: a zero-dependency MCP server (`npm run mcp`) exposes five tools — `backtest_evidence`, `scout_board`, `token_safety_check` (with live Solana RPC re-verification of authorities and Token-2022 extensions, returned as a pass/fail checklist), `wallet_watch`, `agent_brief` — so any MCP-capable agent can scout the long tail through Longtail Scout. And judges need no key to evaluate any of it: a one-click static snapshot demo (`docs/`, GitHub Pages) shows the Proof-first evidence, the full board and token detail with zero setup, and the full local demo runs zero-key from a bundled snapshot plus public endpoints, with an Analyst key unlocking WebSocket streaming and live rebuilds.

## How the Coingecko API is used
CoinGecko data drives every layer: /coins/markets (Solana-ecosystem universe with 1h/24h/7d/30d changes and sparklines), /coins/{id} (Solana mint resolution), /coins/{id}/market_chart (90-day history for the walk-forward backtest), the onchain surface — token info (GT Score, holders, authority flags), top pools (liquidity, volume, buy/sell counts), trending pools, and token_price for wallet valuation — and the WebSocket API: the server subscribes to the CGSimplePrice channel on wss://stream.coingecko.com/v1 for the top Scout/Watch coin IDs and relays ticks to the dashboard over SSE (REST /simple/price polling fallback when no key is configured). The client supports the hackathon Analyst key (pro-api, including WebSocket), a free Demo key, and a keyless public mode, with disk caching and stale-cache fallback — the demo runs zero-key, and an Analyst key unlocks WebSocket streaming. The same CoinGecko + Solana core backs the MCP tool server (`npm run mcp`), so other agents consume CoinGecko data through Longtail Scout's scored, safety-checked layer. All screens attribute "Data by CoinGecko API"; scores/decisions are labelled as Longtail Scout's own analysis.

## How Solana is used
Mint and freeze authority are verified directly on Solana mainnet via JSON-RPC getAccountInfo for every enriched token (the safety gate never trusts indexer flags alone; the dashboard shows the verification slot). The same RPC read parses Token-2022 mint extensions: permanentDelegate and transferHook hard-gate a token to Avoid, transferFeeConfig is penalised in the safety score. Wallet watch reads real SOL and SPL balances (classic + Token-2022) via getBalance and getTokenAccountsByOwner. The entire universe is Solana-native: pools, liquidity and holder data come from CoinGecko's Solana onchain endpoints.

## Links to fill in at submission time
- Public GitHub repo: https://github.com/mhannan7/longtail-scout
- Live demo / app link: static snapshot demo in `docs/` (GitHub Pages: https://mhannan7.github.io/longtail-scout/ once Pages is enabled from branch `main`, folder `/docs`)
- Demo video (≤3 min): <paste YouTube/Loom/X link>
- X handles: <team names on X>
- X post tagging @coingecko_api and @superteam: <paste post link>

## Pre-submit checklist (from the listing + Builder Kit)
- [ ] Repo is public; README has setup steps, .env.example, "How Coingecko API is used", "How Solana is used", 2–4 screenshots
- [ ] No real API key anywhere in the repo or video (leaked keys = disqualification)
- [ ] Demo video ≤ 3 minutes, viewable by anyone with the link
- [ ] "Data by CoinGecko API" attribution visible on data screens
- [ ] X post published tagging @coingecko_api and @superteam
- [ ] Submitted through the AI Agents track listing before 15 Dec 2026, 23:59 UTC
