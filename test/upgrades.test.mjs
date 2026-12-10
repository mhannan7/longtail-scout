import { test } from "node:test";
import assert from "node:assert/strict";
import { parseCgTick, mergeTick, streamIdsFromBoard } from "../src/stream.mjs";
import { summarizeChanges } from "../src/agent.mjs";
import { runBacktest } from "../src/backtest.mjs";

test("parseCgTick accepts C1 payloads and rejects control frames", () => {
  const tick = parseCgTick({ c: "C1", i: "bitcoin", vs: "usd", p: 61696.68, pp: 1.42, pp7d: 3.8, m: 1.2e12, t: 1780839768 });
  assert.equal(tick.id, "bitcoin");
  assert.equal(tick.price, 61696.68);
  assert.equal(tick.change24h, 1.42);
  assert.equal(tick.at, 1780839768_000);
  assert.equal(parseCgTick({ type: "welcome", sid: "x" }), null);
  assert.equal(parseCgTick({ c: "C1", i: "bitcoin", p: null }), null);
  assert.equal(parseCgTick(null), null);
});

test("mergeTick tracks direction and reports movement", () => {
  const latest = new Map();
  assert.equal(mergeTick(latest, { id: "a", price: 10, at: 1 }), true);
  assert.equal(latest.get("a").direction, 0);
  assert.equal(mergeTick(latest, { id: "a", price: 10, at: 2 }), false);
  assert.equal(mergeTick(latest, { id: "a", price: 11, at: 3 }), true);
  assert.equal(latest.get("a").direction, 1);
  mergeTick(latest, { id: "a", price: 9, at: 4 });
  assert.equal(latest.get("a").direction, -1);
});

test("streamIdsFromBoard puts Scouts first and always includes SOL", () => {
  const board = { tokens: [
    { id: "w1", decision: "Watch", score: 60 },
    { id: "s1", decision: "Scout", score: 80 },
    { id: "a1", decision: "Avoid", score: 99 },
    { id: "s2", decision: "Scout", score: 70 },
  ] };
  assert.deepEqual(streamIdsFromBoard(board), ["s1", "s2", "w1", "solana"]);
});

test("summarizeChanges reports Scout entries and exits", () => {
  const prev = { tokens: [
    { id: "a", symbol: "A", name: "A", score: 70, decision: "Watch" },
    { id: "b", symbol: "B", name: "B", score: 80, decision: "Scout" },
    { id: "c", symbol: "C", name: "C", score: 10, decision: "Avoid" },
  ] };
  const next = { tokens: [
    { id: "a", symbol: "A", name: "A", score: 78, decision: "Scout" },
    { id: "b", symbol: "B", name: "B", score: 40, decision: "Avoid" },
    { id: "c", symbol: "C", name: "C", score: 12, decision: "Avoid" },
    { id: "d", symbol: "D", name: "D", score: 82, decision: "Scout" },
  ] };
  const s = summarizeChanges(prev, next);
  assert.deepEqual(s.enteredScout.map((t) => t.id), ["a", "d"]);
  assert.equal(s.enteredScout[0].from, "Watch");
  assert.equal(s.enteredScout[1].from, "new");
  assert.deepEqual(s.exitedScout.map((t) => t.id), ["b"]);
  assert.equal(s.counts.Scout, 2);
  assert.equal(s.firstScan, false);
  assert.equal(summarizeChanges(null, next).firstScan, true);
});

function fakeChart(days, drift, phase) {
  const prices = [], volumes = [], mcaps = [];
  const t0 = Date.UTC(2026, 8, 1);
  for (let d = 0; d < days; d++) {
    const price = 100 * Math.exp(drift * d) * (1 + 0.05 * Math.sin(d / 5 + phase));
    prices.push([t0 + d * 86400_000, price]);
    volumes.push([t0 + d * 86400_000, 1_000_000 * (1 + 0.3 * Math.sin(d / 7 + phase))]);
    mcaps.push([t0 + d * 86400_000, price * 1_000_000]);
  }
  return { prices, total_volumes: volumes, market_caps: mcaps };
}

test("runBacktest includes the naive momentum baseline on identical mechanics", () => {
  const histories = new Map();
  for (let i = 0; i < 12; i++) histories.set(`tok${i}`, fakeChart(90, (i - 5) * 0.004, i));
  const result = runBacktest(histories, fakeChart(90, 0.001, 0));
  assert.ok(result.baseline, "baseline present");
  assert.ok(result.baseline.bucket.n > 0, "baseline bucket has evaluations");
  assert.ok(Number.isFinite(result.baseline.basket.totalReturn));
  assert.ok(result.equityCurve.every((e) => Number.isFinite(e.momentum)), "equity curve carries momentum series");
  assert.equal(result.equityCurve.length, result.basket.weeks + 1);
});
