// Live price stream hub for Longtail Scout.
//
// Server-side relay so the CoinGecko key never reaches the browser:
//   * With COINGECKO_API_KEY (Analyst plan and up): connect to CoinGecko's
//     WebSocket (wss://stream.coingecko.com/v1), subscribe to the
//     CGSimplePrice channel for the top Scout/Watch coin IDs, and fan
//     ticks out to browsers over Server-Sent Events (/api/stream).
//   * Without a key, or if the socket drops: fall back to REST polling of
//     /simple/price on the same IDs, emitting identical tick events.
// Either way the dashboard shows a LIVE badge with the active transport,
// so judges can see exactly where the numbers come from. Keys are read
// from the environment only and are never logged or sent to clients.

import { cg, cgMode } from "./coingecko.mjs";

const PRO_KEY = process.env.COINGECKO_API_KEY || "";
const WS_URL = "wss://stream.coingecko.com/v1";
const CHANNEL = JSON.stringify({ channel: "CGSimplePrice" });
const POLL_MS = 20_000;
const MAX_WATCH = 50;

/** Normalise one CGSimplePrice payload; returns null for non-tick frames. */
export function parseCgTick(msg) {
  if (!msg || typeof msg !== "object") return null;
  if (msg.c !== "C1" || !msg.i || !Number.isFinite(msg.p)) return null;
  return {
    id: msg.i,
    price: msg.p,
    change24h: Number.isFinite(msg.pp) ? msg.pp : null,
    change7d: Number.isFinite(msg.pp7d) ? msg.pp7d : null,
    mcap: Number.isFinite(msg.m) ? msg.m : null,
    at: Number.isFinite(msg.t) ? msg.t * 1000 : Date.now(),
  };
}

/** Merge a tick into the latest-price map; returns true if the price moved. */
export function mergeTick(latest, tick) {
  const prev = latest.get(tick.id);
  const moved = !prev || prev.price !== tick.price;
  latest.set(tick.id, { ...tick, direction: prev ? Math.sign(tick.price - prev.price) : 0 });
  return moved;
}

export class PriceStream {
  constructor({ log = () => {} } = {}) {
    this.log = log;
    this.clients = new Set();
    this.latest = new Map();
    this.watchlist = [];
    this.transport = "idle"; // websocket | polling | idle
    this.ws = null;
    this.pollTimer = null;
    this.reconnectTimer = null;
    this.backoffMs = 1000;
    this.started = false;
  }

  status() {
    return {
      transport: this.transport,
      mode: cgMode,
      watching: this.watchlist.length,
      ticks: this.latest.size,
      lastTickAt: this.latest.size ? Math.max(...[...this.latest.values()].map((t) => t.at)) : null,
    };
  }

  addClient(res) {
    this.clients.add(res);
    this.send(res, { type: "status", ...this.status() });
    for (const tick of this.latest.values()) this.send(res, { type: "tick", ...tick });
    res.on("close", () => this.clients.delete(res));
  }

  send(res, obj) {
    try { res.write(`data: ${JSON.stringify(obj)}\n\n`); } catch { this.clients.delete(res); }
  }

  broadcast(obj) {
    for (const res of this.clients) this.send(res, obj);
  }

  emitTick(tick, source) {
    if (mergeTick(this.latest, tick)) {
      this.broadcast({ type: "tick", ...this.latest.get(tick.id), source });
    }
  }

  setWatchlist(ids) {
    const next = [...new Set(ids)].slice(0, MAX_WATCH);
    const changed = next.join(",") !== this.watchlist.join(",");
    this.watchlist = next;
    if (!this.started) { this.started = true; this.start(); return; }
    if (changed && this.ws?.readyState === 1) this.wsSetTokens();
    if (changed) this.broadcast({ type: "status", ...this.status() });
  }

  start() {
    if (PRO_KEY && typeof WebSocket === "function") this.connectWs();
    else this.startPolling();
  }

  connectWs() {
    this.stopPolling();
    const url = `${WS_URL}?x_cg_pro_api_key=${encodeURIComponent(PRO_KEY)}`;
    let ws;
    try { ws = new WebSocket(url); } catch { return this.startPolling(); }
    this.ws = ws;
    ws.addEventListener("open", () => {
      this.transport = "websocket";
      this.backoffMs = 1000;
      ws.send(JSON.stringify({ command: "subscribe", identifier: CHANNEL }));
      this.broadcast({ type: "status", ...this.status() });
      this.log("price stream: CoinGecko WebSocket connected");
    });
    ws.addEventListener("message", (ev) => {
      let msg;
      try { msg = JSON.parse(String(ev.data)); } catch { return; }
      if (msg.type === "confirm_subscription") { this.wsSetTokens(); return; }
      const tick = parseCgTick(msg);
      if (tick) this.emitTick(tick, "websocket");
    });
    const onDown = () => {
      if (this.ws !== ws) return;
      this.ws = null;
      this.transport = "polling";
      this.broadcast({ type: "status", ...this.status() });
      this.startPolling(); // keep prices moving while we reconnect
      this.reconnectTimer = setTimeout(() => this.connectWs(), this.backoffMs);
      this.backoffMs = Math.min(this.backoffMs * 2, 60_000);
    };
    ws.addEventListener("close", onDown);
    ws.addEventListener("error", () => { try { ws.close(); } catch { /* already down */ } });
  }

  wsSetTokens() {
    if (this.ws?.readyState !== 1 || !this.watchlist.length) return;
    this.ws.send(JSON.stringify({
      command: "message",
      identifier: CHANNEL,
      data: JSON.stringify({ coin_id: this.watchlist, vs_currencies: ["usd"], action: "set_tokens" }),
    }));
  }

  startPolling() {
    if (this.pollTimer) return;
    this.transport = "polling";
    const poll = async () => {
      if (!this.watchlist.length) return;
      try {
        const { body } = await cg(
          `/simple/price?ids=${this.watchlist.join(",")}&vs_currencies=usd&include_24hr_change=true`,
          { ttlMs: 15_000 },
        );
        for (const [id, v] of Object.entries(body ?? {})) {
          if (Number.isFinite(v?.usd)) {
            this.emitTick({ id, price: v.usd, change24h: v.usd_24h_change ?? null, change7d: null, mcap: null, at: Date.now() }, "polling");
          }
        }
      } catch (err) {
        this.log(`price stream poll failed: ${err.message}`);
      }
    };
    poll();
    this.pollTimer = setInterval(poll, POLL_MS);
    this.pollTimer.unref?.();
  }

  stopPolling() {
    if (this.pollTimer) { clearInterval(this.pollTimer); this.pollTimer = null; }
  }
}

/** Pick the coin IDs worth streaming: Scouts first, then top Watch, + SOL. */
export function streamIdsFromBoard(board, limit = 30) {
  const byScore = [...(board?.tokens ?? [])].sort((a, b) => b.score - a.score);
  const ids = [
    ...byScore.filter((t) => t.decision === "Scout").map((t) => t.id),
    ...byScore.filter((t) => t.decision === "Watch").map((t) => t.id),
    "solana",
  ];
  return [...new Set(ids)].slice(0, limit);
}
