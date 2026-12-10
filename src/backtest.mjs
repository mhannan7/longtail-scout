// Walk-forward backtest for the Longtail Scout signal.
//
// Method (no look-ahead): at each day t we rebuild the score from data
// available up to t only — 7d/30d momentum, volume trend, volatility and
// market-cap size from CoinGecko daily history — then measure the
// forward 7-day return of each decision bucket. A weekly-rebalanced
// top-10 paper basket (0.5% cost on turnover) is tracked against
// buy-and-hold SOL.
//
// Honest limits, stated in the UI and README:
//   * The backtest validates the price/volume sub-model. Liquidity depth
//     and safety gates are point-in-time onchain checks and cannot be
//     replayed from daily history, so live "Scout" is stricter than the
//     backtested bucket.
//   * The universe is today's listed long-tail tokens (survivorship
//     bias: tokens that died inside the window are missing).
//   * Daily evaluations overlap; the basket uses non-overlapping weeks.

import { percentileRank, SCOUT_LINE, WATCH_LINE } from "./score.mjs";

function dailySeries(chart) {
  const byDay = new Map();
  const put = (rows, key) => {
    for (const [ts, v] of rows ?? []) {
      const day = new Date(ts).toISOString().slice(0, 10);
      const row = byDay.get(day) ?? { day };
      row[key] = v;
      byDay.set(day, row);
    }
  };
  put(chart.prices, "price");
  put(chart.total_volumes, "volume");
  put(chart.market_caps, "mcap");
  return [...byDay.values()].filter((r) => r.price > 0).sort((a, b) => a.day.localeCompare(b.day));
}

function featuresAt(series, t) {
  if (t < 30) return null;
  const p = (i) => series[i].price;
  const ret7 = p(t) / p(t - 7) - 1;
  const ret30 = p(t) / p(t - 30) - 1;
  const avgVol = (from, to) => {
    const xs = series.slice(from, to + 1).map((r) => r.volume ?? 0);
    return xs.reduce((s, x) => s + x, 0) / Math.max(1, xs.length);
  };
  const volTrend = avgVol(t - 6, t) / Math.max(1, avgVol(t - 29, t));
  const rets = [];
  for (let i = t - 13; i <= t; i++) rets.push(Math.log(p(i) / p(i - 1)));
  const mean = rets.reduce((s, x) => s + x, 0) / rets.length;
  const volatility = Math.sqrt(rets.reduce((s, x) => s + (x - mean) ** 2, 0) / rets.length);
  return { ret7, ret30, volTrend, volatility, mcap: series[t].mcap ?? null };
}

function sizeScore(mcap) {
  if (!mcap || mcap <= 0) return 40;
  const d = Math.log10(mcap) - Math.log10(30_000_000);
  return Math.max(0, Math.min(100, 100 * Math.exp(-(d * d) / (2 * 0.9 * 0.9))));
}

function median(xs) {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
}

function maxDrawdown(equity) {
  let peak = -Infinity, worst = 0;
  for (const v of equity) {
    peak = Math.max(peak, v);
    worst = Math.min(worst, v / peak - 1);
  }
  return worst;
}

/**
 * histories: Map<id, marketChartBody>; solHistory: marketChartBody.
 * Returns the full evidence object rendered by the dashboard.
 */
export function runBacktest(histories, solHistory) {
  const seriesById = new Map();
  for (const [id, chart] of histories) {
    const s = dailySeries(chart);
    if (s.length >= 45) seriesById.set(id, s);
  }
  const sol = dailySeries(solHistory);
  const ids = [...seriesById.keys()];
  const minLen = Math.min(...ids.map((id) => seriesById.get(id).length), sol.length);

  const bucketReturns = { Scout: [], Watch: [], Avoid: [], Universe: [] };
  let scoutHits = 0, scoutEvals = 0;
  // Naive baseline a price-list dashboard would show: rank by 7d momentum
  // alone. Same walk-forward days, same forward returns, same basket cost
  // — so the comparison panel is apples-to-apples.
  const baselineReturns = [];
  let baselineHits = 0, baselineEvals = 0;
  const weeklyPicks = []; // { t, picks: [ids] }
  const weeklyBaselinePicks = [];

  for (let t = 30; t <= minLen - 8; t++) {
    const feats = new Map();
    for (const id of ids) {
      const f = featuresAt(seriesById.get(id), t);
      if (f) feats.set(id, f);
    }
    if (feats.size < 10) continue;
    const ctx = {
      ret7: [...feats.values()].map((f) => f.ret7),
      ret30: [...feats.values()].map((f) => f.ret30),
      volTrend: [...feats.values()].map((f) => f.volTrend),
      volatility: [...feats.values()].map((f) => f.volatility),
    };
    const scored = [];
    for (const [id, f] of feats) {
      const momentum = 0.6 * percentileRank(ctx.ret7, f.ret7) + 0.4 * percentileRank(ctx.ret30, f.ret30);
      const score = Math.max(0, Math.min(100,
        0.55 * momentum +
        0.2 * percentileRank(ctx.volTrend, f.volTrend) +
        0.15 * sizeScore(f.mcap) +
        0.1 * (100 - percentileRank(ctx.volatility, f.volatility)),
      ));
      const s = seriesById.get(id);
      const fwd7 = s[t + 7].price / s[t].price - 1;
      scored.push({ id, score, fwd7, momentum: percentileRank(ctx.ret7, f.ret7) });
    }
    const universeMedian = median(scored.map((x) => x.fwd7));
    for (const x of scored) {
      bucketReturns.Universe.push(x.fwd7);
      const bucket = x.score >= SCOUT_LINE ? "Scout" : x.score >= WATCH_LINE ? "Watch" : "Avoid";
      bucketReturns[bucket].push(x.fwd7);
      if (bucket === "Scout") {
        scoutEvals++;
        if (x.fwd7 > universeMedian) scoutHits++;
      }
      if (x.momentum >= 90) { // baseline "hot list": top momentum decile
        baselineReturns.push(x.fwd7);
        baselineEvals++;
        if (x.fwd7 > universeMedian) baselineHits++;
      }
    }
    if ((t - 30) % 7 === 0) {
      weeklyPicks.push({ t, picks: [...scored].sort((a, b) => b.score - a.score).slice(0, 10).map((x) => x.id) });
      weeklyBaselinePicks.push({ t, picks: [...scored].sort((a, b) => b.momentum - a.momentum).slice(0, 10).map((x) => x.id) });
    }
  }

  // Weekly top-10 paper basket vs buy-and-hold SOL (Scout signal and the
  // naive momentum baseline run the identical basket mechanics).
  const runBasket = (picksByWeek) => {
    let equity = 1, prevPicks = new Set();
    const curve = [];
    for (const { t, picks } of picksByWeek) {
      const turnover = picks.filter((id) => !prevPicks.has(id)).length / Math.max(1, picks.length);
      const gross = picks.reduce((sum, id) => {
        const s = seriesById.get(id);
        return sum + (s[t + 7].price / s[t].price - 1);
      }, 0) / picks.length;
      equity *= (1 + gross) * (1 - 0.005 * turnover);
      prevPicks = new Set(picks);
      curve.push(equity);
    }
    return { equity, curve };
  };
  const scoutBasket = runBasket(weeklyPicks);
  const momentumBasket = runBasket(weeklyBaselinePicks);
  const basketEquity = scoutBasket.equity;
  const equityCurve = [{ day: sol[30].day, basket: 1, momentum: 1, sol: 1 }];
  const solBase = sol[30].price;
  weeklyPicks.forEach(({ t }, i) => {
    equityCurve.push({ day: sol[t + 7].day, basket: scoutBasket.curve[i], momentum: momentumBasket.curve[i], sol: sol[t + 7].price / solBase });
  });

  const bucket = (xs) => ({
    n: xs.length,
    medianFwd7: median(xs),
    meanFwd7: xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length : null,
    positiveShare: xs.length ? xs.filter((x) => x > 0).length / xs.length : null,
  });

  return {
    generatedAt: new Date().toISOString(),
    universe: ids.length,
    windowDays: minLen,
    horizonDays: 7,
    buckets: {
      Scout: bucket(bucketReturns.Scout),
      Watch: bucket(bucketReturns.Watch),
      Avoid: bucket(bucketReturns.Avoid),
      Universe: bucket(bucketReturns.Universe),
    },
    scoutHitRate: scoutEvals ? scoutHits / scoutEvals : null,
    baseline: {
      name: "Naive 7d momentum (price-list ranking)",
      definition: "Top decile by 7-day return alone — what a plain sorted price list surfaces. Same days, same forward returns, same 0.5% basket cost as the Scout signal.",
      bucket: bucket(baselineReturns),
      hitRate: baselineEvals ? baselineHits / baselineEvals : null,
      basket: {
        weeks: weeklyBaselinePicks.length,
        totalReturn: momentumBasket.equity - 1,
        maxDrawdown: maxDrawdown([1, ...momentumBasket.curve]),
        costPerTurnover: 0.005,
      },
    },
    basket: {
      weeks: weeklyPicks.length,
      totalReturn: basketEquity - 1,
      maxDrawdown: maxDrawdown(equityCurve.map((e) => e.basket)),
      costPerTurnover: 0.005,
    },
    benchmark: {
      name: "SOL buy-and-hold",
      totalReturn: equityCurve[equityCurve.length - 1].sol - 1,
      maxDrawdown: maxDrawdown(equityCurve.map((e) => e.sol)),
    },
    equityCurve,
    caveats: [
      "Backtest covers the price/volume sub-model; live Scout also requires onchain liquidity and safety gates, so live decisions are stricter.",
      "Universe is today's listed long-tail tokens — tokens that died inside the window are missing (survivorship bias).",
      "Daily bucket evaluations overlap; the basket rebalances weekly without overlap. Past signal performance does not guarantee future returns.",
    ],
  };
}
