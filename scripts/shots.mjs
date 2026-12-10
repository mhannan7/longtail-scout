// Screenshot capture for the Longtail Scout README + submission.
// Uses puppeteer-core + the workspace Chrome build. Expects the dashboard
// server on http://localhost:4173 (start with: npm start).
import puppeteer from "/home/hatch/workspace/makefun/tools/node_modules/puppeteer-core/lib/puppeteer/puppeteer-core.js";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CHROME = "/home/hatch/workspace/makefun/tools/browsers/chrome/linux-158.0.8127.107/chrome-linux64/chrome";
const BASE = process.env.SHOT_BASE || "http://localhost:4173";

const browser = await puppeteer.launch({ executablePath: CHROME, args: ["--no-sandbox", "--disable-dev-shm-usage"] });
const page = await browser.newPage();
await page.setViewport({ width: 1440, height: 1000, deviceScaleFactor: 1 });
const errors = [];
page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
page.on("pageerror", (e) => errors.push(String(e)));

await page.goto(BASE, { waitUntil: "networkidle2", timeout: 60_000 });
await page.waitForSelector("#boardTable tbody tr", { timeout: 30_000 });
await new Promise((r) => setTimeout(r, 1200));

// 1. Board
await page.screenshot({ path: path.join(ROOT, "screenshots/1-board.png") });

// 2. Token detail drawer (first Scout row, else first row)
await page.evaluate(() => {
  const rows = [...document.querySelectorAll("#boardTable tbody tr")];
  const scout = rows.find((r) => r.textContent.includes("Scout"));
  (scout || rows[0]).click();
});
await new Promise((r) => setTimeout(r, 800));
await page.screenshot({ path: path.join(ROOT, "screenshots/2-detail.png") });

// 3. Evidence panel
await page.evaluate(() => document.querySelector("#drawerClose").click());
await page.evaluate(() => document.querySelector("#evidenceCard").scrollIntoView());
await new Promise((r) => setTimeout(r, 800));
await page.screenshot({ path: path.join(ROOT, "screenshots/3-evidence.png") });

console.log("screenshots done; console errors:", errors.length ? errors : "none");
await browser.close();
