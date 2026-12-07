// Read-only checks against Starknet Sepolia with the PUBLIC demo account and its published words
// (upstream README). Sends nothing: transfers are only simulated. Run with LIVE=1.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { Account, RpcProvider, num, uint256 } from "starknet";
import * as kit from "../src/index.js";

const RPC = process.env.PQ_RPC || "https://api.zan.top/public/starknet-sepolia/rpc/v0_10";
const README = readFileSync(resolve(__dirname, "../../../upstream/README.md"), "utf8");
const WORDS = README.match(/```text\n((?:[a-z]+ ){23}[a-z]+)\n```/)![1];
const DEMO = "0x343e3df576edca452f2cc6ac5247fc38a3641912f545e25468e3b7e7de1c0db";

describe.runIf(process.env.LIVE === "1")("Sepolia (read-only, public demo account)", () => {
  const provider = new RpcProvider({ nodeUrl: RPC });
  const keys = kit.prepareKeys(kit.deriveAccountKeys(WORDS, 0, "pq"));
  const transfer = (amount: bigint) => {
    const u = uint256.bnToUint256(amount);
    return { contractAddress: kit.TOKENS.STRK.address, entrypoint: "transfer", calldata: [DEMO, num.toHex(u.low), num.toHex(u.high)] };
  };

  it("inspectAccount sees a hybrid account", async () => {
    const info = await kit.inspectAccount(provider, DEMO);
    expect(info.kind).toBe("pq-hybrid");
    expect(info.migratable).toBe(false);
  }, 60_000);

  it("stored keys equal the keys derived from the words; verifier is pinned", async () => {
    const state = await kit.readHybridState(provider, DEMO);
    console.log("demo account class", state.classHash, "verifier", state.verifierClassHash, kit.verifierId(state.verifierClassHash));
    expect(kit.verifyStoredKeys(state, keys)).toEqual([]);
  }, 60_000);

  it("on-chain verifier ACCEPTS a hybrid signature from this TS signer (simulated)", async () => {
    const account = new Account({ provider, address: DEMO, signer: new kit.HybridSigner(keys) });
    const { simulated_transactions: [sim] } = await account.simulateTransaction([{ type: "INVOKE", payload: [transfer(1n)] } as any], { skipValidate: false, tip: 1_000_000n } as any);
    const t: any = sim.transaction_trace;
    expect(t.validate_invocation?.revert_reason).toBeUndefined();
    expect(t.execute_invocation?.revert_reason).toBeUndefined();
    console.log("hybrid self-transfer: L2 gas bound", sim.resourceBounds.l2_gas.max_amount.toString(), "fee", sim.overall_fee.toString(), "fri");
  }, 120_000);

  it("on-chain verifier REJECTS an ECDSA-only signature (simulated)", async () => {
    const account = new Account({ provider, address: DEMO, signer: keys.ecdsaPrivateKey });
    const attempt = account
      .simulateTransaction([{ type: "INVOKE", payload: [transfer(1n)] } as any], { skipValidate: false, tip: 1_000_000n } as any)
      .then(({ simulated_transactions: [sim] }) => (sim.transaction_trace as any).validate_invocation?.revert_reason ?? "accepted");
    const outcome = await attempt.catch((e: any) => `rejected: ${String(e.message).replace(/\s+/g, " ").slice(-300)}`);
    console.log("ECDSA-only:", outcome);
    expect(outcome).toMatch(/rejected: .*(validate|signature|Invalid|ENTRYPOINT_FAILED)/i);
  }, 120_000);
});
