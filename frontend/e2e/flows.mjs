// End-to-end UI flows against a running stack (frontend :3000 + backend :8000).
// Usage: npm run e2e  [BASE=http://host:3000] [IGNORE_HTTPS_ERRORS=1]   Exits non-zero if any step fails.
import { readFile } from "node:fs/promises";

import { chromium } from "playwright";

const BASE = process.env.BASE ?? "http://localhost:3000";
const email = `audit${Date.now()}@example.com`;
const results = [];
const errors = [];
const started = Date.now();

/** On GitHub Actions, failures become annotations: readable on the run page without signing in. */
function annotate(title, text) {
  if (!process.env.GITHUB_ACTIONS) return;
  console.log(`::error title=${title}::${String(text).replace(/\r?\n/g, " ").replace(/%/g, "%25").slice(0, 900)}`);
}
// A crash part-way through must still say what had failed so far.
for (const event of ["uncaughtException", "unhandledRejection"]) {
  process.on(event, (e) => {
    console.error(`Browser flows crashed: ${e?.stack ?? e}\nResults so far:\n${results.join("\n")}`);
    annotate("Browser flows crashed", `${e?.stack ?? e} | results so far: ${results.join(", ")}`);
    process.exit(1);
  });
}

const browser = await chromium.launch();
// IGNORE_HTTPS_ERRORS=1 accepts the self-signed certificate of a local HTTPS trial (Caddy with DOMAIN=localhost).
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, ignoreHTTPSErrors: process.env.IGNORE_HTTPS_ERRORS === "1" });
const page = await ctx.newPage();
page.on("pageerror", (e) => errors.push(`[pageerror] ${page.url()} ${e.message}`));
// The only native dialogs are "close this position?" confirms: accept every one. (A per-step page.once
// left registered by a step whose confirm never appeared would double-accept the next one and crash.)
page.on("dialog", (d) => d.accept().catch(() => {}));
// Statuses a step deliberately provokes (e.g. a bad link -> 422); 401 is the normal signed-out probe.
let expectedStatuses = [];
page.on("console", (m) => {
  const text = m.text();
  if (m.type() !== "error" || text.includes("401") || expectedStatuses.some((s) => text.includes(`status of ${s}`))) return;
  errors.push(`[console] ${page.url()} ${text}`);
});

/** Close (or cover) the open position in `symbol` from its own row, once no modal dialog is in the way:
 * a closing dialog's X is also a button named "Close". */
async function closePosition(symbol, label = "Close") {
  await page.getByRole("dialog").waitFor({ state: "hidden" });
  await page.getByRole("row").filter({ hasText: symbol }).getByRole("button", { name: label, exact: true }).click();
}

/** Click a download link and return the downloaded file's text (BOM stripped). */
async function download(locator, ext = ".csv") {
  const [file] = await Promise.all([page.waitForEvent("download"), locator.click()]);
  if (!file.suggestedFilename().endsWith(ext)) throw new Error(`unexpected file ${file.suggestedFilename()}`);
  return (await readFile(await file.path(), "utf8")).replace(/^\ufeff/, "");
}

async function step(name, fn) {
  try {
    await fn();
    results.push(`PASS ${name}`);
  } catch (e) {
    results.push(`FAIL ${name}: ${String(e.message).split("\n")[0]}`);
    // What the page showed, so a failure can be understood from the annotation alone (no sign-in to fetch screenshots).
    const seen = (await page.locator("main").innerText({ timeout: 2000 }).catch(() => ""))
      .replace(/\s+/g, " ")
      .replace(/^Confirm your email address .*? Resend email /, "") // the unverified-email banner, on every page
      .slice(0, 700);
    annotate("Browser flow failed", `${name} at ${page.url()} after ${Math.round((Date.now() - started) / 1000)}s: ${String(e.message).split("\n")[0]} · Page shows: ${seen}`);
    await page.screenshot({ path: `e2e/fail_${name.replace(/\W+/g, "_")}.png` }).catch(() => {});
  }
}
const toast = (re) => page.locator("[data-sonner-toast]").filter({ hasText: re }).first().waitFor({ timeout: 20000 });

await step("register", async () => {
  await page.goto(`${BASE}/register`);
  await page.fill("#name", "Audit User");
  await page.fill("#email", email);
  await page.fill("#password", "audit-passw0rd1");
  await page.click("button[type=submit]");
  await page.waitForURL("**/dashboard", { timeout: 15000 });
  await page.getByText("Virtual portfolio value").waitFor();
});

await step("signed in: the sign-in and sign-up pages go to the dashboard", async () => {
  for (const path of ["/login", "/register"]) {
    await page.goto(`${BASE}${path}`);
    await page.waitForURL("**/dashboard", { timeout: 15000 });
  }
});

await step("unverified email banner resends link", async () => {
  await page.getByText("Confirm your email address").waitFor();
  await page.getByRole("button", { name: "Resend email" }).click();
  await toast(/Verification email sent to/);
  await page.getByRole("button", { name: "Email sent" }).waitFor();
});

await step("unauthenticated redirect after logout+login cycle", async () => {
  await page.getByRole("button", { name: "Account menu" }).click();
  await page.getByText("Sign out").click();
  await page.waitForURL("**/login");
  await page.goto(`${BASE}/dashboard`);
  await page.waitForURL("**/login", { timeout: 10000 });
  await page.fill("#email", email);
  await page.fill("#password", "audit-passw0rd1");
  await page.click("button[type=submit]");
  await page.waitForURL("**/dashboard");
});

await step("dashboard run AI analysis button", async () => {
  await page.getByRole("button", { name: /Run AI analysis/ }).click();
  await toast(/Analysis complete/);
});

await step("markets watchlist star toggle", async () => {
  await page.goto(`${BASE}/markets`);
  await page.getByLabel("Add DOT-USD to watchlist").click();
  await toast(/DOT-USD added/);
  await page.getByLabel("Remove DOT-USD from watchlist").click();
  await toast(/DOT-USD removed/);
  // Sort by 24h change, biggest gain first: the column reads high to low.
  await page.getByRole("button", { name: "24h" }).first().click();
  await page.locator('th[aria-sort="descending"]').filter({ hasText: "24h" }).first().waitFor();
  const table = page.locator("table").filter({ has: page.locator('th[aria-sort="descending"]') }).first();
  const changes = (await table.locator("tbody tr td:nth-child(4)").allInnerTexts()).map((s) => Number(s.replace(/[^\d.-]/g, "").replace(/^-?$/, "NaN")));
  const known = changes.filter((n) => Number.isFinite(n));
  if (known.length < 2 || known.some((n, i) => i && n > known[i - 1] + 1e-9)) throw new Error(`24h change not sorted high to low: ${changes.join(", ")}`);
  // The heatmap view: a tile per asset, kept in the URL, each linking to its asset page.
  await page.getByRole("radio", { name: "Heatmap" }).click();
  await page.waitForURL(/\/markets\?view=heatmap$/);
  await page.getByRole("link", { name: /^BTC [+-]?[\d.]+% 24h change,/ }).click();
  await page.waitForURL(/\/markets\/BTC-USD$/);
  // The performance view: returns over several windows, sortable; 1y best first reads high to low.
  await page.goto(`${BASE}/markets`);
  await page.getByRole("radio", { name: "Performance" }).click();
  await page.waitForURL(/\/markets\?view=performance$/);
  await page.getByRole("columnheader", { name: "From 1y high" }).waitFor();
  await page.getByRole("button", { name: "1y", exact: true }).click();
  await page.locator('th[aria-sort="descending"]').filter({ hasText: "1y" }).waitFor();
  const yearly = (await page.locator("tbody tr td:nth-child(5)").allInnerTexts()).map((s) => Number(s.replace(/[^\d.-]/g, "").replace(/^-?$/, "NaN")));
  const ok = yearly.filter((n) => Number.isFinite(n));
  if (ok.length < 2 || ok.some((n, i) => i && n > ok[i - 1] + 1e-9)) throw new Error(`1y return not sorted high to low: ${yearly.join(", ")}`);
  await page.goto(`${BASE}/markets`);
});

await step("markets track-asset catalog search", async () => {
  await page.getByRole("button", { name: /Track asset/ }).click();
  await page.getByPlaceholder(/ATOM/).fill("ATOM");
  await page.getByRole("dialog").getByText("ATOM-USD", { exact: true }).first().waitFor({ timeout: 20000 });
  await page.keyboard.press("Escape");
});

await step("asset detail timeframe + overlay toggles", async () => {
  await page.goto(`${BASE}/markets/ETH-USD`);
  await page.getByRole("radio", { name: "15m" }).click();
  await page.getByRole("button", { name: "MACD" }).click();
  await page.waitForTimeout(2500);
  if ((await page.locator("canvas").count()) < 2) throw new Error("chart canvas missing");
  // Return statistics from closed daily candles, with a histogram of daily returns.
  await page.getByText("Return statistics").scrollIntoViewIfNeeded();
  await page.getByText("Volatility (annualized)").waitFor();
  await page.getByText(/^Now [+-]?[\d.]+% from its high in this window\./).waitFor();
  await page.getByRole("radio", { name: "90d", exact: true }).click();
  await page.getByText(/^of \d+ days$/).waitFor();
  if ((await page.locator(".recharts-bar-rectangle").count()) < 3) throw new Error("return histogram missing");
  // Seasonality: by weekday by default, then by UTC hour, each with how many returns and a verdict on chance.
  await page.getByText("Seasonality", { exact: true }).scrollIntoViewIfNeeded();
  await page.getByText(/^\d+ daily returns, .* – .*\. (None of these averages|Stands out from chance)/).waitFor();
  await page.getByRole("radio", { name: "Hour (UTC)" }).click();
  await page.getByText(/^\d+ hourly returns, .* – .*\. (None of these averages|Stands out from chance)/).waitFor();
});

await step("compare assets side by side", async () => {
  await page.goto(`${BASE}/markets/ETH-USD`);
  await page.getByRole("link", { name: "Compare" }).click();
  await page.waitForURL(/\/markets\/compare\?symbols=ETH-USD,BTC-USD$/);
  await page.getByRole("heading", { name: /^Change since / }).waitFor();
  await page.getByRole("cell", { name: /^[+-]?[\d.]+%$/ }).first().waitFor(); // a return per asset
  await page.getByText(/^ETH-USD · BTC-USD$/).waitFor(); // their correlation
  await page.getByLabel("Add an asset").selectOption("SOL-USD");
  await page.waitForURL(/symbols=ETH-USD,BTC-USD,SOL-USD$/);
  await page.getByRole("columnheader", { name: "SOL-USD" }).waitFor();
  await page.getByText(/^BTC-USD · SOL-USD$/).waitFor();
  await page.getByRole("button", { name: "Remove ETH-USD" }).click();
  await page.getByRole("button", { name: "Remove BTC-USD" }).click();
  await page.getByText("Pick at least two assets").waitFor();
});

await step("price alert set, listed and deleted", async () => {
  await page.goto(`${BASE}/markets/ETH-USD`);
  await page.getByRole("button", { name: "Price alert" }).click();
  await page.getByLabel("Alert me when the price reaches").fill("100000000"); // far above any price: never fires here
  await page.getByText(/^Rises [\d,.]+% from /).waitFor();
  await page.getByLabel("Note (optional)").fill("Moon level");
  await page.getByRole("button", { name: "Set alert" }).click();
  await toast(/Price alert set: ETH-USD rises to/);
  await page.getByText("Active alerts on ETH-USD").waitFor();
  // A % move either way, measured from now.
  await page.getByRole("radio", { name: "% move" }).click();
  await page.getByLabel("Alert me when the price moves (%)").fill("90");
  await page.getByText(/^Either way from .*: at or above .*, or at or below .*\.$/).waitFor();
  await page.getByRole("button", { name: "Set alert" }).click();
  await toast(/Price alert set: ETH-USD moves 90% either way from/);
  await page.keyboard.press("Escape");
  await page.goto(`${BASE}/alerts`);
  await page.getByText("Moon level").waitFor();
  await page.getByText(/ETH-USD ± 90% from /).waitFor();
  await page.getByRole("button", { name: /^Delete price alert ETH-USD above / }).click();
  await toast(/Price alert deleted/);
  await page.getByRole("button", { name: "Delete price alert ETH-USD moves 90%" }).click();
  await toast(/Price alert deleted/);
  await page.getByText(/None yet\. Open an asset in/).waitFor();
});

await step("header asset search navigates", async () => {
  // Keyboard only: "/" focuses the search, the arrows move through the results, Enter opens one.
  await page.evaluate(() => (document.activeElement instanceof HTMLElement ? document.activeElement.blur() : undefined));
  await page.keyboard.press("/");
  await page.keyboard.type("sol");
  const option = page.getByRole("option", { name: /SOL-USD/ });
  await option.waitFor();
  if ((await option.getAttribute("aria-selected")) !== "true") throw new Error("first result not highlighted");
  await page.keyboard.press("ArrowDown"); // wraps round to the only match
  await page.keyboard.press("Enter");
  await page.waitForURL("**/markets/SOL-USD");
});

await step("analysis page run + history", async () => {
  await page.goto(`${BASE}/analysis?symbol=SOL-USD&timeframe=1h`);
  await page.getByRole("button", { name: /Run analysis/ }).first().click();
  await page.getByText("Why this signal").waitFor({ timeout: 30000 });
  await page.getByText("Signal history").waitFor();
});

await step("strategy create from template via UI", async () => {
  await page.goto(`${BASE}/strategies`);
  await page.getByRole("link", { name: /MACD momentum/ }).click();
  await page.waitForURL("**/strategies/new?template=macd_momentum");
  await page.getByRole("button", { name: /Create strategy/ }).click();
  await page.waitForURL(/\/strategies\/\d+$/, { timeout: 15000 });
});

await step("strategy edit adds condition and saves new version", async () => {
  await page.getByRole("button", { name: /Add condition/ }).first().click();
  await page.getByRole("button", { name: /Save new version/ }).click();
  await toast(/Saved as version 2/);
});

await step("strategy validation blocks zero stop-loss", async () => {
  const stop = page.getByLabel(/Stop-loss/);
  await stop.fill("0");
  await page.getByRole("button", { name: /Save new version/ }).click();
  await page.waitForTimeout(1500);
  const bad = await page.locator("[data-sonner-toast]").filter({ hasText: /stop_loss|greater than/i }).count();
  if (bad) throw new Error("server rejected 0 with a 422 instead of treating it as 'off'");
});

await step("strategy alerts switch on and are listed", async () => {
  const url = page.url(); // still on the strategy page
  await page.getByLabel("Alerts on").click();
  await toast(/Alerts on/);
  await page.getByText("Watching").waitFor();
  await page.getByRole("switch", { name: "Auto paper-trade" }).click();
  await toast(/Forward test on/);
  await page.getByRole("button", { name: /^Notifications/ }).click(); // header bell
  await page.getByRole("menu").getByText("Notifications", { exact: true }).waitFor();
  await page.keyboard.press("Escape");
  await page.goto(`${BASE}/alerts`);
  await page.getByText("Watched strategies").waitFor();
  await page.getByRole("cell", { name: "On", exact: true }).first().waitFor();
  await page.goto(url);
  await page.getByText("Watching").waitFor(); // persisted
});

await step("run backtest from dialog", async () => {
  await page.goto(page.url());
  await page.getByRole("button", { name: /^Backtest$/ }).first().click();
  await page.getByRole("dialog").getByRole("button", { name: /Run backtest/ }).click();
  await page.waitForURL(/\/backtests\/\d+$/, { timeout: 30000 });
  await page.getByText("Equity curve").waitFor();
  // Trade analysis of the run's own trades, whenever it made any.
  const tradeCount = Number((await page.getByText(/^Trades \(\d+\)$/).innerText()).match(/\d+/)[0]);
  if (tradeCount > 0) {
    await page.getByText("Trade analysis", { exact: true }).waitFor();
    await page.getByText(/^From the \d+ closed trades? of this hypothetical run/).waitFor();
    await page.getByText("Payoff ratio").waitFor();
    await page.getByRole("columnheader", { name: "Avg return" }).waitFor();
  } else if (await page.getByText("Trade analysis", { exact: true }).count()) {
    throw new Error("trade analysis shown for a run without trades");
  }
  // Luck check: resample the backtest's own trades (needs 5 closed trades).
  const luck = page.getByRole("button", { name: "Run", exact: true });
  if (await luck.isEnabled()) {
    await luck.click();
    await page.getByText(/of the 1,000 reshuffles ended below the starting capital/).waitFor();
  } else {
    await page.getByText("Needs at least 5 closed trades.").waitFor();
  }
});

await step("backtest compare flow", async () => {
  await page.goto(`${BASE}/strategies`);
  await page.getByRole("link", { name: /RSI mean reversion/ }).click();
  await page.waitForURL("**/strategies/new?template=rsi_mean_reversion");
  await page.getByRole("button", { name: /Create strategy/ }).click();
  await page.waitForURL(/\/strategies\/\d+$/);
  await page.getByRole("button", { name: /^Backtest$/ }).first().click();
  await page.getByRole("dialog").getByRole("button", { name: /Run backtest/ }).click();
  await page.waitForURL(/\/backtests\/\d+$/, { timeout: 30000 });
  await page.goto(`${BASE}/backtests`);
  const boxes = page.locator("input[type=checkbox]:not([disabled])");
  await boxes.nth(0).check();
  await boxes.nth(1).check();
  await page.getByRole("button", { name: /Compare/ }).click();
  await page.waitForURL("**/backtests/compare?ids=*");
  await page.getByText("Cumulative return").waitFor();
});

await step("backtest CSV export", async () => {
  await page.goto(`${BASE}/backtests`);
  await page.locator('a[href^="/backtests/"]').filter({ hasNotText: /compare/i }).first().click();
  await page.waitForURL(/\/backtests\/\d+$/);
  const csv = await download(page.getByRole("link", { name: "Download Trades CSV" }));
  if (!csv.startsWith("entry_time,entry_price,quantity")) throw new Error(`bad header: ${csv.slice(0, 60)}`);
  const equity = await download(page.getByRole("link", { name: "Download Equity CSV" }));
  if (equity.trim().split("\n").length < 50) throw new Error("equity CSV too short");
});

await step("short strategy backtest", async () => {
  await page.goto(`${BASE}/strategies/new?template=rsi_mean_reversion`);
  await page.getByLabel("Name").fill(`Short RSI ${Date.now()}`);
  await page.getByRole("combobox", { name: "Direction" }).click();
  await page.getByRole("option", { name: /Short/ }).click();
  await page.getByText("Enter short when").waitFor();
  await page.getByRole("button", { name: /Create strategy/ }).click();
  await page.waitForURL(/\/strategies\/\d+$/, { timeout: 15000 });
  await page.getByRole("button", { name: /^Backtest$/ }).first().click();
  await page.getByRole("dialog").getByRole("button", { name: /Run backtest/ }).click();
  await page.waitForURL(/\/backtests\/\d+$/, { timeout: 30000 });
  await page.getByText(/short: sells at entry/).waitFor();
});

await step("multi-asset test", async () => {
  await page.goto(`${BASE}/research/new`);
  await page.getByRole("radio", { name: "Multi-asset test" }).click();
  await page.getByText(/of 2–6 selected/).waitFor();
  await page.getByRole("button", { name: "Run multi-asset test" }).click();
  await page.waitForURL(/\/research\/\d+$/, { timeout: 60000 });
  await page.getByText("Portfolio equity").waitFor({ timeout: 15000 });
  await page.getByText("Price correlation").waitFor();
  if ((await page.getByRole("row").count()) < 4) throw new Error("per-asset table missing rows");
});

await step("walk-forward test via optimization page", async () => {
  await page.goto(`${BASE}/research/new`);
  await page.getByText("Parameter 1").waitFor({ timeout: 15000 });
  await page.getByRole("button", { name: "Run walk-forward test" }).click();
  await page.waitForURL(/\/research\/\d+$/, { timeout: 60000 });
  await page.getByText("Out-of-sample equity").waitFor({ timeout: 15000 });
  await page.getByRole("cell", { name: "1", exact: true }).first().waitFor();
});

await step("parameter sweep heatmap", async () => {
  await page.goto(`${BASE}/research/new`);
  await page.getByRole("radio", { name: "Parameter sweep" }).click();
  await page.getByRole("button", { name: /Add a second parameter/ }).click();
  await page.getByText("Parameter 2").waitFor();
  await page.getByRole("button", { name: "Run sweep" }).click();
  await page.waitForURL(/\/research\/\d+$/, { timeout: 60000 });
  await page.getByText("Results grid").waitFor({ timeout: 15000 });
  await page.getByRole("radio", { name: "Drawdown" }).click();
  await page.goto(`${BASE}/research`);
  await page.getByRole("cell", { name: "Sweep", exact: true }).first().waitFor({ timeout: 15000 });
  await page.getByRole("cell", { name: "Walk-forward", exact: true }).first().waitFor();
});

await step("paper market buy via ticket", async () => {
  await page.goto(`${BASE}/paper-trading?symbol=ETH-USD`);
  await page.getByPlaceholder("0.00").fill("1000");
  await page.getByRole("button", { name: /Buy ETH \(paper\)/ }).click();
  await toast(/Filled: buy/);
  await page.getByRole("row").filter({ hasText: "ETH-USD" }).getByRole("button", { name: "Close", exact: true }).waitFor();
  await page.getByText(/^Held (<1m|\d+m)$/).first().waitFor(); // how long it has been open
  // Bought without a stop: flagged, and not counted in open risk.
  await page.getByText("No stop", { exact: true }).waitFor();
  await page.getByText(/1 position has no stop, so no limit on its loss/).waitFor();
  // The dashboard flags it too, with a way to protect it.
  await page.goto(`${BASE}/dashboard`);
  await page.getByText("Part or all of your ETH-USD position has no stop-loss, so nothing caps the loss there.").waitFor();
  await page.getByRole("link", { name: "Protect it" }).waitFor();
  await page.goto(`${BASE}/paper-trading?symbol=ETH-USD`);
  await page.getByRole("button", { name: /Buy ETH \(paper\)/ }).waitFor();
});

await step("paper entry with stop-loss, sized by risk", async () => {
  await page.getByRole("switch", { name: "Stop-loss & take-profit" }).click();
  await page.getByLabel("Stop-loss", { exact: true }).fill("100");
  await page.getByLabel("Take-profit", { exact: true }).fill("100000000");
  await page.getByRole("switch", { name: "Size by risk" }).click();
  await page.getByLabel("Risk per trade (% of equity)").fill("1");
  await page.getByText(/Risk if stopped out/).waitFor();
  await page.getByText(/\(1\.00% of equity\)/).waitFor();
  await page.getByRole("button", { name: /Buy ETH \(paper\)/ }).click();
  await toast(/protected by stop-loss/);
  await page.getByText(/^SL \$?100\.00/).first().waitFor();
  // The protection covers the whole position now: its risk to the stop is counted, nothing is unprotected.
  await page.getByText(/· risk \$[\d,.]+/).first().waitFor();
  await page.getByText(/^Open risk \$[\d,.]+ \([\d.]+% of equity\) if every stop fills$/).waitFor();
  await page.getByRole("switch", { name: "Stop-loss & take-profit" }).click(); // back to a plain ticket
});

await step("paper limit order + cancel", async () => {
  await page.getByRole("radio", { name: "Limit", exact: true }).click();
  await page.getByLabel(/Limit price/).fill("1");
  await page.getByPlaceholder("0.00").fill("50");
  // Good for a day only: the order shows when it expires.
  await page.getByLabel("Time in force").click();
  await page.getByRole("option", { name: "1 day" }).click();
  await page.getByRole("button", { name: /Buy ETH \(paper\)/ }).click();
  await toast(/Limit order placed .*, or expires /);
  const limitRow = page.getByRole("row").filter({ has: page.getByRole("cell", { name: "1.00", exact: true }) }); // its own row, not a protective order
  await limitRow.getByText(/^Expires /).waitFor();
  // Change it in place: a new limit, same order.
  await limitRow.getByRole("button", { name: "Change buy limit ETH-USD order" }).click();
  const amend = page.getByRole("dialog");
  await amend.getByLabel(/Limit price/).fill("2");
  await amend.getByRole("button", { name: "Save changes" }).click();
  await toast(/Order changed/);
  const changedRow = page.getByRole("row").filter({ has: page.getByRole("cell", { name: "2.00", exact: true }) });
  await changedRow.getByText(/^Expires /).waitFor();
  await changedRow.getByLabel("Cancel order").click();
  await toast(/Order cancelled/);
  await page.getByLabel("Time in force").click();
  await page.getByRole("option", { name: "Good till cancelled" }).click();
});

await step("paper stop order + position protection", async () => {
  // A buy stop far above the market rests (and reserves cash) until cancelled.
  await page.getByRole("radio", { name: "Stop", exact: true }).click();
  await page.getByLabel(/Stop price/).fill("100000000");
  await page.getByPlaceholder("0.00").fill("50");
  await page.getByRole("button", { name: /Buy ETH \(paper\)/ }).click();
  await toast(/Stop order placed/);
  await page.getByText(/^stop \$?100,000,000\.00$/).first().waitFor();
  await page.getByRole("row").filter({ hasText: /stop \$?100,000,000\.00/ }).getByLabel("Cancel order").click(); // its own row, not a protective order
  await toast(/Order cancelled/);
  // A stop-limit: the limit can't be below a buy's stop; once fixed, it rests showing both prices.
  await page.getByRole("radio", { name: "Stop limit" }).click();
  await page.getByLabel("Stop (USD)").fill("100000000");
  await page.getByLabel("Limit (USD)").fill("90000000");
  await page.getByText("Must be at or above the stop").waitFor();
  await page.getByLabel("Limit (USD)").fill("100500000");
  await page.getByPlaceholder("0.00").fill("50");
  await page.getByRole("button", { name: /Buy ETH \(paper\)/ }).click();
  await toast(/Stop-limit placed — at \$?100,000,000\.00 it becomes a limit order at \$?100,500,000\.00/);
  const stopLimitRow = page.getByRole("row").filter({ hasText: /stop \$?100,000,000\.00 · limit \$?100,500,000\.00/ });
  await stopLimitRow.getByText("stop limit").waitFor();
  await stopLimitRow.getByLabel("Cancel order").click();
  await toast(/Order cancelled/);
  await page.getByRole("radio", { name: "Market" }).click();
  // One-cancels-other stop-loss and take-profit on the open ETH position.
  await page.getByRole("button", { name: "Protect ETH-USD" }).click();
  await page.getByLabel(/Stop-loss price/).fill("100");
  await page.getByLabel(/Take-profit price/).fill("100000000");
  // Scale out: half the position at a first target, the rest stays protected.
  await page.getByLabel(/Partial take-profit/).fill("50000000");
  await page.getByText(/^Closes [\d.,]+ ETH at \$?50,000,000\.00\. The stop-loss and final take-profit stay on the [\d.,]+ left\.$/).waitFor();
  await page.getByRole("switch", { name: "Then move the stop-loss to breakeven" }).click();
  // The entry's own bracket may already protect it, in which case this replaces that protection.
  await page.getByRole("button", { name: /^(Protect position|Replace protection)$/ }).click();
  await toast(/ETH-USD protected/);
  await page.getByText(/^SL \$?100\.00/).first().waitFor();
  await page.getByText("Stop-loss", { exact: true }).first().waitFor();
  await page.getByText(/TP1 \$?50,000,000\.00 → BE/).first().waitFor(); // the first target, and the stop moving to breakeven after it
  // Swap the fixed stop for a 5% trailing stop.
  await page.getByRole("button", { name: "Protect ETH-USD" }).click();
  await page.getByRole("radio", { name: "Trailing stop" }).click();
  await page.getByLabel(/Trail \(%\)/).fill("5");
  await page.getByRole("button", { name: "Replace protection" }).click();
  await toast(/ETH-USD protected/);
  await page.getByText(/^Trail 5% · SL/).first().waitFor();
  await page.getByText(/^trail 5% · /).first().waitFor();
});

await step("reduce-only exit order", async () => {
  // Selling against the ETH long offers "Reduce only"; the resting order is marked as such.
  await page.getByRole("button", { name: "Sell", exact: true }).click();
  await page.getByRole("radio", { name: "Limit", exact: true }).click();
  await page.getByLabel(/Limit price/).fill("100000000");
  await page.getByRole("switch", { name: "Reduce only" }).click();
  await page.getByRole("button", { name: "USD", exact: true }).click(); // enter a quantity in ETH
  await page.getByPlaceholder("0.00").fill("0.01");
  await page.getByRole("button", { name: /^Sell ETH \(paper\)/ }).click();
  await toast(/Limit order placed/);
  const row = page.getByRole("row").filter({ hasText: "Reduce only" }).first();
  await row.waitFor();
  await row.getByLabel("Cancel order").click();
  await toast(/Order cancelled/);
  await page.getByRole("radio", { name: "Market" }).click();
  await page.getByRole("button", { name: "ETH", exact: true }).click(); // back to amounts in USD
  await page.getByRole("button", { name: "Buy", exact: true }).click();
});

await step("paper close position", async () => {
  // Take half off first: the position halves and stays protected.
  const qtyCell = page.getByRole("row").filter({ hasText: "ETH-USD" }).first().getByRole("cell").nth(1);
  const before = Number((await qtyCell.innerText()).replace(/[^\d.]/g, ""));
  await page.getByRole("button", { name: "Close part of ETH-USD" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Close 50%" }).click();
  await toast(/Closed 50% of ETH-USD/);
  await page.getByRole("dialog").waitFor({ state: "hidden" });
  for (let i = 0; i < 50 && Math.abs(Number((await qtyCell.innerText()).replace(/[^\d.]/g, "")) - before / 2) > before * 0.01; i++) await page.waitForTimeout(100);
  const after = Number((await qtyCell.innerText()).replace(/[^\d.]/g, ""));
  if (Math.abs(after - before / 2) > before * 0.01) throw new Error(`position ${before} → ${after}, expected half`);
  await page.getByText(/^Trail 5% · SL/).first().waitFor(); // still protected
  // Protection never blocks closing; closing cancels it.
  await closePosition("ETH-USD");
  await toast(/Closed ETH-USD/);
  await page.getByText("No open orders").waitFor();
  // Order history filtered to cancelled ETH orders: every row is one, and another asset has none.
  await page.getByRole("tab", { name: "Order history" }).click();
  await page.getByLabel("Filter by status").click();
  await page.getByRole("option", { name: "cancelled" }).click();
  await page.getByLabel("Filter by asset").click();
  await page.getByRole("option", { name: "ETH-USD", exact: true }).click();
  const history = page.getByRole("tabpanel");
  await history.getByText("cancelled", { exact: true }).first().waitFor();
  if (await history.getByText(/^(filled|open|rejected|expired)$/).count()) throw new Error("the status filter let other orders through");
  await page.getByLabel("Filter by asset").click();
  await page.getByRole("option", { name: "DOGE-USD", exact: true }).click();
  await history.getByText("No orders match these filters").waitFor();
  await page.getByRole("tab", { name: /^Open orders/ }).click();
});

await step("my trades on the asset chart", async () => {
  await page.goto(`${BASE}/markets/ETH-USD`);
  const toggle = page.getByRole("button", { name: /^My trades \(\d+\)$/ });
  await toggle.waitFor();
  const n = Number((await toggle.innerText()).match(/\d+/)[0]);
  if (n < 1) throw new Error("no trade markers on the ETH chart after trading ETH");
  await toggle.click(); // off
  await page.getByRole("button", { name: "My trades", exact: true, pressed: false }).waitFor();
});

await step("journal review of a closed trade", async () => {
  await page.goto(`${BASE}/journal`);
  await page.getByText(/closed trades? needs? a review/).waitFor();
  // Today's trades show up under today's weekday, in the browser's timezone.
  const weekday = await page.evaluate(() => new Date().toLocaleDateString("en-US", { weekday: "long" }));
  await page.getByText("By weekday").waitFor();
  await page.getByText("By asset").waitFor();
  await page.getByRole("cell", { name: "ETH-USD", exact: true }).first().waitFor();
  await page.getByRole("cell", { name: weekday, exact: true }).first().waitFor();
  await page.getByRole("button", { name: /^Review ETH-USD trade/ }).first().click();
  await page.getByLabel("Setup").fill("Breakout");
  await page.getByLabel("State of mind when you entered").click();
  await page.getByRole("option", { name: "Calm" }).click();
  await page.getByRole("radio", { name: "4" }).click();
  await page.getByLabel("Notes").fill("Bought the break of the range; stop under it.");
  await page.getByLabel("Lesson").fill("Wait for the candle to close.");
  // A planned stop well below any ETH price: the result is measured in R against it.
  await page.getByLabel("Planned stop").fill("1");
  await page.getByText(/^Risked \$[\d,.]+, so this trade made [+−]\d+\.\d\dR\.$/).waitFor();
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await toast(/Journal saved/);
  await page.getByRole("cell", { name: "Breakout", exact: true }).first().waitFor();
  await page.getByRole("cell", { name: "Calm", exact: true }).first().waitFor();
  await page.getByRole("cell", { name: /^[+−]\d+\.\d\dR$/ }).first().waitFor();
  await page.getByText("Avg R", { exact: true }).first().waitFor();
  // The R curve adds up the trades that have a stop.
  await page.getByText("R curve", { exact: true }).waitFor();
  await page.getByText("Longest losing streak").waitFor();
  await page.locator(".recharts-surface").first().waitFor();
});

await step("paper trades CSV export", async () => {
  await page.goto(`${BASE}/paper-trading`);
  const csv = await download(page.getByRole("link", { name: "Download Trades CSV" }));
  const lines = csv.trim().split("\n");
  if (!lines[0].startsWith("executed_at,symbol,side") || lines.length < 3) throw new Error(`unexpected CSV: ${lines.length} lines`);
});

await step("paper short sale and cover", async () => {
  await page.goto(`${BASE}/paper-trading?symbol=SOL-USD`);
  await page.getByRole("button", { name: /Risk limits/ }).click();
  await page.getByRole("switch", { name: "Allow short selling" }).click();
  await page.getByRole("button", { name: "Save limits" }).click();
  await toast(/Risk limits updated/);
  await page.getByRole("button", { name: "Sell", exact: true }).click();
  await page.getByPlaceholder("0.00").fill("500");
  await page.getByRole("button", { name: /Sell short SOL \(paper\)/ }).click();
  await toast(/Filled: sell/);
  await page.getByText("Short", { exact: true }).first().waitFor();
  await closePosition("SOL-USD", "Cover");
  await toast(/Closed SOL/);
});

await step("close everything", async () => {
  await page.getByRole("button", { name: "Buy", exact: true }).click();
  await page.getByPlaceholder("0.00").fill("200");
  await page.getByRole("button", { name: /^Buy SOL \(paper\)/ }).click();
  await toast(/Filled: buy/);
  await page.getByRole("button", { name: "Close everything" }).click(); // the confirm is accepted by the global dialog handler
  await toast(/^Closed 1 position/);
  await page.getByText("No open positions").waitFor();
  // The journal's trade list filtered to one asset (ETH and SOL have both been traded by now).
  await page.goto(`${BASE}/journal`);
  await page.getByLabel("Show trades in").click();
  await page.getByRole("option", { name: "SOL-USD", exact: true }).click();
  const tradesCard = page.locator("table").filter({ has: page.getByRole("columnheader", { name: /^Opened$/i }) });
  await tradesCard.getByRole("cell", { name: /^SOL-USD (long|short)$/ }).first().waitFor();
  if (await tradesCard.getByRole("cell", { name: /^ETH-USD (long|short)$/ }).count()) throw new Error("asset filter let ETH trades through");
  await page.goto(`${BASE}/paper-trading?symbol=SOL-USD`); // where the next steps trade
});

await step("recurring buy set, paused, resumed and stopped", async () => {
  // Starting in a week, so it doesn't buy during the flows (the backend tests cover the buying).
  await page.getByLabel("Amount per buy (USD)").fill("50");
  await page.getByRole("switch", { name: /First buy now/ }).click();
  await page.getByRole("button", { name: "Start", exact: true }).click();
  await toast(/Recurring buy set: \$50\.00 of SOL-USD every week/);
  await page.getByText(/^\$50\.00 of SOL-USD every week\s*(Paused)?$/).waitFor();
  await page.getByRole("button", { name: "Pause recurring buy of SOL-USD" }).click();
  await toast(/^Paused$/);
  await page.getByText("Not running").waitFor();
  await page.getByRole("button", { name: "Resume recurring buy of SOL-USD" }).click();
  await toast(/Resumed: next buy/);
  await page.getByRole("button", { name: "Stop recurring buy of SOL-USD" }).click();
  await toast(/Recurring buy stopped/);
  await page.getByText(/^\$50\.00 of SOL-USD every week\s*(Paused)?$/).waitFor({ state: "detached" });
});

await step("rebalance to target weights, then back to cash", async () => {
  // No positions now: the dialog starts with BTC at 10%.
  await page.getByRole("button", { name: "Rebalance", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Target % for BTC-USD").fill("10");
  await dialog.getByRole("button", { name: "Preview orders" }).click();
  await dialog.getByRole("cell", { name: /^buy / }).waitFor();
  await dialog.getByRole("button", { name: "Rebalance now" }).click();
  await toast(/^Rebalanced: 1 of 1 orders? filled$/);
  await page.getByRole("row").filter({ hasText: "BTC-USD" }).getByRole("button", { name: "Close", exact: true }).waitFor();
  // Target 0 sells it all.
  await page.getByRole("button", { name: "Rebalance", exact: true }).click();
  await dialog.getByLabel("Target % for BTC-USD").fill("0");
  await dialog.getByRole("button", { name: "Preview orders" }).click();
  await dialog.getByRole("cell", { name: /^sell / }).waitFor();
  await dialog.getByRole("button", { name: "Rebalance now" }).click();
  await toast(/^Rebalanced: 1 of 1 orders? filled$/);
  await page.getByText("No open positions").waitFor();
});

await step("risk limits dialog saves", async () => {
  await page.getByRole("button", { name: /Risk limits/ }).click();
  await page.getByLabel(/Max open positions/).fill("5");
  // A cap on total open risk: shown with the limits, and it makes a stop-loss mandatory.
  await page.getByLabel(/Max open risk/).fill("10");
  await page.getByRole("switch", { name: "Require a stop-loss on new positions" }).and(page.locator("[disabled]")).waitFor();
  await page.getByLabel(/Drawdown alert/).fill("20"); // a notification at -20% from the high
  await page.getByRole("button", { name: /Save limits/ }).click();
  await toast(/Risk limits updated/);
  await page.getByText(/· 10% max open risk · alert at -20%/).waitFor();
  await page.getByRole("dialog").waitFor({ state: "hidden" });
  await page.getByRole("button", { name: /Risk limits/ }).click();
  await page.getByLabel(/Max open risk/).fill("");
  await page.getByLabel(/Drawdown alert/).fill("");
  await page.getByRole("button", { name: /Save limits/ }).click();
  await page.getByText(/· 10% max open risk/).waitFor({ state: "detached" });
  await page.getByText(/alert at -20%/).waitFor({ state: "detached" });
});

await step("trade plan: 1% risk per trade needs a stop-loss", async () => {
  await page.getByRole("button", { name: /Risk limits/ }).click();
  await page.getByLabel(/Max risk per trade/).fill("1");
  await page.getByRole("button", { name: /Save limits/ }).click();
  await toast(/Risk limits updated/);
  await page.getByText(/1% risk per trade/).waitFor();
  // A new position without a stop-loss can't be placed; with one, sized by risk, it fills protected.
  await page.getByRole("button", { name: "Buy", exact: true }).click();
  await page.getByPlaceholder("0.00").fill("500");
  await page.getByText(/Your risk limits require a stop-loss on new positions/).waitFor();
  if (await page.getByRole("button", { name: /Buy SOL \(paper\)/ }).isEnabled()) throw new Error("order without a stop-loss was allowed");
  // A stop 10% under the estimated fill (protective orders must be worth at least $1, so not a token price).
  const fillText = await page.locator("dt", { hasText: "Est. fill price" }).locator("xpath=following-sibling::dd").innerText();
  const fill = Number(fillText.replace(/[^0-9.]/g, ""));
  if (!(fill > 0)) throw new Error(`no fill estimate: ${fillText}`);
  await page.getByLabel("Stop-loss", { exact: true }).fill((fill * 0.9).toFixed(2));
  await page.getByRole("switch", { name: "Size by risk" }).click();
  await page.getByRole("button", { name: /Buy SOL \(paper\)/ }).click();
  await toast(/Filled: buy .*protected by stop-loss/);
  await closePosition("SOL-USD");
  await toast(/Closed SOL/);
  await page.getByRole("button", { name: /Risk limits/ }).click();
  await page.getByLabel(/Max risk per trade/).fill("");
  await page.getByRole("button", { name: /Save limits/ }).click();
  await toast(/Risk limits updated/);
});

await step("portfolio page renders analytics", async () => {
  await page.goto(`${BASE}/portfolio`);
  await page.getByText("Equity history").waitFor();
  await page.getByText("Trade statistics").waitFor();
  await page.getByRole("switch", { name: "vs BTC" }).waitFor();
  await page.getByText("How your holdings move together").waitFor(); // compares with real BTC candles once there is a history to chart
  // Today's closed trades land on today's square of the P&L calendar, in the browser's timezone.
  const today = await page.evaluate(() => new Intl.DateTimeFormat("en-CA", { year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date()));
  await page.getByRole("cell", { name: new RegExp(`^${today}: [+-]?\\$[\\d,.]+ from \\d+ closing fills? \\(\\d+ won, \\d+ lost\\)$`) }).waitFor();
  await page.getByText(/\d+ green, \d+ red$/).first().waitFor();
});

await step("assistant chat answers", async () => {
  await page.goto(`${BASE}/assistant`);
  await page.getByRole("button", { name: "Compare BTC vs SOL" }).click();
  await page.getByText(/Comparison/).waitFor({ timeout: 30000 });
  await page.getByLabel("Message").fill("How is my portfolio doing?");
  await page.keyboard.press("Enter");
  await page.getByText(/Your simulated portfolio/).waitFor({ timeout: 30000 });
});

await step("settings save preferences", async () => {
  await page.goto(`${BASE}/settings`);
  await page.getByRole("button", { name: /Save preferences/ }).click();
  await toast(/Preferences saved/);
  // Turn "Orders filled" notifications off: it sticks after a reload; then back on.
  const filled = page.getByRole("switch", { name: "Orders filled" });
  await filled.click();
  await page.waitForResponse((r) => r.url().includes("/users/me/settings") && r.request().method() === "PATCH");
  await page.reload();
  if ((await filled.getAttribute("aria-checked")) !== "false") throw new Error("muting didn't stick");
  await filled.click();
  await page.waitForResponse((r) => r.url().includes("/users/me/settings") && r.request().method() === "PATCH");
  await page.reload();
  if ((await filled.getAttribute("aria-checked")) !== "true") throw new Error("unmuting didn't stick");
});

await step("duplicate a strategy", async () => {
  await page.goto(`${BASE}/strategies`);
  await page.getByRole("button", { name: "Strategy actions" }).first().click();
  await page.getByRole("menuitem", { name: "Duplicate" }).click();
  await toast(/Created “.* \(copy\)”/);
  await page.waitForURL(/\/strategies\/\d+$/);
  await page.getByText(/\(copy\)/).first().waitFor();
});

await step("sessions: see another sign-in and sign it out", async () => {
  // A second browser signs in to the same account.
  const elsewhere = await browser.newContext({ ignoreHTTPSErrors: process.env.IGNORE_HTTPS_ERRORS === "1" });
  try {
    const login = await elsewhere.request.post(`${BASE}/api/v1/auth/login`, { data: { email, password: "audit-passw0rd1" } });
    if (!login.ok()) throw new Error(`second sign-in failed: ${login.status()}`);
    await page.goto(`${BASE}/settings`);
    await page.getByText("This device").waitFor();
    await page.getByRole("button", { name: /^Sign out .*, last active / }).first().waitFor();
    await page.getByRole("button", { name: "Sign out everywhere else" }).click();
    await toast(/Signed out of \d+ other sessions?/);
    if ((await elsewhere.request.get(`${BASE}/api/v1/auth/me`)).status() !== 401) throw new Error("the other session still works");
    if ((await page.request.get(`${BASE}/api/v1/auth/me`)).status() !== 200) throw new Error("this session was signed out too");
  } finally {
    await elsewhere.close();
  }
});

await step("alert webhook refuses internal addresses", async () => {
  expectedStatuses = [422];
  await page.goto(`${BASE}/settings`);
  await page.getByLabel("Webhook URL").fill("https://169.254.169.254/latest/meta-data");
  await page.getByRole("button", { name: "Save webhook" }).click();
  await toast(/public internet address/);
  await page.getByLabel("Webhook URL").fill("http://hooks.example.com/x");
  await page.getByRole("button", { name: "Save webhook" }).click();
  await toast(/must start with https/);
  expectedStatuses = [];
});

await step("non-admin blocked from admin page", async () => {
  await page.goto(`${BASE}/admin`);
  await page.getByText("Administrator access required").waitFor();
});

await step("theme toggle", async () => {
  await page.getByLabel("Toggle theme").click();
  const cls = await page.evaluate(() => document.documentElement.className);
  if (!cls.includes("light")) throw new Error("light class not applied");
  await page.getByLabel("Toggle theme").click();
});

await step("expired session redirects to login", async () => {
  await page.goto(`${BASE}/dashboard`);
  await page.getByText("Virtual portfolio value").waitFor();
  await ctx.clearCookies(); // simulate server-side expiry/revocation
  await page.getByRole("link", { name: "Portfolio" }).first().click();
  await page.waitForURL("**/login", { timeout: 10000 });
});

await step("forgot password request", async () => {
  await page.goto(`${BASE}/login`);
  await page.getByRole("link", { name: "Forgot password?" }).click();
  await page.waitForURL("**/forgot-password");
  await page.fill("#email", email);
  await page.getByRole("button", { name: "Send reset link" }).click();
  await page.getByText(/If an account exists/).waitFor();
  // A server that only logs emails says so, instead of sending people to an inbox that stays empty.
  const { email_delivery } = await (await page.request.get(`${BASE}/api/v1/auth/config`)).json();
  if (email_delivery === "console") {
    await page.getByRole("heading", { name: "Reset link created" }).waitFor();
    await page.getByText("This server doesn't send email yet.").waitFor();
  } else {
    await page.getByRole("heading", { name: "Check your email" }).waitFor();
  }
});

await step("sign-in form explains a mistyped email", async () => {
  await page.goto(`${BASE}/login`);
  await page.fill("#email", "name@");
  await page.fill("#password", "whatever-123");
  await page.locator("#password").focus(); // leaving the email field checks it
  await page.getByText("Enter a valid email address, like name@example.com.").waitFor();
  if (await page.getByRole("button", { name: "Sign in" }).isEnabled()) throw new Error("submitted a malformed email");
  await page.fill("#email", "name@example.com");
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.getByRole("alert").filter({ hasText: "Invalid email or password" }).waitFor();
});

await step("invalid reset and verification links are explained", async () => {
  expectedStatuses = [422];
  await page.goto(`${BASE}/reset-password?token=not-a-real-token-0123456789`);
  await page.fill("#password", "brand-new-passw0rd1");
  if (page.url().includes("token=")) throw new Error("token left in the address bar");
  await page.fill("#confirm", "brand-new-passw0rd1");
  await page.getByRole("button", { name: "Update password" }).click();
  await page.getByText(/invalid or has expired/).waitFor();
  await page.goto(`${BASE}/verify-email?token=not-a-real-token-0123456789`);
  await page.getByText("We couldn't verify your email").waitFor();
  expectedStatuses = [];
});

await step("content security policy blocks injected scripts", async () => {
  const resp = await page.goto(`${BASE}/login`);
  const csp = (await resp.headers())["content-security-policy"] ?? "";
  const nonce = /'nonce-([^']+)'/.exec(csp)?.[1];
  if (!nonce || /script-src[^;]*unsafe-inline/.test(csp)) throw new Error(`weak or missing CSP: ${csp}`);
  // Every script the server rendered carries this request's nonce...
  const unsigned = await page.locator("script").evaluateAll((els, n) => els.filter((e) => e.nonce !== n).length, nonce);
  if (unsigned) throw new Error(`${unsigned} scripts without the page nonce`);
  // ...and markup injected the way an XSS payload would be cannot run code.
  const before = errors.length;
  await page.evaluate(() => document.body.insertAdjacentHTML("beforeend", '<img src="data:," onerror="window.__xss = 1">'));
  await page.waitForTimeout(500);
  if (await page.evaluate(() => window.__xss)) throw new Error("injected inline handler ran");
  errors.splice(before).filter((e) => !/Content Security Policy/.test(e)).forEach((e) => errors.push(e)); // the blocked handler is expected
});

await step("demo sandbox (when DEMO_MODE is on)", async () => {
  const config = await (await page.request.get(`${BASE}/api/v1/auth/config`)).json();
  if (!config.demo_enabled) return; // the button only exists on demo deployments
  await ctx.clearCookies();
  await page.goto(`${BASE}/login`);
  await page.getByRole("button", { name: "Try the demo" }).click();
  await page.waitForURL("**/dashboard", { timeout: 30000 });
  await page.getByText("demo sandbox").waitFor();
  await page.goto(`${BASE}/strategies`);
  await page.getByText("RSI mean reversion").first().waitFor();
  await page.getByText("Moving-average crossover").first().waitFor();
  await page.goto(`${BASE}/settings`);
  await page.getByText("Preferences").first().waitFor();
  if (await page.getByText("Change password").count()) throw new Error("password form shown in the demo");
  await page.getByRole("button", { name: "Create a free account" }).click();
  await page.waitForURL("**/register");
});

await step("download my data, then delete the account", async () => {
  // A throwaway account, so no other step depends on what this one deletes.
  await ctx.clearCookies();
  const leaving = `leaving${Date.now()}@example.com`;
  await page.goto(`${BASE}/register`);
  await page.fill("#name", "Leaving User");
  await page.fill("#email", leaving);
  await page.fill("#password", "leaving-passw0rd1");
  await page.click("button[type=submit]");
  await page.waitForURL("**/dashboard", { timeout: 15000 });
  await page.goto(`${BASE}/settings`);
  const exported = JSON.parse(await download(page.getByRole("link", { name: "Download My data (JSON)" }), ".json"));
  if (exported.profile?.email !== leaving || "hashed_password" in exported.profile) throw new Error("unexpected export");

  await page.getByRole("button", { name: "Delete account" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Your password").fill("not-my-password-1");
  await dialog.getByLabel("Type DELETE to confirm").fill("DELETE");
  expectedStatuses = [422];
  await dialog.getByRole("button", { name: "Delete everything" }).click();
  await dialog.getByRole("alert").filter({ hasText: "That password isn't right" }).waitFor();
  expectedStatuses = [];
  await dialog.getByLabel("Your password").fill("leaving-passw0rd1");
  await dialog.getByRole("button", { name: "Delete everything" }).click();
  await page.waitForURL("**/login", { timeout: 15000 });
  // Gone: signing in with it fails.
  await page.fill("#email", leaving);
  await page.fill("#password", "leaving-passw0rd1");
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.getByRole("alert").filter({ hasText: "Invalid email or password" }).waitFor();
});

console.log(results.join("\n"));
console.log(errors.length ? "\nBROWSER ERRORS:\n" + [...new Set(errors)].join("\n") : "\nNO_BROWSER_ERRORS");
// On GitHub Actions, failures also become annotations, readable on the run page without signing in.
for (const e of [...new Set(errors)].slice(0, 8)) annotate("Browser error", e);
await browser.close();
process.exit(results.some((r) => r.startsWith("FAIL")) || errors.length ? 1 : 0);
