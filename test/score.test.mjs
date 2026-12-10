import { test } from "node:test";
import assert from "node:assert/strict";
import { scoreUniverse, percentileRank, SCOUT_LINE } from "../src/score.mjs";
import { runBacktest } from "../src/backtest.mjs";

const base = {
  price: 1, mcap: 30_000_000, volume24h: 500_000, change24h: 5, change7d: 12, change30d: 20,
  sparkline7d: Array.from({ length: 50 }, (_, i) => 1 + i * 0.002),
  liquidityUsd: 800_000, turnover: 0.4, gtScore: 75, holders: 5000, devHoldingPct: 3,
  mintAuthority: null, freezeAuthority: null, isHoneypot: false, buyPressure: 0.6, verified: true,
};

test("percentileRank is monotonic and bounded", () => {
  const xs = [1, 2, 3, 4, 5];
  assert.ok(percentileRank(xs, 5) > percentileRank(xs, 1));
  assert.ok(percentileRank(xs, 3) >= 0 && percentileRank(xs, 3) <= 100);
});

test("a healthy verified token can reach Scout", () => {
  const weak = { ...base, id: "weak", symbol: "WEAK", change7d: -20, change30d: -35, liquidityUsd: 20_000, gtScore: 20, holders: 50 };
  const strong = { ...base, id: "strong", symbol: "STRONG" };
  const [top] = scoreUniverse([weak, strong]);
  assert.equal(top.id, "strong");
  assert.equal(top.decision, "Scout");
});

test("hard gates force Avoid regardless of momentum", () => {
  const gated = { ...base, id: "g", symbol: "G", liquidityUsd: 5_000, change7d: 300 };
  const [row] = scoreUniverse([gated, { ...base, id: "ok", symbol: "OK" }]);
  const g = [row].find((r) => r.id === "g") ?? scoreUniverse([gated])[0];
  assert.equal(g.decision, "Avoid");
  assert.ok(g.gates.length > 0);
});

test("unverified rows cannot be Scout", () => {
  const unverified = { ...base, id: "u", symbol: "U", verified: false, liquidityUsd: null, turnover: null };
  const [row] = scoreUniverse([unverified]);
  assert.notEqual(row.decision, "Scout");
  assert.ok(row.score < SCOUT_LINE);
});

test("active mint+freeze authority gates obscure tokens to Avoid", () => {
  const obscure = { ...base, id: "r", symbol: "R", mintAuthority: "SomeKey", freezeAuthority: "SomeKey", gtScore: 30, holders: 120 };
  const [row] = scoreUniverse([obscure]);
  assert.equal(row.decision, "Avoid");
  assert.ok(row.gates.some((g) => g.includes("authority")));
});

test("issuer-controlled tokens are penalised, not gated, when trust signals are strong", () => {
  const issuer = { ...base, id: "i", symbol: "I", mintAuthority: "IssuerKey", freezeAuthority: "IssuerKey", gtScore: 72, holders: 15000 };
  const revoked = { ...base, id: "v", symbol: "V" };
  const scored = scoreUniverse([issuer, revoked]);
  const i = scored.find((r) => r.id === "i");
  const v = scored.find((r) => r.id === "v");
  assert.equal(i.gates.length, 0);
  assert.ok(i.components.safety < v.components.safety - 40);
});

function fakeChart(days, drift, vol = 1000) {
  const prices = [], volumes = [], mcaps = [];
  let p = 1;
  for (let i = 0; i < days; i++) {
    p *= 1 + drift + Math.sin(i / 5) * 0.01;
    const ts = Date.UTC(2026, 8, 1) + i * 86400_000;
    prices.push([ts, p]); volumes.push([ts, vol * (1 + i / 50)]); mcaps.push([ts, p * 30_000_000]);
  }
  return { prices, total_volumes: volumes, market_caps: mcaps };
}

test("backtest runs walk-forward and produces buckets + equity curve", () => {
  const histories = new Map();
  for (let i = 0; i < 12; i++) histories.set(`tok${i}`, fakeChart(90, 0.002 * (i - 5)));
  const result = runBacktest(histories, fakeChart(90, 0.001));
  assert.equal(result.universe, 12);
  assert.ok(result.buckets.Scout.n > 0);
  assert.ok(result.equityCurve.length > 3);
  assert.ok(Number.isFinite(result.basket.totalReturn));
  assert.ok(result.caveats.length >= 3);
});
