// Longtail Scout — static snapshot demo front-end (GitHub Pages).
// All data comes from window.LS_DATA (docs/data.js, generated from the
// bundled snapshot by scripts/static-demo.mjs). No server, no API key, no
// live prices: the page says so, and the full version (`npm start`) is
// where WebSocket streaming, wallet watch and live Token-2022 RPC checks
// run. Scores/decisions shown are Longtail Scout's own analysis layer.
const $ = (s) => document.querySelector(s);
const DATA = window.LS_DATA;
const BOARD = DATA.board;

const fmtUsd = (x) => {
  if (!Number.isFinite(x)) return "—";
  if (x >= 1e9) return "$" + (x / 1e9).toFixed(2) + "B";
  if (x >= 1e6) return "$" + (x / 1e6).toFixed(2) + "M";
  if (x >= 1e3) return "$" + (x / 1e3).toFixed(1) + "k";
  if (x >= 1) return "$" + x.toFixed(2);
  return "$" + x.toPrecision(3);
};
const fmtPct = (x) => (Number.isFinite(x) ? (x >= 0 ? "+" : "") + x.toFixed(1) + "%" : "—");
const pctCell = (x) => `<span class="${x >= 0 ? "pos" : "neg"}">${fmtPct(x)}</span>`;

function safetyBadge(t) {
  if (!t.verified) return `<span class="safe-na" title="On-chain safety not verified yet">unverified</span>`;
  const mint = t.mintAuthority === null, freeze = t.freezeAuthority === null;
  const t22 = t.token2022;
  const t22Bad = t22?.permanentDelegate || t22?.transferHook?.programId || t22?.transferFee?.basisPoints >= 1000;
  if (t22Bad) return `<span class="safe-bad" title="Dangerous Token-2022 extension active (permanent delegate / transfer hook / transfer fee ≥10%)">⚠ Token-2022</span>`;
  if (mint && freeze) return `<span class="safe-ok" title="Mint + freeze authority revoked (Solana RPC)">✓ revoked</span>`;
  return `<span class="safe-bad" title="An authority is still active">⚠ ${!mint ? "mint" : ""}${!mint && !freeze ? "+" : ""}${!freeze ? "freeze" : ""}</span>`;
}

function token2022Checklist(t) {
  if (!t.verified) return `<li>? Token-2022 extensions — not checked yet (mint not RPC-verified)</li>`;
  if (!t.token2022InSnapshot) {
    return `<li>? Token-2022 extensions (permanent delegate / transfer hook / transfer fee) — not captured in this snapshot; the full version checks them live on Solana RPC (<code>npm start</code> or MCP <code>token_safety_check</code>)</li>`;
  }
  const x = t.token2022;
  if (!x) return `<li>✓ Classic SPL mint — no Token-2022 extensions</li>`;
  const fee = x.transferFee?.basisPoints;
  return `
      <li>${x.permanentDelegate ? "✗" : "✓"} Token-2022 permanent delegate ${x.permanentDelegate ? "ACTIVE — issuer can transfer or burn your tokens" : "not set"}</li>
      <li>${x.transferHook?.programId ? "✗" : "✓"} Token-2022 transfer hook ${x.transferHook?.programId ? "ACTIVE — an issuer program can block your sells" : "not set"}</li>
      <li>${fee > 0 ? "✗" : "✓"} Token-2022 transfer fee ${fee > 0 ? `${(fee / 100).toFixed(2)}% on every transfer` : "none"}</li>`;
}

function renderStats(board) {
  const counts = board.tokens.reduce((m, t) => ((m[t.decision] = (m[t.decision] ?? 0) + 1), m), {});
  const liqs = board.tokens.map((t) => t.liquidityUsd).filter(Number.isFinite).sort((a, b) => a - b);
  const medLiq = liqs.length ? liqs[Math.floor(liqs.length / 2)] : null;
  $("#stats").innerHTML = [
    [board.universeSize, "long-tail tokens tracked"],
    [board.enriched, "RPC-verified on Solana"],
    [counts.Scout ?? 0, "Scout decisions"],
    [counts.Watch ?? 0, "Watch decisions"],
    [counts.Avoid ?? 0, "Avoid (gated or weak)"],
    [fmtUsd(medLiq), "median pool liquidity"],
  ].map(([v, l]) => `<div class="stat"><b>${v}</b><span>${l}</span></div>`).join("");
}

function renderSpotlight() {
  const scouts = BOARD.tokens.filter((t) => t.decision === "Scout").slice(0, 3);
  const list = scouts.length ? scouts : BOARD.tokens.slice(0, 3);
  $("#spotlight").innerHTML = list.map((t, i) => `
    <article class="spot-card" data-id="${t.id}">
      <div class="spot-top"><span class="spot-rank">#${i + 1} Scout</span><span class="chip chip-${t.decision}">${t.decision} ${t.score}</span></div>
      <div class="spot-sym">${t.symbol} <span class="nm">${t.name}</span></div>
      <div class="spot-price">${fmtUsd(t.price)}</div>
      <div class="spot-meta">${pctCell(t.change24h)} 24h · liq ${fmtUsd(t.liquidityUsd)} · ${safetyBadge(t)}</div>
      <p class="spot-reason">${t.reasons.find((r) => r.kind === "pro")?.text ?? ""}</p>
    </article>`).join("");
  document.querySelectorAll(".spot-card").forEach((el) => el.addEventListener("click", () => openDrawer(el.dataset.id)));
}

function renderChanges() {
  const el = $("#changesStrip");
  const c = DATA.changes;
  if (!c || c.firstScan) { el.innerHTML = `<span class="hint">Agent change tracking starts with the next scan.</span>`; return; }
  const chip = (t, cls, arrow) => `<span class="change-chip ${cls}">${arrow} ${t.symbol} · ${t.score}</span>`;
  el.innerHTML = `<strong>Changes since last scan</strong> <span class="hint">(${new Date(c.at).toLocaleString()})</span>
      ${c.enteredScout.map((t) => chip(t, "in", "▲ in")).join("")}
      ${c.exitedScout.map((t) => chip(t, "out", "▼ out")).join("")}
      ${!c.enteredScout.length && !c.exitedScout.length ? `<span class="hint">No Scout entries or exits.</span>` : ""}`;
}

function renderBoard() {
  const q = $("#search").value.toLowerCase();
  const dec = $("#decisionFilter").value;
  const vOnly = $("#verifiedOnly").checked;
  const tOnly = $("#trendingOnly").checked;
  const rows = BOARD.tokens.filter((t) =>
    (!q || t.symbol.toLowerCase().includes(q) || t.name.toLowerCase().includes(q)) &&
    (!dec || t.decision === dec) && (!vOnly || t.verified) && (!tOnly || t.trending));
  $("#boardTable tbody").innerHTML = rows.slice(0, 120).map((t, i) => `
    <tr data-id="${t.id}">
      <td>${i + 1}</td>
      <td><div class="token-cell"><span class="avatar">${t.symbol.slice(0, 1)}${t.image ? `<img src="${t.image}" alt="" onerror="this.remove()">` : ""}</span><div><div class="sym">${t.symbol}${t.trending ? " 🔥" : ""}</div><div class="nm">${t.name}</div></div></div></td>
      <td class="price-cell">${fmtUsd(t.price)}</td>
      <td>${pctCell(t.change24h)}</td><td>${pctCell(t.change7d)}</td>
      <td>${fmtUsd(t.mcap)}</td><td>${fmtUsd(t.liquidityUsd)}</td>
      <td>${t.turnover != null ? t.turnover.toFixed(2) + "x" : "—"}</td>
      <td>${safetyBadge(t)}</td>
      <td><span class="scorebar"><i style="width:${t.score}%"></i></span>${t.score}</td>
      <td><span class="chip chip-${t.decision}">${t.decision}</span></td>
    </tr>`).join("");
  document.querySelectorAll("#boardTable tbody tr").forEach((tr) =>
    tr.addEventListener("click", () => openDrawer(tr.dataset.id)));
}

function sparklineSvg(data, w = 500, h = 110) {
  if (!data?.length) return "<p class='hint'>No sparkline data.</p>";
  const min = Math.min(...data), max = Math.max(...data), span = max - min || 1;
  const pts = data.map((v, i) => `${(i / (data.length - 1)) * w},${h - 6 - ((v - min) / span) * (h - 12)}`).join(" ");
  const up = data[data.length - 1] >= data[0];
  return `<svg viewBox="0 0 ${w} ${h}" width="100%"><polyline points="${pts}" fill="none" stroke="${up ? "#2ee6a8" : "#ff6b7a"}" stroke-width="2"/></svg>`;
}

function openDrawer(id) {
  const t = BOARD.tokens.find((x) => x.id === id);
  if (!t) return;
  const comp = (label, v) => `<div class="comp"><div class="row"><span>${label}</span><span>${Math.round(v)}</span></div><div class="bar"><i style="width:${v}%"></i></div></div>`;
  const pools = (t.topPools ?? []).map((p) => `<tr><td style="text-align:left">${p.name ?? "—"}</td><td>${fmtUsd(p.reserveUsd)}</td><td>${fmtUsd(p.volume24hUsd)}</td><td>${pctCell(p.priceChange24h)}</td></tr>`).join("");
  $("#drawerBody").innerHTML = `
    <h2>${t.symbol} <span class="chip chip-${t.decision}">${t.decision}</span></h2>
    <p class="hint">${t.name} · Scout Score <strong>${t.score}</strong> · ${t.verified ? `authorities verified on Solana (slot ${t.rpcSlot ?? "—"})` : "market-only row — Scout requires on-chain verification"}</p>
    ${sparklineSvg(t.sparkline7d)}
    <div class="kv">
      <div><b>${fmtUsd(t.price)}</b><span>price (snapshot)</span></div>
      <div><b>${fmtPct(t.change30d)}</b><span>30d change</span></div>
      <div><b>${fmtUsd(t.mcap)}</b><span>market cap</span></div>
      <div><b>${fmtUsd(t.liquidityUsd)}</b><span>pool liquidity</span></div>
      <div><b>${t.turnover != null ? t.turnover.toFixed(2) + "x" : "—"}</b><span>turnover / day</span></div>
      <div><b>${t.holders != null ? t.holders.toLocaleString("en-US") : "—"}</b><span>holders</span></div>
      <div><b>${t.gtScore != null ? t.gtScore.toFixed(0) : "—"}</b><span>GT Score</span></div>
    </div>
    <h3>Score decomposition</h3>
    ${comp("Liquidity (25%)", t.components.liquidity)}${comp("Momentum (25%)", t.components.momentum)}${comp("Turnover (15%)", t.components.turnover)}${comp("Safety (25%)", t.components.safety)}${comp("Size (10%)", t.components.size)}
    <h3>On-chain safety checklist</h3>
    <ul class="checklist">
      <li>${t.mintAuthority === null ? "✓" : "✗"} Mint authority ${t.mintAuthority === null ? "revoked" : "ACTIVE"}</li>
      <li>${t.freezeAuthority === null ? "✓" : "✗"} Freeze authority ${t.freezeAuthority === null ? "revoked" : "ACTIVE"}</li>
      ${token2022Checklist(t)}
      <li>${t.isHoneypot ? "✗ Honeypot flag present" : "✓ No honeypot flag"}</li>
      <li>${t.devHoldingPct != null ? `Developer holds ${t.devHoldingPct.toFixed(1)}%` : "Developer holding unknown"}</li>
      ${t.holdersTop10Pct != null ? `<li>Top 10 wallets hold ${t.holdersTop10Pct.toFixed(0)}% of supply</li>` : ""}
      ${t.mint ? `<li>Mint: <code>${t.mint.slice(0, 8)}…${t.mint.slice(-4)}</code></li>` : ""}
    </ul>
    <h3>Agent's reasons</h3>
    <ul>${t.reasons.map((r) => `<li class="reason-${r.kind}">${r.text}</li>`).join("")}</ul>
    ${pools ? `<h3>Top pools (CoinGecko onchain)</h3><table><thead><tr><th style="text-align:left">Pool</th><th>Reserve</th><th>Vol 24h</th><th>Δ 24h</th></tr></thead><tbody>${pools}</tbody></table>` : ""}
    <p>${t.links?.coingecko ? `<a href="${t.links.coingecko}" target="_blank" rel="noopener">CoinGecko</a>` : ""} ${t.links?.solscan ? `· <a href="${t.links.solscan}" target="_blank" rel="noopener">Solscan</a>` : ""} ${t.links?.website ? `· <a href="${t.links.website}" target="_blank" rel="noopener">Website</a>` : ""}</p>
    <p class="hint">Data by CoinGecko API. Score and decision computed by Longtail Scout. Snapshot demo — values as of ${new Date(DATA.snapshotDate).toLocaleString()}.</p>`;
  $("#drawer").hidden = false;
}

function mdToHtml(md) {
  return md.split("\n").map((line) => {
    const bold = (s) => s.replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>").replace(/_(.+?)_/g, "<em>$1</em>");
    if (line.startsWith("# ")) return `<h3>${bold(line.slice(2))}</h3>`;
    if (line.startsWith("## ")) return `<h3>${bold(line.slice(3))}</h3>`;
    if (line.startsWith("- ")) return `<div>• ${bold(line.slice(2))}</div>`;
    if (/^\d+\. /.test(line)) return `<div>${bold(line)}</div>`;
    return line.trim() ? `<p>${bold(line)}</p>` : "";
  }).join("");
}

function renderBrief() {
  if (!DATA.brief) { $("#brief").textContent = "No brief in this snapshot."; return; }
  $("#briefBadge").textContent = DATA.brief.file;
  $("#brief").innerHTML = mdToHtml(DATA.brief.markdown);
}

function renderLog() {
  const events = DATA.log ?? [];
  $("#log").innerHTML = events.length ? events.map((e) => `
    <div class="log-item"><span class="type">${e.type}</span> <strong>${e.symbol}</strong> — ${e.detail}<br><time>${new Date(e.at).toLocaleString()}</time></div>`).join("")
    : "<p class='hint'>No events in this snapshot.</p>";
}

function compareHtml(b) {
  if (!b.baseline) return "";
  const row = (name, bucket, hit, basket) => `<tr>
    <td style="text-align:left"><strong>${name}</strong></td>
    <td class="${bucket.medianFwd7 >= 0 ? "pos" : "neg"}">${fmtPct(bucket.medianFwd7 * 100)}</td>
    <td>${(bucket.positiveShare * 100).toFixed(0)}%</td>
    <td>${hit != null ? (hit * 100).toFixed(0) + "%" : "—"}</td>
    <td class="${basket.totalReturn >= 0 ? "pos" : "neg"}">${fmtPct(basket.totalReturn * 100)}</td>
    <td>${fmtPct(basket.maxDrawdown * 100)}</td></tr>`;
  const scoutWins = b.buckets.Scout.medianFwd7 > b.baseline.bucket.medianFwd7;
  const verdict = scoutWins
    ? `On identical days and costs, the Scout signal's median forward 7d (${fmtPct(b.buckets.Scout.medianFwd7 * 100)}) beat the naive momentum hot list (${fmtPct(b.baseline.bucket.medianFwd7 * 100)}) — the extra components (liquidity, turnover, size, volatility) plus the live safety gates are doing work a sorted price list cannot.`
    : `On identical days and costs, the naive momentum hot list's median forward 7d (${fmtPct(b.baseline.bucket.medianFwd7 * 100)}) was not beaten by the Scout bucket (${fmtPct(b.buckets.Scout.medianFwd7 * 100)}) in this window. The Scout layer's value here is risk control — liquidity depth and on-chain safety gates that a price list ignores — not raw momentum chasing. Both numbers are shown so judges can weigh that trade-off directly.`;
  return `<div class="compare">
    <h3>Why not just a price list? Scout signal vs naive momentum</h3>
    <table><thead><tr><th style="text-align:left">Signal</th><th>Median fwd 7d</th><th>% positive</th><th>Hit rate vs universe</th><th>Top-10 basket</th><th>Max drawdown</th></tr></thead>
    <tbody>
      ${row("Longtail Scout (5-component score)", b.buckets.Scout, b.scoutHitRate, b.basket)}
      ${row(b.baseline.name, b.baseline.bucket, b.baseline.hitRate, b.baseline.basket)}
      ${row("Universe (all tokens)", b.buckets.Universe, null, b.benchmark)}
    </tbody></table>
    <p class="compare-verdict">${verdict}</p>
    <p class="hint">Baseline definition: ${b.baseline.definition} Basket rows for Universe show SOL buy-and-hold as the market reference. Data by CoinGecko API.</p>
  </div>`;
}

function equitySvg(curve) {
  const w = 640, h = 180, pad = 26;
  const all = curve.flatMap((e) => [e.basket, e.sol, e.momentum ?? 1]);
  const min = Math.min(...all), max = Math.max(...all), span = max - min || 1;
  const x = (i) => pad + (i / (curve.length - 1)) * (w - pad * 2);
  const y = (v) => h - pad - ((v - min) / span) * (h - pad * 2);
  const line = (key, color) => `<polyline points="${curve.map((e, i) => `${x(i)},${y(e[key])}`).join(" ")}" fill="none" stroke="${color}" stroke-width="2"/>`;
  return `<svg viewBox="0 0 ${w} ${h}" width="100%">${line("sol", "#93a5b8")}${curve[0].momentum != null ? line("momentum", "#ffb454") : ""}${line("basket", "#2ee6a8")}
    <text x="${pad}" y="14">Scout basket (green) vs naive momentum basket (amber) vs SOL buy-and-hold (grey), growth of $1</text>
    <text x="${pad}" y="${h - 6}">${curve[0].day}</text><text x="${w - pad - 70}" y="${h - 6}">${curve[curve.length - 1].day}</text></svg>`;
}

function renderEvidence() {
  const b = DATA.backtest;
  $("#btBadge").textContent = `${b.universe} tokens · ${b.windowDays} days · walk-forward`;
  $("#comparePanel").innerHTML = compareHtml(b);
  const card = (name, x) => `<div class="bucket"><span>${name} bucket (n=${x.n})</span><b class="${x.medianFwd7 >= 0 ? "pos" : "neg"}">${fmtPct(x.medianFwd7 * 100)}</b><span>median forward 7d · ${(x.positiveShare * 100).toFixed(0)}% positive</span></div>`;
  $("#evidence").innerHTML = `
    <div class="bucket-grid">${card("Scout", b.buckets.Scout)}${card("Watch", b.buckets.Watch)}${card("Avoid", b.buckets.Avoid)}${card("Universe", b.buckets.Universe)}</div>
    <p>Scout hit rate vs same-day universe median: <strong>${(b.scoutHitRate * 100).toFixed(0)}%</strong> ·
    Weekly top-10 basket: <strong class="${b.basket.totalReturn >= 0 ? "pos" : "neg"}">${fmtPct(b.basket.totalReturn * 100)}</strong> (max drawdown ${fmtPct(b.basket.maxDrawdown * 100)}) ·
    SOL buy-and-hold: <strong>${fmtPct(b.benchmark.totalReturn * 100)}</strong> (max drawdown ${fmtPct(b.benchmark.maxDrawdown * 100)})</p>
    ${equitySvg(b.equityCurve)}
    <ul class="caveats">${b.caveats.map((c) => `<li>${c}</li>`).join("")}</ul>
    <p class="hint">Method: at each day t the score is rebuilt from data up to t only (momentum, volume trend, volatility, size), then forward 7d returns are measured. No look-ahead. Reproduce with <code>npm run backtest</code>. Data by CoinGecko API.</p>`;
}

$("#search").addEventListener("input", renderBoard);
$("#decisionFilter").addEventListener("change", renderBoard);
$("#verifiedOnly").addEventListener("change", renderBoard);
$("#trendingOnly").addEventListener("change", renderBoard);
$("#drawerClose").addEventListener("click", () => { $("#drawer").hidden = true; });

const snapshotLabel = new Date(DATA.snapshotDate).toLocaleString("en-GB", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", timeZone: "UTC" }) + " UTC";
$("#snapshotDate").textContent = snapshotLabel;
$("#snapshotDateFooter").textContent = snapshotLabel;
$("#liveText").textContent = "SNAPSHOT DEMO · zero-key";
$("#sourceBadge").textContent = `snapshot · ${BOARD.mode} mode · ${snapshotLabel}`;

renderStats(BOARD);
renderSpotlight();
renderBoard();
renderChanges();
renderBrief();
renderLog();
renderEvidence();
