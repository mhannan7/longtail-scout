// Longtail Scout agent loop.
//
// One scan = rebuild the board from live CoinGecko + Solana data, diff it
// against the previous state, and act on what changed:
//   * new Scout entries and dropped Scouts
//   * safety downgrades (authority re-enabled, honeypot flag, GT collapse)
//   * liquidity drops of 30%+ and confirmed breakouts (24h > +40% with
//     healthy turnover)
// Every event is appended to data/decision-log.jsonl (the agent's
// auditable decision record) and summarised in a dated brief under
// data/briefs/. Run it on a schedule (cron/systemd) for 24/7 monitoring;
// the dashboard also exposes POST /api/scan for on-demand runs.

import { readFile, writeFile, appendFile, mkdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { buildBoard } from "./universe.mjs";
import { fmtPct, fmtUsd } from "./score.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const STATE_FILE = path.join(ROOT, "data", "state.json");
const LOG_FILE = path.join(ROOT, "data", "decision-log.jsonl");
const BRIEF_DIR = path.join(ROOT, "data", "briefs");
const SNAPSHOT_FILE = path.join(ROOT, "data", "snapshot.json");
const LAST_SCAN_FILE = path.join(ROOT, "data", "last-scan.json");

async function readJson(file, fallback) {
  try { return JSON.parse(await readFile(file, "utf8")); } catch { return fallback; }
}

function diffBoards(prev, next) {
  const events = [];
  const prevById = new Map((prev?.tokens ?? []).map((t) => [t.id, t]));
  for (const t of next.tokens) {
    const p = prevById.get(t.id);
    const base = { id: t.id, symbol: t.symbol, name: t.name, score: t.score, decision: t.decision };
    if (!p) {
      if (t.decision === "Scout") events.push({ type: "new-scout", ...base, detail: `Entered the board as Scout (score ${t.score})` });
      continue;
    }
    if (p.decision !== "Scout" && t.decision === "Scout") {
      events.push({ type: "new-scout", ...base, detail: `Upgraded ${p.decision} -> Scout (score ${p.score} -> ${t.score})` });
    }
    if (p.decision === "Scout" && t.decision !== "Scout") {
      events.push({ type: "dropped-scout", ...base, detail: `Downgraded Scout -> ${t.decision} (score ${p.score} -> ${t.score})` });
    }
    if (p.mintAuthority === null && t.mintAuthority) events.push({ type: "safety-downgrade", ...base, detail: "Mint authority re-enabled on-chain" });
    if (p.freezeAuthority === null && t.freezeAuthority) events.push({ type: "safety-downgrade", ...base, detail: "Freeze authority re-enabled on-chain" });
    if (!p.isHoneypot && t.isHoneypot) events.push({ type: "safety-downgrade", ...base, detail: "Honeypot flag appeared on token info" });
    if (p.liquidityUsd > 0 && t.liquidityUsd > 0 && t.liquidityUsd < p.liquidityUsd * 0.7) {
      events.push({ type: "liquidity-drop", ...base, detail: `Liquidity $${fmtUsd(p.liquidityUsd)} -> $${fmtUsd(t.liquidityUsd)} (${fmtPct((t.liquidityUsd / p.liquidityUsd - 1) * 100)})` });
    }
    if ((t.change24h ?? 0) > 40 && (t.turnover ?? 0) > 0.1 && t.decision !== "Avoid") {
      events.push({ type: "breakout", ...base, detail: `24h ${fmtPct(t.change24h)} with turnover ${(t.turnover ?? 0).toFixed(2)}x` });
    }
  }
  return events;
}

/**
 * Change summary between two boards: which tokens entered Scout, which
 * left it, and the decision counts. Pure and unit-tested; the dashboard
 * renders it as the "changes since last scan" strip.
 */
export function summarizeChanges(prev, next) {
  const prevById = new Map((prev?.tokens ?? []).map((t) => [t.id, t]));
  const enteredScout = [];
  const exitedScout = [];
  for (const t of next.tokens) {
    const p = prevById.get(t.id);
    const slim = { id: t.id, symbol: t.symbol, name: t.name, score: t.score, decision: t.decision };
    if (t.decision === "Scout" && p?.decision !== "Scout") enteredScout.push({ ...slim, from: p?.decision ?? "new" });
    if (t.decision !== "Scout" && p?.decision === "Scout") exitedScout.push({ ...slim, from: "Scout" });
  }
  const counts = next.tokens.reduce((m, t) => ((m[t.decision] = (m[t.decision] ?? 0) + 1), m), {});
  return { enteredScout, exitedScout, counts, firstScan: !prev };
}

function renderBrief(board, events, changes) {
  const scouts = board.tokens.filter((t) => t.decision === "Scout").slice(0, 10);
  const movers = [...board.tokens].sort((a, b) => Math.abs(b.change24h ?? 0) - Math.abs(a.change24h ?? 0)).slice(0, 5);
  const lines = [
    `# Longtail Scout brief — ${board.generatedAt.slice(0, 10)}`,
    "",
    `Universe: ${board.universeSize} Solana long-tail tokens · ${board.enriched} on-chain verified · data mode: ${board.mode}`,
    "",
    "## Top Scouts",
    ...scouts.map((t, i) => `${i + 1}. **${t.symbol}** (${t.name}) — score ${t.score}, 24h ${fmtPct(t.change24h)}, liquidity $${fmtUsd(t.liquidityUsd)}. ${t.reasons.find((r) => r.kind === "pro")?.text ?? ""}`),
    "",
    "## Biggest 24h movers",
    ...movers.map((t) => `- **${t.symbol}** ${fmtPct(t.change24h)} (score ${t.score}, ${t.decision})`),
    "",
    "## Changes since last scan",
    ...(changes.firstScan
      ? ["- First scan on record — change tracking starts with the next scan."]
      : [
          `- Entered Scout: ${changes.enteredScout.length ? changes.enteredScout.map((t) => `**${t.symbol}** (${t.from} → Scout, score ${t.score})`).join(", ") : "none"}`,
          `- Left Scout: ${changes.exitedScout.length ? changes.exitedScout.map((t) => `**${t.symbol}** (Scout → ${t.decision}, score ${t.score})`).join(", ") : "none"}`,
        ]),
    "",
    "## Agent events since last scan",
    ...(events.length ? events.map((e) => `- [${e.type}] **${e.symbol}** — ${e.detail}`) : ["- No material changes."]),
    "",
    "_Data by CoinGecko API. Scores and decisions are computed by Longtail Scout, not CoinGecko. Not financial advice._",
  ];
  return lines.join("\n");
}

export async function runScan({ log = console.log } = {}) {
  const board = await buildBoard({ log });
  const prev = await readJson(STATE_FILE, null);
  const events = diffBoards(prev, board);
  const changes = summarizeChanges(prev, board);
  const at = new Date().toISOString();

  await mkdir(BRIEF_DIR, { recursive: true });
  for (const e of events) await appendFile(LOG_FILE, JSON.stringify({ at, ...e }) + "\n");
  const brief = renderBrief(board, events, changes);
  const briefFile = path.join(BRIEF_DIR, `${at.slice(0, 10)}.md`);
  await writeFile(briefFile, brief);
  await writeFile(path.join(BRIEF_DIR, "latest.json"), JSON.stringify({ at, file: `${at.slice(0, 10)}.md`, markdown: brief }));
  await writeFile(LAST_SCAN_FILE, JSON.stringify({ at, ...changes, eventCount: events.length }));
  await writeFile(STATE_FILE, JSON.stringify({ generatedAt: board.generatedAt, tokens: board.tokens.map(({ sparkline7d, ...rest }) => rest) }));
  await writeFile(SNAPSHOT_FILE, JSON.stringify(board));
  log(`scan complete: ${events.length} events, +${changes.enteredScout.length}/-${changes.exitedScout.length} Scout, brief -> ${briefFile}`);
  return { board, events, brief, changes };
}

/** Scheduled mode: scan now, then every AGENT_INTERVAL_MINUTES (default 30). */
export async function runWatch({ log = console.log } = {}) {
  const minutes = Math.max(1, Number(process.env.AGENT_INTERVAL_MINUTES || 30));
  log(`agent watch: scanning every ${minutes} min (Ctrl+C to stop)`);
  for (;;) {
    try { await runScan({ log }); }
    catch (err) { log(`scan failed: ${err.message} — retrying next cycle`); }
    await new Promise((r) => setTimeout(r, minutes * 60_000));
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const main = process.argv.includes("--watch") ? runWatch : runScan;
  main().catch((err) => { console.error(err); process.exit(1); });
}
