// Solana JSON-RPC client (mainnet-beta by default).
//
// Longtail Scout uses Solana directly, not only as a data label:
//   * mint/freeze authority is verified on-chain via getAccountInfo,
//     independently of any indexer flag;
//   * wallet watch reads real SOL + SPL balances via getBalance and
//     getTokenAccountsByOwner, then prices them with CoinGecko data.

const RPC_URL = process.env.SOLANA_RPC_URL || "https://api.mainnet-beta.solana.com";
const TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const TOKEN_2022_PROGRAM = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";

let rpcId = 0;

async function rpc(method, params) {
  const res = await fetch(RPC_URL, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: ++rpcId, method, params }),
  });
  if (!res.ok) throw new Error(`Solana RPC HTTP ${res.status}`);
  const body = await res.json();
  if (body.error) throw new Error(`Solana RPC ${method}: ${body.error.message}`);
  return body.result;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Verify a mint's authorities on-chain.
 * Returns { mintAuthority, freezeAuthority, supply, decimals, slot } with
 * authorities null when revoked (the safe state).
 */
export async function mintAuthorities(mint) {
  const result = await rpc("getAccountInfo", [mint, { encoding: "jsonParsed" }]);
  const info = result?.value?.data?.parsed?.info;
  if (!info) return null;
  return {
    mintAuthority: info.mintAuthority ?? null,
    freezeAuthority: info.freezeAuthority ?? null,
    supply: info.supply,
    decimals: info.decimals,
    slot: result.context?.slot ?? null,
  };
}

/** Batch-verify several mints, gently (public RPC is rate limited). */
export async function mintAuthoritiesBatch(mints) {
  const out = new Map();
  for (const mint of mints) {
    try {
      out.set(mint, await mintAuthorities(mint));
    } catch {
      out.set(mint, null);
    }
    await sleep(350);
  }
  return out;
}

/**
 * Read a wallet's SOL balance and SPL token accounts (both token programs).
 * Returns [{ mint, amount, decimals }] plus lamports of native SOL.
 */
export async function walletBalances(owner) {
  const [lamports, classic, token2022] = await Promise.all([
    rpc("getBalance", [owner]),
    rpc("getTokenAccountsByOwner", [owner, { programId: TOKEN_PROGRAM }, { encoding: "jsonParsed" }]),
    rpc("getTokenAccountsByOwner", [owner, { programId: TOKEN_2022_PROGRAM }, { encoding: "jsonParsed" }]),
  ]);
  const tokens = [];
  for (const set of [classic, token2022]) {
    for (const entry of set?.value ?? []) {
      const info = entry.account?.data?.parsed?.info;
      if (!info) continue;
      const amount = Number(info.tokenAmount?.uiAmount ?? 0);
      if (amount > 0) tokens.push({ mint: info.mint, amount, decimals: info.tokenAmount?.decimals });
    }
  }
  return { sol: (lamports?.value ?? 0) / 1e9, tokens };
}

export function isValidSolanaAddress(addr) {
  return typeof addr === "string" && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(addr);
}
