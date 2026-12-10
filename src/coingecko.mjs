// CoinGecko API client for Longtail Scout.
//
// Three credential modes, picked automatically:
//   1. COINGECKO_API_KEY  -> pro-api.coingecko.com, header x-cg-pro-api-key
//      (the Long Tail hackathon Analyst plan lives here; unlocks onchain
//      megafilter, top holders/traders and wallet endpoints)
//   2. COINGECKO_DEMO_KEY -> api.coingecko.com, header x-cg-demo-api-key
//      (free Demo plan; onchain endpoints work at lower rate limits)
//   3. no key             -> api.coingecko.com public endpoints for market
//      data, plus the GeckoTerminal public API (CoinGecko's onchain data
//      surface, same underlying dataset) for pools and token info.
//
// Keys are read from the environment only and are never written to disk,
// logs, or the browser. Every response is cached under data/cache/ with a
// TTL so the demo keeps working through rate limits and offline.

import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CACHE_DIR = path.join(ROOT, "data", "cache");

const PRO_KEY = process.env.COINGECKO_API_KEY || "";
const DEMO_KEY = process.env.COINGECKO_DEMO_KEY || "";

export const cgMode = PRO_KEY ? "pro" : DEMO_KEY ? "demo" : "public";
const CG_BASE = PRO_KEY ? "https://pro-api.coingecko.com/api/v3" : "https://api.coingecko.com/api/v3";
const GT_BASE = "https://api.geckoterminal.com/api/v2";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Keyless/demo calls share a small rate budget; space requests out.
// The keyless public budget is tight, so pace conservatively to avoid
// 429 retry storms (a slower steady pace finishes sooner overall).
const MIN_GAP_MS = PRO_KEY ? 250 : DEMO_KEY ? 1200 : 4500;
let lastCallAt = 0;

function cacheFile(url) {
  return path.join(CACHE_DIR, createHash("sha1").update(url).digest("hex") + ".json");
}

async function readCache(url, ttlMs) {
  try {
    const raw = await readFile(cacheFile(url), "utf8");
    const { at, body } = JSON.parse(raw);
    if (Date.now() - at <= ttlMs) return body;
  } catch { /* cache miss */ }
  return null;
}

async function writeCache(url, body) {
  await mkdir(CACHE_DIR, { recursive: true });
  await writeFile(cacheFile(url), JSON.stringify({ at: Date.now(), body }));
}

async function fetchJson(url, headers, { ttlMs = 5 * 60_000, retries = 3 } = {}) {
  const cached = await readCache(url, ttlMs);
  if (cached) return { body: cached, fromCache: true };
  let lastErr;
  for (let attempt = 0; attempt <= retries; attempt++) {
    const wait = lastCallAt + MIN_GAP_MS - Date.now();
    if (wait > 0) await sleep(wait);
    lastCallAt = Date.now();
    try {
      const res = await fetch(url, { headers: { accept: "application/json", ...headers } });
      if (res.status === 429) {
        const retryAfter = Number(res.headers.get("retry-after") || 30);
        lastErr = new Error(`rate limited (429), retry-after ${retryAfter}s`);
        await sleep(Math.min(retryAfter, 60) * 1000);
        continue;
      }
      if (!res.ok) throw new Error(`HTTP ${res.status} for ${url.split("?")[0]}`);
      const body = await res.json();
      await writeCache(url, body);
      return { body, fromCache: false };
    } catch (err) {
      lastErr = err;
      await sleep(1500 * (attempt + 1));
    }
  }
  // Last resort: stale cache beats a dead demo.
  const stale = await readCache(url, Infinity);
  if (stale) return { body: stale, fromCache: true, stale: true };
  throw lastErr;
}

function cgHeaders() {
  if (PRO_KEY) return { "x-cg-pro-api-key": PRO_KEY };
  if (DEMO_KEY) return { "x-cg-demo-api-key": DEMO_KEY };
  return {};
}

/** GET a CoinGecko API v3 path, e.g. cg("/coins/markets?..."). */
export async function cg(pathAndQuery, opts) {
  return fetchJson(`${CG_BASE}${pathAndQuery}`, cgHeaders(), opts);
}

/**
 * GET an onchain path such as "/networks/solana/trending_pools".
 * With a pro/demo key this hits the CoinGecko API onchain surface; without
 * a key it falls back to the GeckoTerminal public API (same dataset).
 */
export async function onchain(pathAndQuery, opts) {
  if (PRO_KEY || DEMO_KEY) {
    return fetchJson(`${CG_BASE}/onchain${pathAndQuery}`, cgHeaders(), opts);
  }
  return fetchJson(`${GT_BASE}${pathAndQuery}`, {}, opts);
}

/** Solana-ecosystem market rows (price, mcap, volume, % changes, sparkline). */
export async function solanaMarkets(pages = 2) {
  const rows = [];
  for (let page = 1; page <= pages; page++) {
    const { body } = await cg(
      `/coins/markets?vs_currency=usd&category=solana-ecosystem&order=market_cap_desc&per_page=250&page=${page}&sparkline=true&price_change_percentage=1h,24h,7d,30d`,
      { ttlMs: 10 * 60_000 },
    );
    rows.push(...body);
    if (body.length < 250) break;
  }
  return rows;
}

/** Coin detail: used to resolve the Solana mint address + links. */
export async function coinDetail(id) {
  const { body } = await cg(
    `/coins/${encodeURIComponent(id)}?localization=false&tickers=false&market_data=false&community_data=false&developer_data=false`,
    { ttlMs: 24 * 3600_000 },
  );
  return body;
}

/** Daily price/volume history (for the walk-forward backtest). */
export async function marketChart(id, days = 90) {
  const { body } = await cg(
    `/coins/${encodeURIComponent(id)}/market_chart?vs_currency=usd&days=${days}&interval=daily`,
    { ttlMs: 12 * 3600_000 },
  );
  return body;
}

/** Onchain token info: GT score, holders, mint/freeze authority flags. */
export async function tokenInfo(mint) {
  const { body } = await onchain(`/networks/solana/tokens/${mint}/info`, { ttlMs: 30 * 60_000 });
  return body?.data?.attributes ?? null;
}

/** Token market data with top pools (liquidity, volume, tx counts). */
export async function tokenPools(mint) {
  const { body } = await onchain(`/networks/solana/tokens/${mint}?include=top_pools`, { ttlMs: 10 * 60_000 });
  const pools = (body?.included ?? [])
    .filter((x) => x.type === "pool")
    .map((x) => x.attributes);
  return { token: body?.data?.attributes ?? null, pools };
}

/** Trending Solana pools right now. */
export async function trendingPools() {
  const { body } = await onchain(`/networks/solana/trending_pools?page=1`, { ttlMs: 5 * 60_000 });
  return (body?.data ?? []).map((x) => x.attributes);
}

/** Batch token prices by mint address (wallet valuation). */
export async function tokenPrices(mints) {
  if (!mints.length) return {};
  const { body } = await onchain(
    `/simple/networks/solana/token_price/${mints.join(",")}`,
    { ttlMs: 2 * 60_000 },
  );
  return body?.data?.attributes?.token_prices ?? {};
}
