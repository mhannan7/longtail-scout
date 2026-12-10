// Build the walk-forward backtest evidence file (data/backtest.json).
// Fetches 90 days of daily CoinGecko history for the most liquid
// long-tail tokens plus SOL as benchmark, then runs src/backtest.mjs.
import "../src/env.mjs";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { solanaMarkets, marketChart } from "../src/coingecko.mjs";
import { runBacktest } from "../src/backtest.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const STABLE = new Set(["usdt", "usdc", "dai", "usds", "usde", "pyusd", "fdusd", "tusd", "usdd", "usd1", "usdg"]);

const rows = await solanaMarkets(2);
const universe = rows
  .filter((r) => r.market_cap >= 1_000_000 && r.market_cap <= 3_000_000_000 && (r.total_volume ?? 0) >= 10_000)
  .filter((r) => !STABLE.has(r.symbol?.toLowerCase()) && r.id !== "solana")
  .sort((a, b) => (b.total_volume ?? 0) - (a.total_volume ?? 0))
  .slice(0, 40);
console.log(`backtest universe: ${universe.length} tokens`);

const histories = new Map();
for (const row of universe) {
  try {
    histories.set(row.id, await marketChart(row.id, 90));
    console.log(`  history ok: ${row.id}`);
  } catch (err) {
    console.log(`  history failed: ${row.id} (${err.message})`);
  }
}
const sol = await marketChart("solana", 90);
const result = runBacktest(histories, sol);
await writeFile(path.join(ROOT, "data", "backtest.json"), JSON.stringify(result, null, 2));
console.log(JSON.stringify({
  universe: result.universe,
  windowDays: result.windowDays,
  buckets: result.buckets,
  scoutHitRate: result.scoutHitRate,
  basket: result.basket,
  benchmark: result.benchmark,
}, null, 2));
