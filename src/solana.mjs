// Solana JSON-RPC client (mainnet-beta by default).
//
// Longtail Scout uses Solana directly, not only as a data label:
//   * mint/freeze authority is verified on-chain via getAccountInfo,
//     independently of any indexer flag;
//   * wallet watch reads real SOL + SPL balances via getBalance and
//     getTokenAccountsByOwner, then prices them with CoinGecko data.

const RPC_URL = process.env.SOLANA_RPC_URL || "https://api.mainnet-beta.solana.com";
const TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
export const TOKEN_2022_PROGRAM = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";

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
 * Parse the dangerous Token-2022 extensions out of a jsonParsed mint info.
 *
 * Token-2022 mints carry an `extensions` array in parsed account data.
 * Three extensions can turn a token into a trap even when mint/freeze
 * authority are revoked:
 *   - permanentDelegate: a delegate that can transfer or burn ANY holder's
 *     tokens, forever. The single most dangerous extension.
 *   - transferHook: every transfer invokes an issuer-chosen program that
 *     can reject transfers (honeypot mechanics).
 *   - transferFeeConfig: a tax on every transfer (basis points + cap).
 *
 * Returns null for classic SPL mints (no extensions surface), otherwise:
 * { isToken2022, extensions: [names], permanentDelegate, transferHook:
 *   { authority, programId } | null, transferFee: { basisPoints,
 *   maximumFee, authority } | null, dangerous: [human-readable flags] }
 */
export function parseToken2022(info, owner) {
  const isToken2022 = owner === TOKEN_2022_PROGRAM || Array.isArray(info?.extensions);
  if (!isToken2022) return null;
  const extensions = [];
  let permanentDelegate = null;
  let transferHook = null;
  let transferFee = null;
  for (const ext of info?.extensions ?? []) {
    const name = ext?.extension;
    if (!name) continue;
    extensions.push(name);
    const state = ext.state ?? {};
    if (name === "permanentDelegate") {
      permanentDelegate = state.delegate ?? null;
    } else if (name === "transferHook") {
      transferHook = { authority: state.authority ?? null, programId: state.programId ?? null };
    } else if (name === "transferFeeConfig") {
      const fee = state.newerTransferFee ?? state.olderTransferFee ?? {};
      const basisPoints = Number(fee.transferFeeBasisPoints ?? NaN);
      transferFee = {
        basisPoints: Number.isFinite(basisPoints) ? basisPoints : null,
        maximumFee: fee.maximumFee != null ? String(fee.maximumFee) : null,
        authority: state.transferFeeConfigAuthority ?? null,
      };
    }
  }
  const dangerous = [];
  if (permanentDelegate) dangerous.push("permanentDelegate: issuer delegate can transfer or burn any holder's tokens");
  if (transferHook?.programId) dangerous.push("transferHook: transfers invoke an issuer program that can block selling");
  if (transferFee && transferFee.basisPoints > 0) dangerous.push(`transferFeeConfig: ${(transferFee.basisPoints / 100).toFixed(2)}% tax on every transfer`);
  return { isToken2022: true, extensions, permanentDelegate, transferHook, transferFee, dangerous };
}

/**
 * Verify a mint's authorities on-chain.
 * Returns { mintAuthority, freezeAuthority, supply, decimals, slot,
 * token2022 } with authorities null when revoked (the safe state).
 * `token2022` is the parseToken2022 summary (null for classic SPL).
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
    token2022: parseToken2022(info, result?.value?.owner),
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
