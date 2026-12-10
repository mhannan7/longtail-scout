// Longtail Scout MCP server — exposes the agent's capabilities as Model
// Context Protocol tools over stdio, so any MCP-capable agent (Claude
// Desktop, Cursor, custom agents) can scout Solana's long tail with
// CoinGecko data + Solana RPC verification.
//
//   npm run mcp
//
// Zero dependencies: newline-delimited JSON-RPC 2.0 on stdin/stdout,
// following the MCP specification (initialize, tools/list, tools/call).
// Logs go to stderr only — stdout is the protocol channel.
//
// Client config example (Claude Desktop / Cursor style):
//   {
//     "mcpServers": {
//       "longtail-scout": {
//         "command": "node",
//         "args": ["/path/to/longtail-scout/src/mcp-server.mjs"],
//         "env": { "COINGECKO_API_KEY": "<optional Analyst key>" }
//       }
//     }
//   }
// The server runs with NO API key (bundled snapshot + public endpoints);
// an Analyst key in env unlocks live rebuilds and the full onchain surface.

import "./env.mjs";
import { createInterface } from "node:readline";
import { createTools } from "./tools.mjs";

const tools = createTools();
const byName = new Map(tools.map((t) => [t.name, t]));
const SERVER_INFO = { name: "longtail-scout", version: "1.2.0" };
const FALLBACK_PROTOCOL = "2024-11-05";

function send(obj) {
  process.stdout.write(JSON.stringify(obj) + "\n");
}
function reply(id, result) {
  send({ jsonrpc: "2.0", id, result });
}
function replyError(id, code, message) {
  send({ jsonrpc: "2.0", id, error: { code, message } });
}

async function handle(msg) {
  const { id, method, params } = msg ?? {};
  const isNotification = id === undefined || id === null;
  try {
    switch (method) {
      case "initialize":
        return reply(id, {
          protocolVersion: params?.protocolVersion ?? FALLBACK_PROTOCOL,
          capabilities: { tools: {} },
          serverInfo: SERVER_INFO,
          instructions: "Longtail Scout: an AI agent that scouts Solana's long tail with CoinGecko data. Start with backtest_evidence to see the signal's predictive proof vs a naive momentum price list, then scout_board for today's scored tokens, token_safety_check before trusting any token, wallet_watch to audit a wallet, agent_brief for what changed since the last scan. All results carry CoinGecko attribution; scores are Longtail Scout's own analysis, not financial advice.",
        });
      case "notifications/initialized":
      case "notifications/cancelled":
        return; // notifications need no reply
      case "ping":
        return reply(id, {});
      case "tools/list":
        return reply(id, {
          tools: tools.map((t) => ({ name: t.name, description: t.description, inputSchema: t.inputSchema })),
        });
      case "tools/call": {
        const tool = byName.get(params?.name);
        if (!tool) return replyError(id, -32602, `Unknown tool: ${params?.name}`);
        try {
          const result = await tool.handler(params?.arguments ?? {});
          return reply(id, {
            content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
            structuredContent: result,
            isError: false,
          });
        } catch (err) {
          return reply(id, {
            content: [{ type: "text", text: `Tool error: ${err.message}` }],
            isError: true,
          });
        }
      }
      default:
        if (!isNotification) return replyError(id, -32601, `Method not found: ${method}`);
    }
  } catch (err) {
    if (!isNotification) replyError(id, -32603, `Internal error: ${err.message}`);
  }
}

const rl = createInterface({ input: process.stdin, terminal: false });
rl.on("line", (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  let msg;
  try { msg = JSON.parse(trimmed); }
  catch { return replyError(null, -32700, "Parse error: expected newline-delimited JSON-RPC"); }
  handle(msg).catch((err) => console.error(`mcp handle failed: ${err.message}`));
});
rl.on("close", () => process.exit(0));

console.error("longtail-scout MCP server ready (stdio). Tools:", tools.map((t) => t.name).join(", "));
