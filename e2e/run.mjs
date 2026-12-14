#!/usr/bin/env node
// End-to-end test of the REAL extension on Starknet Sepolia, driven through its UI with Playwright.
// TESTNET ONLY: the test words are written in plain text to e2e/.state.json (gitignored).
//
//   node e2e/run.mjs setup     create a vault in a fresh profile, print the address to fund
//   node e2e/run.mjs flow      deploy, classic send + dapp (no upgrade), gate-3 negative sims,
//                              upgrade, verify, send, dapp, rotation
//   node e2e/run.mjs restore   fresh profile: restore from the words alone, find the account, sign
//   node e2e/run.mjs rollback  devnet only: return to classical through the UI, then upgrade again
//   node e2e/run.mjs status    balances and state from chain
//
// Env: PQ_RPC (default zan.top public Sepolia), HEADED=1 to watch it.
// PQ_DEVNET=http://127.0.0.1:5050 runs the same flow on starknet-devnet forked from Sepolia instead:
// setup mints test STRK (no faucet), the extension is pointed at the devnet, and state/profiles are
// kept apart from the Sepolia ones (e2e/.state-devnet.json, e2e/.profile-devnet*).
import { chromium } from "playwright";
import * as esbuild from "esbuild";
import { createServer } from "node:http";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "..");
// PQ_NETWORK=SN_MAIN (with PQ_DEVNET pointing at a mainnet fork) tests the mainnet build.
const MAINNET = process.env.PQ_NETWORK === "SN_MAIN";
// The id dapps see: the mainnet build keeps "pqvault"; the Sepolia build is apart so both can be installed.
const WALLET_ID = MAINNET ? "pqvault" : "pqvault_sepolia";
if (MAINNET && !process.env.PQ_DEVNET) throw new Error("the mainnet build is tested on a devnet fork only (set PQ_DEVNET)");
const CHAIN_ID = MAINNET ? "0x534e5f4d41494e" : "0x534e5f5345504f4c4941";
const DIST = resolve(ROOT, MAINNET ? "packages/extension/dist-mainnet" : "packages/extension/dist");
const DEVNET = process.env.PQ_DEVNET;
const SUFFIX = DEVNET ? (MAINNET ? "-devnet-mainnet" : "-devnet") : "";
const STATE = resolve(HERE, `.state${SUFFIX}.json`);
const SHOTS = resolve(HERE, ".shots");
const PASSWORD = "e2e-test-password-not-secret";
const RPC = DEVNET ? `${DEVNET}/rpc` : process.env.PQ_RPC || "https://api.zan.top/public/starknet-sepolia/rpc/v0_10";
const MIN_STRK = 10n * 10n ** 18n;

// ---------------------------------------------------------------- helpers

async function loadKit() {
  const out = resolve(HERE, ".build/kit.mjs");
  await esbuild.build({ entryPoints: [resolve(ROOT, "packages/kit/src/index.ts")], bundle: true, format: "esm", platform: "node", outfile: out, packages: "external", logLevel: "error" });
  return import(out + "?t=" + Date.now());
}
const kit = await loadKit();
const { RpcProvider, Account, num, uint256 } = await import("starknet");
const provider = new RpcProvider({ nodeUrl: RPC });

const results = [];
function check(name, ok, detail = "") {
  results.push({ name, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? "  — " + detail : ""}`);
  if (!ok) throw new Error(`check failed: ${name}`);
}
const readState = () => (existsSync(STATE) ? JSON.parse(readFileSync(STATE, "utf8")) : {});
const writeState = (s) => writeFileSync(STATE, JSON.stringify({ ...readState(), ...s }, null, 2));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function launch(profile) {
  mkdirSync(SHOTS, { recursive: true });
  const ctx = await chromium.launchPersistentContext(profile, {
    channel: "chromium",
    headless: !process.env.HEADED,
    viewport: { width: 400, height: 760 },
    colorScheme: process.env.PQ_COLOR_SCHEME === "dark" ? "dark" : "light",
    args: [`--disable-extensions-except=${DIST}`, `--load-extension=${DIST}`],
  });
  let sw = ctx.serviceWorkers()[0] ?? (await ctx.waitForEvent("serviceworker"));
  const extId = new URL(sw.url()).host;
  const popup = await ctx.newPage();
  await popup.goto(`chrome-extension://${extId}/popup.html`);
  if (DEVNET) {
    // The settings screen only accepts https URLs, so write them directly. Two entries so the
    // provider-agreement check before signing runs (both are the same devnet).
    await popup.evaluate((rpc) => chrome.storage.local.set({ settings: { autoLockMinutes: 15, rpcUrls: [rpc, rpc] } }), RPC);
    await popup.reload();
  }
  popup.on("console", (m) => { if (m.type() === "error") console.log("  [popup error]", m.text()); });
  return { ctx, extId, popup };
}

/** Calls the background UI RPC from an extension page (assertions only; actions go through clicks). */
const uiRpc = (page, method, params = {}) =>
  page.evaluate(async ([method, params]) => {
    const r = await chrome.runtime.sendMessage({ kind: "ui", method, params });
    if (!r.ok) throw new Error(r.error);
    return r.result;
  }, [method, params]);

const click = (page, name, opts = {}) => page.getByRole("button", { name, exact: false }).first().click({ timeout: 30_000, ...opts });
const shot = (page, name) => page.screenshot({ path: resolve(SHOTS, `${name}.png`), fullPage: true }).catch(() => {});

async function unlockIfNeeded(popup) {
  await popup.waitForSelector("main", { timeout: 30_000 });
  if (await popup.getByText("Unlock", { exact: true }).first().isVisible().catch(() => false)) {
    await popup.locator('input[type="password"]').fill(PASSWORD);
    await click(popup, "Unlock");
  }
}

async function waitTx(hash, label) {
  const r = await provider.waitForTransaction(hash, { retryInterval: 4000 });
  const status = r.execution_status ?? r.value?.execution_status;
  check(`${label} succeeded on chain`, status === "SUCCEEDED", `${hash} ${status}`);
  return r;
}

const strkBalance = async (address) => {
  const r = await provider.callContract({ contractAddress: kit.TOKENS.STRK.address, entrypoint: "balance_of", calldata: [address] }, "latest");
  return uint256.uint256ToBN({ low: r[0], high: r[1] });
};
const fmt = (wei) => (Number(wei / 10n ** 14n) / 1e4).toFixed(4);
const transferCall = (to, amount) => {
  const u = uint256.bnToUint256(amount);
  return { contractAddress: kit.TOKENS.STRK.address, entrypoint: "transfer", calldata: [num.toHex(to), num.toHex(u.low), num.toHex(u.high)] };
};
const TIP = 1_000_000n;

async function simulateReason(account, calls) {
  try {
    const { simulated_transactions: [sim] } = await account.simulateTransaction([{ type: "INVOKE", payload: calls }], { skipValidate: false, tip: TIP });
    const t = sim.transaction_trace;
    return t.validate_invocation?.revert_reason ?? t.execute_invocation?.revert_reason ?? null;
  } catch (e) {
    return String(e.message).replace(/\s+/g, " ").slice(-260);
  }
}

// ---------------------------------------------------------------- phases

async function setup() {
  const profile = resolve(HERE, `.profile${SUFFIX}`);
  if (existsSync(STATE) && readState().address) {
    console.log("already set up:", readState().address, `(delete ${STATE} and the matching e2e/.profile* to start over)`);
    return;
  }
  rmSync(profile, { recursive: true, force: true });
  const { ctx, popup } = await launch(profile);
  try {
    await click(popup, "Create a new vault account");
    const words = (await popup.locator("ol.words li").evaluateAll((lis) => lis.map((li) => li.childNodes[li.childNodes.length - 1].textContent.trim()))).join(" ");
    check("UI shows 24 recovery words", words.split(" ").length === 24 && kit.isValidMnemonic(words));
    await popup.getByLabel("I wrote these words down").check();
    await click(popup, "Continue");
    const list = words.split(" ");
    for (const input of await popup.locator("label.field").all()) {
      const n = Number((await input.locator(".label").textContent()).replace(/\D/g, ""));
      await input.locator("input").fill(list[n - 1]);
    }
    await click(popup, "Check");
    const pws = popup.locator('input[type="password"]');
    await pws.nth(0).fill(PASSWORD);
    await pws.nth(1).fill(PASSWORD);
    await click(popup, "Create wallet");
    await popup.getByText("Not deployed").waitFor({ timeout: 60_000 });
    const st = await uiRpc(popup, "state");
    const acc = st.accounts[0];
    const keys = kit.prepareKeys(kit.deriveAccountKeys(words, 0, "pq"));
    const expected = num.toHex((await import("starknet")).hash.calculateContractAddressFromHash(keys.ecdsaPublicKey, kit.OZ_ACCOUNT_CLASS, [keys.ecdsaPublicKey], 0));
    check("account address = OZ counterfactual address of the words' key", BigInt(acc.address) === BigInt(expected), acc.address);
    writeState({ words, address: acc.address, created: true });
    await shot(popup, "01-created");
    if (DEVNET) {
      await fetch(RPC, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "devnet_mint", params: { address: acc.address, amount: 20 * 10 ** 18, unit: "FRI" } }) });
      console.log(`\nminted 20 STRK on devnet to ${acc.address}; next: node e2e/run.mjs flow`);
      return;
    }
    console.log(`\nFUND THIS SEPOLIA ADDRESS with at least ${fmt(MIN_STRK)} STRK (20 recommended):\n\n  ${acc.address}\n`);
  } finally {
    await ctx.close();
  }
}

async function flow() {
  const s = readState();
  if (!s.address) throw new Error("run setup first");
  const bal = await strkBalance(s.address);
  console.log(`balance ${fmt(bal)} STRK at ${s.address}`);
  if (bal < MIN_STRK && !s.deployed) throw new Error(`fund the account first (need ${fmt(MIN_STRK)} STRK)`);
  const { ctx, popup } = await launch(resolve(HERE, `.profile${SUFFIX}`));
  try {
    await unlockIfNeeded(popup);

    // --- deploy (new accounts) -----------------------------------------------------------
    if (!s.deployed) {
      await popup.getByRole("button", { name: "Deploy account" }).waitFor({ timeout: 60_000 });
      await click(popup, "Deploy account");
      // Deploying shows its fee first, then needs a confirm.
      await popup.getByText(/^Deploy fee/).waitFor({ timeout: 60_000 });
      check("deploy shows its fee before sending", /about [\d.]+ STRK/.test(await popup.locator(".fee__head").first().innerText()));
      await click(popup, "Confirm deploy");
      await popup.getByRole("button", { name: /Upgrade to hybrid/ }).waitFor({ timeout: 240_000 });
      const cls = await provider.getClassHashAt(s.address, "latest");
      check("deployed as the plain OpenZeppelin class", BigInt(cls) === BigInt(kit.OZ_ACCOUNT_CLASS), cls);
      writeState({ deployed: true });
    }

    // --- gate 3: wrong-key / bad-proof migrations revert (simulated, no fee) ---------------
    const k0 = kit.prepareKeys(kit.deriveAccountKeys(s.words, 0, "pq"));
    const k1 = kit.prepareKeys(kit.deriveAccountKeys(s.words, 1, "pq"));
    const st0 = await uiRpc(popup, "state");
    // --- classic account: send, connect and sign without the upgrade (it is optional) --------
    if (st0.accounts[0].status === "classical") {
      await classicFlow(ctx, popup, s, k0);
    }
    if (st0.accounts[0].status === "classical") {
      const info = await kit.inspectAccount(provider, s.address);
      check("inspectAccount: openzeppelin, migratable, key read from chain matches words", info.kind === "openzeppelin" && info.migratable && BigInt(info.currentEcdsaKey) === BigInt(k0.ecdsaPublicKey), info.kind);
      const classical = new Account({ provider, address: s.address, signer: k0.ecdsaPrivateKey, cairoVersion: "1" });
      const V = kit.VERIFIERS["shake-baseline"];
      const good = kit.migrationCalls(info, k0, { verifierClass: V });
      const why0 = await simulateReason(classical, good); check("correct migration simulates cleanly", why0 === null, why0?.slice(-300));
      // registers k0's keys, but the proof is signed with another Falcon key
      const badFalcon = { ...k0, falconSecretKey: k1.falconSecretKey, falconPublicKey: k1.falconPublicKey };
      const proofF = kit.hybridSignature(kit.registrationHash(k0.ecdsaPublicKey, k0.falconFelts), badFalcon);
      const argsF = [k0.ecdsaPublicKey, num.toHex(29), ...k0.falconFelts, V, num.toHex(proofF.length), ...proofF];
      const rF = await simulateReason(classical, [good[0], { ...good[1], calldata: argsF }]);
      check("gate 3: proof by a different Falcon key reverts", !!rF, rF?.slice(-120));
      // proof signed with another ECDSA key
      const badEcdsa = { ...k0, ecdsaPrivateKey: k1.ecdsaPrivateKey };
      const proofE = kit.hybridSignature(kit.registrationHash(k0.ecdsaPublicKey, k0.falconFelts), badEcdsa);
      const argsE = [k0.ecdsaPublicKey, num.toHex(29), ...k0.falconFelts, V, num.toHex(proofE.length), ...proofE];
      const rE = await simulateReason(classical, [good[0], { ...good[1], calldata: argsE }]);
      check("gate 3: proof by a different ECDSA key reverts", !!rE, rE?.slice(-120));
      check("gate 4: account still classical after negative sims", BigInt(await provider.getClassHashAt(s.address, "latest")) === BigInt(kit.OZ_ACCOUNT_CLASS));

      // --- upgrade through the UI ---------------------------------------------------------
      await click(popup, "Upgrade to hybrid");
      await popup.getByLabel(/I understand/).check({ timeout: 60_000 });
      await click(popup, "Review upgrade");
      await popup.getByRole("button", { name: "Upgrade now" }).waitFor({ timeout: 120_000 });
      const feeText = await popup.locator(".fee strong").textContent();
      await shot(popup, "02-upgrade-review");
      console.log("  upgrade quote:", feeText);
      await click(popup, "Upgrade now");
      // The test transfer is its own reviewed transaction: review it, then send it once.
      await click(popup, "Review test transfer", { timeout: 600_000 });
      await popup.getByRole("button", { name: "Send test transfer" }).waitFor({ timeout: 120_000 });
      await shot(popup, "02b-test-transfer-review");
      await click(popup, "Send test transfer");
      await popup.getByText("Upgraded and verified").waitFor({ timeout: 600_000 });
      await shot(popup, "03-upgraded");
      const prog = await uiRpc(popup, "migrationProgress");
      const rc = await waitTx(prog.txHash, "migration tx");
      writeState({ migrationTx: prog.txHash, migrationFee: rc.actual_fee?.amount, migrationQuote: feeText });
      await waitTx(prog.testTxHash, "post-upgrade hybrid test transfer");
      await click(popup, "Done");
    }

    // --- chain state after upgrade ----------------------------------------------------------
    const acc = (await uiRpc(popup, "state", { balances: true })).accounts[0];
    const keyIndex = acc.keyIndex;
    const kCur = keyIndex === 0 ? k0 : kit.prepareKeys(kit.deriveAccountKeys(s.words, keyIndex, "pq"));
    const state = await kit.readHybridState(provider, s.address);
    check("account runs the pinned HybridMigratableAccount class", BigInt(state.classHash) === BigInt(kit.CLASSES.HybridMigratableAccount), state.classHash);
    check("stored keys equal keys derived from the words", kit.verifyStoredKeys(state, kCur).length === 0, kit.verifyStoredKeys(state, kCur).join("; "));
    check("UI marks the account Hybrid · verified with no problems", acc.status === "hybrid" && acc.verified && acc.problems.length === 0, JSON.stringify(acc.problems));
    const ecdsaOnly = new Account({ provider, address: s.address, signer: kCur.ecdsaPrivateKey, cairoVersion: "1" });
    const rOnly = await simulateReason(ecdsaOnly, [transferCall(s.address, 1n)]);
    check("gate 2: ECDSA-only transfer is rejected", !!rOnly && /invalid signature|validate/i.test(rOnly), rOnly?.slice(-80));

    // --- send through the UI (gate 8: quoted fee vs actual) -------------------------------
    await popup.reload();
    await unlockIfNeeded(popup);
    await click(popup, "Send");
    // Send is three steps: amount, recipient, review.
    await popup.getByLabel(/^Amount/).fill("0.01");
    await click(popup, "Next");
    await popup.getByLabel("To", { exact: true }).fill(s.address);
    await click(popup, "Review");
    await popup.getByRole("button", { name: /Sign with ECDSA \+ Falcon/ }).waitFor({ timeout: 120_000 });
    check("hybrid: review has no ECDSA-only button", !(await popup.getByRole("button", { name: /ECDSA only/ }).isVisible().catch(() => false)));
    // Gate 8 compares against the fee limit (Details row), not the "about …" estimate.
    const sendQuote = (await popup.locator(".fee .fee__rows dd").first().textContent()).replace(/[^\d.]/g, "");
    await shot(popup, "04-send-review");
    await click(popup, "Sign with ECDSA");
    const link = popup.getByRole("link", { name: "View on Voyager" });
    await link.waitFor({ timeout: 120_000 });
    const sendTx = (await link.getAttribute("href")).split("/tx/")[1];
    const sendRc = await waitTx(sendTx, "UI send (hybrid-signed)");
    const actual = BigInt(sendRc.actual_fee?.amount ?? 0);
    const quoted = BigInt(Math.round(parseFloat(sendQuote) * 1e6)) * 10n ** 12n;
    check("gate 8: actual send fee <= quoted max fee", actual <= quoted, `quoted ${sendQuote}, actual ${fmt(actual)} STRK, ratio ${(Number(actual) / Number(quoted)).toFixed(2)}`);
    writeState({ sendTx, sendQuote, sendActual: actual.toString() });
    await click(popup, "Done");

    // --- dapp: connect, sign typed data, invoke --------------------------------------------
    await dappFlow(ctx, s, kCur);
    await dappLibsFlow(ctx, s);

    // --- rotation through the UI ------------------------------------------------------------
    await popup.reload();
    await unlockIfNeeded(popup);
    await popup.getByRole("button", { name: "Settings" }).click();
    await click(popup, "Review rotation");
    await popup.getByRole("button", { name: "Rotate now" }).waitFor({ timeout: 120_000 });
    await shot(popup, "06-rotation-review");
    await click(popup, "Rotate now");
    await popup.getByText(/^Rotated:/).waitFor({ timeout: 300_000 });
    const after = (await uiRpc(popup, "state")).accounts[0];
    const kNext = kit.prepareKeys(kit.deriveAccountKeys(s.words, after.keyIndex, "pq"));
    const st2 = await kit.readHybridState(provider, s.address);
    check(`rotation: on-chain keys = words' keys at index ${after.keyIndex}`, after.keyIndex === keyIndex + 1 && kit.verifyStoredKeys(st2, kNext).length === 0);
    const oldHybrid = new Account({ provider, address: s.address, signer: new kit.HybridSigner(kCur), cairoVersion: "1" });
    const rOld = await simulateReason(oldHybrid, [transferCall(s.address, 1n)]);
    check("rotation: the OLD key pair no longer signs", !!rOld, rOld?.slice(-80));
    const newHybrid = new Account({ provider, address: s.address, signer: new kit.HybridSigner(kNext), cairoVersion: "1" });
    check("rotation: the NEW key pair signs (simulated)", (await simulateReason(newHybrid, [transferCall(s.address, 1n)])) === null);
    writeState({ keyIndex: after.keyIndex });
    await shot(popup, "07-rotated");
  } finally {
    writeFileSync(resolve(HERE, `.results${SUFFIX}-flow.json`), JSON.stringify(results, null, 2));
    // Every open page as it was when the flow ended, so a failure shows what the user would see.
    for (const [i, p] of ctx.pages().entries()) await shot(p, `zz-end-${i}`);
    await ctx.close();
  }
}

/** A classic (not upgraded) account does what any Starknet wallet does, signed with ECDSA alone. */
async function classicFlow(ctx, popup, s, keys) {
  await popup.reload();
  await unlockIfNeeded(popup);
  await popup.getByText("Classic · ECDSA").first().waitFor({ timeout: 60_000 });
  check("classic: home shows the account as Classic · ECDSA", true);
  check("classic: the upgrade is an optional card", await popup.getByText("Protect this account against quantum computers").isVisible() && await popup.getByText("Optional", { exact: true }).isVisible());
  check("classic: Send and Swap are offered without upgrading", await popup.getByRole("button", { name: "Send" }).first().isVisible() && await popup.getByRole("button", { name: "Swap" }).first().isVisible());
  await shot(popup, "02a-classic-home");

  // Send through the UI, signed with the account's ECDSA key.
  await click(popup, "Send");
  await popup.getByLabel(/^Amount/).fill("0.01");
  await click(popup, "Next");
  await popup.getByLabel("To", { exact: true }).fill(s.address);
  await click(popup, "Review");
  await popup.getByRole("button", { name: "Send with ECDSA only" }).waitFor({ timeout: 120_000 });
  check("classic: review says the send is not quantum-safe", await popup.getByText(/not quantum-safe/).isVisible());
  check("classic: Upgrade first is the primary choice", await popup.getByRole("button", { name: "Upgrade first" }).isVisible());
  check("classic: review offers an ECDSA signature (no Falcon)", !(await popup.getByRole("button", { name: /Falcon/ }).isVisible().catch(() => false)));
  await shot(popup, "02b-classic-send-review");
  // Upgrade first leaves the quote and opens the upgrade screen. Back returns home; the amount is entered again.
  await click(popup, "Upgrade first");
  await popup.getByRole("heading", { name: "Upgrade to hybrid" }).waitFor({ timeout: 30_000 });
  await shot(popup, "02c-upgrade-from-send");
  await click(popup, "Back");
  await click(popup, "Send");
  await popup.getByLabel(/^Amount/).fill("0.01");
  await click(popup, "Next");
  await popup.getByLabel("To", { exact: true }).fill(s.address);
  await click(popup, "Review");
  await popup.getByRole("button", { name: "Send with ECDSA only" }).waitFor({ timeout: 120_000 });
  await click(popup, "Send with ECDSA only");
  const link = popup.getByRole("link", { name: "View on Voyager" });
  await link.waitFor({ timeout: 120_000 });
  const tx = (await link.getAttribute("href")).split("/tx/")[1];
  await waitTx(tx, "classic: UI send (ECDSA-signed)");
  const sent = await provider.getTransactionByHash(tx);
  check("classic: the send carries a 2-felt ECDSA signature", sent.signature?.length === 2, `${sent.signature?.length} felts`);
  check("classic: account is still the plain OpenZeppelin class", BigInt(await provider.getClassHashAt(s.address, "latest")) === BigInt(kit.OZ_ACCOUNT_CLASS));
  await click(popup, "Done");

  // Dapp: connect, sign typed data, invoke.
  await dappFlow(ctx, s, keys, { classic: true });
}

async function dappFlow(ctx, s, keys, { classic = false } = {}) {
  const tag = classic ? "classic dapp" : "dapp";
  // Local dapp: get-starknet style discovery of window.starknet_pqvault (Sepolia build: starknet_pqvault_sepolia).
  const html = `<!doctype html><meta charset=utf-8><title>e2e dapp</title><body><script>
    window.run = async (type, params) => { const w = window["starknet_${WALLET_ID}"]; if (!w) throw new Error("wallet not injected"); return w.request({ type, params }); };
  </script>`;
  const server = createServer((_, res) => { res.writeHead(200, { "content-type": "text/html" }); res.end(html); });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const url = `http://localhost:${server.address().port}/`;
  const page = await ctx.newPage();
  try {
    await page.goto(url);
    const injected = await page.evaluate((id) => { const w = window[`starknet_${id}`]; return { id: w?.id, name: w?.name, hybrid: w?.isHybridPostQuantum }; }, WALLET_ID);
    if (!classic) check(`dapp: wallet injected as window.starknet_${WALLET_ID}`, injected.id === WALLET_ID && injected.hybrid === true, injected.name);
    if (!classic) check(`dapp: chain id is ${MAINNET ? "SN_MAIN" : "SN_SEPOLIA"}`, (await page.evaluate(() => run("wallet_requestChainId"))) === CHAIN_ID);
    check(`${tag}: silent connect before approval returns []`, (await page.evaluate(() => run("wallet_requestAccounts", { silent_mode: true }))).length === 0);

    const approve = async (button, action, arg) => {
      const popupP = ctx.waitForEvent("page", { predicate: (p) => p.url().includes("approve.html"), timeout: 30_000 });
      const resultP = page.evaluate(action, arg);
      const ap = await popupP;
      await ap.waitForLoadState();
      await ap.getByRole("button", { name: button }).waitFor({ timeout: 120_000 });
      await ap.getByRole("button", { name: button }).and(ap.locator(":not([disabled])")).waitFor({ timeout: 120_000 });
      await shot(ap, `05-${classic ? "classic-" : ""}approve-${button.replace(/\W+/g, "-").toLowerCase()}`);
      await ap.getByRole("button", { name: button }).click();
      return resultP;
    };

    const accounts = await approve("Connect", () => run("wallet_requestAccounts"));
    check(`${tag}: approved connect returns the ${classic ? "classic" : "hybrid"} account`, accounts.length === 1 && BigInt(accounts[0]) === BigInt(s.address), accounts[0]);

    const td = {
      types: { StarknetDomain: [{ name: "name", type: "shortstring" }, { name: "version", type: "shortstring" }, { name: "chainId", type: "shortstring" }, { name: "revision", type: "shortstring" }], Mail: [{ name: "contents", type: "shortstring" }] },
      primaryType: "Mail",
      domain: { name: "e2e", version: "1", chainId: MAINNET ? "SN_MAIN" : "SN_SEPOLIA", revision: "1" },
      message: { contents: classic ? "hello classic" : "hello pq" },
    };
    const sig = await approve(classic ? "Sign with ECDSA only" : "Sign", (t) => run("wallet_signTypedData", t), td);
    if (classic) check("classic dapp: typed-data signature is 2 felts (ECDSA [r, s])", Array.isArray(sig) && sig.length === 2 && sig.every((x) => typeof x === "string"), `${sig?.length} felts`);
    else check("dapp: typed-data signature is 62 felts (ECDSA + Falcon)", Array.isArray(sig) && sig.length === 62, `${sig?.length} felts`);
    const { typedData } = await import("starknet");
    const msgHash = typedData.getMessageHash(td, s.address);
    const valid = await provider.callContract({ contractAddress: s.address, entrypoint: "is_valid_signature", calldata: [msgHash, num.toHex(sig.length), ...sig] }, "latest");
    check(`${tag}: account's is_valid_signature accepts it on chain`, BigInt(valid[0]) === 0x56414c4944n, num.toHex(valid[0]));
    if (!classic) {
      const truncated = sig.slice(0, 2);
      const bad = await provider
        .callContract({ contractAddress: s.address, entrypoint: "is_valid_signature", calldata: [msgHash, "0x2", ...truncated] }, "latest")
        .then((r) => BigInt(r[0]) === 0x56414c4944n)
        .catch(() => false);
      check("dapp: a 2-felt (ECDSA-only) signature is NOT valid", bad === false);
    }

    const call = transferCall(s.address, 1n);
    const inv = await approve(classic ? "Approve with ECDSA only" : "Sign and send", (c) => run("wallet_addInvokeTransaction", { calls: [{ contract_address: c.contractAddress, entry_point: c.entrypoint, calldata: c.calldata }] }), call);
    check(`${tag}: invoke returns a transaction hash`, typeof inv?.transaction_hash === "string", inv?.transaction_hash);
    await waitTx(inv.transaction_hash, classic ? "classic dapp invoke (ECDSA-signed)" : "dapp invoke (hybrid-signed)");
    const invTx = await provider.getTransactionByHash(inv.transaction_hash);
    check(`${tag}: invoke signature is ${classic ? 2 : 62} felts`, invTx.signature?.length === (classic ? 2 : 62), `${invTx.signature?.length} felts`);

    const rejected = await (async () => {
      const popupP = ctx.waitForEvent("page", { predicate: (p) => p.url().includes("approve.html"), timeout: 30_000 });
      const resultP = page.evaluate((c) => run("wallet_addInvokeTransaction", { calls: [{ contract_address: c.contractAddress, entry_point: c.entrypoint, calldata: c.calldata }] }).then(() => "sent", (e) => e.code), call);
      const ap = await popupP;
      await ap.getByRole("button", { name: "Reject" }).click({ timeout: 60_000 });
      return resultP;
    })();
    check(`${tag}: rejecting in the approval window returns USER_REFUSED_OP (113)`, rejected === 113, String(rejected));
  } finally {
    await page.close().catch(() => {});
    server.close();
  }
}

// The same, through the libraries real dapps use: get-starknet discovery (what starknet-react and
// starknetkit list) and a starknet.js WalletAccount for connect, sign and execute.
async function dappLibsFlow(ctx, s) {
  const out = resolve(HERE, ".build/dapp-libs.js");
  await esbuild.build({ entryPoints: [resolve(HERE, "dapp-libs.entry.mjs")], bundle: true, format: "iife", platform: "browser", outfile: out, logLevel: "error" });
  const js = readFileSync(out);
  const html = `<!doctype html><meta charset=utf-8><title>e2e dapp (libraries)</title><body><script src="/dapp.js"></script>`;
  const server = createServer(async (req, res) => {
    if (req.url === "/dapp.js") { res.writeHead(200, { "content-type": "text/javascript" }); return res.end(js); }
    if (req.url === "/rpc" && req.method === "POST") {
      // Same-origin RPC for the page's starknet.js provider (the node may not send CORS headers).
      const body = await new Promise((r) => { let b = ""; req.on("data", (c) => (b += c)); req.on("end", () => r(b)); });
      const up = await fetch(RPC, { method: "POST", headers: { "content-type": "application/json" }, body });
      res.writeHead(up.status, { "content-type": "application/json" });
      return res.end(await up.text());
    }
    res.writeHead(200, { "content-type": "text/html" }); res.end(html);
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const page = await ctx.newPage();
  try {
    await page.goto(`http://localhost:${server.address().port}/`);
    await page.waitForFunction(() => !!window.dappLibs);
    const found = await page.evaluate(() => dappLibs.discover());
    const me = found.find((w) => w.id === WALLET_ID);
    check("dapp libs: get-starknet lists the wallet", !!me, JSON.stringify(found));
    check("dapp libs: listed with its name and icon", !!me && me.hasIcon && /AetherBase|PQ Vault/.test(me.name), me?.name);

    const approve = async (button, action, arg) => {
      const popupP = ctx.waitForEvent("page", { predicate: (p) => p.url().includes("approve.html"), timeout: 30_000 });
      const resultP = page.evaluate(action, arg);
      const ap = await popupP;
      await ap.waitForLoadState();
      await ap.getByRole("button", { name: button }).and(ap.locator(":not([disabled])")).waitFor({ timeout: 120_000 });
      await shot(ap, `06-libs-approve-${button.replace(/\W+/g, "-").toLowerCase()}`);
      await ap.getByRole("button", { name: button }).click();
      return resultP;
    };
    // This origin is new to the wallet, so connecting asks for approval again.
    const address = await approve("Connect", (id) => dappLibs.connect(id), WALLET_ID);
    check("dapp libs: WalletAccount.connect returns the hybrid account", BigInt(address) === BigInt(s.address), address);

    const td = {
      types: { StarknetDomain: [{ name: "name", type: "shortstring" }, { name: "version", type: "shortstring" }, { name: "chainId", type: "shortstring" }, { name: "revision", type: "shortstring" }], Mail: [{ name: "contents", type: "shortstring" }] },
      primaryType: "Mail",
      domain: { name: "e2e-libs", version: "1", chainId: MAINNET ? "SN_MAIN" : "SN_SEPOLIA", revision: "1" },
      message: { contents: "hello from starknet.js" },
    };
    const sig = await approve("Sign", (t) => dappLibs.signMessage(t), td);
    const { typedData } = await import("starknet");
    const valid = await provider.callContract({ contractAddress: s.address, entrypoint: "is_valid_signature", calldata: [typedData.getMessageHash(td, s.address), num.toHex(sig.length), ...sig] }, "latest");
    check("dapp libs: WalletAccount.signMessage is valid on chain", BigInt(valid[0]) === 0x56414c4944n, `${sig.length} felts`);

    const before = await strkBalance(s.address);
    const call = transferCall(s.address, 2n);
    const hash = await approve("Sign and send", (c) => dappLibs.execute([c]), call);
    check("dapp libs: WalletAccount.execute returns a transaction hash", typeof hash === "string", hash);
    await waitTx(hash, "dapp libs execute (hybrid-signed)");
    const after = await strkBalance(s.address);
    check("dapp libs: the transaction ran and paid its fee", after < before, `${before} -> ${after}`);
  } finally {
    await page.close().catch(() => {});
    server.close();
  }
}

async function rollback() {
  if (!DEVNET) throw new Error("rollback runs on devnet only: the rollback class is not declared on Sepolia yet");
  const s = readState();
  if (!s.keyIndex) throw new Error("run flow first");
  // Declare the rollback helper on the fork from contracts/ (cd contracts && scarb build).
  const built = (n) => resolve(ROOT, `contracts/target/dev/pq_vault_contracts_ClassicalRollback.${n}.json`);
  const contract = JSON.parse(readFileSync(built("contract_class"), "utf8"));
  const casm = JSON.parse(readFileSync(built("compiled_contract_class"), "utf8"));
  const { hash } = await import("starknet");
  check("built rollback class = pinned ROLLBACK_CLASS", BigInt(hash.computeSierraContractClassHash(contract)) === BigInt(kit.ROLLBACK_CLASS));
  const dk = kit.prepareKeys(kit.deriveAccountKeys(kit.newMnemonic(), 0, "pq"));
  const daddr = num.toHex(hash.calculateContractAddressFromHash(dk.ecdsaPublicKey, kit.OZ_ACCOUNT_CLASS, [dk.ecdsaPublicKey], 0));
  await fetch(RPC, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "devnet_mint", params: { address: daddr, amount: 10 ** 21, unit: "FRI" } }) });
  const declarer = new Account({ provider, address: daddr, signer: dk.ecdsaPrivateKey, cairoVersion: "1" });
  await provider.waitForTransaction((await declarer.deployAccount({ classHash: kit.OZ_ACCOUNT_CLASS, constructorCalldata: [dk.ecdsaPublicKey], addressSalt: dk.ecdsaPublicKey, contractAddress: daddr })).transaction_hash);
  const d = await declarer.declareIfNot({ contract, casm });
  if (d.transaction_hash) await waitTx(d.transaction_hash, "declare rollback class (devnet)");

  const { ctx, popup } = await launch(resolve(HERE, `.profile${SUFFIX}`));
  try {
    await unlockIfNeeded(popup);
    await popup.getByRole("button", { name: "Settings" }).click();
    await click(popup, "Remove Falcon from this account");
    await popup.getByLabel(/no longer be quantum-safe/).check();
    await popup.locator('input[type="password"]').last().fill(PASSWORD);
    await click(popup, "Review return to classical");
    await popup.getByRole("button", { name: "Return to classical now" }).waitFor({ timeout: 120_000 });
    const eps = await popup.locator("ol.calls li code:first-child").allTextContents();
    check("review lists upgrade(helper) + finish_rollback", JSON.stringify(eps) === '["upgrade","finish_rollback"]', eps.join(", "));
    await shot(popup, "09-rollback-review");
    await click(popup, "Return to classical now");
    await popup.getByText("is a classical account again", { exact: false }).waitFor({ timeout: 300_000 });
    await shot(popup, "10-rolled-back");

    const kCur = kit.prepareKeys(kit.deriveAccountKeys(s.words, s.keyIndex, "pq"));
    check("on chain: OpenZeppelin class, same ECDSA key, Falcon storage cleared", (await kit.verifyRolledBack(provider, s.address, kCur)).length === 0);
    const acc = (await uiRpc(popup, "state", { balances: true })).accounts[0];
    check("wallet shows the account as classical", acc.status === "classical" && acc.problems.length === 0, JSON.stringify(acc.problems));
    const ecdsa = new Account({ provider, address: s.address, signer: kCur.ecdsaPrivateKey, cairoVersion: "1" });
    check("ECDSA alone signs again (classical)", (await simulateReason(ecdsa, [transferCall(s.address, 1n)])) === null);

    // ... and it can upgrade again through the normal flow.
    await click(popup, "Back");
    await popup.reload();
    await unlockIfNeeded(popup);
    await click(popup, "Upgrade to hybrid");
    await popup.getByLabel(/I understand/).check({ timeout: 60_000 });
    await click(popup, "Review upgrade");
    await click(popup, "Upgrade now", { timeout: 120_000 });
    await click(popup, "Review test transfer", { timeout: 600_000 });
    await click(popup, "Send test transfer", { timeout: 120_000 });
    await popup.getByText("Upgraded and verified").waitFor({ timeout: 600_000 });
    const st = await kit.readHybridState(provider, s.address);
    check("upgraded again: stored keys = words' keys", kit.verifyStoredKeys(st, kCur).length === 0);
    await shot(popup, "11-upgraded-again");
  } finally {
    writeFileSync(resolve(HERE, `.results${SUFFIX}-rollback.json`), JSON.stringify(results, null, 2));
    await ctx.close();
  }
}

async function status() {
  const s = readState();
  if (!s.address) return console.log("no state; run setup");
  console.log("address", s.address, "balance", fmt(await strkBalance(s.address)), "STRK");
  const cls = await provider.getClassHashAt(s.address, "latest").catch(() => null);
  console.log("class", cls ?? "(not deployed)");
  if (cls && BigInt(cls) === BigInt(kit.CLASSES.HybridMigratableAccount)) console.log(await kit.readHybridState(provider, s.address));
}

async function restore() {
  const s = readState();
  if (!s.words || !s.keyIndex) throw new Error("run flow first");
  const profile = resolve(HERE, `.profile${SUFFIX}-restore`);
  rmSync(profile, { recursive: true, force: true });
  const { ctx, popup } = await launch(profile);
  try {
    await click(popup, "I have recovery words");
    await popup.getByLabel("Recovery words").fill(s.words);
    await click(popup, "Continue");
    const pws = popup.locator('input[type="password"]');
    await pws.nth(0).fill(PASSWORD);
    await pws.nth(1).fill(PASSWORD);
    await click(popup, "Create wallet");
    // No button: the empty home screen scans for accounts these words created on its own.
    await popup.getByText(/Hybrid/).first().waitFor({ timeout: 180_000 });
    const st = await uiRpc(popup, "state", { balances: true });
    const acc = st.accounts.find((a) => BigInt(a.address) === BigInt(s.address));
    check("gate 5: fresh profile finds the account from the words alone", !!acc && acc.status === "hybrid", acc?.address);
    check("gate 5: restored key index matches the rotated keys", acc.keyIndex === s.keyIndex, `index ${acc.keyIndex}`);
    check("gate 5: no key problems after restore", acc.problems.length === 0, JSON.stringify(acc.problems));
    const quote = await uiRpc(popup, "prepareSend", { id: acc.id, token: "STRK", to: s.address, amountWei: "1" });
    const tx = await uiRpc(popup, "send", { prepId: quote.prepId });
    await waitTx(tx, "gate 5: restored wallet signs a hybrid transfer");
    await shot(popup, "08-restored");
  } finally {
    writeFileSync(resolve(HERE, `.results${SUFFIX}-restore.json`), JSON.stringify(results, null, 2));
    await ctx.close();
  }
}

const cmd = process.argv[2];
const phases = { setup, flow, restore, rollback, status };
if (!phases[cmd]) {
  console.log("usage: node e2e/run.mjs setup|flow|restore|rollback|status");
  process.exit(2);
}
try {
  await phases[cmd]();
} catch (e) {
  console.error("\nERROR:", e.message);
  process.exitCode = 1;
}
