// MCP tools tests: handlers over injected fixtures (no network), plus a
// stdio smoke test that spawns the real MCP server and speaks JSON-RPC.

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createTools } from "../src/tools.mjs";

const FIXTURE_BOARD = {
  generatedAt: "2026-12-10T00:00:00.000Z",
  mode: "public",
  universeSize: 3,
  enriched: 2,
  tokens: [
    {
      id: "vine", symbol: "VINE", name: "Vine Coin", mint: "6AJcP7wuLwmRYLBNbi825wgguaPsWzPBEHcHndpRpump",
      price: 0.0072, change24h: 5.1, change7d: 12.3, mcap: 7_200_000, liquidityUsd: 900_000, turnover: 0.4,
      gtScore: 82, holders: 41000, verified: true, rpcSlot: 123456, mintAuthority: null, freezeAuthority: null,
      score: 77.5, decision: "Scout",
      components: { liquidity: 80, momentum: 70, turnover: 75, safety: 90, size: 60 },
      reasons: [{ kind: "pro", text: "Deep liquidity and revoked authorities." }],
      topPools: [], links: null,
    },
    {
      id: "risky", symbol: "RISK", name: "Risky Token", mint: "RiskMint1111111111111111111111111111111111",
      price: 0.001, change24h: 80, change7d: 200, mcap: 400_000, liquidityUsd: 3_000, turnover: 2.1,
      gtScore: 20, holders: 300, verified: true, rpcSlot: 123457, mintAuthority: "SomeAuthority111111111111111111111111111", freezeAuthority: null,
      score: 18, decision: "Avoid",
      components: { liquidity: 10, momentum: 85, turnover: 30, safety: 5, size: 20 },
      reasons: [{ kind: "gate", text: "Liquidity under $10k — hard gate." }],
      topPools: [], links: null,
    },
    {
      id: "mid", symbol: "MID", name: "Mid Token", mint: null,
      price: 0.05, change24h: -2, change7d: 3, mcap: 5_000_000, liquidityUsd: null, turnover: null,
      gtScore: null, holders: null, verified: false, mintAuthority: undefined, freezeAuthority: undefined,
      score: 50, decision: "Watch",
      components: { liquidity: 40, momentum: 55, turnover: 40, safety: 45, size: 55 },
      reasons: [{ kind: "con", text: "Not RPC-verified yet." }],
      topPools: [], links: null,
    },
  ],
};

const FIXTURE_BACKTEST = {
  windowDays: 90, universe: 40, horizonDays: 7,
  buckets: {
    Scout: { n: 418, medianFwd7: -0.005, meanFwd7: 0.0272, positiveShare: 0.3301 },
    Watch: { n: 981, medianFwd7: -0.0582, meanFwd7: -0.0491, positiveShare: 0.2253 },
    Avoid: { n: 721, medianFwd7: -0.0662, meanFwd7: -0.0612, positiveShare: 0.2136 },
    Universe: { n: 2120, medianFwd7: -0.0542, meanFwd7: -0.0382, positiveShare: 0.242 },
  },
  scoutHitRate: 0.6531,
  baseline: {
    name: "Naive 7d momentum (price-list ranking)",
    definition: "Top decile by 7-day return alone.",
    bucket: { n: 212, medianFwd7: -0.0496, meanFwd7: 0.0475, positiveShare: 0.2972 },
    hitRate: 0.4858,
    basket: { totalReturn: -0.4468, maxDrawdown: -0.4468 },
  },
  basket: { totalReturn: -0.4075, maxDrawdown: -0.4075 },
  benchmark: { totalReturn: -0.4857, maxDrawdown: -0.4857 },
  caveats: ["Survivorship bias applies."],
};

function fixtureTools() {
  return createTools({
    loadBoard: async () => FIXTURE_BOARD,
    loadBacktest: async () => FIXTURE_BACKTEST,
    loadBrief: async () => ({ file: "2026-12-10.md", markdown: "# Brief\nTop scout: VINE." }),
    loadChanges: async () => ({ at: "2026-12-10T00:00:00.000Z", enteredScout: [], exitedScout: [], counts: { Scout: 1, Watch: 1, Avoid: 1 } }),
    verifyMint: async (mint) => ({
      mintAuthority: mint.startsWith("Risk") ? "SomeAuthority111111111111111111111111111" : null,
      freezeAuthority: null, supply: "1000000000", decimals: 6, slot: 999999,
    }),
    getWallet: async () => ({
      sol: 2.5,
      tokens: [
        { mint: FIXTURE_BOARD.tokens[0].mint, amount: 1000 },
        { mint: FIXTURE_BOARD.tokens[1].mint, amount: 5000 },
      ],
    }),
    priceByMint: async () => ({}),
    solPrice: async () => 200,
  });
}

const tool = (tools, name) => tools.find((t) => t.name === name);

test("MCP exposes five tools with schemas", () => {
  const tools = fixtureTools();
  assert.deepEqual(tools.map((t) => t.name), ["scout_board", "token_safety_check", "backtest_evidence", "wallet_watch", "agent_brief"]);
  for (const t of tools) {
    assert.equal(t.inputSchema.type, "object");
    assert.ok(t.description.length > 40, `${t.name} needs a useful description`);
  }
});

test("scout_board filters by decision and carries attribution", async () => {
  const tools = fixtureTools();
  const all = await tool(tools, "scout_board").handler({ limit: 10 });
  assert.equal(all.tokens.length, 3);
  assert.match(all.attribution, /Data by CoinGecko API/);
  const scouts = await tool(tools, "scout_board").handler({ decision: "Scout" });
  assert.equal(scouts.tokens.length, 1);
  assert.equal(scouts.tokens[0].symbol, "VINE");
  const verified = await tool(tools, "scout_board").handler({ verifiedOnly: true, minScore: 70 });
  assert.equal(verified.tokens.length, 1);
});

test("token_safety_check live-verifies authority and warns on active mint", async () => {
  const tools = fixtureTools();
  const vine = await tool(tools, "token_safety_check").handler({ token: "VINE" });
  assert.equal(vine.liveRpcCheck.ok, true);
  assert.match(vine.liveRpcCheck.verdict, /revoked/);
  const risk = await tool(tools, "token_safety_check").handler({ token: "risky" });
  assert.match(risk.liveRpcCheck.verdict, /WARNING/);
  await assert.rejects(() => tool(tools, "token_safety_check").handler({ token: "nope" }), /not found/);
});

test("backtest_evidence reports Scout vs momentum honestly with caveats", async () => {
  const tools = fixtureTools();
  const ev = await tool(tools, "backtest_evidence").handler({});
  assert.equal(ev.scout.medianForward7dPct, -0.5);
  assert.equal(ev.naiveMomentumBaseline.medianForward7dPct, -4.96);
  assert.ok(ev.scout.hitRateVsUniverseMedianPct > ev.naiveMomentumBaseline.hitRateVsUniverseMedianPct);
  assert.match(ev.verdict, /beat the naive momentum/);
  assert.ok(ev.caveats.length >= 1);
});

test("wallet_watch flags Avoid holdings", async () => {
  const tools = fixtureTools();
  const w = await tool(tools, "wallet_watch").handler({ address: "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM" });
  assert.equal(w.solValueUsd, 500);
  assert.equal(w.avoidAlerts, 1);
  await assert.rejects(() => tool(tools, "wallet_watch").handler({ address: "not-an-address" }), /valid Solana/);
});

test("MCP stdio server answers initialize, tools/list, tools/call", async () => {
  const child = spawn("node", ["src/mcp-server.mjs"], { cwd: new URL("..", import.meta.url).pathname });
  const lines = [];
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (d) => lines.push(...d.split("\n").filter(Boolean)));
  const send = (obj) => child.stdin.write(JSON.stringify(obj) + "\n");
  send({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "test", version: "0" } } });
  send({ jsonrpc: "2.0", method: "notifications/initialized" });
  send({ jsonrpc: "2.0", id: 2, method: "tools/list" });
  send({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "backtest_evidence", arguments: {} } });
  send({ jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "scout_board", arguments: { decision: "Scout", limit: 3 } } });
  const deadline = Date.now() + 20_000;
  while (lines.length < 4 && Date.now() < deadline) await new Promise((r) => setTimeout(r, 100));
  child.kill();
  const msgs = lines.map((l) => JSON.parse(l));
  const byId = new Map(msgs.map((m) => [m.id, m]));
  assert.equal(byId.get(1).result.serverInfo.name, "longtail-scout");
  assert.equal(byId.get(2).result.tools.length, 5);
  const evidence = JSON.parse(byId.get(3).result.content[0].text);
  assert.ok(Number.isFinite(evidence.scout.medianForward7dPct));
  assert.match(evidence.attribution, /CoinGecko/);
  const board = JSON.parse(byId.get(4).result.content[0].text);
  assert.ok(board.tokens.length >= 1);
  assert.ok(board.tokens.every((t) => t.decision === "Scout"));
});
