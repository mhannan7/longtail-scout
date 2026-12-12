// Longtail Scout scoring model.
//
// Every token gets a 0-100 "Scout Score" from five components. The score
// and the Scout / Watch / Avoid decisions are computed by this product —
// they are NOT CoinGecko fields (CoinGecko supplies the raw market and
// onchain data; the judgement layer is ours, and the UI says so).
//
//   liquidity  25%  pool depth: can you actually get in and out?
//   momentum   25%  7d/30d trend quality, with overheating and
//                   falling-knife penalties
//   turnover   15%  24h volume vs liquidity: healthy churn, not wash
//                   trading and not a dead pool
//   safety     25%  mint/freeze authority revoked, GT Score, holder
//                   count, developer holding share
//   size       10%  long-tail sweet spot: big enough to be real, small
//                   enough to still move
//
// Hard gates force "Avoid" regardless of score: liquidity under $10k,
// both mint and freeze authority active on an obscure token (issuer-
// controlled assets with strong trust signals are penalised in safety
// instead), a honeypot flag, a dead market (< $1k daily volume), or a
// dangerous Token-2022 extension (permanent delegate, transfer hook, or
// a transfer fee of 10%+). A token can only be "Scout" with
// on-chain safety verification (Solana RPC mint check + token info);
// market-only rows are capped below the Scout line and labelled.

export const WEIGHTS = { liquidity: 0.25, momentum: 0.25, turnover: 0.15, safety: 0.25, size: 0.1 };
export const SCOUT_LINE = 68;
export const WATCH_LINE = 42;

const clamp = (x, lo = 0, hi = 100) => Math.min(hi, Math.max(lo, x));

/** Percentile rank (0-100) of value within values; ties share the mean rank. */
export function percentileRank(values, value) {
  const clean = values.filter((v) => Number.isFinite(v));
  if (!clean.length || !Number.isFinite(value)) return 50;
  let below = 0, equal = 0;
  for (const v of clean) {
    if (v < value) below++;
    else if (v === value) equal++;
  }
  return ((below + equal / 2) / clean.length) * 100;
}

/** Absolute liquidity curve: $10k -> 0, $5M -> 100 (log scale). */
function liquidityAbsolute(usd) {
  if (!usd || usd <= 0) return 0;
  return clamp(((Math.log10(usd) - 4) / (Math.log10(5_000_000) - 4)) * 100);
}

/** Turnover sweet-spot curve, peaking at volume/liquidity = 0.35. */
function turnoverScore(turnover) {
  if (!Number.isFinite(turnover) || turnover <= 0) return 0;
  const d = Math.log10(turnover) - Math.log10(0.35);
  return clamp(100 * Math.exp(-(d * d) / (2 * 0.55 * 0.55)));
}

/** Size curve: peak inside $5M-$200M market cap, fading outside. */
function sizeScore(mcap) {
  if (!mcap || mcap <= 0) return 0;
  const log = Math.log10(mcap);
  const center = Math.log10(30_000_000);
  return clamp(100 * Math.exp(-((log - center) ** 2) / (2 * 0.9 * 0.9)));
}

/**
 * Token-2022 danger summary for a token row (from src/solana.mjs
 * parseToken2022, attached as t.token2022 by the universe builder).
 * Returns { permanentDelegate, transferHook, feeBps } with falsy/null
 * when the extension is absent or the mint is classic SPL.
 */
export function token2022Danger(t) {
  const x = t?.token2022;
  if (!x) return { permanentDelegate: null, transferHook: null, feeBps: null };
  return {
    permanentDelegate: x.permanentDelegate ?? null,
    transferHook: x.transferHook?.programId ? x.transferHook : null,
    feeBps: Number.isFinite(x.transferFee?.basisPoints) ? x.transferFee.basisPoints : null,
  };
}

function safetyScore(t) {
  if (t.isHoneypot) return 0;
  let s = 0;
  if (t.mintAuthority === null) s += 35; // revoked: supply cannot be inflated
  if (t.freezeAuthority === null) s += 25; // revoked: holdings cannot be frozen
  if (Number.isFinite(t.gtScore)) s += (clamp(t.gtScore) / 100) * 25;
  if (Number.isFinite(t.holders) && t.holders > 0) {
    s += clamp(((Math.log10(t.holders) - 1) / 3) * 15, 0, 15);
  }
  if (Number.isFinite(t.devHoldingPct) && t.devHoldingPct > 20) s -= 15;
  if (Number.isFinite(t.holdersTop10Pct)) {
    if (t.holdersTop10Pct > 80) s -= 20;
    else if (t.holdersTop10Pct > 60) s -= 10;
  }
  // Token-2022 traps survive revoked authorities, so they are scored here
  // and gated in scoreUniverse: a permanent delegate can move or burn any
  // holder's tokens; a transfer hook can block selling; a transfer fee
  // taxes every trade.
  const d = token2022Danger(t);
  if (d.permanentDelegate) s -= 45;
  if (d.transferHook) s -= 35;
  if (d.feeBps > 0) s -= Math.min(25, d.feeBps / 40);
  return clamp(s);
}

function momentumScore(t, ctx) {
  const p7 = percentileRank(ctx.change7d, t.change7d ?? NaN);
  const p30 = percentileRank(ctx.change30d, t.change30d ?? NaN);
  // Trend consistency is ranked within the universe too, so a bear-market
  // week does not drag every token's momentum down equally.
  const trend = percentileRank(ctx.upShare, t.upShare ?? NaN);
  let s = 0.5 * p7 + 0.3 * p30 + 0.2 * trend;
  const c24 = t.change24h ?? 0;
  if (c24 > 150) s -= Math.min(30, (c24 - 150) / 10); // overheated spike
  if (c24 < -40) s = Math.min(s, 30); // falling knife: wait for a base
  return clamp(s);
}

function sparklineUpShare(sparkline) {
  if (!Array.isArray(sparkline) || sparkline.length <= 8) return NaN;
  let up = 0, steps = 0;
  for (let i = 1; i < sparkline.length; i++) {
    steps++;
    if (sparkline[i] >= sparkline[i - 1]) up++;
  }
  return steps ? up / steps : NaN;
}

function buildReasons(t, c, gates) {
  const reasons = [];
  for (const g of gates) reasons.push({ kind: "gate", text: g });
  if (c.liquidity >= 70) reasons.push({ kind: "pro", text: `Deep liquidity ($${fmtUsd(t.liquidityUsd)} across top pools)` });
  else if (c.liquidity < 30 && t.liquidityUsd != null) reasons.push({ kind: "con", text: `Thin liquidity ($${fmtUsd(t.liquidityUsd)}) — slippage risk` });
  if (c.momentum >= 70) reasons.push({ kind: "pro", text: `Strong trend: 7d ${fmtPct(t.change7d)}, 30d ${fmtPct(t.change30d)}` });
  else if (c.momentum < 30) reasons.push({ kind: "con", text: `Weak trend: 7d ${fmtPct(t.change7d)}, 30d ${fmtPct(t.change30d)}` });
  if ((t.change24h ?? 0) > 150) reasons.push({ kind: "con", text: `Overheated: +${Math.round(t.change24h)}% in 24h — chasing risk` });
  if (c.turnover >= 70) reasons.push({ kind: "pro", text: `Healthy turnover (${(t.turnover ?? 0).toFixed(2)}x liquidity per day)` });
  else if (c.turnover < 25 && t.turnover != null) reasons.push({ kind: "con", text: `Unhealthy turnover (${(t.turnover ?? 0).toFixed(2)}x) — dead or churned pool` });
  if (t.mintAuthority === null && t.freezeAuthority === null) reasons.push({ kind: "pro", text: "Mint and freeze authority both revoked (verified on Solana)" });
  else {
    if (t.mintAuthority) reasons.push({ kind: "con", text: "Mint authority still active — supply can be inflated" });
    if (t.freezeAuthority) reasons.push({ kind: "con", text: "Freeze authority still active — holdings can be frozen" });
  }
  const t22 = token2022Danger(t);
  if (t.token2022?.isToken2022 && !t22.permanentDelegate && !t22.transferHook && !(t22.feeBps > 0)) {
    reasons.push({ kind: "pro", text: "Token-2022 mint with no dangerous extensions (no permanent delegate, transfer hook, or transfer fee)" });
  }
  if (t22.permanentDelegate) reasons.push({ kind: "con", text: "Token-2022 permanent delegate active — issuer can transfer or burn your tokens" });
  if (t22.transferHook) reasons.push({ kind: "con", text: "Token-2022 transfer hook active — an issuer program can block your sells" });
  if (t22.feeBps > 0) reasons.push({ kind: "con", text: `Token-2022 transfer fee ${(t22.feeBps / 100).toFixed(2)}% on every transfer` });
  if (Number.isFinite(t.gtScore)) reasons.push({ kind: t.gtScore >= 60 ? "pro" : "con", text: `GT Score ${t.gtScore.toFixed(0)}/100` });
  if (Number.isFinite(t.holders)) reasons.push({ kind: t.holders >= 1000 ? "pro" : "con", text: `${t.holders.toLocaleString("en-US")} holders` });
  if (Number.isFinite(t.devHoldingPct) && t.devHoldingPct > 20) reasons.push({ kind: "con", text: `Developer holds ${t.devHoldingPct.toFixed(1)}% of supply` });
  if (Number.isFinite(t.holdersTop10Pct) && t.holdersTop10Pct > 50) reasons.push({ kind: "con", text: `Top 10 wallets hold ${t.holdersTop10Pct.toFixed(0)}% of supply` });
  if (t.buyPressure != null) reasons.push({ kind: t.buyPressure >= 0.55 ? "pro" : t.buyPressure <= 0.45 ? "con" : "neutral", text: `Buy pressure ${(t.buyPressure * 100).toFixed(0)}% of 24h trades` });
  return reasons;
}

export function fmtUsd(x) {
  if (!Number.isFinite(x)) return "—";
  if (x >= 1e9) return (x / 1e9).toFixed(2) + "B";
  if (x >= 1e6) return (x / 1e6).toFixed(2) + "M";
  if (x >= 1e3) return (x / 1e3).toFixed(1) + "k";
  return x.toFixed(2);
}

export function fmtPct(x) {
  if (!Number.isFinite(x)) return "—";
  return (x >= 0 ? "+" : "") + x.toFixed(1) + "%";
}

/**
 * Score a universe of enriched tokens.
 * Each token: { id, symbol, name, price, mcap, volume24h, change24h,
 * change7d, change30d, sparkline7d, liquidityUsd, turnover, gtScore,
 * holders, devHoldingPct, mintAuthority, freezeAuthority, isHoneypot,
 * buyPressure, verified } — onchain fields may be null for market-only rows.
 */
export function scoreUniverse(tokens) {
  for (const t of tokens) t.upShare = sparklineUpShare(t.sparkline7d);
  const ctx = {
    change7d: tokens.map((t) => t.change7d),
    change30d: tokens.map((t) => t.change30d),
    upShare: tokens.map((t) => t.upShare),
    logLiquidity: tokens.map((t) => (t.liquidityUsd > 0 ? Math.log10(t.liquidityUsd) : NaN)),
  };
  return tokens.map((t) => {
    const gates = [];
    if (t.liquidityUsd != null && t.liquidityUsd < 10_000) gates.push("Liquidity under $10k — exit risk too high");
    // Both authorities active is a hard gate only for obscure tokens.
    // Issuer-controlled assets (e.g. tokenized stocks) keep authorities by
    // design; with a strong GT Score and broad holder base they are
    // penalised in the safety component instead of gated out.
    if (t.mintAuthority && t.freezeAuthority && ((t.gtScore ?? 0) < 55 || (t.holders ?? 0) < 1000)) {
      gates.push("Both mint and freeze authority active on an obscure token");
    }
    if (t.isHoneypot) gates.push("Honeypot flag on token info");
    if ((t.volume24h ?? 0) < 1000) gates.push("Dead market: under $1k daily volume");
    // Token-2022 hard gates: these extensions let the issuer reach into
    // holders' wallets or block exits, so no momentum score can offset them.
    const t22 = token2022Danger(t);
    if (t22.permanentDelegate) gates.push("Token-2022 permanent delegate — issuer can move or burn holder tokens");
    if (t22.transferHook) gates.push("Token-2022 transfer hook — issuer program can block transfers");
    if (t22.feeBps >= 1000) gates.push(`Token-2022 transfer fee ${(t22.feeBps / 100).toFixed(1)}% — exit tax too high`);

    const liquidity = t.liquidityUsd == null
      ? 35 // unknown depth: below-neutral, and the row cannot reach Scout
      : clamp(0.5 * percentileRank(ctx.logLiquidity, Math.log10(t.liquidityUsd)) + 0.5 * liquidityAbsolute(t.liquidityUsd));
    const components = {
      liquidity,
      momentum: momentumScore(t, ctx),
      turnover: t.turnover == null ? 35 : turnoverScore(t.turnover),
      safety: t.verified ? safetyScore(t) : 30,
      size: sizeScore(t.mcap),
    };
    let score = Object.entries(WEIGHTS).reduce((sum, [k, w]) => sum + w * components[k], 0);
    if (!t.verified) score = Math.min(score, SCOUT_LINE - 4); // Scout requires on-chain verification
    score = Math.round(clamp(score) * 10) / 10;

    let decision;
    if (gates.length) decision = "Avoid";
    else if (score >= SCOUT_LINE) decision = "Scout";
    else if (score >= WATCH_LINE) decision = "Watch";
    else decision = "Avoid";

    return { ...t, components, score, decision, gates, reasons: buildReasons(t, components, gates) };
  }).sort((a, b) => b.score - a.score);
}
