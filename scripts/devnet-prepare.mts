// Puts this build's pinned classes and the guard instance on a local devnet (e.g. a fork of
// mainnet before the real declarations), so the devnet e2e suite runs against exactly what
// scripts/deploy-mainnet.mts will declare.
//
//   PQ_NETWORK=SN_MAIN PQ_DEVNET=http://127.0.0.1:5050 npx tsx scripts/devnet-prepare.mts
import { Account, RpcProvider, hash } from "starknet";
import { readFileSync } from "node:fs";
import { CLASSES, GUARD_INSTANCE, NETWORK, ROLLBACK_CLASS } from "../packages/kit/src/release.ts";

const DEVNET = process.env.PQ_DEVNET ?? "http://127.0.0.1:5050";
const GUARD_SALT = "0x5051205661756c7420677561726420763120"; // as scripts/deploy-mainnet.mts
const provider = new RpcProvider({ nodeUrl: `${DEVNET}/rpc` });
const rpc = async (method: string, params: unknown = {}) =>
  (await (await fetch(`${DEVNET}/rpc`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) })).json()) as any;

const [pre] = (await rpc("devnet_getPredeployedAccounts")).result;
const account = new Account({ provider, address: pre.address, signer: pre.private_key, cairoVersion: "1" });
console.log(`devnet ${DEVNET}, chain ${Buffer.from((await provider.getChainId()).slice(2), "hex")}, pins ${NETWORK}`);

const dir = new URL("../contracts/target/dev/", import.meta.url).pathname;
for (const [name, pin] of [...Object.entries(CLASSES), ["ClassicalRollback", ROLLBACK_CLASS]] as [string, string][]) {
  const contract = JSON.parse(readFileSync(`${dir}pq_vault_contracts_${name}.contract_class.json`, "utf8"));
  const casm = JSON.parse(readFileSync(`${dir}pq_vault_contracts_${name}.compiled_contract_class.json`, "utf8"));
  if (BigInt(hash.computeContractClassHash(contract)) !== BigInt(pin)) throw new Error(`${name}: build differs from pin`);
  const r = await account.declareIfNot({ contract, casm });
  if (r.transaction_hash) await provider.waitForTransaction(r.transaction_hash);
  console.log(`${r.transaction_hash ? "declared" : "present "} ${name} ${pin}`);
}

let live = false;
try { live = BigInt(await provider.getClassHashAt(GUARD_INSTANCE)) === BigInt(CLASSES.VerifierSwitchGuard); } catch { /* absent */ }
if (!live) {
  const r = await account.deployContract({ classHash: CLASSES.VerifierSwitchGuard, salt: GUARD_SALT, unique: false, constructorCalldata: [] });
  await provider.waitForTransaction(r.transaction_hash);
  if (BigInt(await provider.getClassHashAt(GUARD_INSTANCE)) !== BigInt(CLASSES.VerifierSwitchGuard)) throw new Error("guard not at pinned address");
}
console.log(`guard    ${GUARD_INSTANCE}`);
