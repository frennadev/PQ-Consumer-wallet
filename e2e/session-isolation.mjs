#!/usr/bin/env node
// Threat model K5: while unlocked, the words sit in chrome.storage.session. Checks in the REAL
// built extension that a page's content script cannot read that area while the extension's own
// pages can. No network, no wallet setup: a canary value is written from an extension page.
// Content scripts CAN read chrome.storage.local, and Chrome offers no access level for it, which
// is why the encrypted vault lives in IndexedDB (threat model K5).
//
//   npm run build && node e2e/session-isolation.mjs
import { chromium } from "playwright";
import { createServer } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const DIST = resolve(dirname(fileURLToPath(import.meta.url)), "../packages/extension/dist");
const CANARY = "canary-not-a-secret";
const fail = (msg) => { console.log(`FAIL  ${msg}`); process.exitCode = 1; };
const pass = (msg) => console.log(`PASS  ${msg}`);

const profile = mkdtempSync(join(tmpdir(), "pqvault-k5-"));
const server = createServer((_, res) => { res.writeHead(200, { "content-type": "text/html" }); res.end("<!doctype html><title>k5</title>"); });
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const ctx = await chromium.launchPersistentContext(profile, {
  channel: "chromium",
  headless: !process.env.HEADED,
  args: [`--disable-extensions-except=${DIST}`, `--load-extension=${DIST}`],
});
try {
  const sw = ctx.serviceWorkers()[0] ?? (await ctx.waitForEvent("serviceworker"));
  const extId = new URL(sw.url()).host;
  // An extension page is a trusted context, like the service worker.
  const ext = await ctx.newPage();
  await ext.goto(`chrome-extension://${extId}/popup.html`);
  await ext.evaluate((v) => chrome.storage.session.set({ mnemonic: v }), CANARY);
  const fromExt = await ext.evaluate(() => chrome.storage.session.get("mnemonic"));
  fromExt.mnemonic === CANARY ? pass("extension context reads session storage") : fail(`extension page read ${JSON.stringify(fromExt)}`);

  // Find the content script's isolated world on an ordinary page and try to read from it.
  const page = await ctx.newPage();
  const cdp = await ctx.newCDPSession(page);
  const contexts = [];
  cdp.on("Runtime.executionContextCreated", (e) => contexts.push(e.context));
  await cdp.send("Runtime.enable");
  await page.goto(`http://127.0.0.1:${server.address().port}/`);
  await page.waitForTimeout(500);
  // The last isolated world created is the one on this page (earlier ones belong to about:blank).
  const isolated = contexts.filter((c) => c.auxData?.type === "isolated").at(-1);
  if (!isolated) {
    fail(`content script world not found (${contexts.map((c) => `${c.auxData?.type}:${c.name}`).join(", ")})`);
  } else {
    const r = await cdp.send("Runtime.evaluate", {
      contextId: isolated.id,
      awaitPromise: true,
      returnByValue: true,
      expression: `(async () => { try { return { value: (await chrome.storage.session.get("mnemonic")).mnemonic ?? null }; } catch (e) { return { error: String(e?.message ?? e) }; } })()`,
    });
    const out = r.result.value ?? {};
    if (out.value === CANARY) fail("content script READ the session words");
    else pass(`content script cannot read session storage (${out.error ?? `got ${JSON.stringify(out.value)}`})`);
    const local = await cdp.send("Runtime.evaluate", { contextId: isolated.id, returnByValue: true, expression: `typeof chrome.storage?.local` });
    console.log(`info  content script can reach chrome.storage.local: ${local.result.value === "object"} (public data only; the vault is in IndexedDB)`);
  }
} finally {
  await ctx.close();
  server.close();
  rmSync(profile, { recursive: true, force: true });
}
