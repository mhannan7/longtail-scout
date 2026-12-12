// Longtail Scout agent tools — the capabilities the MCP server exposes to
// other AI agents (and the same core the dashboard API uses).
//
// Design: handlers are pure-ish functions over injected data loaders, so
// they are unit-testable without network. The MCP server (src/mcp-server.mjs)
// wires in the real loaders: CoinGecko market/onchain data + Solana RPC.
//
// Every tool result carries the CoinGecko attribution line, because every
// number below ultimately comes from CoinGecko API data and/or Solana RPC.

import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildBoard } from "./universe.mjs";
import { mintAuthorities, walletBalances, isValidSolanaAddress } from "./solana.mjs";
import { tokenPrices, cg } from "./coingecko.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const ATTRIBUTION = "Data by CoinGecko API. Scores and decisions are computed by Longtail Scout, not CoinGecko. Not financial advice.";

const pct = (x) => (Number.isFinite(x) ? `${x >= 0 ? "+" : ""}${x.toFixed(1)}%` : "n/a");
const usd = (x) => {
  if (!Number.isFinite(x)) return "n/a";
  if (x >= 1e6) return `$${(x / 1e6).toFixed(2)}M`;
  if (x >= 1e3) return `$${(x / 1e3).toFixed(1)}k`;
  return `$${x.toPrecision(3)}`;
};

function slimToken(t) {
  return {
    id: t.id, symbol: t.symbol, name: t.name, mint: t.mint ?? null,
    priceUsd: t.price, change24hPct: t.change24h, change7dPct: t.change7d,
    marketCapUsd: t.mcap, liquidityUsd: t.liquidityUsd, turnover: t.turnover,
    gtScore: t.gtScore, holders: t.holders,
    rpcVerified: !!t.verified, rpcSlot: t.rpcSlot ?? null,
    mintAuthority: t.mintAuthority === undefined ? "unchecked" : t.mintAuthority,
    freezeAuthority: t.freezeAuthority === undefined ? "unchecked" : t.freezeAuthority,
    token2022: t.token2022 ?? null,
    scoutScore: t.score, decision: t.decision,
    components: t.components,
    reasons: (t.reasons ?? []).map((r) => r.text),
  };
}

/**
 * Human-readable on-chain safety checklist for one token, merging the
 * board row with an optional live RPC re-check. Covers mint/freeze
 * authority AND the dangerous Token-2022 extensions (permanentDelegate,
 * transferHook, transferFeeConfig), which survive revoked authorities.
 * Each line: { check, status: "pass" | "fail" | "warn" | "unknown", detail }.
 */
export function safetyChecklist(t, live = null) {
  const mintAuthority = live ? live.mintAuthority ?? null : t.mintAuthority;
  const freezeAuthority = live ? live.freezeAuthority ?? null : t.freezeAuthority;
  const t22 = live?.token2022 ?? t.token2022 ?? null;
  const lines = [
    {
      check: "mintAuthority",
      status: mintAuthority === undefined ? "unknown" : mintAuthority === null ? "pass" : "fail",
      detail: mintAuthority === undefined ? "Not checked on Solana RPC yet"
        : mintAuthority === null ? "Revoked — supply cannot be inflated"
        : "ACTIVE — issuer can mint new supply",
    },
    {
      check: "freezeAuthority",
      status: freezeAuthority === undefined ? "unknown" : freezeAuthority === null ? "pass" : "fail",
      detail: freezeAuthority === undefined ? "Not checked on Solana RPC yet"
        : freezeAuthority === null ? "Revoked — holdings cannot be frozen"
        : "ACTIVE — issuer can freeze holdings",
    },
    {
      check: "honeypot",
      status: t.isHoneypot ? "fail" : "pass",
      detail: t.isHoneypot ? "Honeypot flag present on token info" : "No honeypot flag",
    },
  ];
  if (!t.verified && !live) {
    lines.push({ check: "token2022Extensions", status: "unknown", detail: "Token-2022 extensions not checked — mint not RPC-verified yet" });
  } else if (!t22) {
    lines.push({ check: "token2022Extensions", status: "pass", detail: "Classic SPL mint — no Token-2022 extensions" });
  } else {
    lines.push({
      check: "permanentDelegate",
      status: t22.permanentDelegate ? "fail" : "pass",
      detail: t22.permanentDelegate
        ? `ACTIVE (${t22.permanentDelegate}) — delegate can transfer or burn any holder's tokens`
        : "Not set — no delegate can move your tokens",
    });
    lines.push({
      check: "transferHook",
      status: t22.transferHook?.programId ? "fail" : "pass",
      detail: t22.transferHook?.programId
        ? `ACTIVE (program ${t22.transferHook.programId}) — transfers invoke an issuer program that can block selling`
        : "Not set — transfers cannot be intercepted",
    });
    const feeBps = t22.transferFee?.basisPoints;
    lines.push({
      check: "transferFeeConfig",
      status: feeBps > 0 ? (feeBps >= 1000 ? "fail" : "warn") : "pass",
      detail: feeBps > 0
        ? `${(feeBps / 100).toFixed(2)}% tax on every transfer`
        : "No transfer fee",
    });
  }
  if (Number.isFinite(t.devHoldingPct)) {
    lines.push({ check: "developerHolding", status: t.devHoldingPct > 20 ? "warn" : "pass", detail: `Developer holds ${t.devHoldingPct.toFixed(1)}% of supply` });
  }
  if (Number.isFinite(t.holdersTop10Pct)) {
    lines.push({ check: "holderConcentration", status: t.holdersTop10Pct > 60 ? "warn" : "pass", detail: `Top 10 wallets hold ${t.holdersTop10Pct.toFixed(0)}% of supply` });
  }
  return lines;
}

function findToken(board, query) {
  const q = String(query ?? "").trim().toLowerCase();
  if (!q) return null;
  return board.tokens.find((t) => t.id === q)
    ?? board.tokens.find((t) => t.mint && t.mint.toLowerCase() === q)
    ?? board.tokens.find((t) => t.symbol.toLowerCase() === q)
    ?? board.tokens.find((t) => t.name.toLowerCase() === q)
    ?? null;
}

/** Default loaders: bundled snapshot first (instant, zero-key), live build on demand. */
export function defaultLoaders() {
  let cache = null;
  let cacheAt = 0;
  return {
    async loadBoard(refresh = false) {
      if (cache && Date.now() - cacheAt < 10 * 60_000 && !refresh) return cache;
      if (!refresh) {
        try {
          const snap = JSON.parse(await readFile(path.join(ROOT, "data", "snapshot.json"), "utf8"));
          cache = snap; cacheAt = Date.now();
          return snap;
        } catch { /* fall through to live build */ }
      }
      const board = await buildBoard({});
      cache = board; cacheAt = Date.now();
      return board;
    },
    async loadBacktest() {
      return JSON.parse(await readFile(path.join(ROOT, "data", "backtest.json"), "utf8"));
    },
    async loadBrief() {
      const files = (await readdir(path.join(ROOT, "data", "briefs")).catch(() => [])).filter((f) => f.endsWith(".md")).sort();
      if (!files.length) return null;
      const file = files[files.length - 1];
      return { file, markdown: await readFile(path.join(ROOT, "data", "briefs", file), "utf8") };
    },
    async loadChanges() {
      try { return JSON.parse(await readFile(path.join(ROOT, "data", "last-scan.json"), "utf8")); }
      catch { return null; }
    },
    verifyMint: mintAuthorities,
    getWallet: walletBalances,
    priceByMint: tokenPrices,
    async solPrice() {
      const { body } = await cg("/simple/price?ids=solana&vs_currencies=usd", { ttlMs: 2 * 60_000 });
      return body?.solana?.usd ?? null;
    },
  };
}

export function createTools(loaders = defaultLoaders()) {
  return [
    {
      name: "scout_board",
      description: "Get the current Longtail Scout board: Solana long-tail tokens scored 0-100 by a five-component model (liquidity, momentum, turnover, safety, size) with Scout/Watch/Avoid decisions and reasons. Use it to answer 'what looks interesting in Solana's long tail right now?' Filter by decision or minimum score.",
      inputSchema: {
        type: "object",
        properties: {
          decision: { type: "string", enum: ["Scout", "Watch", "Avoid"], description: "Only return tokens with this decision" },
          minScore: { type: "number", description: "Only return tokens with Scout Score >= this" },
          verifiedOnly: { type: "boolean", description: "Only tokens whose mint/freeze authority was verified on Solana RPC" },
          limit: { type: "integer", minimum: 1, maximum: 50, default: 10 },
          refresh: { type: "boolean", description: "Rebuild the board live from CoinGecko + Solana RPC instead of using the cached snapshot" },
        },
      },
      async handler(args = {}) {
        const board = await loaders.loadBoard(!!args.refresh);
        let tokens = board.tokens;
        if (args.decision) tokens = tokens.filter((t) => t.decision === args.decision);
        if (Number.isFinite(args.minScore)) tokens = tokens.filter((t) => t.score >= args.minScore);
        if (args.verifiedOnly) tokens = tokens.filter((t) => t.verified);
        const limit = Math.min(50, Math.max(1, args.limit ?? 10));
        const counts = board.tokens.reduce((m, t) => ((m[t.decision] = (m[t.decision] ?? 0) + 1), m), {});
        return {
          generatedAt: board.generatedAt, dataMode: board.mode,
          universeSize: board.universeSize, rpcVerified: board.enriched, counts,
          tokens: tokens.slice(0, limit).map(slimToken),
          attribution: ATTRIBUTION,
        };
      },
    },
    {
      name: "token_safety_check",
      description: "Deep-dive one Solana long-tail token by CoinGecko id, symbol, name, or mint address: Scout Score decomposition, the agent's reasons, pool liquidity, a full safety checklist, and a LIVE re-verification on Solana RPC of mint/freeze authority AND the dangerous Token-2022 extensions (permanentDelegate, transferHook, transferFeeConfig) that survive revoked authorities. Use before recommending or buying any long-tail token.",
      inputSchema: {
        type: "object",
        properties: {
          token: { type: "string", description: "CoinGecko id (e.g. 'vine'), symbol (e.g. 'VINE'), name, or Solana mint address" },
          liveVerify: { type: "boolean", default: true, description: "Re-check mint/freeze authority and Token-2022 extensions on Solana RPC right now" },
        },
        required: ["token"],
      },
      async handler(args = {}) {
        const board = await loaders.loadBoard(false);
        const t = findToken(board, args.token);
        if (!t) throw new Error(`Token not found on the Scout board: ${args.token}. Try scout_board to list tracked tokens.`);
        const out = { ...slimToken(t), topPools: t.topPools ?? [], links: t.links ?? null, attribution: ATTRIBUTION };
        let live = null;
        if (args.liveVerify !== false && t.mint) {
          live = await loaders.verifyMint(t.mint).catch((err) => ({ error: err.message }));
          if (live?.error) {
            out.liveRpcCheck = { ok: false, error: live.error };
            live = null;
          } else {
            const t22 = live?.token2022 ?? null;
            const dangers = [];
            if (live && (live.mintAuthority !== null || live.freezeAuthority !== null)) dangers.push("an authority is still active on-chain — the issuer can still mint or freeze");
            if (t22?.permanentDelegate) dangers.push("Token-2022 permanent delegate active — the issuer can transfer or burn holder tokens");
            if (t22?.transferHook?.programId) dangers.push("Token-2022 transfer hook active — an issuer program can block transfers");
            if (t22?.transferFee?.basisPoints > 0) dangers.push(`Token-2022 transfer fee of ${(t22.transferFee.basisPoints / 100).toFixed(2)}% on every transfer`);
            out.liveRpcCheck = {
              ok: true, slot: live?.slot ?? null,
              mintAuthority: live?.mintAuthority ?? null, freezeAuthority: live?.freezeAuthority ?? null,
              supply: live?.supply ?? null,
              token2022: t22,
              verdict: dangers.length
                ? `WARNING: ${dangers.join("; ")}.`
                : t22
                  ? "Both authorities revoked on-chain at this slot, and no dangerous Token-2022 extensions (permanent delegate, transfer hook, transfer fee) are set."
                  : "Both authorities revoked on-chain at this slot (classic SPL mint — no Token-2022 extensions).",
            };
          }
        }
        out.safetyChecklist = safetyChecklist(t, live);
        out.summary = `${t.symbol} scores ${t.score}/100 (${t.decision}). Price ${usd(t.price)}, 24h ${pct(t.change24h)}, liquidity ${usd(t.liquidityUsd)}. ${(t.reasons ?? []).map((r) => r.text).join(" ")}`;
        return out;
      },
    },
    {
      name: "backtest_evidence",
      description: "The predictive evidence behind the Scout signal: a walk-forward backtest (score rebuilt from past data only, no look-ahead) comparing the Scout bucket against a naive 7-day-momentum baseline — what a plain sorted price list surfaces — on identical days, forward returns and basket costs. Use to judge whether the signal actually beats a price list, and quote the caveats with the numbers.",
      inputSchema: { type: "object", properties: {} },
      async handler() {
        const b = await loaders.loadBacktest();
        const bucket = (x) => ({
          observations: x.n,
          medianForward7dPct: +(x.medianFwd7 * 100).toFixed(2),
          meanForward7dPct: +(x.meanFwd7 * 100).toFixed(2),
          positiveSharePct: +(x.positiveShare * 100).toFixed(1),
        });
        return {
          method: `Walk-forward over ${b.windowDays} days, ${b.universe} tokens: at each day t the price/volume sub-model is rebuilt from data up to t only, then forward ${b.horizonDays}-day returns are measured. Weekly top-10 basket rebalanced with 0.5% turnover cost.`,
          scout: { ...bucket(b.buckets.Scout), hitRateVsUniverseMedianPct: +(b.scoutHitRate * 100).toFixed(1), basketReturnPct: +(b.basket.totalReturn * 100).toFixed(1), basketMaxDrawdownPct: +(b.basket.maxDrawdown * 100).toFixed(1) },
          naiveMomentumBaseline: { name: b.baseline.name, definition: b.baseline.definition, ...bucket(b.baseline.bucket), hitRateVsUniverseMedianPct: +(b.baseline.hitRate * 100).toFixed(1), basketReturnPct: +(b.baseline.basket.totalReturn * 100).toFixed(1) },
          watch: bucket(b.buckets.Watch),
          avoid: bucket(b.buckets.Avoid),
          universe: bucket(b.buckets.Universe),
          solBuyAndHoldPct: +(b.benchmark.totalReturn * 100).toFixed(1),
          verdict: b.buckets.Scout.medianFwd7 > b.baseline.bucket.medianFwd7
            ? "In this window the Scout signal beat the naive momentum hot list on median forward return, hit rate, and basket drawdown — in a falling market, the liquidity/safety components earn their keep. Numbers are printed either way; if momentum had won, this tool would say so."
            : "In this window the Scout signal did not beat naive momentum on median forward return; its value is risk control (liquidity depth + on-chain safety gates). Both numbers are reported so the trade-off can be weighed directly.",
          caveats: b.caveats,
          attribution: ATTRIBUTION,
        };
      },
    },
    {
      name: "wallet_watch",
      description: "Inspect a Solana wallet: real SOL + SPL balances read on-chain, priced with CoinGecko data, each holding scored by the Scout model with an alert on any holding rated Avoid. Use to audit a wallet's long-tail exposure.",
      inputSchema: {
        type: "object",
        properties: { address: { type: "string", description: "Solana wallet address (base58)" } },
        required: ["address"],
      },
      async handler(args = {}) {
        if (!isValidSolanaAddress(args.address)) throw new Error("Not a valid Solana address");
        const { sol, tokens } = await loaders.getWallet(args.address);
        const board = await loaders.loadBoard(false);
        const byMint = new Map(board.tokens.filter((t) => t.mint).map((t) => [t.mint, t]));
        const prices = await loaders.priceByMint(tokens.map((t) => t.mint).slice(0, 30)).catch(() => ({}));
        const holdings = tokens.map((t) => {
          const scored = byMint.get(t.mint);
          const price = scored?.price ?? Number(prices[t.mint] ?? NaN);
          return {
            mint: t.mint, amount: t.amount,
            symbol: scored?.symbol ?? null, name: scored?.name ?? null,
            valueUsd: Number.isFinite(price) ? +(price * t.amount).toFixed(2) : null,
            scoutScore: scored?.score ?? null, decision: scored?.decision ?? null,
            alert: scored?.decision === "Avoid" ? "Scout rates this Avoid — review the reasons with token_safety_check" : null,
          };
        }).sort((a, b) => (b.valueUsd ?? 0) - (a.valueUsd ?? 0));
        const solPrice = await loaders.solPrice().catch(() => null);
        return {
          address: args.address, sol, solValueUsd: solPrice ? +(sol * solPrice).toFixed(2) : null,
          holdings, avoidAlerts: holdings.filter((h) => h.alert).length,
          attribution: ATTRIBUTION,
        };
      },
    },
    {
      name: "agent_brief",
      description: "The agent's latest dated brief plus the changes since the previous scan (tokens entering/leaving Scout). Use for 'what changed in the long tail since last scan?' briefings.",
      inputSchema: { type: "object", properties: {} },
      async handler() {
        const brief = await loaders.loadBrief();
        const changes = await loaders.loadChanges();
        if (!brief) throw new Error("No agent brief yet — run a scan first (npm run agent)");
        return { briefFile: brief.file, briefMarkdown: brief.markdown, changesSinceLastScan: changes, attribution: ATTRIBUTION };
      },
    },
  ];
}
