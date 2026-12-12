// Token-2022 dangerous-extension tests: RPC parsing (src/solana.mjs),
// scoring gates/penalties (src/score.mjs), and the MCP safety checklist
// (src/tools.mjs). Fixtures mirror the jsonParsed getAccountInfo shape for
// Token-2022 mints; no network.

import { test } from "node:test";
import assert from "node:assert/strict";
import { parseToken2022, TOKEN_2022_PROGRAM } from "../src/solana.mjs";
import { scoreUniverse, token2022Danger } from "../src/score.mjs";
import { createTools, safetyChecklist } from "../src/tools.mjs";

const T22_MINT_INFO = {
  mintAuthority: null, freezeAuthority: null, supply: "1000000", decimals: 6,
  extensions: [
    { extension: "transferFeeConfig", state: {
      transferFeeConfigAuthority: "FeeAuth1111111111111111111111111111111111",
      withdrawWithheldAuthority: "FeeAuth1111111111111111111111111111111111",
      withheldAmount: "0",
      olderTransferFee: { epoch: "700", maximumFee: "5000", transferFeeBasisPoints: 250 },
      newerTransferFee: { epoch: "701", maximumFee: "5000", transferFeeBasisPoints: 500 },
    } },
    { extension: "permanentDelegate", state: { delegate: "Delegate111111111111111111111111111111111" } },
    { extension: "transferHook", state: {
      authority: "HookAuth11111111111111111111111111111111111",
      programId: "HookProgram1111111111111111111111111111111",
    } },
    { extension: "metadataPointer", state: { authority: null, metadataAddress: null } },
  ],
};

const CLEAN_T22_INFO = {
  mintAuthority: null, freezeAuthority: null, supply: "1000000", decimals: 6,
  extensions: [
    { extension: "metadataPointer", state: { authority: null, metadataAddress: null } },
  ],
};

test("parseToken2022 extracts permanentDelegate, transferHook and transferFeeConfig", () => {
  const parsed = parseToken2022(T22_MINT_INFO, TOKEN_2022_PROGRAM);
  assert.equal(parsed.isToken2022, true);
  assert.equal(parsed.permanentDelegate, "Delegate111111111111111111111111111111111");
  assert.equal(parsed.transferHook.programId, "HookProgram1111111111111111111111111111111");
  assert.equal(parsed.transferFee.basisPoints, 500); // newer fee wins over older
  assert.equal(parsed.dangerous.length, 3);
  assert.ok(parsed.extensions.includes("metadataPointer"));
});

test("parseToken2022 returns null for classic SPL and clean summary for safe Token-2022", () => {
  assert.equal(parseToken2022({ mintAuthority: null, freezeAuthority: null }, "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"), null);
  const clean = parseToken2022(CLEAN_T22_INFO, TOKEN_2022_PROGRAM);
  assert.equal(clean.isToken2022, true);
  assert.equal(clean.permanentDelegate, null);
  assert.equal(clean.transferHook, null);
  assert.equal(clean.transferFee, null);
  assert.deepEqual(clean.dangerous, []);
});

const base = {
  price: 1, mcap: 30_000_000, volume24h: 500_000, change24h: 5, change7d: 12, change30d: 20,
  sparkline7d: Array.from({ length: 50 }, (_, i) => 1 + i * 0.002),
  liquidityUsd: 800_000, turnover: 0.4, gtScore: 75, holders: 5000, devHoldingPct: 3,
  mintAuthority: null, freezeAuthority: null, isHoneypot: false, buyPressure: 0.6, verified: true,
  token2022: null,
};

test("permanent delegate hard-gates an otherwise Scout-worthy token to Avoid", () => {
  const trapped = { ...base, id: "trap", symbol: "TRAP", token2022: parseToken2022(T22_MINT_INFO, TOKEN_2022_PROGRAM) };
  const [row] = scoreUniverse([trapped]);
  assert.equal(row.decision, "Avoid");
  assert.ok(row.gates.some((g) => g.includes("permanent delegate")));
  assert.ok(row.gates.some((g) => g.includes("transfer hook")));
  assert.ok(row.reasons.some((r) => r.text.includes("permanent delegate")));
});

test("transfer fee penalises safety and gates at 10%+", () => {
  const feeInfo = (bps) => ({
    mintAuthority: null, freezeAuthority: null,
    extensions: [{ extension: "transferFeeConfig", state: { newerTransferFee: { transferFeeBasisPoints: bps, maximumFee: "1000" } } }],
  });
  const clean = { ...base, id: "clean", symbol: "CLEAN" };
  const taxed = { ...base, id: "taxed", symbol: "TAXED", token2022: parseToken2022(feeInfo(500), TOKEN_2022_PROGRAM) };
  const confiscatory = { ...base, id: "conf", symbol: "CONF", token2022: parseToken2022(feeInfo(1500), TOKEN_2022_PROGRAM) };
  const scored = scoreUniverse([clean, taxed, confiscatory]);
  const c = scored.find((r) => r.id === "clean");
  const t = scored.find((r) => r.id === "taxed");
  const x = scored.find((r) => r.id === "conf");
  assert.ok(t.components.safety < c.components.safety, "5% fee must lower the safety component");
  assert.equal(t.gates.length, 0, "5% fee is penalised, not gated");
  assert.equal(x.decision, "Avoid");
  assert.ok(x.gates.some((g) => g.includes("transfer fee")));
});

test("clean Token-2022 mint is not penalised and earns a pro reason", () => {
  const cleanT22 = { ...base, id: "t22", symbol: "T22", token2022: parseToken2022(CLEAN_T22_INFO, TOKEN_2022_PROGRAM) };
  const classic = { ...base, id: "spl", symbol: "SPL" };
  const scored = scoreUniverse([cleanT22, classic]);
  const t22 = scored.find((r) => r.id === "t22");
  const spl = scored.find((r) => r.id === "spl");
  assert.equal(t22.components.safety, spl.components.safety);
  assert.ok(t22.reasons.some((r) => r.kind === "pro" && r.text.includes("no dangerous extensions")));
  assert.deepEqual(token2022Danger(spl), { permanentDelegate: null, transferHook: null, feeBps: null });
});

test("token_safety_check checklist flags Token-2022 dangers from the live RPC check", async () => {
  const board = {
    generatedAt: "2026-12-11T00:00:00.000Z", mode: "public", universeSize: 1, enriched: 1,
    tokens: [{
      id: "trap", symbol: "TRAP", name: "Trap Token", mint: "TrapMint1111111111111111111111111111111111",
      price: 0.01, change24h: 10, change7d: 20, mcap: 5_000_000, liquidityUsd: 500_000, turnover: 0.3,
      gtScore: 60, holders: 2000, verified: true, rpcSlot: 42, mintAuthority: null, freezeAuthority: null,
      token2022: null, isHoneypot: false, devHoldingPct: 2, holdersTop10Pct: 30,
      score: 30, decision: "Avoid",
      components: { liquidity: 60, momentum: 70, turnover: 60, safety: 0, size: 50 },
      reasons: [{ kind: "gate", text: "Token-2022 permanent delegate." }], topPools: [], links: null,
    }],
  };
  const tools = createTools({
    loadBoard: async () => board,
    loadBacktest: async () => { throw new Error("unused"); },
    loadBrief: async () => null,
    loadChanges: async () => null,
    verifyMint: async () => ({
      mintAuthority: null, freezeAuthority: null, supply: "1000000", decimals: 6, slot: 424242,
      token2022: parseToken2022(T22_MINT_INFO, TOKEN_2022_PROGRAM),
    }),
    getWallet: async () => ({ sol: 0, tokens: [] }),
    priceByMint: async () => ({}),
    solPrice: async () => null,
  });
  const check = tools.find((t) => t.name === "token_safety_check");
  const out = await check.handler({ token: "TRAP" });
  assert.match(out.liveRpcCheck.verdict, /permanent delegate/);
  assert.match(out.liveRpcCheck.verdict, /transfer hook/);
  const byCheck = Object.fromEntries(out.safetyChecklist.map((l) => [l.check, l]));
  assert.equal(byCheck.permanentDelegate.status, "fail");
  assert.equal(byCheck.transferHook.status, "fail");
  assert.equal(byCheck.transferFeeConfig.status, "warn"); // 5% fee
  assert.equal(byCheck.mintAuthority.status, "pass");

  // Board-only checklist (no live check) reports classic SPL honestly.
  const boardOnly = safetyChecklist(board.tokens[0], null);
  assert.ok(boardOnly.some((l) => l.check === "token2022Extensions" && /Classic SPL/.test(l.detail)));
});
