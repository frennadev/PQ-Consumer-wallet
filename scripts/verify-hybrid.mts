// Independent check of a PQ Vault hybrid account's claims. Sends nothing and spends nothing:
// it only reads chain state, calls views and simulates transactions.
//
//   PQ_NETWORK=SN_MAIN npx tsx scripts/verify-hybrid.mts <address>            # anyone, no keys
//   PQ_NETWORK=SN_MAIN npx tsx scripts/verify-hybrid.mts <address> --words    # owner: asks for the recovery words
//
// Options: --index N (account index, default 0), --profile pq|argentx|braavos (default pq).
// RPC: RPC_URL from the environment, else from the file in PQ_ENV (default ../quantum-resistant-startnet/.env).
// The words are read without echo (or from PQ_WORDS), used in memory only, never printed or sent:
// signatures are made locally and only the signatures go to the RPC.
import { Account, RpcProvider, Signer, constants, ec, hash, num, stark, type Call } from "starknet";
import { existsSync, readFileSync } from "node:fs";
import {
  CLASSES, IS_MAINNET, NETWORK, KNOWN_VERIFIERS, HybridSigner, deriveAccountKeys, hybridSignature, prepareKeys,
  readHybridState, same, type EcdsaProfile,
} from "../packages/kit/src/index.ts";

const args = process.argv.slice(2);
const address = args.find((a) => /^0x[0-9a-f]+$/i.test(a));
if (!address) {
  console.error("usage: PQ_NETWORK=SN_MAIN|SN_SEPOLIA npx tsx scripts/verify-hybrid.mts <address> [--words] [--index N] [--profile pq]");
  process.exit(2);
}
const opt = (name: string) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const WITH_WORDS = args.includes("--words") || !!process.env.PQ_WORDS;
const INDEX = Number(opt("--index") ?? 0);
const PROFILE = (opt("--profile") ?? "pq") as EcdsaProfile;

function rpcUrl(): string {
  if (process.env.RPC_URL) return process.env.RPC_URL;
  const file = process.env.PQ_ENV ?? new URL("../../quantum-resistant-startnet/.env", import.meta.url).pathname;
  if (existsSync(file)) {
    const line = readFileSync(file, "utf8").split("\n").find((l) => l.startsWith("RPC_URL="));
    if (line) return line.slice(8).trim().replace(/^["']|["']$/g, "");
  }
  throw new Error("set RPC_URL (a Starknet JSON-RPC endpoint for " + NETWORK + ")");
}

const provider = new RpcProvider({ nodeUrl: rpcUrl() });
const STRK = "0x04718f5a0fc34cc1af16a1cdee98ffb20c31f5cd61d6ab07201858f4287c938d";
const VALID = BigInt("0x" + Buffer.from("VALID").toString("hex"));

let failed = 0;
const pass = (m: string) => console.log("  PASS  " + m);
const fail = (m: string) => { failed++; console.log("  FAIL  " + m); };
const check = (ok: boolean, m: string, why = "") => (ok ? pass(m) : fail(m + (why ? ` (${why})` : "")));
const short = (h: string) => h.slice(0, 8) + "…" + h.slice(-5);

/** is_valid_signature as a view: true only for the VALID magic value; reverts count as rejected. */
async function sigAccepted(h: string, sig: string[]): Promise<boolean> {
  try {
    const r = await provider.callContract({ contractAddress: address!, entrypoint: "is_valid_signature", calldata: [h, num.toHex(sig.length), ...sig] }, "latest");
    return BigInt(r[0] ?? 0) === VALID;
  } catch { return false; }
}

/** Fee limits from current gas prices, kept under the account's STRK balance: the node checks the
 * balance against the limits before validating, even when simulating. Nothing is charged. */
let boundsCache: any;
async function simBounds() {
  if (boundsCache) return boundsCache;
  const b: any = await provider.getBlockWithTxHashes("latest");
  const price = (x: any) => (BigInt(x.price_in_fri) * 3n) / 2n + 1n;
  const l1 = price(b.l1_gas_price), l2 = price(b.l2_gas_price), l1d = price(b.l1_data_gas_price);
  const bal = BigInt((await provider.callContract({ contractAddress: STRK, entrypoint: "balance_of", calldata: [address!] }, "latest"))[0]!);
  const l1dAmount = 20_000n;
  let l2Amount = 300_000_000n; // a hybrid transfer uses well under this
  const room = bal / 2n - l1dAmount * l1d;
  if (room <= 0n) throw new Error("account has too little STRK to simulate a transaction (needs a few STRK; nothing is spent)");
  if (l2Amount * l2 > room) l2Amount = room / l2;
  boundsCache = {
    l1_gas: { max_amount: 0n, max_price_per_unit: l1 },
    l2_gas: { max_amount: l2Amount, max_price_per_unit: l2 },
    l1_data_gas: { max_amount: l1dAmount, max_price_per_unit: l1d },
  };
  return boundsCache;
}

/** Simulates a 0 STRK self-transfer signed by `signer`, with validation on. Spends nothing. */
async function simulateWith(signer: Signer): Promise<{ ok: boolean; rejected: boolean; why: string }> {
  const acct = new Account({ provider, address: address!, signer });
  const call: Call = { contractAddress: STRK, entrypoint: "transfer", calldata: [address!, "0x0", "0x0"] };
  const resourceBounds = await simBounds();
  try {
    const res: any = await acct.simulateTransaction([{ type: "INVOKE", payload: [call] } as any], { skipValidate: false, resourceBounds, tip: 0n } as any);
    const trace: any = res.simulated_transactions?.[0]?.transaction_trace;
    if (!trace) return { ok: false, rejected: false, why: "no trace in simulation result" };
    const reverted = trace.execute_invocation?.revert_reason;
    return reverted ? { ok: false, rejected: false, why: "execution reverted: " + String(reverted).slice(0, 120) } : { ok: true, rejected: false, why: "" };
  } catch (e: any) {
    const why = String(e?.message ?? e).replace(/\s+/g, " ");
    // Count only a validation failure as "rejected"; network or other errors prove nothing.
    const rejected = /validat|invalid signature|signature is invalid|INVALID_SIG|0x56414c4944|is not valid/i.test(why) && !/fetch failed|ECONN|Too Many Requests|\b429\b(?![0-9a-f])|timed? ?out/i.test(why);
    return { ok: false, rejected, why: why.slice(-220) };
  }
}

class FixedSigner extends Signer {
  constructor(private readonly f: (h: string) => string[]) { super(stark.randomAddress()); }
  protected async signRaw(h: string): Promise<any> { return this.f(h); }
}

async function readWords(): Promise<string> {
  if (process.env.PQ_WORDS) return process.env.PQ_WORDS;
  process.stdout.write("Recovery words (not shown): ");
  return new Promise((resolve) => {
    let s = "";
    process.stdin.setRawMode?.(true);
    process.stdin.resume();
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", (ch: string) => {
      for (const c of ch) {
        if (c === "\r" || c === "\n") { process.stdin.setRawMode?.(false); process.stdin.pause(); process.stdout.write("\n"); return resolve(s); }
        if (c === "\u0003") process.exit(130);
        if (c === "\u007f") s = s.slice(0, -1); else s += c;
      }
    });
  });
}

console.log(`PQ Vault hybrid check · ${NETWORK} · ${address}\n`);

// ---------------------------------------------------------------- 1. network and code
console.log("1. Network and contract code");
const chain = await provider.getChainId();
const expectChain = IS_MAINNET ? constants.StarknetChainId.SN_MAIN : constants.StarknetChainId.SN_SEPOLIA;
check(same(chain, expectChain), `RPC is on ${NETWORK}`, `got ${chain}`);
if (failed) process.exit(1);

const state = await readHybridState(provider, address).catch(() => readHybridState(provider, address!)).catch(() => { fail("account is a PQ Vault hybrid account (it has no hybrid key functions, or is not deployed)"); process.exit(1); });
check(same(state.classHash, CLASSES.HybridMigratableAccount), `account class is the pinned HybridMigratableAccount (${short(CLASSES.HybridMigratableAccount)})`, `got ${state.classHash}`);
check(Object.keys(KNOWN_VERIFIERS).some((h) => same(h, state.verifierClassHash)), `verifier class is pinned: ${KNOWN_VERIFIERS[Object.keys(KNOWN_VERIFIERS).find((h) => same(h, state.verifierClassHash)) ?? ""] ?? state.verifierClassHash}`);

// Reproducible build: the class hashes compiled from this repo must equal the pinned hashes.
const target = new URL("../contracts/target/dev/", import.meta.url).pathname;
if (existsSync(target)) {
  for (const [name, pinned] of Object.entries(CLASSES)) {
    const f = `${target}pq_vault_contracts_${name}.contract_class.json`;
    if (!existsSync(f)) { console.log(`  SKIP  ${name}: not built`); continue; }
    const local = hash.computeSierraContractClassHash(JSON.parse(readFileSync(f, "utf8")));
    check(same(local, pinned), `${name} built from source matches the pinned hash`, `local ${local}`);
  }
} else {
  console.log("  SKIP  source build check: run `cd contracts && scarb build` (Scarb 2.22.0) first");
}
for (const [name, pinned] of Object.entries(CLASSES)) {
  const declared = await provider.getClassByHash(pinned).then(() => true, () => false);
  check(declared, `${name} is declared on ${NETWORK}`);
}

// ---------------------------------------------------------------- 2. keys
console.log("\n2. Stored keys");
check(state.registered, "a Falcon-512 key is registered (ECDSA-only bootstrap path is closed)");
check(state.falconFelts.length === 29, `stored Falcon key has the expected size (${state.falconFelts.length} felts)`);
check(BigInt(state.ecdsaPublicKey) !== 0n, `stored ECDSA key: ${short(state.ecdsaPublicKey)}`);

// ---------------------------------------------------------------- 3. forged signatures (no keys needed)
console.log("\n3. Forged signatures are rejected (anyone can run)");
const h = stark.randomAddress();
check(!(await sigAccepted(h, [])), "empty signature rejected");
check(!(await sigAccepted(h, Array.from({ length: 62 }, () => stark.randomAddress()))), "random 62-felt signature rejected");
const forged = await simulateWith(new FixedSigner(() => Array.from({ length: 62 }, () => stark.randomAddress())));
check(forged.rejected, "transaction with a forged signature fails validation (simulated)", forged.ok ? "was accepted" : forged.why);

// ---------------------------------------------------------------- 4. with the owner's words
if (WITH_WORDS) {
  console.log("\n4. Both signatures are required (needs the owner's words; nothing is sent)");
  const keys = prepareKeys(deriveAccountKeys(await readWords(), INDEX, PROFILE));
  const ecdsaMatch = same(keys.ecdsaPublicKey, state.ecdsaPublicKey);
  const falconMatch = keys.falconFelts.length === state.falconFelts.length && keys.falconFelts.every((f, i) => same(f, state.falconFelts[i]!));
  check(ecdsaMatch, "ECDSA key from the words matches the stored key");
  check(falconMatch, "Falcon key from the words matches the stored key");
  if (!ecdsaMatch || !falconMatch) {
    console.log("  STOP  these words (index/profile) do not control this account; skipping signature tests");
  } else {
    const other = prepareKeys(deriveAccountKeys("abandon ".repeat(11) + "about", 0, "pq")); // public test vector, not a wallet
    const ecdsa = (m: string, k = keys.ecdsaPrivateKey) => { const s = ec.starkCurve.sign(m, k); return [num.toHex(s.r), num.toHex(s.s)]; };
    const falconOnly = (m: string, k = keys) => hybridSignature(m, k).slice(2);

    check(await sigAccepted(h, hybridSignature(h, keys)), "ECDSA + Falcon (both correct): accepted");
    check(!(await sigAccepted(h, ecdsa(h))), "ECDSA only (correct key, no Falcon): rejected  ← quantum attacker case");
    check(!(await sigAccepted(h, [...ecdsa(h), ...falconOnly(h, other)])), "correct ECDSA + Falcon from another key: rejected");
    check(!(await sigAccepted(h, [...ecdsa(h, other.ecdsaPrivateKey), ...falconOnly(h)])), "ECDSA from another key + correct Falcon: rejected");
    check(!(await sigAccepted(h, falconOnly(h))), "Falcon only (no ECDSA): rejected");

    const good = await simulateWith(new HybridSigner(keys));
    check(good.ok, "transaction signed with both keys passes validation (simulated)", good.why);
    const ecdsaTx = await simulateWith(new FixedSigner((m) => ecdsa(m)));
    check(ecdsaTx.rejected, "transaction signed with ECDSA only fails validation (simulated)", ecdsaTx.ok ? "was accepted" : ecdsaTx.why);
    const mixTx = await simulateWith(new FixedSigner((m) => [...ecdsa(m), ...falconOnly(m, other)]));
    check(mixTx.rejected, "transaction with correct ECDSA + wrong Falcon fails validation (simulated)", mixTx.ok ? "was accepted" : mixTx.why);
  }
} else {
  console.log("\n4. SKIP  owner checks (both signatures required): rerun with --words");
}

console.log(failed ? `\n${failed} check(s) FAILED` : "\nAll checks passed.");
console.log("Not covered: contract bugs outside these cases (needs an audit), bridges, Ethereum settlement.");
process.exit(failed ? 1 : 0);
