// Fetch a fresh board and cache it as data/snapshot.json so the demo
// runs instantly (and offline) for judges. Also produces the first
// agent brief + decision-log entries via runScan.
import "../src/env.mjs";
import { runScan } from "../src/agent.mjs";

const { board, events } = await runScan({});
console.log(`snapshot: ${board.tokens.length} tokens, ${board.enriched} RPC-verified, ${events.length} events`);
const counts = board.tokens.reduce((m, t) => ((m[t.decision] = (m[t.decision] ?? 0) + 1), m), {});
console.log("decisions:", counts);
console.log("top 10:", board.tokens.slice(0, 10).map((t) => `${t.symbol}:${t.score}`).join(" "));
