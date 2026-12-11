#!/usr/bin/env node
// Live discovery check: does each dapp's "Connect wallet" list show AetherBase? Loads the built
// extension (no wallet, no words, nothing signed), opens each site's connect dialog and prints the
// dialog text. Screenshots go to e2e/.shots/dapps/. Sites change their markup often: a site that
// errors here needs its opener updated, not necessarily a wallet fix. See docs/dapp-compat.md.
//
//   node e2e/dapp-listing.mjs [path/to/dist]     default packages/extension/dist-mainnet
import { chromium } from "playwright";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const DIST = resolve(process.argv[2] ?? resolve(HERE, "../packages/extension/dist-mainnet"));
const SHOTS = resolve(HERE, ".shots/dapps");
mkdirSync(SHOTS, { recursive: true });
const profile = mkdtempSync(join(tmpdir(), "aetherbase-dapps-"));

const ctx = await chromium.launchPersistentContext(profile, {
  channel: "chromium",
  headless: !process.env.HEADED,
  viewport: { width: 1360, height: 900 },
  args: [`--disable-extensions-except=${DIST}`, `--load-extension=${DIST}`],
});

const dialogText = (p, re) =>
  p.evaluate((re) => [...document.querySelectorAll("[role=dialog], [data-reach-dialog-content], [class*=modal i]")].map((d) => d.innerText).filter((t) => new RegExp(re).test(t)).join(" || ").replace(/\n+/g, " | ").slice(0, 400), re);
// DOM clicks: several sites keep a tour or banner over the page that blocks pointer clicks.
const domClick = (p, re, root = "button") =>
  p.evaluate(([re, root]) => { const b = [...document.querySelectorAll(root)].find((b) => new RegExp(re, "i").test(b.innerText.trim())); b?.click(); return !!b; }, [re, root]);

const SITES = {
  ekubo: ["https://ekubo.org/swap", async (p) => {
    await domClick(p, "^Connect wallet$");
    await p.waitForTimeout(1500);
    await p.locator("[role=dialog] [role=checkbox], [role=dialog] input[type=checkbox], [role=dialog] label").first().click().catch(() => {});
    await p.getByText("Agree and connect wallet").click({ timeout: 5000 }).catch(() => {});
    await p.waitForTimeout(2500);
    return dialogText(p, "Connect a wallet");
  }],
  vesu: ["https://vesu.xyz/lite/markets", async (p) => { await domClick(p, "Connect wallet"); await p.waitForTimeout(2500); return dialogText(p, "Connect a wallet"); }],
  endur: ["https://app.endur.fi", async (p) => { await p.waitForTimeout(3000); await domClick(p, "^Connect Wallet$"); await p.waitForTimeout(3000); return dialogText(p, "Connect a wallet"); }],
  avnu: ["https://app.avnu.fi", async (p) => { await domClick(p, "^Connect"); await p.waitForTimeout(2500); return dialogText(p, "AetherBase|Argent|Ready|Braavos"); }],
  paradex: ["https://app.paradex.trade", async (p) => {
    await p.evaluate(() => { const d = document.querySelector("[data-reach-dialog-content]"); [...(d?.querySelectorAll("button") ?? [])].find((b) => /close/i.test(b.getAttribute("aria-label") || b.innerText))?.click(); });
    await p.waitForTimeout(1000);
    await domClick(p, "^Log in$");
    await p.waitForTimeout(2000);
    await domClick(p, "^More$", "[data-reach-dialog-content] button");
    await p.waitForTimeout(1500);
    await domClick(p, "Starknet wallet", "[data-reach-dialog-content] button");
    await p.waitForTimeout(2500);
    return dialogText(p, "Starknet wallet");
  }],
  // Offline when last checked (2026-12): the page text is printed instead.
  nostra: ["https://app.nostra.finance", async () => ""],
  jediswap: ["https://app.jediswap.xyz", async () => ""],
};

const only = process.env.SITES?.split(",");
for (const [name, [url, open]] of Object.entries(SITES)) {
  if (only && !only.includes(name)) continue;
  const p = await ctx.newPage();
  let text;
  try {
    await p.goto(url, { waitUntil: "domcontentloaded", timeout: 60_000 });
    await p.waitForTimeout(8000);
    const injected = await p.evaluate(() => !!window.starknet_pqvault);
    text = `${injected ? "" : "[provider NOT injected] "}${await open(p)}`;
    // Nothing recognisable: show what the page says instead (paused, blocked, renamed...).
    if (!/AetherBase|wallet/i.test(text)) text += ` [page: ${(await p.evaluate(() => document.body.innerText.slice(0, 160))).replace(/\s+/g, " ")}]`;
  } catch (e) {
    text = `ERROR ${String(e.message).split("\n")[0]}`;
  }
  await p.screenshot({ path: resolve(SHOTS, `${name}.png`) }).catch(() => {});
  console.log(`${/AetherBase/.test(text) ? "LISTED    " : "not listed"}  ${name.padEnd(9)} ${text}`);
  await p.close();
}
await ctx.close();
rmSync(profile, { recursive: true, force: true });
