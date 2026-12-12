// Universe builder: turns raw CoinGecko rows into the scored board.
//
//   1. Pull the Solana-ecosystem market list (CoinGecko /coins/markets).
//   2. Filter to the long tail: real markets ($250k-$3B mcap), no
//      stablecoins, no wrapped majors, not dead.
//   3. Enrich the most liquid candidates with onchain data (token info +
//      top pools: liquidity, GT Score, holders, buy pressure) and verify
//      mint/freeze authority directly on Solana RPC.
//   4. Score everything with src/score.mjs.

import { solanaMarkets, coinDetail, tokenInfo, tokenPools, trendingPools, cgMode } from "./coingecko.mjs";
import { mintAuthoritiesBatch } from "./solana.mjs";
import { scoreUniverse } from "./score.mjs";

const STABLE_SYMBOLS = new Set(["usdt", "usdc", "dai", "usds", "usde", "pyusd", "fdusd", "tusd", "usdd", "usd1", "usdg"]);
const WRAPPED_IDS = new Set(["wrapped-solana", "wrapped-bitcoin", "wrapped-ether", "wrapped-steth", "wrapped-eeth"]);

function isStablecoin(row) {
  if (STABLE_SYMBOLS.has(row.symbol?.toLowerCase())) return true;
  const price = row.current_price ?? 0;
  return price > 0.97 && price < 1.03 && /usd|stable/i.test(row.name ?? "");
}

function toToken(row) {
  return {
    id: row.id,
    symbol: (row.symbol ?? "").toUpperCase(),
    name: row.name,
    image: row.image,
    price: row.current_price,
    mcap: row.market_cap,
    mcapRank: row.market_cap_rank,
    volume24h: row.total_volume,
    change1h: row.price_change_percentage_1h_in_currency ?? null,
    change24h: row.price_change_percentage_24h_in_currency ?? row.price_change_percentage_24h ?? null,
    change7d: row.price_change_percentage_7d_in_currency ?? null,
    change30d: row.price_change_percentage_30d_in_currency ?? null,
    sparkline7d: row.sparkline_in_7d?.price ?? null,
    mint: null,
    liquidityUsd: null,
    turnover: null,
    gtScore: null,
    holders: null,
    devHoldingPct: null,
    mintAuthority: undefined,
    freezeAuthority: undefined,
    token2022: null,
    isHoneypot: false,
    buyPressure: null,
    topPools: [],
    verified: false,
    trending: false,
  };
}

function holdersCount(info) {
  if (!info) return null;
  const h = info.holders;
  if (typeof h === "number") return h;
  if (h && typeof h === "object") return h.count ?? h.total ?? null;
  return null;
}

export async function buildBoard({ enrichTop = 48, log = () => {} } = {}) {
  const rows = await solanaMarkets(2);
  const universe = rows
    .filter((r) => r.market_cap >= 250_000 && r.market_cap <= 3_000_000_000)
    .filter((r) => (r.total_volume ?? 0) >= 1000)
    .filter((r) => !isStablecoin(r) && !WRAPPED_IDS.has(r.id) && r.id !== "solana")
    .map(toToken)
    .sort((a, b) => (b.volume24h ?? 0) - (a.volume24h ?? 0));
  log(`universe: ${universe.length} long-tail tokens from ${rows.length} Solana-ecosystem rows`);

  // Tag trending pools' base tokens.
  try {
    const trending = await trendingPools();
    const trendingSymbols = new Set(trending.map((p) => (p.name ?? "").split("/")[0]?.trim().toUpperCase()));
    for (const t of universe) if (trendingSymbols.has(t.symbol)) t.trending = true;
  } catch (err) {
    log(`trending pools unavailable: ${err.message}`);
  }

  // Enrich the top candidates with onchain data + RPC authority checks.
  const candidates = universe.slice(0, enrichTop);
  for (const t of candidates) {
    try {
      const detail = await coinDetail(t.id);
      t.mint = detail?.platforms?.solana || null;
      t.links = {
        coingecko: `https://www.coingecko.com/en/coins/${t.id}`,
        solscan: t.mint ? `https://solscan.io/token/${t.mint}` : null,
        website: detail?.links?.homepage?.[0] || null,
      };
    } catch (err) {
      log(`detail ${t.id}: ${err.message}`);
    }
  }
  const withMint = candidates.filter((t) => t.mint);
  log(`resolved Solana mints for ${withMint.length}/${candidates.length} candidates`);

  for (const t of withMint) {
    try {
      const [info, pools] = await Promise.all([tokenInfo(t.mint), tokenPools(t.mint)]);
      const top = (pools.pools ?? []).slice(0, 5);
      const liquidity = top.reduce((s, p) => s + Number(p.reserve_in_usd ?? 0), 0);
      const poolVolume = top.reduce((s, p) => s + Number(p.volume_usd?.h24 ?? 0), 0);
      t.liquidityUsd = liquidity > 0 ? liquidity : null;
      t.turnover = liquidity > 0 ? poolVolume / liquidity : null;
      t.topPools = top.map((p) => ({
        name: p.name,
        dex: p.dex_id ?? null,
        reserveUsd: Number(p.reserve_in_usd ?? 0),
        volume24hUsd: Number(p.volume_usd?.h24 ?? 0),
        priceChange24h: Number(p.price_change_percentage?.h24 ?? NaN),
        createdAt: p.pool_created_at ?? null,
      }));
      const tx = top[0]?.transactions?.h24;
      if (tx && tx.buys + tx.sells > 0) t.buyPressure = tx.buys / (tx.buys + tx.sells);
      if (info) {
        t.gtScore = Number.isFinite(info.gt_score) ? info.gt_score : null;
        t.holders = holdersCount(info);
        const top10 = parseFloat(info.holders?.distribution_percentage?.top_10);
        t.holdersTop10Pct = Number.isFinite(top10) ? top10 : null;
        const devPct = parseFloat(info.developer_holding_percentage);
        t.devHoldingPct = Number.isFinite(devPct) ? devPct : null;
        // GT reports is_honeypot as "unknown" on Solana (the check is not
        // supported there); only an explicit yes/true counts as a flag.
        t.isHoneypot = info.is_honeypot === true || info.is_honeypot === "yes";
        t.mintAuthority = info.mint_authority ?? null;
        t.freezeAuthority = info.freeze_authority ?? null;
      }
    } catch (err) {
      log(`onchain ${t.id}: ${err.message}`);
    }
  }

  // Authoritative authority check straight from Solana RPC.
  const rpc = await mintAuthoritiesBatch(withMint.map((t) => t.mint));
  for (const t of withMint) {
    const check = rpc.get(t.mint);
    if (check) {
      t.mintAuthority = check.mintAuthority;
      t.freezeAuthority = check.freezeAuthority;
      t.token2022 = check.token2022 ?? null;
      t.rpcSlot = check.slot;
      t.verified = true;
    }
  }
  log(`RPC-verified authorities for ${withMint.filter((t) => t.verified).length} tokens`);

  const scored = scoreUniverse(universe);
  return {
    generatedAt: new Date().toISOString(),
    mode: cgMode,
    universeSize: universe.length,
    enriched: withMint.filter((t) => t.verified).length,
    tokens: scored,
  };
}
