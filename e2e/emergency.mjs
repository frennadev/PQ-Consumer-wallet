#!/usr/bin/env node
// The REAL extension against starknet-devnet forked from Sepolia, for things only a browser shows:
//   - the encrypted vault is stored in IndexedDB, not chrome.storage.local (threat model K5);
//   - a half-migrated account (class replaced, keys not registered) turns the toolbar badge red,
//     shows the emergency banner, and the "Register my keys now" flow registers the user's keys
//     (threat model C3).
// Fresh random words each run; devnet only. Run:
//
//   starknet-devnet --seed 0 --port 5050 --fork-network <Sepolia RPC v0_10 URL>
//   npm run build && PQ_DEVNET=http://127.0.0.1:5050 node e2e/emergency.mjs
import { chromium } from "playwright";
import * as esbuild from "esbuild";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "..");
const DIST = resolve(ROOT, process.env.PQ_NETWORK === "SN_MAIN" ? "packages/extension/dist-mainnet" : "packages/extension/dist");
const SHOTS = resolve(HERE, ".shots");
const DEVNET = process.env.PQ_DEVNET;
if (!DEVNET) { console.error("set PQ_DEVNET (see header)"); process.exit(2); }
const RPC = `${DEVNET}/rpc`;
const PASSWORD = "e2e-test-password-not-secret";

const out = resolve(HERE, ".build/kit.mjs");
await esbuild.build({ entryPoints: [resolve(ROOT, "packages/kit/src/index.ts")], bundle: true, format: "esm", platform: "node", outfile: out, packages: "external", logLevel: "error" });
const kit = await import(out + "?t=" + Date.now());
const { RpcProvider, Account, hash, num } = await import("starknet");
const provider = new RpcProvider({ nodeUrl: RPC });

let failed = false;
const check = (name, ok, detail = "") => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? "  — " + detail : ""}`);
  if (!ok) failed = true;
  return ok;
};
const status = async (h) => {
  const r = await provider.waitForTransaction(h, { retryInterval: 300 }).catch(() => provider.getTransactionReceipt(h));
  return r.execution_status ?? r.value?.execution_status;
};

// ---- 1. a half-migrated OZ account on devnet
const words = kit.newMnemonic();
const keys = kit.prepareKeys(kit.deriveAccountKeys(words, 0, "pq"));
const address = num.toHex(hash.calculateContractAddressFromHash(keys.ecdsaPublicKey, kit.OZ_ACCOUNT_CLASS, [keys.ecdsaPublicKey], 0));
await fetch(RPC, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "devnet_mint", params: { address, amount: 10 ** 21, unit: "FRI" } }) });
const classical = new Account({ provider, address, signer: keys.ecdsaPrivateKey, cairoVersion: "1" });
const d = await classical.deployAccount({ classHash: kit.OZ_ACCOUNT_CLASS, constructorCalldata: [keys.ecdsaPublicKey], addressSalt: keys.ecdsaPublicKey, contractAddress: address });
check("OZ account deployed on devnet", (await status(d.transaction_hash)) === "SUCCEEDED");
const up = await classical.execute([{ contractAddress: address, entrypoint: "upgrade", calldata: [kit.CLASSES.HybridMigratableAccount] }]);
check("class replaced WITHOUT migrate (made by hand; the kit cannot)", (await status(up.transaction_hash)) === "SUCCEEDED");
check("account is bootstrap-exposed", kit.isBootstrapExposed(await kit.readHybridState(provider, address)));

// ---- 2. the extension, pointed at devnet
mkdirSync(SHOTS, { recursive: true });
const profile = mkdtempSync(join(tmpdir(), "pqvault-c3-"));
const ctx = await chromium.launchPersistentContext(profile, {
  channel: "chromium",
  headless: !process.env.HEADED,
  viewport: { width: 400, height: 760 },
  colorScheme: process.env.PQ_COLOR_SCHEME === "dark" ? "dark" : "light",
  args: [`--disable-extensions-except=${DIST}`, `--load-extension=${DIST}`],
});
try {
  const sw = ctx.serviceWorkers()[0] ?? (await ctx.waitForEvent("serviceworker"));
  const extId = new URL(sw.url()).host;
  const popup = await ctx.newPage();
  await popup.goto(`chrome-extension://${extId}/popup.html`);
  const ui = (method, params = {}) => popup.evaluate(async ([method, params]) => {
    const r = await chrome.runtime.sendMessage({ kind: "ui", method, params });
    if (!r.ok) throw new Error(r.error);
    return r.result;
  }, [method, params]);
  // Settings written directly: the settings screen only accepts https URLs. Two entries so the
  // agreement check before signing runs (both are the same devnet).
  await popup.evaluate((rpc) => chrome.storage.local.set({ settings: { autoLockMinutes: 15, rpcUrls: [rpc, rpc] } }), RPC);

  await ui("initVault", { words, password: PASSWORD, createAccount: false });
  const inLocal = await popup.evaluate(async () => (await chrome.storage.local.get("vault")).vault ?? null);
  const inIdb = await popup.evaluate(() => new Promise((res, rej) => {
    const r = indexedDB.open("pq-vault", 1);
    r.onsuccess = () => { const g = r.result.transaction("kv").objectStore("kv").get("vault"); g.onsuccess = () => res(g.result ?? null); g.onerror = rej; };
    r.onerror = rej;
  }));
  check("vault is in IndexedDB", !!inIdb?.ct);
  check("vault is NOT in chrome.storage.local (content scripts can read that)", inLocal === null);

  const { account } = await ui("importAccount", { address, profile: "pq" });
  check("import accepts the exposed account as classical", account.status === "classical" && account.kind === "pq-hybrid");

  // Background check (the alarm calls the same function).
  await popup.reload();
  await popup.getByText("Emergency", { exact: false }).first().waitFor({ timeout: 60_000 });
  const badge = await popup.evaluate(() => chrome.action.getBadgeText({}));
  check("toolbar badge is red '!'", badge === "!");
  check("emergency banner shown", await popup.getByRole("button", { name: "Register my keys now" }).isVisible());
  check("normal upgrade button hidden", !(await popup.getByRole("button", { name: /Upgrade to hybrid/ }).isVisible().catch(() => false)));
  await popup.screenshot({ path: resolve(SHOTS, "emergency-banner.png"), fullPage: true });

  await popup.getByRole("button", { name: "Register my keys now" }).click();
  await popup.getByRole("button", { name: "Review key registration" }).click({ timeout: 60_000 });
  await popup.locator("ol.calls, .error:not(:has(code))").last().waitFor({ timeout: 180_000 }).catch(() => {});
  if (!(await popup.locator("ol.calls").isVisible())) {
    await popup.screenshot({ path: resolve(SHOTS, "emergency-review-failed.png"), fullPage: true });
    throw new Error(`review did not load: ${(await popup.locator(".error").allTextContents()).join(" | ")}`);
  }
  await popup.screenshot({ path: resolve(SHOTS, "emergency-review.png"), fullPage: true });
  const entrypoints = await popup.locator("ol.calls li > code").allTextContents();
  check("review lists the key registration only", JSON.stringify(entrypoints) === '["migrate"]', entrypoints.join(", "));
  await popup.getByRole("button", { name: "Register keys now" }).click();
  // Then the test transfer, reviewed on its own.
  await popup.getByRole("button", { name: "Review test transfer" }).click({ timeout: 240_000 });
  await popup.getByRole("button", { name: "Send test transfer" }).click({ timeout: 120_000 });
  await popup.getByText("Keys registered and verified", { exact: false }).waitFor({ timeout: 240_000 });
  await popup.screenshot({ path: resolve(SHOTS, "emergency-done.png"), fullPage: true });

  const state = await kit.readHybridState(provider, address);
  check("on chain: the user's keys are registered", kit.verifyStoredKeys(state, keys).length === 0);
  const st = await ui("state", { balances: true });
  check("account is hybrid and verified in the wallet", st.accounts[0].status === "hybrid" && st.accounts[0].verified && !st.accounts[0].emergency);
  check("badge cleared", (await popup.evaluate(() => chrome.action.getBadgeText({}))) === "");
} finally {
  // Every open page as it was at the end, so a failure shows what the user would see.
  for (const [i, p] of ctx.pages().entries()) await p.screenshot({ path: resolve(SHOTS, `emergency-end-${i}.png`), fullPage: true }).catch(() => {});
  await ctx.close();
  rmSync(profile, { recursive: true, force: true });
}
console.log(failed ? "\nSOME CHECKS FAILED" : `\nall checks passed; screenshots in ${SHOTS}`);
process.exit(failed ? 1 : 0);
