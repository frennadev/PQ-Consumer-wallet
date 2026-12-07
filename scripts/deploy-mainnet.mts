// Declares every pinned class on Starknet mainnet and deploys the (stateless, ownerless) verifier
// switch guard, then writes release/mainnet.json.
//
//   PQ_NETWORK=SN_MAIN npx tsx scripts/deploy-mainnet.mts          # dry run: hashes, fees, sends nothing
//   PQ_NETWORK=SN_MAIN npx tsx scripts/deploy-mainnet.mts --send   # declares and deploys (spends STRK)
// Build first with Scarb 2.22.0 (Sierra 1.10.0): cd contracts && scarb build
//
// Reads STARKNET_ACCOUNT_ADDRESS, STARKNET_PRIVATE_KEY and RPC_URL from the file in PQ_ENV
// (default ../quantum-resistant-startnet/.env). Never prints the key or the RPC URL.
// Declaring gives the declarer no rights over a class; the guard has no storage and no owner.
import { Account, RpcProvider, hash, num } from "starknet";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { CLASSES, GUARD_INSTANCE, IS_MAINNET, ROLLBACK_CLASS } from "../packages/kit/src/release.ts";

if (!IS_MAINNET) throw new Error("run with PQ_NETWORK=SN_MAIN so the mainnet pins are used");

const SEND = process.argv.includes("--send");
const ENV_FILE = process.env.PQ_ENV ?? new URL("../../quantum-resistant-startnet/.env", import.meta.url).pathname;
const env: Record<string, string> = Object.fromEntries(
  readFileSync(ENV_FILE, "utf8").split("\n").filter((l) => /^[A-Z_]+=/.test(l))
    .map((l) => { const i = l.indexOf("="); return [l.slice(0, i), l.slice(i + 1).trim().replace(/^["']|["']$/g, "")]; }),
);
for (const k of ["STARKNET_ACCOUNT_ADDRESS", "STARKNET_PRIVATE_KEY", "RPC_URL"]) if (!env[k]) throw new Error(`${k} missing from ${ENV_FILE}`);

const MAINNET = "0x534e5f4d41494e";
const STRK = "0x04718f5a0fc34cc1af16a1cdee98ffb20c31f5cd61d6ab07201858f4287c938d";
const GUARD_SALT = "0x5051205661756c7420677561726420763120"; // "PQ Vault guard v1 "
const OUT = new URL("../release/mainnet.json", import.meta.url).pathname;
mkdirSync(new URL("../release/", import.meta.url).pathname, { recursive: true });

// Requests over 1 MB (multi-megabyte declares) are sent gzip-compressed: plans that refuse a 4 MB
// body ("Payload Too Large") accept the ~0.7 MB compressed one.
const gzipFetch: typeof fetch = (url, init) => {
  const body = init?.body;
  if (typeof body === "string" && body.length > 1_000_000) {
    const headers = new Headers(init!.headers);
    headers.set("content-encoding", "gzip");
    return fetch(url, { ...init, headers, body: gzipSync(Buffer.from(body)) });
  }
  return fetch(url, init);
};
const provider = new RpcProvider({ nodeUrl: env.RPC_URL, baseFetch: gzipFetch } as any);
// Some paid plans refuse multi-megabyte requests ("Payload Too Large"); such declares go through
// this public node instead (a declare is public anyway; the key never leaves this machine).
const LARGE_RPC = process.env.PQ_LARGE_RPC ?? "https://api.zan.top/public/starknet-mainnet/rpc/v0_10";
const chain = await provider.getChainId();
if (BigInt(chain) !== BigInt(MAINNET)) throw new Error(`RPC is not mainnet (chain ${chain})`);
const mk = (p: RpcProvider) => new Account({ provider: p, address: env.STARKNET_ACCOUNT_ADDRESS, signer: env.STARKNET_PRIVATE_KEY, cairoVersion: "1" });
const account = mk(provider);
const largeProvider = new RpcProvider({ nodeUrl: LARGE_RPC });
const largeAccount = mk(largeProvider);
if (BigInt(await largeProvider.getChainId()) !== BigInt(MAINNET)) throw new Error("PQ_LARGE_RPC is not mainnet");
const tooLarge = (e: any) => /Payload Too Large|413/i.test(String(e?.message ?? e));

const strk = async () => Number(BigInt((await provider.callContract({ contractAddress: STRK, entrypoint: "balanceOf", calldata: [account.address] }))[0]!)) / 1e18;
const declared = async (h: string) => { try { await provider.getClassByHash(h); return true; } catch { return false; } };
/** Polls the receipt (starknet.js's waitForTransaction misreports included txs as evicted here). */
async function landed(txHash: string): Promise<any> {
  for (let i = 0; i < 120; i++) {
    try {
      const rc: any = await provider.getTransactionReceipt(txHash);
      if (rc?.execution_status) return rc;
    } catch { /* not yet known */ }
    await new Promise((ok) => setTimeout(ok, 5000));
  }
  throw new Error(`no receipt for ${txHash} after 10 minutes: check it on voyager.online before rerunning`);
}
const fee = (f: any) => Number(BigInt(f.overall_fee ?? f.suggestedMaxFee ?? 0)) / 1e18;

const pinned: [string, string][] = [
  ["HybridMigratableAccount", CLASSES.HybridMigratableAccount],
  ["HybridShakeAccount", CLASSES.HybridShakeAccount],
  ["ClassicalRollback", ROLLBACK_CLASS],
  ["VerifierSwitchGuard", CLASSES.VerifierSwitchGuard],
  ["HybridPoseidonAccount", CLASSES.HybridPoseidonAccount],
  ["HybridShakeVerifierPfSmall", CLASSES.HybridShakeVerifierPfSmall],
];
const skipped: string[] = [];

console.log(`mainnet, deployer ${account.address}, balance ${(await strk()).toFixed(4)} STRK, mode ${SEND ? "SEND" : "dry run"}`);
const record: any = { network: "SN_MAIN", deployer: account.address, classes: {}, guard: null };
try { Object.assign(record, JSON.parse(readFileSync(OUT, "utf8"))); } catch { /* first run */ }

let total = 0;
for (const [name, pin] of pinned) {
  const dir = new URL("../contracts/target/dev/", import.meta.url).pathname;
  const contract = JSON.parse(readFileSync(`${dir}pq_vault_contracts_${name}.contract_class.json`, "utf8"));
  const casm = JSON.parse(readFileSync(`${dir}pq_vault_contracts_${name}.compiled_contract_class.json`, "utf8"));
  if (BigInt(hash.computeContractClassHash(contract)) !== BigInt(pin)) throw new Error(`${name}: built class hash differs from the pinned one`);
  if (await declared(pin)) {
    console.log(`already declared  ${name} ${pin}`);
    record.classes[name] ??= { classHash: pin, tx: null };
    continue;
  }
  let via = account;
  let est: any;
  try { est = await account.estimateDeclareFee({ contract, casm }); }
  catch (e) {
    if (!tooLarge(e)) throw e;
    via = largeAccount;
    try { est = await largeAccount.estimateDeclareFee({ contract, casm }); }
    catch (e2: any) {
      // Public nodes may not compile Sierra 1.10 yet; set PQ_LARGE_RPC to a node that does.
      console.log(`  SKIPPED ${name}: too large for RPC_URL, and PQ_LARGE_RPC refused it (${JSON.stringify(e2?.baseError ?? String(e2?.message)).slice(0, 160)})`);
      skipped.push(name);
      continue;
    }
  }
  total += fee(est);
  console.log(`to declare        ${name} ${pin}  est. ${fee(est).toFixed(4)} STRK${via === largeAccount ? " (via public node: too large for RPC_URL)" : ""}`);
  if (!SEND) continue;
  const bal = await strk();
  if (bal < fee(est) * 1.05) { console.log(`  SKIPPED ${name}: balance ${bal.toFixed(2)} STRK < estimate ${fee(est).toFixed(2)}. Top up and rerun; finished declarations are kept.`); skipped.push(name); continue; }
  const r = await via.declare({ contract, casm });
  console.log(`  sent ${r.transaction_hash}`);
  const rc: any = await landed(r.transaction_hash);
  if (rc.execution_status !== "SUCCEEDED") throw new Error(`${name} declare ${rc.execution_status}: ${rc.revert_reason}`);
  if (BigInt(r.class_hash) !== BigInt(pin)) throw new Error(`${name}: declared hash ${r.class_hash} differs`);
  record.classes[name] = { classHash: pin, tx: r.transaction_hash };
  writeFileSync(OUT, JSON.stringify(record, null, 2) + "\n");
}

// Guard instance: deterministic address (unique = false), so anyone can check it is this class.
const guardAddr = hash.calculateContractAddressFromHash(GUARD_SALT, CLASSES.VerifierSwitchGuard, [], 0);
if (BigInt(guardAddr) !== BigInt(GUARD_INSTANCE)) throw new Error(`guard address ${guardAddr} differs from pinned GUARD_INSTANCE ${GUARD_INSTANCE}`);
let guardLive = false;
try { guardLive = BigInt(await provider.getClassHashAt(guardAddr)) === BigInt(CLASSES.VerifierSwitchGuard); } catch { /* not deployed */ }
if (guardLive) {
  console.log(`guard instance    ${guardAddr} already deployed`);
  record.guard ??= { address: guardAddr, salt: GUARD_SALT, tx: null };
} else if (!SEND) {
  console.log(`guard instance    ${guardAddr} to deploy after the guard class (est. ~0.1 STRK)`);
} else {
  const r = await account.deployContract({ classHash: CLASSES.VerifierSwitchGuard, salt: GUARD_SALT, unique: false, constructorCalldata: [] });
  console.log(`  guard deploy sent ${r.transaction_hash}`);
  await landed(r.transaction_hash);
  if (BigInt(await provider.getClassHashAt(guardAddr)) !== BigInt(CLASSES.VerifierSwitchGuard)) throw new Error("guard not at expected address");
  record.guard = { address: guardAddr, salt: GUARD_SALT, tx: r.transaction_hash };
}

if (SEND) {
  record.updated = new Date().toISOString();
  mkdirSync(new URL("../release/", import.meta.url).pathname, { recursive: true });
  writeFileSync(OUT, JSON.stringify(record, null, 2) + "\n");
  console.log(`done. balance ${(await strk()).toFixed(4)} STRK. wrote release/mainnet.json`);
} else {
  console.log(`estimated total for declarations: ${total.toFixed(4)} STRK (estimates; actual is usually lower)`);
}
console.log(`guard address: ${num.toHex(guardAddr)}`);
if (skipped.length) console.log(`NOT declared: ${skipped.join(", ")} (rerun to retry; finished steps are kept)`);
