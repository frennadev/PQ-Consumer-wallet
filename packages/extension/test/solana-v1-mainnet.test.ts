// Read-only. Confirms a v1 create gets past the 1,232-byte size check on mainnet.
// Nothing is sent. Skipped unless PQ_V1_SIMULATE=1, so the normal suite stays offline.
import { describe, expect, it } from "vitest";
import { PublicKey, SystemProgram } from "@solana/web3.js";
import { ed25519 } from "@noble/curves/ed25519";
import { falconKeygen } from "@pq-vault/kit";
import { SOLANA_PROGRAM_ID } from "../src/shared/solana-net.js";
import { VAULT_RENT, findVaultPda, initMessage } from "../src/shared/solana-vault.js";
import { V1_COMPUTE_UNITS, V1_LOADED_DATA, compileV1 } from "../src/shared/solana-v1.js";

const RELAYER = "https://aether-relayer.onrender.com/v1/rpc";
const FEE_PAYER = new PublicKey("D5661mMz9jxv93g22qDXLiELeCkf57EdgXfyYM2QaGpG");

function scrub(text: string): string {
  return text.replace(/https?:\/\/\S+/g, "[rpc]");
}

async function rpc(method: string, params: unknown[]): Promise<unknown> {
  const res = await fetch(RELAYER, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(scrub(`rpc ${res.status}: ${text}`));
  return JSON.parse(text) as unknown;
}

describe.skipIf(!process.env.PQ_V1_SIMULATE)("v1 create on mainnet", () => {
  it("simulates past the size check and does not send", async () => {
    const secretKey = ed25519.utils.randomPrivateKey();
    const publicKey = ed25519.getPublicKey(secretKey);
    const falcon = falconKeygen(crypto.getRandomValues(new Uint8Array(48)));
    const program = new PublicKey(SOLANA_PROGRAM_ID).toBytes();
    const lamports = BigInt(VAULT_RENT);
    const message = initMessage(program, publicKey, falcon.publicKey, 0n, lamports);
    const edSig = ed25519.sign(message, secretKey);
    const data = new Uint8Array(1 + 32 + falcon.publicKey.length + 8 + 8 + 64);
    data[0] = 0;
    data.set(publicKey, 1);
    data.set(falcon.publicKey, 33);
    const view = new DataView(data.buffer);
    view.setBigUint64(33 + falcon.publicKey.length + 8, lamports, true);
    data.set(edSig, data.length - 64);
    expect(data.length).toBe(1010);

    const blockhash = await rpc("getLatestBlockhash", [{ commitment: "confirmed" }]) as {
      result?: { value?: { blockhash?: string } };
      error?: { message?: string };
    };
    if (!blockhash.result?.value?.blockhash) throw new Error(scrub(blockhash.error?.message || "no blockhash"));
    const vault = findVaultPda(publicKey, program).address;
    const bytes = compileV1({
      signers: [FEE_PAYER.toBytes()],
      writableUnsigned: [vault],
      readonlyUnsigned: [SystemProgram.programId.toBytes(), program],
      blockhash: new PublicKey(blockhash.result.value.blockhash).toBytes(),
      instructions: [{
        program,
        accounts: [FEE_PAYER.toBytes(), vault, SystemProgram.programId.toBytes()],
        data,
      }],
      computeUnitLimit: V1_COMPUTE_UNITS,
      loadedAccountsDataSizeLimit: V1_LOADED_DATA,
    });
    expect(bytes[0]).toBe(0x81);
    expect(bytes.length).toBeLessThanOrEqual(4096);

    const simulated = await rpc("simulateTransaction", [
      Buffer.from(bytes).toString("base64"),
      { encoding: "base64", sigVerify: false, replaceRecentBlockhash: true },
    ]) as { result?: { value?: { err: unknown; unitsConsumed?: number } }; error?: { message?: string } };
    const raw = scrub(JSON.stringify(simulated));
    expect(raw).not.toMatch(/too large|1232|encoded\/raw/);
    if (simulated.error) throw new Error(scrub(simulated.error.message || "simulation was refused"));
    expect(simulated.result?.value).toBeTruthy();
    // A program error is still past the size check. Record it without secrets.
    const err = simulated.result?.value?.err;
    if (err) console.log(`v1 create ${bytes.length} bytes, simulation err ${scrub(JSON.stringify(err))}, units ${simulated.result?.value?.unitsConsumed ?? "none"}`);
    else console.log(`v1 create ${bytes.length} bytes, simulation ok, units ${simulated.result?.value?.unitsConsumed}`);
  }, 120_000);
});
