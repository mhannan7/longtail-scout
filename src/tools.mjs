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
    scoutScore: t.score, decision: t.decision,
    components: t.components,
    reasons: (t.reasons ?? []).map((r) => r.text),
  };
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
      description: "Deep-dive one Solana long-tail token by CoinGecko id, symbol, name, or mint address: Scout Score decomposition, the agent's reasons, pool liquidity, and a LIVE re-verification of mint/freeze authority directly on Solana RPC. Use before recommending or buying any long-tail token.",
      inputSchema: {
        type: "object",
        properties: {
          token: { type: "string", description: "CoinGecko id (e.g. 'vine'), symbol (e.g. 'VINE'), name, or Solana mint address" },
          liveVerify: { type: "boolean", default: true, description: "Re-check mint/freeze authority on Solana RPC right now" },
        },
        required: ["token"],
      },
      async handler(args = {}) {
        const board = await loaders.loadBoard(false);
        const t = findToken(board, args.token);
        if (!t) throw new Error(`Token not found on the Scout board: ${args.token}. Try scout_board to list tracked tokens.`);
        const out = { ...slimToken(t), topPools: t.topPools ?? [], links: t.links ?? null, attribution: ATTRIBUTION };
        if (args.liveVerify !== false && t.mint) {
          const live = await loaders.verifyMint(t.mint).catch((err) => ({ error: err.message }));
          out.liveRpcCheck = live?.error
            ? { ok: false, error: live.error }
            : {
                ok: true, slot: live?.slot ?? null,
                mintAuthority: live?.mintAuthority ?? null, freezeAuthority: live?.freezeAuthority ?? null,
                supply: live?.supply ?? null,
                verdict: live && live.mintAuthority === null && live.freezeAuthority === null
                  ? "Both authorities revoked on-chain at this slot."
                  : "WARNING: an authority is still active on-chain — the issuer can still mint or freeze.",
              };
        }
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
