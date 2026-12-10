# Demo video script (≤ 3 minutes)

Record the dashboard at 1080p. Speak the narration, or use captions. Keep the
"Data by CoinGecko API" attribution visible in frame whenever data is shown.
Lead with the predictive evidence — that is the differentiator.

## 0:00–0:25 — Proof first
**On screen:** dashboard header, zero-key banner, then the "Proof first" evidence hero with the Scout vs naive-momentum comparison table.
**Say:** "Most long-tail tools show you a sorted price list and call it insight. Longtail Scout publishes its own exam results first. Our walk-forward backtest rebuilds the score from past data only, then races it against naive seven-day momentum — the honest price list — on identical days and costs. Median forward return: minus zero point five percent versus minus five. Hit rate: sixty-five versus forty-nine. The verdict is generated from the numbers, not hardcoded."

## 0:25–0:55 — The board and the model
**On screen:** Top Scouts spotlight cards with live prices, board scroll, "RPC-verified only" toggle.
**Say:** "Then the picks. The agent builds its universe from CoinGecko's Solana-ecosystem markets, enriches candidates with onchain liquidity, turnover, buy pressure and GT Score, and scores every token on liquidity, momentum, turnover, safety and size. Prices stream live from CoinGecko. Hard gates force Avoid — under ten thousand dollars of liquidity, both authorities active, a honeypot flag — and no token can be Scout until its mint and freeze authority are verified revoked, directly on Solana RPC."

## 0:55–1:30 — Token detail
**On screen:** click a Scout row; score decomposition, safety checklist with slot number, reasons, top pools.
**Say:** "Every decision explains itself: the score decomposition, the on-chain safety checklist with the exact Solana slot we verified at, and the agent's reasons in plain language. This is the audit trail a trader actually needs before touching a long-tail token."

## 1:30–2:00 — The agent at work, and MCP
**On screen:** "Run agent scan", changes strip, decision log, then the "Use this agent from your agent" MCP card.
**Say:** "This is an agent, not a static dashboard. Scheduled scans diff against the previous state, track which tokens entered or left Scout, and log what changed. And because this is the AI Agents track, other agents can call Longtail Scout directly: an MCP server exposes the board, live safety checks, the backtest evidence and wallet watch as tools."

## 2:00–2:30 — Wallet watch
**On screen:** paste a Solana wallet; priced holdings and an Avoid alert if present.
**Say:** "Paste your wallet and the agent reads your real balances on Solana, prices them with CoinGecko, and flags any holding it rates Avoid."

## 2:30–3:00 — Evidence and close
**On screen:** full backtest panel: bucket cards, equity curves (Scout vs momentum vs SOL), caveats; end on the header with the zero-key banner.
**Say:** "The full evidence is here, caveats printed next to the results — survivorship bias, sub-model scope, all of it. And this entire demo runs with no API key; an Analyst key unlocks WebSocket streaming. Longtail Scout: proof first, safety-checked on-chain, honest about its own evidence. Data by CoinGecko API."

## Shot list (also the README screenshots)
1. Board with proof-first hero — `screenshots/1-board.png`
2. Token detail drawer with safety checklist — `screenshots/2-detail.png`
3. Full backtest evidence panel with equity curve — `screenshots/3-evidence.png`
